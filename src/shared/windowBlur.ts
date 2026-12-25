/**
 * Linux 毛玻璃模糊：在透明窗口背后绘制一张「显示的瞬间从窗口下方截取的桌面 + 高斯模糊」图层。
 * 由主进程截屏并下发，渲染层用 CSS filter 模糊展示。
 *
 * 由于 Cinnamon/Mutter、GNOME 等桌面没有窗口级背景模糊接口，跨桌面统一采用
 * 「显示瞬间从桌面根窗口截取、窗口自身尚未合成到屏幕」的方式模拟毛玻璃；
 * Wayland 会话下 X11 截屏无法拿到真实桌面，暂不启用。
 */

// 默认模糊半径（CSS px）：在清晰可辨的桌面细节与磨砂质感之间取折中。
export const DEFAULT_WINDOW_BLUR_RADIUS = 18
// 模糊半径可调范围（CSS px），由设置页的外观选项写入。
export const MIN_WINDOW_BLUR_RADIUS = 8
export const MAX_WINDOW_BLUR_RADIUS = 32
// 桌面内容变化的刷新间隔：两次截屏之间至少间隔这么久，避免闪烁被放大。
export const WINDOW_BLUR_REFRESH_INTERVAL_MS = 600
// 渲染层上报的几何变化先合并这么久再截屏，避开展开、收起动画的中间帧。
export const WINDOW_BLUR_REFRESH_DELAY_MS = 150

/**
 * 渲染层上报的窗口状态。
 */
export interface WindowRenderState {
  // 窗口是否可见：隐藏前后的上报用来确定哪些窗口需要有快照
  visible: boolean
  // 内容区尺寸（DIP），尺寸变化会改变背景对齐
  width: number
  height: number
  // 是否处于暗色主题：决定了使用哪一套叠色
  dark: boolean
}

/**
 * 屏幕坐标系下的矩形，用于判断窗口是否仍落在快照覆盖的区域内。
 */
export interface WindowBlurRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * 一张桌面快照覆盖的屏幕区域（已含四周出血量）。
 */
export interface WindowBlurCoverage {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * 判断窗口是否还完整落在快照覆盖的区域内。跨到其它显示器、或拖出截屏范围后，
 * 背景图无法再覆盖窗口，需由主进程重新截屏；期间渲染层应先隐藏旧背景避免错位。
 * @param rect 窗口当前的屏幕矩形
 * @param coverage 快照覆盖的屏幕区域
 * @returns 窗口完整位于覆盖区域内时为 true
 */
export function isWindowInsideBlurCoverage(
  rect: WindowBlurRect,
  coverage: WindowBlurCoverage
): boolean {
  return (
    rect.x >= coverage.left &&
    rect.y >= coverage.top &&
    rect.x + rect.width <= coverage.right &&
    rect.y + rect.height <= coverage.bottom
  )
}

/**
 * 主进程推送的窗口实时屏幕位置。X11 拖拽时渲染层拿到的 `window.screenX` 与合成帧
 * 不同步，直接用它会落后于窗口，因此背景位移一律以主进程给出的位置为准。
 */
export interface WindowBlurPosition {
  // 窗口左上角的屏幕坐标（DIP）
  x: number
  y: number
  // 窗口内容的 CSS 尺寸
  width: number
  height: number
}

/**
 * 主进程下发给渲染层的模糊快照。
 */
export interface WindowBlurPayload {
  // 截屏的 data URL（JPEG，已降采样）
  image: string
  // 快照对应的显示器 DIP 尺寸
  backgroundWidth: number
  backgroundHeight: number
  // 截屏时窗口左上角的屏幕坐标（DIP）：用于判断快照是否仍覆盖窗口
  windowX: number
  windowY: number
  // 快照覆盖区域左上角的屏幕坐标（DIP，已含出血）：渲染层据此把背景贴回屏幕原位
  originX: number
  originY: number
  // 背景向窗口四周扩展的出血量（CSS px），覆盖模糊核采样不到边缘的部分
  bleed: number
  // 模糊半径
  radius: number
}

/**
 * 设置页与主进程约定的 Linux 毛玻璃选项。
 */
export interface WindowBlurSettings {
  enabled: boolean
  radius: number
}

// 未配置时的毛玻璃选项：默认开启，使用默认半径。
export const DEFAULT_WINDOW_BLUR_SETTINGS: Readonly<WindowBlurSettings> = {
  enabled: true,
  radius: DEFAULT_WINDOW_BLUR_RADIUS
}

/**
 * 将任意持久化值规范为有效的毛玻璃选项，缺省项回落到默认值。
 * @param value 数据库中的原始配置
 * @returns 开关与裁剪到可调范围的模糊半径
 */
export function normalizeWindowBlurSettings(value: unknown): WindowBlurSettings {
  const settings = value && typeof value === 'object' ? (value as Partial<WindowBlurSettings>) : {}
  const radius =
    typeof settings.radius === 'number' && Number.isFinite(settings.radius)
      ? Math.round(settings.radius)
      : DEFAULT_WINDOW_BLUR_SETTINGS.radius
  return {
    enabled: settings.enabled !== false,
    radius: Math.min(MAX_WINDOW_BLUR_RADIUS, Math.max(MIN_WINDOW_BLUR_RADIUS, radius))
  }
}

/**
 * 判断渲染层上报的窗口变化是否值得重新截屏：显示状态切换、几何尺寸或主题变化，
 * 而单纯的移动由拖动跟随处理。
 * @param previous 上一次渲染时的窗口状态
 * @param next 当前窗口状态
 * @returns 需要刷新快照时为 true
 */
export function shouldRefreshWindowBlur(
  previous: { visible: boolean; width: number; height: number; dark: boolean },
  next: { visible: boolean; width: number; height: number; dark: boolean }
): boolean {
  return (
    previous.visible !== next.visible ||
    previous.width !== next.width ||
    previous.height !== next.height ||
    previous.dark !== next.dark
  )
}

/**
 * 按最近一次刷新时间判断是否允许再次截屏。
 * @param now 当前时间戳
 * @param lastRefreshAt 最近一次刷新时间戳
 * @param interval 最小刷新间隔
 * @returns 距上次刷新已超过间隔时为 true
 */
export function canRefreshWindowBlur(
  now: number,
  lastRefreshAt: number,
  interval: number = WINDOW_BLUR_REFRESH_INTERVAL_MS
): boolean {
  return now - lastRefreshAt >= interval
}
