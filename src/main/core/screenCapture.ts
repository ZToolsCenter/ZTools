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

/** 截图入口可额外传入的宿主窗口，用于隐藏超级面板等与主窗口分离的面板。 */
export interface ScreenCaptureHostOptions extends ScreenCaptureOptions {
  /** 截图前需要一并隐藏并参与取帧判断的窗口。 */
  hostWindows?: Array<BrowserWindow | null | undefined>
}

// 宿主刚隐藏的短暂窗口期强制取新帧，避免命中包含旧窗口的预抓帧。
const WINDOW_HIDE_FRESH_FRAME_MS = 250
// 宿主隐藏后需经历的关闭动画与平台合成最短稳定时长。
const HIDDEN_HOST_SETTLE_MS = 250
// 原生预抓帧的 TTL，与原生实现保持一致的 2 秒。
const PRIMED_FRAME_TTL_MS = 2000
const windowHiddenAt = new WeakMap<BrowserWindow, number>()
// 记录隐藏后已完成平台合成同步或已被干净预抓帧覆盖的时刻。
const windowHideSettledAt = new WeakMap<BrowserWindow, number>()
// 记录每次成功预抓帧时明确覆盖的宿主窗口。
const cleanPrimedAt = new WeakMap<BrowserWindow, number>()
// 记录窗口最近一次显示的时刻，用于判断该宿主是否在预抓帧之后显示。
const windowShownAt = new WeakMap<BrowserWindow, number>()
// 最近一次成功预抓帧的时间，供预抓帧之后显示的宿主复用。
let lastCleanPrimedAt: number | null = null

/**
 * 记录宿主窗口隐藏事件，覆盖失焦、插件主动隐藏和截图入口自身的 hide()。
 * @param window 本次隐藏的宿主窗口（主窗口或超级面板）。
 * @returns 无返回值。
 */
export function recordWindowHide(window: BrowserWindow): void {
  windowHiddenAt.set(window, performance.now())
  // 每次新的隐藏都需要重新等待完成合成后才允许抓帧或复用预抓帧。
  windowHideSettledAt.delete(window)
}

/**
 * 记录窗口每次显示的时刻，用于比较最近一次显示与预抓帧的先后顺序。
 * @param window 本次显示的宿主窗口。
 * @returns 无返回值。
 */
export function recordWindowShow(window: BrowserWindow): void {
  // 显示后使用新的时间参与预抓帧判断，清除该宿主的旧覆盖记录。
  windowShownAt.set(window, performance.now())
  cleanPrimedAt.delete(window)
}

/**
 * 判断本次截图是否仍可能命中窗口隐藏前的预抓帧。
 * @param window 尚未销毁的宿主窗口。
 * @returns 窗口刚隐藏时返回 true。
 */
function wasWindowRecentlyHidden(window: BrowserWindow): boolean {
  const hiddenAt = windowHiddenAt.get(window)
  return hiddenAt !== undefined && performance.now() - hiddenAt < WINDOW_HIDE_FRESH_FRAME_MS
}

/**
 * 判断宿主窗口是否在最近一次隐藏后尚未完成平台合成同步。
 * @param window 尚未销毁的宿主窗口。
 * @returns 存在尚未完成隐藏同步的 hide 记录时返回 true。
 */
function wasWindowHiddenUnsettled(window: BrowserWindow): boolean {
  const hiddenAt = windowHiddenAt.get(window)
  if (hiddenAt === undefined) return false
  const settledAt = windowHideSettledAt.get(window)
  return settledAt === undefined || settledAt < hiddenAt
}

/**
 * 判断宿主窗口当前是否已被有效期内的干净预抓帧覆盖。
 * @param window 尚未销毁的宿主窗口。
 * @returns 预抓帧仍可复用且抓取时该窗口尚未显示时返回 true。
 */
