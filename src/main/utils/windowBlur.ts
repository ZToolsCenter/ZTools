import { BrowserWindow, desktopCapturer, ipcMain, nativeTheme, screen } from 'electron'
import { platform } from '@electron-toolkit/utils'
import {
  WINDOW_BLUR_REFRESH_DELAY_MS,
  isWindowInsideBlurCoverage,
  normalizeWindowBlurSettings,
  type WindowBlurPayload,
  type WindowBlurPosition,
  type WindowBlurSettings
} from '@shared/windowBlur'
import { isSnapshotOutdated, noteWindowRenderState } from './windowBlurState'

// 截屏尺寸上限：模糊后看不出细节差异，同时降低捕获耗时与 IPC 体积。
const MAX_CAPTURE_EDGE = 1024
// 等待渲染层完成图片解码并应用变量的最长时间，避免首帧透明闪烁。
const BLUR_APPLY_TIMEOUT_MS = 180
// 过渡帧可能返回空画面，稍等后再截一次。
const CAPTURE_RETRY_DELAY_MS = 80
const CAPTURE_RETRY_LIMIT = 2
// 隐藏窗口后等待合成器撤销该窗口的时间，确保截屏时画面里没有它。
const HIDE_SETTLE_MS = 120
// 背景向窗口外扩展的出血量（CSS px）：模糊核会吃掉边缘一圈，用镜像拉伸补齐。
const BLEED = 72
// 跨显示器拖动时合并连续 move 事件后再重截，避免拖动途中反复抓屏。
const MOVE_REFRESH_DELAY_MS = 140

type BlurSettings = { windowBlur?: unknown; macWindowBackground?: unknown }
type BlurSettingsReader = () => BlurSettings | null | undefined

// 每次下发的自增令牌，用于匹配渲染层的应用确认。
let blurToken = 0
// 最近一轮刷新序号：新一轮刷新会让上一轮尚未完成的截屏作废，避免旧画面覆盖新画面。
const refreshVersions = new WeakMap<BrowserWindow, number>()
// 合并同一窗口的连续刷新申请。
const refreshTimers = new WeakMap<BrowserWindow, ReturnType<typeof setTimeout>>()
// 每个窗口当前快照截自哪块显示器、覆盖的屏幕区域与截屏时的窗口位置，
// 用于判断拖动后是否还需要这张快照（跨屏、或无快照时都要重截）。
const captureDisplays = new WeakMap<
  BrowserWindow,
  {
    displayId: string
    displayBounds: Electron.Rectangle
    width: number
    height: number
    windowBounds: Electron.Rectangle
    hasSnapshot: boolean
  }
>()
// 跨屏拖动时的重截合并定时器。
const moveTimers = new WeakMap<BrowserWindow, ReturnType<typeof setTimeout>>()

/**
 * 读取当前生效的毛玻璃选项，设置未写入时使用默认值。
 * @param readSettings 主进程读取通用设置的函数
 * @returns 是否启用模糊与模糊半径
 */
export function readWindowBlurSettings(readSettings: BlurSettingsReader): WindowBlurSettings {
  return normalizeWindowBlurSettings(readSettings()?.windowBlur)
}

/**
 * 判断当前主题的叠色是否仍有透明通道：透明窗口只有在透出桌面时才需要模糊背景。
 * @param settings 通用设置快照
 * @returns 当前主题的明暗叠色带有透明度时为 true
 */
