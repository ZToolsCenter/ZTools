import { is, platform } from '@electron-toolkit/utils'
import {
  BrowserWindow,
  nativeTheme,
  type Rectangle,
  type View,
  type WebContents,
  WebContentsView
} from 'electron'
import type { FloatingPopoverAlign, FloatingPopoverAnchor } from '@shared/floatingPopover'
import type { WindowBackground } from '@shared/windowBackground'
import databaseAPI from '../api/shared/database'
import { getPreloadPath, getRendererPath } from './appBundlePath'
import { clampBounds } from './displayLayout'
import {
  attachHostWindowAppearance,
  getCurrentHostWindowOpacity,
  getHostAppearanceWindowOptions,
  getHostWindowMaterial,
  syncHostWindowAppearanceBeforeShow
} from './windowMaterial'

type ScreenPoint = Pick<Rectangle, 'x' | 'y'>
type OverlaySize = Pick<Rectangle, 'width' | 'height'>

interface OverlayPlacement {
  align?: FloatingPopoverAlign
  sideOffset: number
  workArea: Rectangle
}

export interface FloatingOverlayColors {
  primaryColor: string
  customColor?: string
}

// 等待系统隐藏动画完成，避免复用窗口在淡出期间绘制空白帧。
export const WINDOW_RESET_DELAY_MS = 260

/**
 * 在宿主视图树中查找调用方，并累计每层视图的偏移。
 * @param parent 当前父视图。
 * @param contentsId 调用方 WebContents ID。
 * @param origin 父视图在屏幕上的原点。
 * @returns 调用方视图的屏幕原点，未找到时为 null。
 */
function findViewScreenOrigin(
  parent: View,
  contentsId: number,
  origin: ScreenPoint
): ScreenPoint | null {
  for (const child of parent.children) {
    const bounds = child.getBounds()
    const childOrigin = { x: origin.x + bounds.x, y: origin.y + bounds.y }
    if (child instanceof WebContentsView && child.webContents?.id === contentsId) {
      return childOrigin
    }
    const nestedOrigin = findViewScreenOrigin(child, contentsId, childOrigin)
    if (nestedOrigin) return nestedOrigin
  }
  return null
}

/**
 * 查找渲染进程所属窗口及其内容区的屏幕原点。
 * @param sender 打开浮层的渲染进程。
 * @returns 宿主窗口及原点，未挂载时为 null。
 */
export function findWebContentsHost(
  sender: WebContents
): { window: BrowserWindow; origin: ScreenPoint } | null {
  // 侧栏和分离窗口的插件通过嵌入视图展示，从宿主内容区开始累计偏移。
  for (const window of BrowserWindow.getAllWindows()) {
    const { x, y } = window.getContentBounds()
    const origin = { x, y }
    if (window.webContents.id === sender.id) return { window, origin }
    const viewOrigin = findViewScreenOrigin(window.contentView, sender.id, origin)
    if (viewOrigin) return { window, origin: viewOrigin }
  }
  return null
}

/**
 * 解析渲染进程视口左上角的屏幕坐标。
 * @param sender 打开浮层的渲染进程。
 * @returns 可用于转换 CSS 像素的屏幕原点，无法定位时为 null。
 */
export function resolveWebContentsScreenOrigin(sender: WebContents): ScreenPoint | null {
  return findWebContentsHost(sender)?.origin ?? null
}

/**
 * 将触发器的视口 CSS 坐标转换为 Electron 的屏幕 DIP 坐标。
 * @param sender 打开浮层的渲染进程。
 * @param anchor 触发器以 CSS 像素表示的边界。
 * @param origin 已查到的宿主内容区原点，可省略。
 * @returns 触发器的屏幕边界，无效或无法定位时为 null。
 */
