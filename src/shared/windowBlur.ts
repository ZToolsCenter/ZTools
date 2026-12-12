/**
 * Linux 毛玻璃模糊：在透明窗口背后绘制一张「唤出前截取的桌面 + 高斯模糊」图层。
 * 由主进程截屏并下发，渲染层用 CSS filter 模糊展示。
 *
 * 由于 Cinnamon/Mutter、GNOME 等桌面没有窗口级背景模糊接口，跨桌面统一采用
 * 「先截屏、后显示」的方式模拟毛玻璃；Wayland 会话下 X11 截屏无法拿到真实桌面，
 * 暂不启用。
 */

// 默认模糊半径（CSS px），随窗口半透明生效。
export const DEFAULT_WINDOW_BLUR_RADIUS = 24

/**
 * 主进程下发给渲染层的模糊快照。
 */
export interface WindowBlurPayload {
  // 截屏的 data URL（JPEG，已降采样）
  image: string
  // 快照对应显示器的 DIP 尺寸，用作 background-size
  backgroundWidth: number
  backgroundHeight: number
  // 背景定位（含出血补偿），用作 background-position
  positionX: number
  positionY: number
  // 模糊出血量，避免窗口边缘因模糊采样不足而透明
  bleed: number
  // 模糊半径
  radius: number
}
