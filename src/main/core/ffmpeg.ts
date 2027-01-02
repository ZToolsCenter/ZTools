import { BrowserWindow, nativeTheme, session } from 'electron'
import path from 'path'
import { createWriteStream, promises as fs } from 'node:fs'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import ffmpegDownloadHtml from '../../../resources/ffmpeg.html?asset'
import {
  normalizePrimaryColor,
  resolveContrastForeground,
  resolvePrimaryColorHex,
  resolvePrimarySolidColorHex,
  resolvePrimarySolidForeground,
  type PrimaryColorName
} from '../../shared/theme'
import databaseAPI from '../api/shared/database'
import { getExtendsPath } from './appData/appDataPaths'
import { getFFmpegPackage, unpackFFmpegPackage } from './ffmpegPackage'
import type { FFmpegWorkerInput } from './ffmpegWorker'
import createFFmpegWorker from './ffmpegWorker?nodeWorker'

const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000
const UNPACK_TIMEOUT_MS = 5 * 60_000
const ERROR_RETRY_WINDOW_MS = 3000

interface FFmpegThemePayload {
  isDark: boolean
  accent: string
  foreground: '#111827' | '#ffffff'
  solid: string
  solidForeground: '#111827' | '#ffffff'
}

interface GeneralThemeSettings {
  primaryColor?: unknown
  customColor?: unknown
}

/**
 * 将 Windows 的校验和 XZ 解码交给一次性线程，退出后再允许发布或清理文件。
 * @param input 已下载的安装包、校验信息和本次暂存目录。
 * @returns 线程退出后可供验证的程序路径。
 * @throws 解包失败、线程异常退出或超时时抛错。
 */
function unpackInWorker(input: FFmpegWorkerInput): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = createFFmpegWorker({ workerData: input })
    let result: string | Error | undefined
    const timeout = setTimeout(() => {
      result = new Error('FFmpeg 解包超时')
      void worker.terminate()
    }, UNPACK_TIMEOUT_MS)

    // 等待退出而不是收到消息就清理，防止 Windows 上仍有文件句柄未关闭。
    worker.once('message', (value: string | Error) => {
      result ??= value
    })
    worker.once('error', (error) => {
      result = error
    })
    worker.once('exit', (code) => {
      clearTimeout(timeout)
      if (result instanceof Error) reject(result)
      else if (code !== 0 || !result) reject(new Error(`FFmpeg 解包线程异常退出 (${code})`))
      else resolve(result)
    })
  })
}

class FFmpegManager {
  private downloadWindow: BrowserWindow | null = null
  private downloadingPromise: Promise<string> | null = null

  /**
   * FFmpeg 存储路径: {userData}/extends/ffmpeg{.exe}
   */
  private resolveFFmpegPath(): string {
    const ext = process.platform === 'win32' ? '.exe' : ''
    return path.join(getExtendsPath(), `ffmpeg${ext}`)
  }

  /**
   * 确保 FFmpeg 可用，不存在则触发下载
   */
  async ensureFFmpeg(): Promise<string> {
    const ffmpegPath = this.resolveFFmpegPath()

    if (
      await fs
        .access(ffmpegPath)
        .then(() => true)
        .catch(() => false)
    ) {
      return ffmpegPath
    }

    if (this.downloadingPromise) {
      return this.downloadingPromise
    }

    this.downloadingPromise = this.downloadAndInstall()
    return this.downloadingPromise
  }

  /**
   * 从 npmmirror 下载、校验并安装当前平台的 FFmpeg，失败后支持在错误展示窗口内原地重试。
   * @returns 已可执行的 FFmpeg 路径。
   * @throws 用户取消、下载失败或安装验证失败时抛出错误。
   */
  private async downloadAndInstall(): Promise<string> {
    let stagingDir: string | undefined
    try {
      this.showDownloadWindow()
      await this.waitForUserConfirmation()

      while (true) {
        try {
          const archive = getFFmpegPackage()
          const ffmpegPath = this.resolveFFmpegPath()
          const extendsPath = path.dirname(ffmpegPath)
          await fs.mkdir(extendsPath, { recursive: true })
          // 在目标目录所在文件系统中暂存，完成校验后一次性发布。
          stagingDir = await fs.mkdtemp(path.join(extendsPath, '.ffmpeg-'))
          const downloadPath = path.join(stagingDir, 'download')
          this.updateProgressText('正在从 npmmirror 下载 FFmpeg…')
          await this.streamDownload(archive.url, downloadPath)

          this.updateProgressText('正在校验并解包 FFmpeg…')
          // Windows 的 WASM 解码会占用 CPU，macOS 沿用异步 gzip 流。
          const executable = archive.entry
            ? await unpackInWorker({ archive, archivePath: downloadPath, stagingDir })
            : await unpackFFmpegPackage(archive, downloadPath, stagingDir)

          // 只有可实际运行的二进制才会替换正式文件。
          if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
          await this.verifyFFmpegBinary(executable)
          await fs.rename(executable, ffmpegPath)
          return ffmpegPath
        } catch (error) {
          // 单次尝试失败后先清理暂存目录，保证重试或退出时目录干净。
          if (stagingDir) {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(console.error)
            stagingDir = undefined
          }
          this.showError(`FFmpeg 集成失败：${error instanceof Error ? error.message : '未知错误'}`)
          // 在错误提示期间允许用户点击“重试下载”原地重试；超时或关闭则结束本次安装。
          const outcome = await this.waitForRetryOrDismiss(ERROR_RETRY_WINDOW_MS)
          if (outcome === 'retry') continue
          throw error
        }
      }
    } finally {
      // 兜底清理暂存目录并关闭向导窗口，释放下载锁。
      if (stagingDir) await fs.rm(stagingDir, { recursive: true, force: true }).catch(console.error)
      this.closeDownloadWindow()
      this.downloadingPromise = null
    }
  }