function hasTranslucentBackground(settings: BlurSettings | null | undefined): boolean {
  const background = settings?.macWindowBackground as Record<string, unknown> | undefined
  const value = background?.[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']
  // 未自定义过颜色时沿用 Linux 默认的半透明叠色，仍需要模糊背景。
  if (value === undefined) return true
  // 八位 RGBA 只要 Alpha 不是 ff（完全不透明）就会透出桌面，需要模糊背景。
  return typeof value === 'string' && /^#[0-9a-f]{6}(?!ff)[0-9a-f]{2}$/i.test(value)
}

/**
 * 计算截屏缩略图的尺寸与降采样比例。
 * @param displaySize 显示器 DIP 尺寸
 * @param scaleFactor 显示器缩放倍率
 * @param maxEdge 截屏长边上限
 * @returns 缩略图像素尺寸与降采样比例
 */
export function computeCaptureThumbSize(
  displaySize: { width: number; height: number },
  scaleFactor: number,
  maxEdge: number = MAX_CAPTURE_EDGE
): { width: number; height: number; downscale: number } {
  const physicalWidth = displaySize.width * (scaleFactor || 1)
  const physicalHeight = displaySize.height * (scaleFactor || 1)
  const downscale = Math.min(1, maxEdge / Math.max(1, physicalWidth, physicalHeight))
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
 * 截取窗口所在显示器的桌面画面（物理像素）。
 * @param window 用于确定显示器的窗口
 * @returns 桌面缩略图与显示器信息；截屏失败时为 null
 */
async function captureDesktop(window: BrowserWindow): Promise<{
  jpeg: Buffer
  display: Electron.Display
} | null> {
  if (window.isDestroyed()) return null
  const display = screen.getDisplayMatching(window.getBounds())
  const thumb = computeCaptureThumbSize(display.size, display.scaleFactor)
  const displayId = String(display.id)

  let sources: Electron.DesktopCapturerSource[] = []
  try {
    sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: thumb.width, height: thumb.height }
    })
  } catch (error) {
    console.warn('[WindowBlur] 截取桌面失败:', error)
    return null
  }
  // 个别桌面实现不返回 display_id，此时退回抓到的第一块屏幕。
  const source = sources.find((item) => item.display_id === displayId) ?? sources[0]
  if (!source || source.thumbnail.isEmpty()) return null

  // 缩略图不一定按请求尺寸生成（部分桌面按自身比例返回）。真实宽高比与显示器不一致时，
  // 说明图片被等比缩放并补边：此时按请求比例截取中心有效区域，否则整体会错位。
  const imageSize = source.thumbnail.getSize()
  let image = source.thumbnail
  if (imageSize.height > 0) {
    const requestedAspect = thumb.width / thumb.height
    const actualAspect = imageSize.width / imageSize.height
    if (Math.abs(requestedAspect - actualAspect) > 0.02) {
      const cropHeight =
        actualAspect > requestedAspect
          ? imageSize.height
          : Math.round(imageSize.width / requestedAspect)
      const cropWidth =
        actualAspect > requestedAspect
          ? Math.round(imageSize.height * requestedAspect)
          : imageSize.width
      if (
        cropWidth > 0 &&
        cropHeight > 0 &&
        cropWidth <= imageSize.width &&
        cropHeight <= imageSize.height
      ) {
        const cropped = image.crop({
          x: Math.round((imageSize.width - cropWidth) / 2),
          y: Math.round((imageSize.height - cropHeight) / 2),
          width: cropWidth,
          height: cropHeight
        })
        if (!cropped.isEmpty()) image = cropped
      }
    }
  }

  return { jpeg: image.toJPEG(85), display }
}

/**
 * 将模糊快照（或清除指令）下发给渲染层，并等待其完成图片解码。
 * @param window 目标窗口
 * @param payload 快照数据；null 表示清除模糊图层
 * @returns 渲染层应用变量或超时后结束的 Promise
 */
