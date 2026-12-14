import { BrowserWindow, session } from 'electron'
import path from 'path'
import { createWriteStream, promises as fs } from 'node:fs'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import ffmpegDownloadHtml from '../../../resources/ffmpeg.html?asset'
import { getExtendsPath } from './appData/appDataPaths'
import { getFFmpegPackage, unpackFFmpegPackage } from './ffmpegPackage'
import type { FFmpegWorkerInput } from './ffmpegWorker'
import createFFmpegWorker from './ffmpegWorker?nodeWorker'

const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000
const UNPACK_TIMEOUT_MS = 5 * 60_000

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
   * 从 npmmirror 下载、校验并安装当前平台的 FFmpeg。
   * @returns 已可执行的 FFmpeg 路径。
   * @throws 用户取消、下载失败或安装验证失败时抛出错误。
   */
  private async downloadAndInstall(): Promise<string> {
    let stagingDir: string | undefined
    let confirmed = false
    try {
      this.showDownloadWindow()
      await this.waitForUserConfirmation()
      confirmed = true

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
      if (confirmed) {
        this.showError(`FFmpeg 集成失败：${error instanceof Error ? error.message : '未知错误'}`)
        // 等待用户看到错误信息（3秒或窗口关闭，取早者）
        await Promise.race([
          new Promise((r) => setTimeout(r, 3000)),
          new Promise<void>((r) => {
            if (!this.downloadWindow || this.downloadWindow.isDestroyed()) return r()
            this.downloadWindow.once('closed', () => r())
          })
        ])
      }
      throw error
    } finally {
      // 中途失败时清理下载文件和未发布的二进制，确保可以重新尝试。
      if (stagingDir) await fs.rm(stagingDir, { recursive: true, force: true }).catch(console.error)
      this.closeDownloadWindow()
      this.downloadingPromise = null
    }
  }

  /**
   * 等待用户在下载窗口中点击确认按钮
   * 因为下载窗口启用了 sandbox + contextIsolation 且没有注入 preload，
   * 无法使用 ipcRenderer 通信，所以用 location.href 触发 will-navigate 事件作为替代。
   */
  private waitForUserConfirmation(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.downloadWindow) {
        return reject(new Error('下载窗口未创建'))
      }

      let confirmed = false

      this.downloadWindow.webContents.on('will-navigate', (event) => {
        event.preventDefault()
        confirmed = true
        resolve()
      })

      this.downloadWindow.once('closed', () => {
        this.downloadWindow = null
        if (!confirmed) reject(new Error('用户取消下载'))
      })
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

  private showDownloadWindow(): void {
    if (this.downloadWindow && !this.downloadWindow.isDestroyed()) {
      return
    }

    this.downloadWindow = new BrowserWindow({
      width: 500,
      height: 300,
      center: true,
      resizable: false,
      frame: false,
      alwaysOnTop: true,
      type: process.platform === 'darwin' ? 'panel' : 'toolbar',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    this.downloadWindow.loadFile(ffmpegDownloadHtml)

    this.downloadWindow.once('ready-to-show', () => {
      this.downloadWindow?.show()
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