  /**
   * 等待用户在下载窗口中点击确认按钮。
   * 因为下载窗口启用了 sandbox + contextIsolation 且没有注入 preload，
   * 无法使用 ipcRenderer 通信，所以用 location.href 触发 will-navigate 事件作为替代。
   * @returns 用户点击下载后结束的 Promise。
   * @throws 下载窗口未创建或用户关闭窗口取消时抛出错误。
   */
  private waitForUserConfirmation(): Promise<void> {
    return new Promise((resolve, reject) => {
      const win = this.downloadWindow
      if (!win || win.isDestroyed()) {
        return reject(new Error('下载窗口未创建'))
      }

      const contents = win.webContents
      const cleanup = (): void => {
        if (!contents.isDestroyed()) contents.removeListener('will-navigate', onNavigate)
        if (!win.isDestroyed()) win.removeListener('closed', onClosed)
      }
      const onNavigate = (event: Electron.Event): void => {
        event.preventDefault()
        cleanup()
        resolve()
      }
      const onClosed = (): void => {
        cleanup()
        reject(new Error('用户取消下载'))
      }

      // 同时监听确认导航与窗口关闭，任一触发后立即解绑避免残留监听。
      contents.on('will-navigate', onNavigate)
      win.once('closed', onClosed)
    })
  }

