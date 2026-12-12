import { desktopCapturer, ipcMain, screen } from 'electron'
import type { BrowserWindow } from 'electron'
import { platform } from '@electron-toolkit/utils'
import { DEFAULT_WINDOW_BLUR_RADIUS, type WindowBlurPayload } from '@shared/windowBlur'

// 截屏降采样后的最大宽度：模糊后看不出细节差异，同时降低捕获耗时与 IPC 体积。
const MAX_CAPTURE_WIDTH = 512
// 等待渲染层完成图片解码并应用变量的最长时间，避免首帧透明闪烁。
const BLUR_APPLY_TIMEOUT_MS = 180

// 每次下发的自增令牌，用于匹配渲染层的应用确认。
let blurToken = 0

/**
 * 计算模糊图层相对窗口的背景定位（包含出血补偿）。
 * @param bounds 主窗口在屏幕坐标系中的位置与尺寸
 * @param displayBounds 窗口所在显示器在屏幕坐标系中的原点与尺寸
 * @param bleed 模糊出血量
 * @returns 可直接写入 background-position 的偏移
 */
export function computeBlurPosition(
  bounds: { x: number; y: number },
  displayBounds: { x: number; y: number },
  bleed: number
): { positionX: number; positionY: number } {
  return {
    positionX: bleed - (bounds.x - displayBounds.x),
    positionY: bleed - (bounds.y - displayBounds.y)
  }
}

/**
 * 计算截屏缩略图的尺寸与降采样比例。
 * @param displaySize 显示器 DIP 尺寸
 * @param scaleFactor 显示器缩放倍率
 * @param maxWidth 截屏最大宽度
 * @returns 缩略图像素尺寸与降采样比例
 */
export function computeCaptureThumbSize(
  displaySize: { width: number; height: number },
  scaleFactor: number,
  maxWidth: number = MAX_CAPTURE_WIDTH
): { width: number; height: number; downscale: number } {
  const physicalWidth = displaySize.width * (scaleFactor || 1)
  const physicalHeight = displaySize.height * (scaleFactor || 1)
  const downscale = Math.min(1, maxWidth / Math.max(1, physicalWidth))
  return {
    width: Math.max(1, Math.round(physicalWidth * downscale)),
    height: Math.max(1, Math.round(physicalHeight * downscale)),
    downscale
  }
}

/**
 * 判断当前环境是否支持截屏式毛玻璃模糊。
 * @returns Linux 且非 Wayland 会话时为 true
 */
export function isWindowBlurSupported(): boolean {
  if (!platform.isLinux) return false
  // Wayland 会话（含默认回退到 XWayland 的场景）下 X11 截屏拿不到真实桌面内容。
  if (process.env.XDG_SESSION_TYPE === 'wayland') return false
  if (process.env.ZTOOLS_NATIVE_WAYLAND === '1') return false
  return true
}

/**
 * 截取窗口所在显示器的桌面画面，生成模糊图层快照。
 * @param window 主窗口，用于确定所在显示器与偏移
 * @returns 快照数据；截屏失败时返回 null
 */
async function captureWindowBlur(
  window: BrowserWindow,
  boundsOverride?: Electron.Rectangle
): Promise<WindowBlurPayload | null> {
  if (window.isDestroyed()) return null

  // 定时刷新时窗口已被移出屏幕，需用原始位置计算所属显示器与背景定位。
  const bounds = boundsOverride ?? window.getBounds()
  const display = screen.getDisplayMatching(bounds)
  const scale = display.scaleFactor || 1
  // 按比例降采样，模糊后细节不可见，但可显著减少数据量。
  const thumb = computeCaptureThumbSize(display.size, scale)

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: thumb.width, height: thumb.height }
  })
  const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0]
  if (!source || source.thumbnail.isEmpty()) return null

  const jpeg = source.thumbnail.toJPEG(82)
  const radius = DEFAULT_WINDOW_BLUR_RADIUS
  // 出血量需覆盖模糊核半径，避免窗口边缘采样到图层外而透明。
  const bleed = Math.ceil(radius * 2) + 8
  const position = computeBlurPosition(bounds, display.bounds, bleed)

  return {
    image: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
    backgroundWidth: display.size.width,
    backgroundHeight: display.size.height,
    positionX: position.positionX,
    positionY: position.positionY,
    bleed,
    radius
  }
}

/**
 * 将模糊快照（或清除指令）下发给渲染层，并等待其完成图片解码。
 * @param window 目标主窗口
 * @param payload 快照数据；null 表示清除模糊图层
 * @returns 渲染层应用变量或超时后结束的 Promise
 */
function pushWindowBlur(window: BrowserWindow, payload: WindowBlurPayload | null): Promise<void> {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return Promise.resolve()

  const token = ++blurToken
  return new Promise((resolve) => {
    let settled = false
    const settle = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ipcMain.removeListener('window-blur-applied', handler)
      resolve()
    }
    const handler = (_event: Electron.IpcMainEvent, value: number): void => {
      if (value === token) settle()
    }
    const timer = setTimeout(settle, BLUR_APPLY_TIMEOUT_MS)
    ipcMain.on('window-blur-applied', handler)
    window.webContents.send('update-window-blur', payload, token)
  })
}

/**
 * 窗口显示前应用毛玻璃模糊：截屏并下发快照。无论当前背景是否半透明都预先截屏，
 * 这样用户随后在设置里调低不透明度时，模糊层数据已就绪，切换只是着色层 Alpha 变化，
 * 可瞬间生效而无需重新截屏。
 * @param window 即将显示的主窗口
 * @returns 应用完成或超时后结束的 Promise
 */
export async function applyWindowBlurBeforeShow(window: BrowserWindow): Promise<void> {
  if (!isWindowBlurSupported()) {
    await pushWindowBlur(window, null)
    return
  }
  try {
    const payload = await captureWindowBlur(window)
    await pushWindowBlur(window, payload)
  } catch (error) {
    console.warn('[WindowBlur] 截屏式毛玻璃失败，回退为无模糊:', error)
    await pushWindowBlur(window, null)
  }
}

/**
 * 窗口移动时的背景定位跟随由渲染层 rAF 完成，主进程不再下发定位，避免与拖动跟随冲突。
 */