export function resolveScreenAnchor(
  sender: WebContents | null,
  anchor?: FloatingPopoverAnchor,
  origin?: ScreenPoint
): FloatingPopoverAnchor | null {
  if (!sender || !anchor) return null
  const { left, top, right, bottom } = anchor
  if (![left, top, right, bottom].every(Number.isFinite) || left > right || top > bottom) {
    return null
  }

  // 页面缩放只影响 CSS 坐标，宿主偏移已经使用屏幕单位。
  const screenOrigin = origin ?? resolveWebContentsScreenOrigin(sender)
  if (!screenOrigin) return null
  const zoom = sender.getZoomFactor()
  const bounds = {
    left: screenOrigin.x + left * zoom,
    top: screenOrigin.y + top * zoom,
    right: screenOrigin.x + right * zoom,
    bottom: screenOrigin.y + bottom * zoom
  }
  return Object.values(bounds).every(Number.isFinite) ? bounds : null
}

/**
 * 将调用方请求的浮层宽度从 CSS 像素转换为 DIP。
 * @param width 调用方请求的宽度，未指定时为 undefined。
 * @param zoom 锚点页面的缩放倍率，无页面时为 1。
 * @returns 转换后的有限正宽度，无效或未指定时为 undefined。
 */
export function resolveOverlayWidth(width: number | undefined, zoom: number): number | undefined {
  // 校验 IPC 数值，按与锚点相同的页面缩放换算，并保留小数供浮层测量。
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return undefined
  const dipWidth = width * zoom
  return Number.isFinite(dipWidth) && dipWidth > 0 ? dipWidth : undefined
}

/**
 * 获取用于选择菜单和组件浮层显示器的触发器中心。
 * @param anchor 转换为屏幕 DIP 坐标的触发器边界。
 * @returns 向下取整的中心点，避免贴边时舍入到右侧或下方屏幕。
 */
export function getAnchorCenter(anchor: FloatingPopoverAnchor): ScreenPoint {
  // 分别折半再相加，避免两个有限坐标相加时溢出。
  return {
    x: Math.floor(anchor.left / 2 + anchor.right / 2),
    y: Math.floor(anchor.top / 2 + anchor.bottom / 2)
  }
}

/**
 * 将浮层对齐到触发器，空间不足时向上翻转并贴合工作区。
 * @param placement 工作区与锚点对齐方式。
 * @param anchor 触发器的屏幕边界。
 * @param size 浮层窗口的测量尺寸。
 * @returns 浮层窗口边界。
 */
export function getAnchoredBounds(
  { align, sideOffset, workArea }: OverlayPlacement,
  anchor: FloatingPopoverAnchor,
  { width, height }: OverlaySize
): Rectangle {
  const margin = 6
  const right = workArea.x + workArea.width - margin
  const bottom = workArea.y + workArea.height - margin
  let x = anchor.right - width
  if (align === 'start') x = anchor.left
  if (align === 'center') x = (anchor.left + anchor.right - width) / 2

  // 保持触发器间距，随后约束窗口，确保内容不会超出工作区。
  const below = anchor.bottom + sideOffset
  let y = below + height > bottom ? anchor.top - height - sideOffset : below
  x = Math.max(workArea.x + margin, Math.min(x, right - width))
  y = Math.max(workArea.y + margin, Math.min(y, bottom - height))
  return clampBounds({ x, y, width, height }, workArea)
}

/** 管理彼此独立的失焦保护，重复释放同一个令牌不会影响其他会话。 */
export class FloatingOverlayBlurSuppression {
  private readonly tokens = new Set<symbol>()

  /**
   * 判断当前是否仍有浮层持有保护。
   * @returns 至少有一个有效令牌时返回 true。
   */
  public get active(): boolean {
    return this.tokens.size > 0
  }

  /**
   * 获取一次失焦保护。
   * @returns 可重复调用的释放函数，只释放本次令牌。
   */
  public acquire(): () => void {
    const token = Symbol()
    this.tokens.add(token)

    /**
     * 释放此次保护。
     * @returns 无返回值。
     */
    return (): void => {
      this.tokens.delete(token)
    }
  }
}