function isCoveredByCleanPrimedFrame(window: BrowserWindow): boolean {
  const now = performance.now()
  const primedAt = cleanPrimedAt.get(window)
  if (primedAt !== undefined && now - primedAt < PRIMED_FRAME_TTL_MS) return true
  // 预抓帧之后才显示的窗口（如首次创建的超级面板）同样不会出现在该帧里。
  const shownAt = windowShownAt.get(window)
  return (
    lastCleanPrimedAt !== null &&
    shownAt !== undefined &&
    shownAt > lastCleanPrimedAt &&
    now - lastCleanPrimedAt < PRIMED_FRAME_TTL_MS
  )
}

/**
 * 标记窗口的隐藏已完成平台合成同步或已被干净预抓帧覆盖。
 * @param windows 本次已完成隐藏同步的宿主窗口。
 * @returns 无返回值。
 */
function markWindowsHideSettled(windows: BrowserWindow[]): void {
  const settledAt = performance.now()
  for (const window of windows) {
    windowHideSettledAt.set(window, settledAt)
  }
}

/**
 * 在快捷键或面板触发时缓存桌面，跳过仍可能包含宿主窗口的帧。
 * @param mainWindow 当前主窗口，休眠时可能不存在。
 * @param hostWindows 需要一并参与可见性与隐藏时间判断的额外宿主窗口。
 * @returns 是否成功预抓取。
 */
export const primeScreenCaptureFrame = (
  mainWindow?: BrowserWindow,
  hostWindows?: Array<BrowserWindow | null | undefined>
): boolean => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return false
  }

  const hosts = [mainWindow, ...(hostWindows || [])].filter(
    (window): window is BrowserWindow => !!window && !window.isDestroyed()
  )
  // 任一宿主窗口仍可见或刚隐藏时，预抓帧都可能包含该窗口或被系统延迟合成污染。
  if (hosts.some((window) => window.isVisible() || wasWindowRecentlyHidden(window))) {
    return false
  }

  try {
    const primed = ScreenCapture.prime()
    if (primed) {
      const primedAt = performance.now()
      lastCleanPrimedAt = primedAt
      // 本次预抓发生在各宿主显示之前，随后宿主隐藏不应使该帧被判定为含窗口画面。
      for (const host of hosts) cleanPrimedAt.set(host, primedAt)
    }
    return primed
  } catch (error) {
    console.warn('[ScreenCapture] 预抓取屏幕失败:', error)
    return false
  }
}

const WINDOWS_WINDOW_DISMISS_FALLBACK_MS = 225
const MAX_HIDE_SETTLE_WAITS = 4

/**
 * 计算已隐藏宿主距离最后一次隐藏时刻还差多少毫秒才满隐藏稳定时长。
 * @param windows 已隐藏的宿主窗口。
 * @returns 仍需等待的毫秒数，无窗口或均已满稳定时长时返回 0。
 */
function getRemainingHideSettleMs(windows: BrowserWindow[]): number {
  const now = performance.now()
  let remainingMs = 0
  for (const window of windows) {
    if (window.isDestroyed() || window.isVisible()) continue
    const hiddenAt = windowHiddenAt.get(window)
    // 缺少隐藏记录时保守补满整段稳定时长，已等待更久的宿主不再重复等待。
    const waitMs =
      hiddenAt === undefined ? HIDDEN_HOST_SETTLE_MS : HIDDEN_HOST_SETTLE_MS - (now - hiddenAt)
    if (waitMs > remainingMs) remainingMs = waitMs
  }
  return Math.ceil(remainingMs)
}

/**
 * 等待已隐藏宿主经过关闭动画与平台合成所需的稳定窗口期。
 * @param windows 需要完成隐藏稳定等待的宿主窗口。
 * @returns 所有窗口满足隐藏稳定时长后结束的 Promise。
 * @throws 宿主反复显示和隐藏，超过合成等待次数时拒绝 Promise。
 */
