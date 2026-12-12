import { clipboard, BrowserWindow } from 'electron'
import { exec, execSync, ChildProcess } from 'child_process'
import { setTimeout as delay } from 'node:timers/promises'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { ScreenCapture, ScreenCaptureOptions, WindowManager as NativeWindowManager } from './native'
import windowManager from '../managers/windowManager'

// 原生截图（Windows/macOS：覆盖层选区 + 编辑态工具栏/标注/翻译）
export const screenWindow = (
  cb: (image: string, bounds?: { x: number; y: number; width: number; height: number }) => void,
  options?: ScreenCaptureOptions
): void => {
  // 透传 autoConfirm 选项；旧签名仅传 callback 时走默认 true 自动出图
  ScreenCapture.start(options ?? {}, (result) => {
    if (result.success) {
      const image = clipboard.readImage()
      const bounds = {
        x: result.x!,
        y: result.y!,
        width: result.width!,
        height: result.height!
      }
      cb && cb(image.isEmpty() ? '' : image.toDataURL(), bounds)
    } else {
      cb && cb('')
    }
  })
}

// 检测某个命令是否存在
function commandExists(cmd: string): boolean {
  try {
    execSync(`which ${cmd}`, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

// 读取临时文件并返回 base64 图片，读完后删除临时文件
function readTmpImage(tmpPath: string): string {
  try {
    const imageBuffer = fs.readFileSync(tmpPath)
    const base64Image = `data:image/png;base64,${imageBuffer.toString('base64')}`
    fs.unlinkSync(tmpPath)
    return base64Image
  } catch {
    return ''
  }
}

/**
 * Linux 截图：
 * - 自动检测会话类型（X11 / Wayland）
 * - 只调用系统中存在的工具
 * - 带超时兜底（60s），防止工具挂起导致应用"卡死"
 */
export const handleLinuxScreenShot = (cb: (image: string) => void): void => {
  const tmpPath = path.join(os.tmpdir(), `screenshot_${Date.now()}.png`)
  const isWayland = !!process.env.WAYLAND_DISPLAY

  // 按优先级构建候选工具列表
  const candidates: Array<() => ChildProcess | null> = []

  if (isWayland) {
    // Wayland 优先：grim + slurp
    if (commandExists('grim') && commandExists('slurp')) {
      candidates.push(() => exec(`grim -g "$(slurp)" "${tmpPath}"`))
    }
    // Wayland 下的 gnome-screenshot（GNOME 42+）
    if (commandExists('gnome-screenshot')) {
      candidates.push(() => exec(`gnome-screenshot -a -f "${tmpPath}"`))
    }
  } else {
    // X11：scrot 最轻量可靠
    if (commandExists('scrot')) {
      candidates.push(() => exec(`scrot -s "${tmpPath}"`))
    }
    // maim 次选
    if (commandExists('maim')) {
      candidates.push(() => exec(`maim -s "${tmpPath}"`))
    }
    // gnome-screenshot 最后尝试（X11 上偶尔有问题）
    if (commandExists('gnome-screenshot')) {
      candidates.push(() => exec(`gnome-screenshot -a -f "${tmpPath}"`))
    }
    // KDE spectacle
    if (commandExists('spectacle')) {
      candidates.push(() => exec(`spectacle -r -b -o "${tmpPath}"`))
    }
  }

  if (candidates.length === 0) {
    console.warn('[ScreenCapture] Linux 上未找到可用的截图工具（scrot/maim/gnome-screenshot/grim）')
    cb('')
    return
  }

  // 只尝试第一个可用工具（避免多个工具同时等待用户交互造成卡死）
  const TIMEOUT_MS = 60_000 // 最长等待 60 秒
  let done = false
  let childProc: ChildProcess | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const finish = (image: string): void => {
    if (done) return
    done = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    cb(image)
  }

  try {
    childProc = candidates[0]()
    if (!childProc) {
      finish('')
      return
    }

    childProc.on('close', () => {
      if (fs.existsSync(tmpPath)) {
        finish(readTmpImage(tmpPath))
      } else {
        // 工具退出但没有写出文件（用户取消 or 出错）
        finish('')
      }
    })

    childProc.on('error', () => {
      finish('')
    })

    // 超时兜底：60s 后强制结束，防止工具无响应导致卡死
    timer = setTimeout(() => {
      console.warn('[ScreenCapture] 截图工具超时（60s），强制终止')
      if (childProc && !childProc.killed) {
        childProc.kill('SIGTERM')
      }
      // 清理可能残留的临时文件
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
      } catch {
        /* noop */
      }
      finish('')
    }, TIMEOUT_MS)
  } catch {
    finish('')
  }
}

export const primeScreenCaptureFrame = (): boolean => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return false
  }

  try {
    return ScreenCapture.prime()
  } catch (error) {
    console.warn('[ScreenCapture] 预抓取屏幕失败:', error)
    return false
  }
}

