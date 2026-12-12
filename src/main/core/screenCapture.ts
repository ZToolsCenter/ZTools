import { clipboard, BrowserWindow } from 'electron'
import { exec, execSync, ChildProcess } from 'child_process'
import { setTimeout as delay } from 'node:timers/promises'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { ScreenCapture, ScreenCaptureOptions, WindowManager as NativeWindowManager } from './native'
import { hideMacPanelImmediately } from '../utils/hideMacPanel'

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

// 只据此判断预抓帧是否可用，不延迟截图。
const MAC_SKIP_PRIME_AFTER_HIDE_MS = 250
const macWindowHiddenAt = new WeakMap<BrowserWindow, number>()

/**
 * 记录宿主隐藏事件，覆盖失焦、插件主动隐藏和截图入口自身的 hide()。
 * @param window 本次隐藏的主窗口。
 * @returns 无返回值。
 */
export function recordMacWindowHide(window: BrowserWindow): void {
  macWindowHiddenAt.set(window, performance.now())
}

/**
 * 判断本次截图是否仍可能命中隐藏前的预抓帧。
 * @param window 尚未销毁的主窗口。
 * @returns 主窗口刚隐藏时返回 true。
 */
function wasMacWindowRecentlyHidden(window: BrowserWindow): boolean {
  const hiddenAt = macWindowHiddenAt.get(window)
  return hiddenAt !== undefined && performance.now() - hiddenAt < MAC_SKIP_PRIME_AFTER_HIDE_MS
}

/**
 * 在快捷键触发时缓存桌面，跳过仍可能包含 macOS 主窗口的帧。
 * @param mainWindow 当前主窗口，休眠时可能不存在。
 * @returns 是否成功预抓取。
 */
export const primeScreenCaptureFrame = (mainWindow?: BrowserWindow): boolean => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return false
  }
  if (
    process.platform === 'darwin' &&
    mainWindow &&
    !mainWindow.isDestroyed() &&
    (mainWindow.isVisible() || wasMacWindowRecentlyHidden(mainWindow))
  ) {
    return false
  }

  try {
    return ScreenCapture.prime()
  } catch (error) {
    console.warn('[ScreenCapture] 预抓取屏幕失败:', error)
    return false
  }
}

const WINDOWS_WINDOW_DISMISS_FALLBACK_MS = 225

/**
 * 隐藏主窗口并完成平台所需的合成同步后启动截图，结束后保持主窗口隐藏。
 * @param mainWindow 截图前需要隐藏的主窗口，macOS 刚隐藏时也要重新取帧。
 * @param options 原生截图选项（如 autoConfirm）。
 * @returns 截图完成后的图像与选区，取消时图像为空串。
 * @throws 隐藏窗口或启动原生截图失败时拒绝 Promise。
 */
export async function screenCapture(
  mainWindow?: BrowserWindow,
  options?: ScreenCaptureOptions
): Promise<{ image: string; bounds?: { x: number; y: number; width: number; height: number } }> {
  const host = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
  const visibleWindow = host?.isVisible() ? host : undefined
  const isWindows = process.platform === 'win32'
  const isMac = process.platform === 'darwin'
  const needsFreshFrame = !!visibleWindow || (isMac && !!host && wasMacWindowRecentlyHidden(host))

  // macOS 在隐藏前清空内容和阴影，随后直接抓取桌面。
  if (visibleWindow && isMac) {
    hideMacPanelImmediately(visibleWindow)
  } else if (visibleWindow) {
    // Windows 只为截图触发的这次隐藏关闭过渡，再等待 DWM 提交隐藏后的画面。
    const composed =
      isWindows &&
      NativeWindowManager.hideNativeWindowForScreenshot(visibleWindow.getNativeWindowHandle(), () =>
        visibleWindow.hide()
      )
    if (!composed && !visibleWindow.isDestroyed() && visibleWindow.isVisible()) {
      visibleWindow.hide()
    }

    // DWM 同步失败时回退到等待动画结束。
    if (isWindows && !composed) await delay(WINDOWS_WINDOW_DISMISS_FALLBACK_MS)
  }

  const captureOptions = needsFreshFrame ? { ...options, usePrimedFrame: false } : options
  return new Promise((resolve) => {
    if (isWindows || isMac) {
      screenWindow((image, bounds) => resolve({ image, bounds }), captureOptions)
    } else {
      handleLinuxScreenShot((image) => resolve({ image, bounds: undefined }))
    }
  })
}