function pushWindowBlur(window: BrowserWindow, payload: WindowBlurPayload | null): Promise<void> {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return Promise.resolve()

  const token = ++blurToken
  const { promise, resolve } = Promise.withResolvers<void>()
  let settled = false
  // 渲染层确认或超时后释放监听，避免窗口长期占用通道。
  function settle(): void {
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
  return promise
}

/**
 * 按当前桌面重新截屏并下发快照，是各类窗口显示流程共用的刷新入口。
 * @param window 已显示的窗口
 * @param settings 读取毛玻璃与叠色配置的函数
 * @returns 刷新完成后结束的 Promise
 */
export async function refreshWindowBlur(
  window: BrowserWindow,
  settings: BlurSettingsReader
): Promise<void> {
  if (window.isDestroyed()) return
  const requestVersion = (refreshVersions.get(window) ?? 0) + 1
  refreshVersions.set(window, requestVersion)

  const snapshot = settings()
  const { enabled, radius } = normalizeWindowBlurSettings(snapshot?.windowBlur)
  // 关闭模糊、叠色不透明或环境不支持时清掉背景，窗口只保留半透明叠色。
  if (!enabled || !hasTranslucentBackground(snapshot) || !isWindowBlurSupported()) {
    clearWindowBlur(window)
    return
  }
  // 隐藏中、最小化或页面尚未加载完成时不截屏：此时要么不该有背景，要么页面还收不到指令。
  if (!window.isVisible() || window.isMinimized() || window.webContents.isLoading()) return

  let captured: { jpeg: Buffer; display: Electron.Display } | null = null
  for (let attempt = 0; !captured && attempt <= CAPTURE_RETRY_LIMIT; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, CAPTURE_RETRY_DELAY_MS))
    }
    captured = await captureDesktop(window)
  }
  // 期间又有新一轮刷新时，丢弃这次结果。
  if (!captured || window.isDestroyed()) return
  if ((refreshVersions.get(window) ?? 0) !== requestVersion) return
  captureDisplays.set(window, {
    displayId: String(captured.display.id),
    displayBounds: captured.display.bounds,
    width: captured.display.size.width,
    height: captured.display.size.height,
    windowBounds: window.getBounds(),
    hasSnapshot: true
  })

  // 截屏与取窗口位置之间窗口可能刚被移走，用截屏后的位置作为背景对齐基准。
  // getBounds 与渲染层的 window.screenX 同属屏幕坐标系，可直接传给渲染层。
  const bounds = window.getBounds()
  const payload: WindowBlurPayload = {
    image: `data:image/jpeg;base64,${captured.jpeg.toString('base64')}`,
    backgroundWidth: captured.display.size.width,
    backgroundHeight: captured.display.size.height,
    windowX: bounds.x,
    windowY: bounds.y,
    // 快照覆盖「整块显示器 + 四周出血」，该区域左上角即背景图层应摆放的位置基准。
    originX: captured.display.bounds.x - BLEED,
    originY: captured.display.bounds.y - BLEED,
    bleed: BLEED,
    radius
  }
  await pushWindowBlur(window, payload)
}

/**
 * 清除窗口的模糊图层，并作废尚未完成的刷新。
 * @param window 目标窗口
 * @returns 无返回值
 */
export function clearWindowBlur(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  refreshVersions.set(window, (refreshVersions.get(window) ?? 0) + 1)
  clearTimeout(refreshTimers.get(window))
  refreshTimers.delete(window)
  void pushWindowBlur(window, null)
}

/**
 * 窗口唤出时应用毛玻璃：截屏必须在窗口不参与合成时完成，否则 X11 截到的是窗口自身
 * 或它留下的残影——这正是「桌面空白时没有毛玻璃、下面有窗口时看起来正常」的根源。
 * @param window 即将显示的窗口
 * @param settings 读取毛玻璃与叠色配置的函数
 * @param options.beforeShow 截屏前执行的显示动作（如位置更新）；窗口保持隐藏直到截屏完成
 * @returns 截屏与快照下发完成后结束的 Promise
 */
export async function applyWindowBlurOnShow(
  window: BrowserWindow,
  settings: BlurSettingsReader,
  options: { beforeShow?: () => void } = {}
): Promise<void> {
  if (window.isDestroyed()) return
  options.beforeShow?.()
  if (window.isDestroyed()) return
  // 截屏期间窗口必须完全隐藏：刚隐藏的窗口仍在合成队列里，要等这一帧提交后才不会入镜。
  if (window.isVisible()) {
    window.hide()
    await new Promise((resolve) => setTimeout(resolve, HIDE_SETTLE_MS))
  }

  const snapshot = settings()
  const { enabled } = normalizeWindowBlurSettings(snapshot?.windowBlur)
  if (!enabled || !hasTranslucentBackground(snapshot) || !isWindowBlurSupported()) {
    await pushWindowBlur(window, null)
    return
  }
  // 页面尚未加载完成的窗口还不能接收快照，截屏送到也无处渲染。
  if (window.webContents.isLoading()) {
    void pushWindowBlur(window, null)
    return
  }

  let captured: { jpeg: Buffer; display: Electron.Display } | null = null
  for (let attempt = 0; !captured && attempt <= CAPTURE_RETRY_LIMIT; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, CAPTURE_RETRY_DELAY_MS))
    }
    captured = await captureDesktop(window)
  }
  if (!captured || window.isDestroyed()) return
  captureDisplays.set(window, {
    displayId: String(captured.display.id),
    displayBounds: captured.display.bounds,
    width: captured.display.size.width,
    height: captured.display.size.height,
    windowBounds: window.getBounds(),
    hasSnapshot: true
  })

  const bounds = window.getBounds()
  await pushWindowBlur(window, {
    image: `data:image/jpeg;base64,${captured.jpeg.toString('base64')}`,
    backgroundWidth: captured.display.size.width,
    backgroundHeight: captured.display.size.height,
    windowX: bounds.x,
    windowY: bounds.y,
    // 快照覆盖「整块显示器 + 四周出血」，该区域左上角即背景图层应摆放的位置基准。
    originX: captured.display.bounds.x - BLEED,
    originY: captured.display.bounds.y - BLEED,
    bleed: BLEED,
    radius: normalizeWindowBlurSettings(snapshot?.windowBlur).radius
  })
}