async function waitForHiddenHostsSettle(windows: BrowserWindow[]): Promise<void> {
  // 等待期间宿主可能重新显示后又被隐藏，每轮按最新的隐藏时间计算。
  for (let attempt = 0; attempt < MAX_HIDE_SETTLE_WAITS; attempt++) {
    const remainingMs = getRemainingHideSettleMs(windows)
    if (remainingMs === 0) return
    await delay(remainingMs)
  }
  if (getRemainingHideSettleMs(windows) > 0) {
    throw new Error('截图宿主多次切换可见状态，未能完成隐藏合成同步')
  }
}

/**
 * 在 Windows 上同步隐藏可见宿主，并等待前置隐藏的宿主完成关闭动画与 DWM 合成。
 * @param visibleWindows 进入截图流程时仍可见、需要关闭过渡隐藏的宿主窗口。
 * @param hiddenHostsNeedingSettle 已普通 hide() 但尚未完成隐藏稳定同步的宿主窗口。
 * @returns 所有宿主完成隐藏同步后结束的 Promise。
 * @throws 隐藏窗口操作抛出异常时拒绝 Promise。
 */
async function settleWindowsHostsForCapture(
  visibleWindows: BrowserWindow[],
  hiddenHostsNeedingSettle: BrowserWindow[]
): Promise<void> {
  let allComposed = true
  for (const window of visibleWindows) {
    if (window.isDestroyed()) continue
    // 仍可见窗口在停用过渡期间执行 hide，避免新启动的关闭动画残留屏幕像素。
    const composed = NativeWindowManager.hideNativeWindowForScreenshot(
      window.getNativeWindowHandle(),
      () => {
        if (!window.isDestroyed() && window.isVisible()) window.hide()
      }
    )
    if (!composed) {
      allComposed = false
      if (!window.isDestroyed() && window.isVisible()) window.hide()
    }
  }

  // 普通 hide() 的窗口 IsWindowVisible 会提前变 false，但 DWM 淡出动画仍在播放，单次 DwmFlush 等不到动画结束。
  await waitForHiddenHostsSettle(hiddenHostsNeedingSettle)

  // 动画窗口期结束后再触发 DWM 合成确认；若等待期间窗口被重新唤起则一并隐藏。
  for (const window of hiddenHostsNeedingSettle) {
    if (window.isDestroyed()) continue
    const composed = NativeWindowManager.hideNativeWindowForScreenshot(
      window.getNativeWindowHandle(),
      () => {
        if (!window.isDestroyed() && window.isVisible()) window.hide()
      }
    )
    if (!composed) allComposed = false
  }

  // DWM 同步失败时等待关闭动画，再检查回退期间宿主是否有新的隐藏记录。
  if (!allComposed) {
    await delay(WINDOWS_WINDOW_DISMISS_FALLBACK_MS)
    await waitForHiddenHostsSettle(hiddenHostsNeedingSettle)
  }
  markWindowsHideSettled(hiddenHostsNeedingSettle)
}

/**
 * 隐藏主窗口及额外宿主窗口并完成平台所需的合成同步后启动截图，结束后保持隐藏。
 * @param mainWindow 截图前需要隐藏并参与合成同步的主窗口。
 * @param options 原生截图选项（如 autoConfirm）以及需要一并隐藏的宿主窗口。
 * @returns 截图完成后的图像与选区，取消时图像为空串。
 * @throws 隐藏窗口或启动原生截图失败时拒绝 Promise。
 */