  /**
   * 失败后在限定时间内等待用户原地重试、手动关闭窗口或展示超时。
   * @param timeoutMs 错误信息展示超时时间（毫秒）。
   * @returns 触发结束的原因：retry、closed 或 timeout。
   */
  private waitForRetryOrDismiss(timeoutMs: number): Promise<'retry' | 'closed' | 'timeout'> {
    return new Promise((resolve) => {
      const win = this.downloadWindow
      if (!win || win.isDestroyed()) {
        resolve('closed')
        return
      }

      const contents = win.webContents
      let settled = false
      const settle = (outcome: 'retry' | 'closed' | 'timeout'): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (!contents.isDestroyed()) contents.removeListener('will-navigate', onNavigate)
        if (!win.isDestroyed()) win.removeListener('closed', onClosed)
        resolve(outcome)
      }
      const onNavigate = (event: Electron.Event): void => {
        event.preventDefault()
        settle('retry')
      }
      const onClosed = (): void => {
        settle('closed')
      }

      // 竞态等待重试点击、关闭窗口与自动关闭超时。
      const timer = setTimeout(() => settle('timeout'), timeoutMs)
      contents.on('will-navigate', onNavigate)
      win.once('closed', onClosed)
    })
  }

  /**
   * 使用宿主网络会话直接下载镜像文件，并将响应流写入磁盘。
   * @param url 镜像包地址。
   * @param destPath 暂存压缩包的文件路径。
   * @returns 下载写入完成后结束的 Promise。
   * @throws HTTP 错误、下载停滞或写入失败时抛出错误。
   */
  private async streamDownload(url: string, destPath: string): Promise<void> {
    const controller = new AbortController()
    // 等待响应和下载过程中都限制无数据的时间，慢速但持续的数据流可正常完成。
    const timeout = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_TIMEOUT_MS)
    try {
      const response = await session.defaultSession.fetch(url, { signal: controller.signal })
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel()
        throw new Error(`npmmirror 下载失败（HTTP ${response.status}）`)
      }
      const totalBytes = Number(response.headers.get('content-length'))
      let downloadedBytes = 0
      const progress = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          timeout.refresh()
          downloadedBytes += chunk.length
          if (totalBytes > 0) {
            this.updateProgress(Math.round((downloadedBytes / totalBytes) * 100))
          } else {
            this.updateProgressText(`下载中 ${(downloadedBytes / 1048576).toFixed(1)} MB`)
          }
          callback(null, chunk)
        }
      })
      await pipeline(response.body, progress, createWriteStream(destPath), {
        signal: controller.signal
      })
    } catch (error) {
      if (controller.signal.aborted) throw new Error('npmmirror 下载超时')
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  /**
   * 确认解包后的二进制可以在当前系统执行。
   * @param ffmpegPath 暂存目录内的二进制路径。
   * @returns 验证完成后结束的 Promise。
   * @throws 文件不完整或无法执行时抛出错误。
   */
  private async verifyFFmpegBinary(ffmpegPath: string): Promise<void> {
    const stat = await fs.stat(ffmpegPath)
    if (stat.size < 1024 * 1024) {
      throw new Error('ffmpeg 文件过小，可能已损坏')
    }

    const { execFile } = await import('child_process')
    await new Promise<void>((resolve, reject) => {
      execFile(ffmpegPath, ['-version'], { timeout: 10000, windowsHide: true }, (error, stdout) => {
        if (error || !stdout.includes('ffmpeg')) {
          reject(new Error('ffmpeg 验证失败，文件可能已损坏'))
        } else {
          resolve()
        }
      })
    })
  }

  // ── 下载窗口管理 ──

  /**
   * 读取当前系统明暗模式及用户主题色，解析可供向导窗口应用的主题令牌。
   *
   * @returns 明暗标识、主题色、沉稳实心主按钮色与对应 WCAG 高对比度前景色。
   */
  private resolveThemePayload(): FFmpegThemePayload {
    const isDark = nativeTheme.shouldUseDarkColors
    let primaryColor: PrimaryColorName = 'green'
    let customColor: string | undefined

    // 安全读取通用设置，避免存储尚未初始化时阻断向导打开。
    try {
      const settings = databaseAPI.dbGet('settings-general') as GeneralThemeSettings | null
      primaryColor = normalizePrimaryColor(settings?.primaryColor)
      if (typeof settings?.customColor === 'string') {
        customColor = settings.customColor
      }
    } catch {
      // 读取失败时回退默认翡翠绿主题。
    }

    // 同时解析线性强调色与实心主按钮强调色，与 ZDialog / ZButton[solid] 保持一致。
    const accent = resolvePrimaryColorHex(primaryColor, customColor, isDark)
    const solid = resolvePrimarySolidColorHex(primaryColor, customColor, isDark)
    return {
      isDark,
      accent,
      foreground: resolveContrastForeground(accent),
      solid,
      solidForeground: resolvePrimarySolidForeground(primaryColor, customColor, isDark)
    }
  }

  /**
   * 将当前系统明暗模式与用户主题色注入 FFmpeg 下载向导页面。
   * @returns 无返回值。
   */
  private syncDownloadWindowTheme(): void {
    const win = this.downloadWindow
    if (!win || win.isDestroyed()) return

    const theme = this.resolveThemePayload()
    // 同步原生窗口底色与页面主题变量，避免明暗切换时出现边缘闪白。
    win.setBackgroundColor(theme.isDark ? '#303133' : '#f4f4f4')
    win.webContents
      .executeJavaScript(`if (window.applyTheme) window.applyTheme(${JSON.stringify(theme)})`)
      .catch(() => {})
  }

  /**
   * 创建并展示 FFmpeg 下载向导窗口，同时挂载主题同步与导航拦截。
   * @returns 无返回值。
   */
  private showDownloadWindow(): void {
    if (this.downloadWindow && !this.downloadWindow.isDestroyed()) {
      this.syncDownloadWindowTheme()
      return
    }

    const win = new BrowserWindow({
      width: 500,
      height: 300,
      center: true,
      resizable: false,
      frame: false,
      show: false,
      alwaysOnTop: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#303133' : '#f4f4f4',
      type: process.platform === 'darwin' ? 'panel' : 'toolbar',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.downloadWindow = win

    // 阻止页面发生真实导航，仅将 ztools:// 协议跳转用作用户动作信号。
    win.webContents.on('will-navigate', (event) => {
      event.preventDefault()
    })
    win.webContents.on('dom-ready', () => {
      this.syncDownloadWindowTheme()
    })

    // 监听原生主题变化并在窗口关闭时注销，防止监听器泄漏。
    const handleThemeUpdated = (): void => {
      this.syncDownloadWindowTheme()
    }
    nativeTheme.on('updated', handleThemeUpdated)
    win.once('closed', () => {
      nativeTheme.removeListener('updated', handleThemeUpdated)
      if (this.downloadWindow === win) {
        this.downloadWindow = null
      }
    })

    void win.loadFile(ffmpegDownloadHtml)

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        this.syncDownloadWindowTheme()
        win.show()
      }
    })
  }

  private updateProgress(percent: number): void {
    this.downloadWindow?.webContents
      .executeJavaScript(`if (window.downloadProgressing) window.downloadProgressing(${percent})`)
      .catch(() => {})
  }

  private updateProgressText(text: string): void {
    this.downloadWindow?.webContents
      .executeJavaScript(
        `if (window.downloadProgressText) window.downloadProgressText(${JSON.stringify(text)})`
      )
      .catch(() => {})
  }

  private showError(message: string): void {
    this.downloadWindow?.webContents
      .executeJavaScript(
        `if (window.downloadFailed) window.downloadFailed(${JSON.stringify(message)})`
      )
      .catch(() => {})
  }

  private closeDownloadWindow(): void {
    if (this.downloadWindow && !this.downloadWindow.isDestroyed()) {
      this.downloadWindow.close()
    }
    this.downloadWindow = null
  }
}

export default new FFmpegManager()