// macOS 主窗口隐藏后，等待 WindowServer 完成合成、窗口真正离开屏幕的缓冲时长。
// orderOut 只是把窗口从窗口服务器移除，屏幕像素要等下一次合成才更新；
// 不等待就截屏，选区冻结帧里会残留主窗口（搜索框）画面。
const MAC_WINDOW_DISMISS_SETTLE_MS = 250
const WINDOWS_WINDOW_DISMISS_FALLBACK_MS = 225

/**
 * 隐藏主窗口并完成平台所需的合成同步后启动截图。
 * @param mainWindow 截图期间需要隐藏的主窗口；省略或已隐藏时直接取帧。
 * @param restoreShowWindow 截图结束后是否恢复之前可见的主窗口。
 * @param options 原生截图选项（如 autoConfirm）。
 * @returns 截图完成后的图像与选区，取消时图像为空串。
 * @throws 隐藏窗口或启动原生截图失败时拒绝 Promise。
 */
export async function screenCapture(
  mainWindow?: BrowserWindow,
  restoreShowWindow: boolean = true,
  options?: ScreenCaptureOptions
): Promise<{ image: string; bounds?: { x: number; y: number; width: number; height: number } }> {
  const visibleWindow =
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : undefined
  const isWindows = process.platform === 'win32'

  try {
    // Windows 只为截图触发的这次隐藏关闭过渡，再等待 DWM 提交隐藏后的画面。
    if (visibleWindow) {
      const composed =
        isWindows &&
        NativeWindowManager.hideNativeWindowForScreenshot(
          visibleWindow.getNativeWindowHandle(),
          () => visibleWindow.hide()
        )
      if (!composed && !visibleWindow.isDestroyed() && visibleWindow.isVisible()) {
        visibleWindow.hide()
      }

      // DWM 同步失败时回退到等待动画结束。macOS 沿用原有的合成等待。
      if (isWindows && !composed) await delay(WINDOWS_WINDOW_DISMISS_FALLBACK_MS)
      if (process.platform === 'darwin') await delay(MAC_WINDOW_DISMISS_SETTLE_MS)
    }

    // Windows 主动隐藏窗口后必须重新取帧，避免复用仍含有主窗口的预截图。
    const captureOptions =
      isWindows && visibleWindow ? { ...options, usePrimedFrame: false } : options
    return await new Promise((resolve) => {
      if (isWindows || process.platform === 'darwin') {
        screenWindow((image, bounds) => resolve({ image, bounds }), captureOptions)
      } else {
        handleLinuxScreenShot((image) => resolve({ image, bounds: undefined }))
      }
    })
  } finally {
    // 截图成功、取消或启动失败时，都按调用方要求还原窗口。
    if (restoreShowWindow && visibleWindow && !visibleWindow.isDestroyed()) {
      windowManager.showWindow()
    }
  }
}
