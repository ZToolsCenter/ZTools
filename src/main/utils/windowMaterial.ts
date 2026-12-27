import {
  BrowserWindow,
  nativeTheme,
  session,
  type BrowserWindowConstructorOptions,
  type WebContents
} from 'electron'
import { WindowManager as NativeWindowManager } from '../core/native/index.js'
import { isWindows11 } from './windowUtils'

type WindowMaterial = 'acrylic' | 'none'

// 独立菜单和子菜单需要接管键盘焦点，宿主和上级菜单的毛玻璃应保持激活。
export const MACOS_HOST_WINDOW_OPTIONS = {
  transparent: true,
  vibrancy: 'fullscreen-ui',
  visualEffectState: 'active'
} as const satisfies BrowserWindowConstructorOptions

const nativeAcrylicWindows = new Map<BrowserWindow, { hwnd: Buffer; dark: boolean }>()
const hostAppearanceWindows = new Set<BrowserWindow>()
let currentHostOpacity: number | undefined

interface HostWindowAppearanceOptions {
  referenceWindow?: BrowserWindow | null
  initialOpacity?: number
  visibleOnAllWorkspaces?: boolean
}

/**
 * 获取可以接收宿主外观消息的顶层窗口页面。
 * @returns 默认会话中仍然存活的窗口 WebContents。
 */
export function getTrustedHostWebContents(): WebContents[] {
  const recipients: WebContents[] = []
  const defaultSession = session.defaultSession
  // 只接收顶层宿主页面，插件视图和独立会话通过各自的通道更新。
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    const contents = window.webContents
    if (!contents.isDestroyed() && contents.session === defaultSession) recipients.push(contents)
  }
  return recipients
}

/**
 * 向默认会话中的存活宿主窗口广播外观变化。
 * @param channel 用于发布变化的 IPC 通道。
 * @param payload 要发送给宿主页面的数据。
 * @returns 无返回值。
 */
export function broadcastToTrustedHostWindows(channel: string, payload: unknown): void {
  for (const contents of getTrustedHostWebContents()) {
    contents.send(channel, payload)
  }
}

/**
 * 在明暗主题变化时刷新仍然存活的原生亚克力窗口。
 * @returns 无返回值。
 */
function refreshNativeAcrylic(): void {
  const dark = nativeTheme.shouldUseDarkColors
  for (const [window, state] of nativeAcrylicWindows) {
    if (dark !== state.dark) syncWindowsHostWindowMaterial(window)
  }
}

/**
 * 重新应用已启用的 Windows 原生亚克力，包括从隐藏状态复用的窗口。
 * @param window 要同步至当前明暗主题的宿主窗口。
 * @returns 无返回值。
 */
export function syncWindowsHostWindowMaterial(window: BrowserWindow): void {
  const state = nativeAcrylicWindows.get(window)
  if (!state || window.isDestroyed()) return

  // 即使记录的明暗状态没有改变，DWM 也可能忽略隐藏期间提交的材质。
  const dark = nativeTheme.shouldUseDarkColors
  window.setBackgroundColor(getBackgroundColor(dark, true))
  if (NativeWindowManager.setNativeWindowAcrylic(state.hwnd, dark)) {
    state.dark = dark
  } else {
    window.setBackgroundColor(getBackgroundColor(state.dark, true))
  }

  // 刷新可见宿主的非客户区，隐藏窗口会在 show 事件中再次同步。
  if (window.isVisible() && !NativeWindowManager.setNativeWindowFrameChanged(state.hwnd)) {
    console.warn('[WindowMaterial] Windows 原生窗口边框刷新失败，保留已启用的亚克力')
  }
}

/**
 * 获取与明暗主题匹配的 Electron 窗口底色。
 * @param dark 是否为暗色主题。
 * @param acrylic 是否需要透明底色以露出系统材质。
 * @returns Electron 接受的十六进制颜色，八位色按 AARRGGBB 排列。
 */
function getBackgroundColor(dark: boolean, acrylic: boolean): string {
  if (acrylic) return dark ? '#00000000' : '#00FFFFFF'
  return dark ? '#303133' : '#f4f4f4'
}