/**
 * 创建暂不显示的原生浮层窗口，供渲染层在隐藏状态下测量。
 * @param referenceWindow 提供原生材质的参考窗口。
 * @returns 可加载浮层入口的原生窗口。
 */
export function createFloatingOverlayWindow(referenceWindow: BrowserWindow | null): BrowserWindow {
  // 继承参考窗口材质，保留隐藏状态下的布局与绘制能力。
  const win = new BrowserWindow({
    ...getHostAppearanceWindowOptions(referenceWindow),
    width: 240,
    height: 240,
    show: false,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: true,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })
  // 加载入口前初始化材质并注册实时不透明度同步。
  attachHostWindowAppearance(win, {
    referenceWindow,
    initialOpacity:
      getCurrentHostWindowOpacity() ?? databaseAPI.dbGet('settings-general')?.opacity ?? 1,
    visibleOnAllWorkspaces: true
  })
  return win
}

/**
 * 加载随包发布的浮层入口，并在失败后回收窗口。
 * @param win 等待加载的浮层窗口。
 * @param entry 随包发布的浮层页面文件名。
 * @returns 页面加载完成或失败的 Promise。
 * @throws 页面无法加载时抛出原始错误。
 */
export async function loadFloatingOverlayWindow(
  win: BrowserWindow,
  entry = 'floating-overlay.html'
): Promise<void> {
  try {
    // 开发与随包运行使用同一个浮层入口。
    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    await (is.dev && rendererUrl
      ? win.loadURL(`${rendererUrl}/${entry}`)
      : win.loadFile(getRendererPath(entry)))
  } catch (error) {
    // 页面无法使用时销毁窗口，以便下次请求重新加载。
    if (!win.isDestroyed()) win.destroy()
    throw error
  }
}

/**
 * 读取并同步浮层打开时的原生与渲染外观。
 * @param win 等待显示的浮层窗口。
 * @param getWindowBackground 获取宿主当前背景色的回调，包含正在进行的预览。
 * @param liveColors 尚在运行时预览的主题色，未设置时读已保存配置。
 * @returns 浮层渲染进程所需的当前外观。
 */
export function getFloatingOverlayAppearance(
  win: BrowserWindow,
  getWindowBackground: () => Partial<WindowBackground>,
  liveColors?: FloatingOverlayColors
): {
  isDark: boolean
  primaryColor?: string
  customColor?: string
  material: ReturnType<typeof getHostWindowMaterial>
  windowBackground: Partial<WindowBackground>
} {
  // 先刷新原生材质，再读取实际材质和当前背景预览状态。
  const settings = databaseAPI.dbGet('settings-general')
  const colors = liveColors ?? settings
  syncHostWindowAppearanceBeforeShow(win, getCurrentHostWindowOpacity() ?? settings?.opacity ?? 1)
  return {
    isDark: nativeTheme.shouldUseDarkColors,
    primaryColor: colors?.primaryColor,
    customColor: colors?.customColor,
    material: getHostWindowMaterial(win),
    windowBackground: getWindowBackground()
  }
}

/**
 * 定位浮层，确保其层级可覆盖 Windows 任务栏。
 * @param win 浮层窗口。
 * @param bounds 已按显示器约束的窗口边界。
 * @returns 无返回值。
 */
export function setFloatingOverlayBounds(win: BrowserWindow, bounds: Rectangle): void {
  win.setBounds(bounds)
  win.setAlwaysOnTop(true, platform.isWindows ? 'screen-saver' : 'pop-up-menu')
}

/**
 * 通过 Electron 原生窗口接口隐藏可见的浮层。
 * @param win 要隐藏的浮层窗口。
 * @returns 无返回值。
 * @throws Electron 隐藏窗口时抛出的错误。
 */
export function hideFloatingOverlayWindow(win: BrowserWindow): void {
  // 已销毁或本就隐藏的窗口无需重复隐藏。
  if (win.isDestroyed() || !win.isVisible()) return
  win.hide()
}
