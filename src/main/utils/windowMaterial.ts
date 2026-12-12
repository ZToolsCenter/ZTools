import { nativeTheme, type BrowserWindow } from 'electron'
import { WindowManager as NativeWindowManager } from '../core/native/index.js'
import { isWindows11 } from './windowUtils'

type WindowMaterial = 'acrylic' | 'none'

const nativeAcrylicWindows = new Map<BrowserWindow, { hwnd: Buffer; dark: boolean }>()

/**
 * 在明暗主题变化时刷新仍然存活的原生亚克力窗口。
 * @returns 无返回值。
 */
function refreshNativeAcrylic(): void {
  const dark = nativeTheme.shouldUseDarkColors
  for (const [window, state] of nativeAcrylicWindows) {
    if (window.isDestroyed() || dark === state.dark) continue

    // 先更新透明底色；如果系统拒绝刷新，保留上次生效的材质和底色。
    window.setBackgroundColor(getBackgroundColor(dark, true))
    if (NativeWindowManager.setNativeWindowAcrylic(state.hwnd, dark)) {
      state.dark = dark
    } else {
      window.setBackgroundColor(getBackgroundColor(state.dark, true))
    }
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
 * @returns 可与原生 Accent 配合的窗口构造参数；旧系统使用实色。
 */
export function getWindowsHostWindowOptions(): Pick<
  Electron.BrowserWindowConstructorOptions,
  'backgroundColor' | 'show'
> {
  const acrylic = isWindows11()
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
   * 在每次显示时请求 Windows 重新计算顶层窗口的非客户区。
   * @returns 无返回值。
   */
  const refreshFrameOnShow = (): void => {
    if (window.isDestroyed()) return

    // 刷新原生宿主 HWND；对插件子视图触发重绘不能替代这一步。
    if (!NativeWindowManager.setNativeWindowFrameChanged(hwnd)) {
      console.warn('[WindowMaterial] Windows 原生窗口边框刷新失败，保留已启用的亚克力')
    }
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