export async function screenCapture(
  mainWindow?: BrowserWindow,
  options?: ScreenCaptureHostOptions
): Promise<{ image: string; bounds?: { x: number; y: number; width: number; height: number } }> {
  const { hostWindows, ...captureOptions } = options ?? {}
  // 主窗口与插件调用方等额外宿主统一参与可见性判断与隐藏。
  const hosts = Array.from(
    new Set(
      [mainWindow, ...(hostWindows || [])].filter(
        (window): window is BrowserWindow => !!window && !window.isDestroyed()
      )
    )
  )
  const visibleWindows = hosts.filter((window) => window.isVisible())
  const isWindows = process.platform === 'win32'
  const isMac = process.platform === 'darwin'
  const unsettledHiddenHosts = hosts.filter(
    (window) => !window.isVisible() && wasWindowHiddenUnsettled(window)
  )
  // 先确定是否取新帧。只有实际复用预抓帧时，干净帧才可以替代合成等待。
  let needsFreshFrame =
    captureOptions.usePrimedFrame === false ||
    visibleWindows.length > 0 ||
    unsettledHiddenHosts.some((window) => !isCoveredByCleanPrimedFrame(window)) ||
    // 主窗口沿用原有规则；额外宿主近期隐藏时，干净预抓帧仍可复用。
    hosts.some(
      (window) =>
        wasWindowRecentlyHidden(window) &&
        (window === mainWindow || !isCoveredByCleanPrimedFrame(window))
    )
  const hiddenHostsNeedingSettle = needsFreshFrame ? unsettledHiddenHosts : []

  // macOS 在隐藏每个宿主前清空内容和阴影，并等待前置隐藏的宿主稳定。
  if (isMac) {
    for (const window of visibleWindows) {
      hideMacPanelImmediately(window)
    }
    await waitForHiddenHostsSettle(hiddenHostsNeedingSettle)
    // 等待期间若宿主被再次唤起，抓帧前重新清除并隐藏。
    for (const window of hosts) {
      if (window.isDestroyed() || !window.isVisible()) continue
      hideMacPanelImmediately(window)
      needsFreshFrame = true
    }
    markWindowsHideSettled(hiddenHostsNeedingSettle)
  } else if (isWindows) {
    // Windows 同步隐藏可见宿主，并等待前置隐藏的宿主完成关闭动画和 DWM 合成。
    if (visibleWindows.length > 0 || hiddenHostsNeedingSettle.length > 0) {
      await settleWindowsHostsForCapture(visibleWindows, hiddenHostsNeedingSettle)
      // 合成等待期间可能有宿主重新显示，包括本来可以跳过合成等待的窗口。
      let reshownHosts = hosts.filter((window) => !window.isDestroyed() && window.isVisible())
      while (reshownHosts.length > 0) {
        await settleWindowsHostsForCapture(reshownHosts, [])
        reshownHosts = hosts.filter((window) => !window.isDestroyed() && window.isVisible())
      }
    }
  } else {
    // Linux 没有原生合成同步，直接隐藏所有可见宿主并等待隐藏稳定后调用系统截图工具。
    const hadVisibleExtraHost = visibleWindows.some((window) => window !== mainWindow)
    for (const window of visibleWindows) {
      if (!window.isDestroyed() && window.isVisible()) window.hide()
    }
    if (hadVisibleExtraHost) await delay(HIDDEN_HOST_SETTLE_MS)
    await waitForHiddenHostsSettle(hiddenHostsNeedingSettle)
    // Linux 也要隐藏等待期间重新显示的宿主，并留出关闭动画的时间。
    let reshownHosts = hosts.filter((window) => !window.isDestroyed() && window.isVisible())
    while (reshownHosts.length > 0) {
      for (const window of reshownHosts) {
        if (!window.isDestroyed() && window.isVisible()) window.hide()
      }
      await delay(HIDDEN_HOST_SETTLE_MS)
      reshownHosts = hosts.filter((window) => !window.isDestroyed() && window.isVisible())
    }
    markWindowsHideSettled(hiddenHostsNeedingSettle)
  }

  const captureOptionsWithFrame = needsFreshFrame
    ? { ...captureOptions, usePrimedFrame: false }
    : captureOptions
  return new Promise((resolve) => {
    if (isWindows || isMac) {
      screenWindow((image, bounds) => resolve({ image, bounds }), captureOptionsWithFrame)
    } else {
      handleLinuxScreenShot((image) => resolve({ image, bounds: undefined }))
    }
  })
}