/**
 * 把窗口的实时位置推给渲染层，供背景逐帧跟随。
 * @param window 被移动的窗口
 * @returns 无返回值
 */
function pushWindowBlurPosition(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  const bounds = window.getBounds()
  const size = window.getContentSize()
  const position: WindowBlurPosition = {
    x: bounds.x,
    y: bounds.y,
    width: size[0],
    height: size[1]
  }
  window.webContents.send('update-window-blur-position', position)
}

/**
 * 窗口在屏幕上移动后调用：只要跨到另一块显示器，旧快照就不再覆盖窗口，需要重新截屏。
 * 同一块显示器内的移动由渲染层平移背景处理，不触发截屏。
 * @param window 被移动的窗口
 * @param settings 读取毛玻璃与叠色配置的函数
 * @returns 无返回值
 */
export function handleWindowMoved(window: BrowserWindow, settings: BlurSettingsReader): void {
  if (!platform.isLinux || !isWindowBlurSupported() || window.isDestroyed()) return
  if (!window.isVisible()) return
  // 拖动中每个 move 都先把真实位置同步给渲染层，让背景贴着窗口走。
  pushWindowBlurPosition(window)
  const bounds = window.getBounds()
  const display = screen.getDisplayMatching(bounds)
  const captured = captureDisplays.get(window)
  // 有快照、且仍在同一块显示器内、窗口没有移出快照覆盖区域时，平移背景即可。
  if (captured?.hasSnapshot && captured.displayId === String(display.id)) {
    const inside = isWindowInsideBlurCoverage(
      { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      {
        // 快照覆盖「显示器 + 四周出血」，与渲染层使用的是同一块区域。
        left: captured.displayBounds.x - BLEED,
        top: captured.displayBounds.y - BLEED,
        right: captured.displayBounds.x + captured.width + BLEED,
        bottom: captured.displayBounds.y + captured.height + BLEED
      }
    )
    if (inside) return
  }
  clearTimeout(moveTimers.get(window))
  moveTimers.set(
    window,
    setTimeout(() => {
      moveTimers.delete(window)
      if (window.isDestroyed() || !window.isVisible() || window.webContents.isLoading()) return
      void refreshWindowBlur(window, settings)
    }, MOVE_REFRESH_DELAY_MS)
  )
}

/**
 * 注册渲染层状态上报：窗口尺寸或主题变化、以及显示/隐藏状态由渲染层同步给主进程。
 * @param settings 读取毛玻璃与叠色配置的函数
 * @returns 无返回值
 */
export function registerWindowBlurIpc(settings: BlurSettingsReader): void {
  // 渲染层上报内容尺寸与主题：尺寸变化后背景需要重新铺放，主题变化后叠色与亮度都要重算。
  ipcMain.on(
    'window-blur:refresh',
    (event, patch: { width: number; height: number; dark: boolean }) => {
      noteWindowRenderState(event.sender, patch)
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window || !isWindowBlurSupported()) return
      // 隐藏窗口的变化等下次显示时处理；尺寸不变则无需截屏。
      if (!window.isVisible() || !isSnapshotOutdated(window)) return
      clearTimeout(refreshTimers.get(window))
      refreshTimers.set(
        window,
        setTimeout(() => {
          refreshTimers.delete(window)
          void refreshWindowBlur(window, settings)
        }, WINDOW_BLUR_REFRESH_DELAY_MS)
      )
    }
  )
}
