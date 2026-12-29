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
// 只有主窗口与超级面板的显示流程能建立快照，记录其覆盖范围和已下发的模糊半径。
const captureDisplays = new WeakMap<
  BrowserWindow,
  {
    displayId: string
    displayBounds: Electron.Rectangle
    width: number
    height: number
    radius: number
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
 * 将设置同步到现有快照，缺少快照时留给下次隐藏唤出流程处理。
 * @param window 当前宿主窗口
 * @param settings 读取毛玻璃与叠色配置的函数
 * @returns 无返回值
 */
export function syncWindowBlurSettings(window: BrowserWindow, settings: BlurSettingsReader): void {
  const captured = captureDisplays.get(window)
  if (!captured || window.isDestroyed() || window.webContents.isDestroyed()) return

  // 只比较影响模糊层的有效值，悬浮球位置等通用设置不应触发任何窗口更新。
  const snapshot = settings()
  const { enabled, radius } = normalizeWindowBlurSettings(snapshot?.windowBlur)
  if (!enabled || !hasTranslucentBackground(snapshot) || !isWindowBlurSupported()) {
    void clearWindowBlur(window)
    return
  }
  if (captured.radius === radius) return

  // 图片仍由渲染层持有，调整 CSS 模糊半径无需重截或重复传输桌面图像。
  captured.radius = radius
  window.webContents.send('update-window-blur-radius', radius)
}

/**
 * 在显示前或跨屏移动后截取桌面并下发快照。
 * @param window 需要更新快照的窗口
 * @param settings 读取毛玻璃与叠色配置的函数
 * @param reason 显示前仅允许隐藏窗口截屏，移动时仅允许持有快照的可见窗口更新
 * @returns 刷新完成后结束的 Promise
 */
async function refreshWindowBlur(
  window: BrowserWindow,
  settings: BlurSettingsReader,
  reason: 'show' | 'move'
): Promise<void> {
  if (window.isDestroyed()) return
  if (reason === 'move' && (!captureDisplays.has(window) || window.isMinimized())) return
  // 重新唤出时不能让上次拖动遗留的重截任务覆盖新快照。
  clearTimeout(moveTimers.get(window))
  moveTimers.delete(window)
  const requestVersion = (refreshVersions.get(window) ?? 0) + 1
  refreshVersions.set(window, requestVersion)

  const snapshot = settings()
  const { enabled } = normalizeWindowBlurSettings(snapshot?.windowBlur)
  // 关闭模糊、叠色不透明或环境不支持时清掉背景，窗口只保留半透明叠色。
  if (!enabled || !hasTranslucentBackground(snapshot) || !isWindowBlurSupported()) {
    await clearWindowBlur(window)
    return
  }
  // 页面尚未加载完成时不发送快照，避免误用上次显示时的背景。
  if (window.webContents.isLoading()) {
    if (reason === 'show') void clearWindowBlur(window)
    return
  }

  let captured: { jpeg: Buffer; display: Electron.Display } | null = null
  for (let attempt = 0; !captured && attempt <= CAPTURE_RETRY_LIMIT; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, CAPTURE_RETRY_DELAY_MS))
    }
    // 等待重试时窗口可能已显示或隐藏，原请求不能再继续抓屏。
    if (window.isDestroyed() || refreshVersions.get(window) !== requestVersion) return
    if (window.isVisible() !== (reason === 'move')) return
    captured = await captureDesktop(window)
  }
  // 期间又有新一轮刷新时，丢弃这次结果。
  if (!captured || window.isDestroyed()) return
  if ((refreshVersions.get(window) ?? 0) !== requestVersion) return
  // 截屏期间可能已调节半径或关闭模糊，发布前以最新设置为准。
  const latest = settings()
  const { enabled: stillEnabled, radius } = normalizeWindowBlurSettings(latest?.windowBlur)
  if (!stillEnabled || !hasTranslucentBackground(latest)) {
    await clearWindowBlur(window)
    return
  }
  captureDisplays.set(window, {
    displayId: String(captured.display.id),
    displayBounds: captured.display.bounds,
    width: captured.display.size.width,
    height: captured.display.size.height,
    radius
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
 * @returns 渲染层确认清除或超时后结束的 Promise
 */
export async function clearWindowBlur(window: BrowserWindow): Promise<void> {
  if (window.isDestroyed()) return
  // 同时撤销跨屏重截和渲染层刷新，防止关闭后旧请求又装回背景。
  refreshVersions.set(window, (refreshVersions.get(window) ?? 0) + 1)
  captureDisplays.delete(window)
  clearTimeout(moveTimers.get(window))
  moveTimers.delete(window)
  clearTimeout(refreshTimers.get(window))
  refreshTimers.delete(window)
  await pushWindowBlur(window, null)
}

/**
 * 窗口唤出时应用毛玻璃：截屏必须在窗口不参与合成时完成，否则 X11 截到的是窗口自身
 * 或它留下的残影——这正是「桌面空白时没有毛玻璃、下面有窗口时看起来正常」的根源。
 * @param window 即将显示的窗口
 * @param settings 读取毛玻璃与叠色配置的函数
 * @param options 截屏前可执行位置更新等准备操作，窗口保持隐藏直到截屏完成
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

  await refreshWindowBlur(window, settings, 'show')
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
  // 尚未取得快照或设置已关闭时，移动也不能绕过显示前截屏的约束。
  const captured = captureDisplays.get(window)
  if (!captured) return
  // 拖动中每个 move 都先把真实位置同步给渲染层，让背景贴着窗口走。
  pushWindowBlurPosition(window)
  const bounds = window.getBounds()
  const display = screen.getDisplayMatching(bounds)
  // 快速拖回原显示器时也要取消先前排队的跨屏重截。
  clearTimeout(moveTimers.get(window))
  moveTimers.delete(window)
  if (captured.displayId === String(display.id)) {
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
  moveTimers.set(
    window,
    setTimeout(() => {
      moveTimers.delete(window)
      if (window.isDestroyed() || !window.isVisible() || window.webContents.isLoading()) return
      void refreshWindowBlur(window, settings, 'move')
    }, MOVE_REFRESH_DELAY_MS)
  )
}

/**
 * 仅接受已有快照的宿主页面上报几何与主题变化，不向渲染层开放截屏入口。
 * @param settings 读取毛玻璃与叠色配置的函数
 * @returns 无返回值
 */
export function registerWindowBlurIpc(settings: BlurSettingsReader): void {
  ipcMain.on(
    'window-blur:refresh',
    /**
     * 验证上报来源并合并连续的尺寸和主题更新。
     * @param event 包含发送页面及所属框架的事件
     * @param patch 渲染层上报的内容尺寸和主题
     * @returns 无返回值
     */
    (event, patch: { width: number; height: number; dark: boolean }) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      // 独立浮层未经过显示前截屏流程，嵌入宿主的插件也不能借用宿主身份。
      if (!window || window.isDestroyed() || !captureDisplays.has(window)) return
      if (window.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
        return
      }
      if (!isWindowBlurSupported() || !patch) return
      noteWindowRenderState(event.sender, patch)
      // 隐藏窗口的变化等下次显示时处理。
      if (!window.isVisible() || !isSnapshotOutdated(window)) return
      clearTimeout(refreshTimers.get(window))
      refreshTimers.set(
        window,
        setTimeout(() => {
          refreshTimers.delete(window)
          if (window.isDestroyed() || !window.isVisible() || !captureDisplays.has(window)) return
          // 快照覆盖整块显示器，调整尺寸只需更新位置，切换主题只需检查叠色。
          pushWindowBlurPosition(window)
          syncWindowBlurSettings(window, settings)
        }, WINDOW_BLUR_REFRESH_DELAY_MS)
      )
    }
  )
}