/**
 * 为 Windows 宿主设置底色，不在创建时进入 Chromium 的透明 HWND 路径。
 * @param allowAcrylic 宿主是否允许启用原生亚克力。
 * @returns 可与原生 Accent 配合的窗口构造参数；禁用亚克力时使用实色。
 */
export function getWindowsHostWindowOptions(
  allowAcrylic = true
): Pick<Electron.BrowserWindowConstructorOptions, 'backgroundColor' | 'show'> {
  const acrylic = allowAcrylic && isWindows11()
  const backgroundColor = getBackgroundColor(nativeTheme.shouldUseDarkColors, acrylic)
  // 暂不显示 Win11 宿主，先应用原生材质并等待页面内容就绪。
  return acrylic ? { backgroundColor, show: false } : { backgroundColor }
}

/**
 * 在加载页面前为 Windows 11 宿主启用原生 Accent 和生命周期监听。
 * @param window 使用 getWindowsHostWindowOptions 创建的宿主窗口。
 * @returns 无返回值。
 */
export function initializeWindowsHostWindowMaterial(window: BrowserWindow): void {
  if (!isWindows11() || nativeAcrylicWindows.has(window)) return

  // 在普通 HWND 上设置材质，不触发透明 HWND 的最小尺寸补偿。
  const hwnd = window.getNativeWindowHandle()
  const dark = nativeTheme.shouldUseDarkColors
  if (!NativeWindowManager.setNativeWindowAcrylic(hwnd, dark)) {
    // 首次失败不发布材质状态，渲染层会使用与实色底色匹配的样式。
    console.warn('[WindowMaterial] Windows 原生亚克力初始化失败，使用实色背景')
    window.setBackgroundColor(getBackgroundColor(dark, false))
    return
  }
  // 仅在首个成功窗口启用主题监听，分离窗口共享同一个监听器。
  nativeAcrylicWindows.set(window, { hwnd, dark })
  if (nativeAcrylicWindows.size === 1) nativeTheme.on('updated', refreshNativeAcrylic)

  /**
   * 窗口变为可见时重新提交材质并刷新原生边框。
   * @returns 无返回值。
   */
  const refreshFrameOnShow = (): void => {
    syncWindowsHostWindowMaterial(window)
  }

  /**
   * 窗口关闭时解除显示与主题监听，防止持有已销毁的窗口及句柄。
   * @returns 无返回值。
   */
  const cleanup = (): void => {
    // 不再刷新已关闭窗口；最后一个 Accent 窗口关闭后也释放全局监听。
    window.removeListener('show', refreshFrameOnShow)
    nativeAcrylicWindows.delete(window)
    if (nativeAcrylicWindows.size === 0) nativeTheme.removeListener('updated', refreshNativeAcrylic)
  }
  window.on('show', refreshFrameOnShow)
  window.once('closed', cleanup)
}

/**
 * 查询本窗口是否已启用原生亚克力，不向其它窗口借用状态。
 * @param window 要查询的实际宿主窗口。
 * @returns 窗口使用亚克力则为 acrylic，否则为 none。
 */
export function getHostWindowMaterial(window: BrowserWindow | null): WindowMaterial {
  return window && !window.isDestroyed() && nativeAcrylicWindows.has(window) ? 'acrylic' : 'none'
}

/**
 * 应用整窗不透明度，但不改变亚克力宿主的 Windows 合成样式。
 * @param window 要调整的宿主窗口；宿主不在时不执行操作。
 * @param opacity 保存或传入的不透明度，按支持范围裁剪。
 * @returns 是否向 Electron 应用了不透明度。
 */
export function applyHostWindowOpacity(window: BrowserWindow | null, opacity: number): boolean {
  // Linux 通过透明窗口的背景 alpha 实现半透明，GNOME/Mutter 也不支持整窗 setOpacity，避免叠加两套透明度。
  if (process.platform === 'linux') return false

  // 用户保存的整窗透明度只应用于实色窗口，亚克力的可见状态保持全不透明。
  if (!window || window.isDestroyed() || getHostWindowMaterial(window) === 'acrylic') return false

  window.setOpacity(Math.max(0.3, Math.min(1, opacity)))
  return true
}

/**
 * 获取适用于共享宿主窗口的原生外观构造参数。
 * @param referenceWindow 要匹配材质的参考窗口，省略时使用当前平台的默认材质。
 * @returns 应与弹窗自身配置合并的 Electron 窗口选项。
 */
export function getHostAppearanceWindowOptions(
  referenceWindow?: BrowserWindow | null
): BrowserWindowConstructorOptions {
  // Windows 保留普通 HWND，以便沿用参考窗口的原生合成方式。
  if (process.platform === 'win32') {
    return getWindowsHostWindowOptions(
      !referenceWindow || getHostWindowMaterial(referenceWindow) === 'acrylic'
    )
  }
  if (process.platform === 'darwin') {
    return { ...MACOS_HOST_WINDOW_OPTIONS, type: 'panel' }
  }
  return { transparent: true, backgroundColor: '#00000000' }
}

/**
 * 初始化共享宿主窗口的原生外观，并让窗口在存活期间接收全局不透明度更新。
 * @param window 使用共享宿主外观参数创建的窗口。
 * @param options 参考窗口、初始不透明度和 macOS 工作空间选项。
 * @returns 无返回值。
 */
export function attachHostWindowAppearance(
  window: BrowserWindow,
  options?: HostWindowAppearanceOptions
): void {
  if (window.isDestroyed() || hostAppearanceWindows.has(window)) return

  // 先确定原生材质，后续整窗不透明度设置会避开已启用的亚克力。
  const referenceWindow = options?.referenceWindow
  if (isWindows11()) {
    if (!referenceWindow || getHostWindowMaterial(referenceWindow) === 'acrylic') {
      initializeWindowsHostWindowMaterial(window)
    }
    NativeWindowManager.setNativeWindowRoundedCorners(window.getNativeWindowHandle())
  }
  applyHostWindowOpacity(window, options?.initialOpacity ?? currentHostOpacity ?? 1)

  // macOS 面板可按需显示在全屏应用的工作空间中。
  if (process.platform === 'darwin' && options?.visibleOnAllWorkspaces) {
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
  }

  /**
   * 解除窗口关闭后的全局不透明度同步。
   * @returns 无返回值。
   */
  const unregister = (): void => {
    hostAppearanceWindows.delete(window)
  }

  // 只保留存活的窗口，包括仍可能被复用的隐藏窗口。
  hostAppearanceWindows.add(window)
  window.once('closed', unregister)
}

/**
 * 获取已同步到宿主窗口的运行时不透明度。
 * @returns 首次同步后返回当前值，尚未同步时返回 undefined。
 */
export function getCurrentHostWindowOpacity(): number | undefined {
  return currentHostOpacity
}

/**
 * 更新当前宿主不透明度，并同步已注册的共享宿主窗口。
 * @param opacity 用户选择的整窗不透明度。
 * @returns 无返回值。
 */
export function syncAllHostWindowOpacity(opacity: number): void {
  // 保存全局值，让随后创建的窗口也采用当前不透明度。
  currentHostOpacity = Math.max(0.3, Math.min(1, opacity))
  for (const window of hostAppearanceWindows) {
    applyHostWindowOpacity(window, currentHostOpacity)
  }
}

/**
 * 在显示共享宿主窗口前同步当前原生材质或整窗不透明度。
 * @param window 即将显示的宿主窗口。
 * @param opacity 可选的不透明度，省略时使用当前全局值或默认值 1。
 * @returns 无返回值。
 */
export function syncHostWindowAppearanceBeforeShow(window: BrowserWindow, opacity?: number): void {
  // 隐藏期间 DWM 可能忽略材质更新，复用亚克力窗口时重新提交。
  if (getHostWindowMaterial(window) === 'acrylic') {
    syncWindowsHostWindowMaterial(window)
  } else {
    applyHostWindowOpacity(window, opacity ?? currentHostOpacity ?? 1)
  }
}
