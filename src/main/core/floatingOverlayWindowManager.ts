import { platform } from '@electron-toolkit/utils'
import {
  BrowserWindow,
  ipcMain,
  screen,
  systemPreferences,
  WebContentsView,
  type Event,
  type InputEvent,
  type Rectangle,
  type View,
  type WebContents
} from 'electron'
import type {
  FloatingPopoverAlign,
  FloatingPopoverAnchor,
  FloatingPopoverCallerEvent,
  FloatingPopoverClose,
  FloatingPopoverCloseReason,
  FloatingPopoverOpenRequest,
  FloatingPopoverPayload,
  FloatingPopoverPrimitiveValue,
  FloatingPopoverReady,
  FloatingPopoverSelectOption,
  FloatingPopoverUpdate,
  FloatingPopoverWindowOpen,
  FloatingPopoverWindowSync
} from '@shared/floatingPopover'
import type {
  ContextMenuClose,
  ContextMenuCloseSubmenus,
  ContextMenuOpen,
  ContextMenuOpenSubmenu,
  ContextMenuPositioned,
  ContextMenuReady,
  ContextMenuRequest,
  ContextMenuSelect,
  ContextMenuSubmenuState,
  GlassContextMenuAnchor,
  GlassContextMenuItem,
  GlassContextMenuShowOptions,
  MenuBounds,
  ScreenPoint
} from '@shared/contextMenu'
import type { WindowBackground } from '@shared/windowBackground'
import { clampBounds, watchDisplayLayout } from '../utils/displayLayout'
import {
  createFloatingOverlayWindow,
  findWebContentsHost,
  getAnchorCenter,
  getAnchoredBounds,
  getFloatingOverlayAppearance,
  hideFloatingOverlayWindow,
  loadFloatingOverlayWindow,
  resolveOverlayWidth,
  resolveScreenAnchor,
  setFloatingOverlayBounds,
  WINDOW_RESET_DELAY_MS,
  type FloatingOverlayColors
} from '../utils/floatingOverlay'
import { getHostWindowMaterial, syncWindowsHostWindowMaterial } from '../utils/windowMaterial'
import { isWindows11 } from '../utils/windowUtils'
import globalInputManager from './globalInputManager.js'

const OVERLAY_INPUT_CONSUMER = 'floating-overlay'

// 仅监听新的滚轮或手势滚动起点，避免前一次平滑滚动余波的合成 gestureScrollUpdate 误关刚打开的浮层。
const SCROLL_INPUT_EVENTS = new Set<InputEvent['type']>([
  'mouseWheel',
  'gestureScrollBegin',
  'touchScrollStarted'
])

interface PendingMenu {
  id: number
  callerRequestId?: number
  sender: WebContents | null
  anchorContents: WebContents | null
  host: BrowserWindow | null
  materialReferenceWindow: BrowserWindow | null
  cursor: ScreenPoint
  anchor: GlassContextMenuAnchor | null
  align?: GlassContextMenuShowOptions['align']
  sideOffset: number
  minWidth?: number
  maxWidth?: number
  role: NonNullable<GlassContextMenuShowOptions['role']>
  workArea: MenuBounds
  resolve: (id: string | null) => void
  onCallerDestroyed: () => void
  onHostHidden: () => void
  onHostMoved: () => void
  onHostBlurBeforeReady: () => void
  disposeCallerWatch: () => void
  disposeHostInteractionWatch?: () => void
  disposeOutsideClickWatch?: () => void
  hostWasFocused: boolean
  releaseBlurProtection?: () => void
  levels: PendingLevel[]
}

interface PendingLevel extends ContextMenuRequest {
  parent?: Pick<ContextMenuOpenSubmenu, 'parentIndex' | 'parentRowRect'>
  focusFirst: boolean
  positioned: boolean
  readyTimer?: ReturnType<typeof setTimeout>
  closeTimer?: ReturnType<typeof setTimeout>
}

interface PopoverSession {
  callerId: string
  windowId: string
  caller: WebContents
  anchorContents: WebContents
  host: BrowserWindow
  /** 保存调用方原始载荷，每次发送到浮层窗口时再换算宽度。 */
  payload: FloatingPopoverPayload
  anchorZoom: number
  anchor: FloatingPopoverAnchor
  viewportAnchor: FloatingPopoverAnchor
  align?: FloatingPopoverAlign
  sideOffset: number
  workArea: Rectangle
  positioned: boolean
  readyTimer?: ReturnType<typeof setTimeout>
  releaseBlurProtection?: () => void
  onHostHidden: () => void
  onHostClosed: () => void
  onHostMoved: () => void
  onHostBlurBeforeReady: () => void
  disposeCallerWatch: () => void
  disposeHostInteractionWatch?: () => void
  disposeOutsideClickWatch?: () => void
  hostWasFocused: boolean
}

/**
 * 校验多选选项或选中值可使用的原始值。
 * @param value 通过 IPC 收到的值。
 * @returns 值是字符串或数字时返回 true。
 */
function isPopoverPrimitive(value: unknown): value is FloatingPopoverPrimitiveValue {
  return typeof value === 'string' || typeof value === 'number'
}

/**
 * 校验多选值的所有数组项。
 * @param values 通过 IPC 收到的候选选中值。
 * @returns 候选值是字符串或数字的数组时返回 true。
 */
function isPopoverSelection(values: unknown): values is FloatingPopoverPrimitiveValue[] {
  // 展开空槽后再校验，避免稀疏数组跳过对应项。
  return Array.isArray(values) && Array.from(values).every(isPopoverPrimitive)
}

/**
 * 校验可选的面板尺寸限制。
 * @param value 通过 IPC 收到的候选尺寸。
 * @returns 值未传入或为有限正数时返回 true。
 */
function isOptionalPopoverSize(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value > 0)
}

/**
 * 为浮层窗口准备载荷，将多选菜单宽度换算为 DIP。
 * @param payload 已通过校验的调用方载荷，尺寸仍使用调用方的单位。
 * @param anchorContents 提供锚点页面缩放倍率的 WebContents。
 * @returns 可发送给浮层窗口的载荷。
 */
function getPopoverWindowPayload(
  payload: FloatingPopoverPayload,
  anchorContents: WebContents
): FloatingPopoverPayload {
  if (payload.kind !== 'multi-select') return payload

  // 保留会话中的原始宽度，宿主反复移动时仍以调用方 CSS 像素为基准。
  const zoom = anchorContents.isDestroyed() ? 1 : anchorContents.getZoomFactor()
  return {
    ...payload,
    minWidth: resolveOverlayWidth(payload.minWidth, zoom),
    maxWidth: resolveOverlayWidth(payload.maxWidth, zoom)
  }
}

/**
 * 校验浮层载荷，并只提取白名单组件需要的参数。
 * @param payload 通过 IPC 收到的载荷。
 * @returns 可转发到浮层页面的载荷，无效时返回 null。
 */
function parsePayload(payload?: FloatingPopoverPayload): FloatingPopoverPayload | null {
  // 只将支持的交互面板及其数据传到共享浮层页面。
  if (payload?.kind === 'multi-select') {
    const { kind, values, options, emptyText, mono, minWidth, maxWidth, maxHeight } = payload
    if (
      !isPopoverSelection(values) ||
      !Array.isArray(options) ||
      (emptyText !== undefined && typeof emptyText !== 'string') ||
      (mono !== undefined && typeof mono !== 'boolean') ||
      ![minWidth, maxWidth, maxHeight].every(isOptionalPopoverSize)
    ) {
      return null
    }

    // 逐项校验并提取面板需要的选项字段。
    const parsedOptions: FloatingPopoverSelectOption[] = []
    for (const option of options) {
      if (
        !option ||
        typeof option.label !== 'string' ||
        !isPopoverPrimitive(option.value) ||
        (option.description !== undefined && typeof option.description !== 'string') ||
        (option.disabled !== undefined && typeof option.disabled !== 'boolean')
      ) {
        return null
      }
      const { label, value, description, disabled } = option
      parsedOptions.push({ label, value, description, disabled })
    }
    return {
      kind,
      values: [...values],
      options: parsedOptions,
      emptyText,
      mono,
      minWidth,
      maxWidth,
      maxHeight
    }
  }

  if (payload?.kind === 'color-picker') {
    const { kind, value, presets, title } = payload
    if (
      typeof value !== 'string' ||
      (presets !== undefined &&
        (!Array.isArray(presets) ||
          !Array.from(presets).every((color) => typeof color === 'string'))) ||
      (title !== undefined && typeof title !== 'string')
    ) {
      return null
    }
    return { kind, value, presets, title }
  }

  if (
    !payload ||
    (payload.kind !== 'time-picker' && payload.kind !== 'date-time-picker') ||
    typeof payload.value !== 'string' ||
    typeof payload.clearable !== 'boolean' ||
    typeof payload.locale !== 'string'
  ) {
    return null
  }
  const { kind, value, clearable, locale } = payload
  return { kind, value, clearable, locale }
}

interface FloatingOverlayHost {
  mainWindow: {
    getMainWindow(): BrowserWindow | null
    acquireBlurHideSuppression(): () => void
    recheckBlurHideAfterFloatingOverlay(): void
  }
  superPanel: {
    recheckBlurHideAfterFloatingOverlay(): void
  }
  getWindowBackground(): Partial<WindowBackground>
}

class FloatingOverlayWindowManager {
  private host!: FloatingOverlayHost
  private windows: BrowserWindow[] = []
  private loaded: Promise<void>[] = []
  private warmupTimer?: ReturnType<typeof setTimeout>
  private resetTimers: Array<ReturnType<typeof setTimeout> | undefined> = []
  private pending: PendingMenu | null = null
  private session: PopoverSession | null = null
  private nextWindowSessionId = 0
  private renderedSessionId?: string
  private requestId = 0
  private levelId = 0
  private blurTimer: ReturnType<typeof setTimeout> | null = null
  private blurRelease: { timer: ReturnType<typeof setTimeout>; release: () => void } | null = null
  private primaryColor?: FloatingOverlayColors

  /**
   * 绑定主窗口、超级面板和背景预览的宿主接口。
   * @param host 随窗口重建仍可读取当前状态的宿主接口。
   * @returns 无返回值。
   */
  public setHost(host: FloatingOverlayHost): void {
    this.host = host
  }

  /**
   * 注册菜单和组件浮层通信，忽略其他窗口及旧会话的消息。
   * @returns 无返回值。
   */
  public constructor() {
    // 每条消息都校验发送窗口、请求和层级，复用窗口时忽略旧消息。
    ipcMain.on('context-menu:ready', (event, data: ContextMenuReady) => {
      const pending = this.pending
      const level = this.getLevel(event.sender, data)
      if (pending && level && !level.positioned) this.positionMenu(pending, level, data)
    })
    ipcMain.on('context-menu:open-submenu', (event, data: ContextMenuOpenSubmenu) => {
      if (!data || !Number.isInteger(data.depth) || data.depth < 1) return
      const pending = this.pending
      const parent = this.getLevel(event.sender, { ...data, depth: data.depth - 1 })
      const row = data.parentRowRect
      if (
        !pending ||
        !parent?.positioned ||
        !Number.isInteger(data.parentIndex) ||
        data.parentIndex < 0 ||
        !row ||
        ![row.top, row.bottom, row.height].every(Number.isFinite) ||
        row.bottom <= row.top ||
        row.height <= 0 ||
        !Array.isArray(data.items) ||
        !data.items.length
      )
        return

      // 再次进入同一条目时保留已有窗口，键盘进入可升级正在加载的请求。
      clearTimeout(parent.closeTimer)
      const child = pending.levels[data.depth]
      if (child?.parent?.parentIndex === data.parentIndex) {
        if (data.focusFirst === true) {
          child.focusFirst = true
          if (child.positioned) this.showPositionedWindow(child)
        }
        return
      }
      this.hideSubmenus(pending, parent.depth)
      void this.openLevel(pending, data.depth, data.items, data)
    })
    ipcMain.on('context-menu:close-submenus', (event, data: ContextMenuCloseSubmenus) => {
      const pending = this.pending
      const level = this.getLevel(event.sender, data)
      if (!pending || !level?.positioned || !pending.levels[level.depth + 1]) return

      // 留出穿过窗间间距的时间，进入子菜单时会取消收起操作。
      clearTimeout(level.closeTimer)
      if (data.grace === true) {
        level.closeTimer = setTimeout(() => this.hideSubmenus(pending, level.depth), 140)
      } else {
        this.hideSubmenus(pending, level.depth)
      }
    })
    ipcMain.on('context-menu:submenu-enter', (event, data: ContextMenuRequest) => {
      const pending = this.pending
      const level = this.getLevel(event.sender, data)
      if (!pending || !level?.positioned) return

      // 保留指针进入的子树，并在菜单栈仍持有焦点时同步键盘导航所在层。
      for (const ancestor of pending.levels.slice(0, level.depth)) {
        clearTimeout(ancestor.closeTimer)
      }
      if (this.hasMenuFocus(pending)) this.windows[level.depth].focus()
    })
    ipcMain.on('context-menu:select', (event, data: ContextMenuSelect) => {
      if (!this.getLevel(event.sender, data)?.positioned) return
      if (typeof data.id === 'string' && data.id) this.finishMenu(data.id, true)
    })
    ipcMain.on('context-menu:close', (event, data: ContextMenuClose) => {
      const pending = this.pending
      const level = this.getLevel(event.sender, data)
      if (!pending || !level) return
      if (level.depth === 0 || data.all === true) {
        this.finishMenu(null, data.refocusCaller === true)
      } else {
        if (data.refocusCaller === true) this.windows[level.depth - 1].focus()
        this.hideSubmenus(pending, level.depth - 1)
      }
    })

    // 组件浮层只接受当前根窗口和活动会话的消息。
    ipcMain.on('floating-popover:ready', (event, data?: FloatingPopoverReady) => {
      const session = this.getWindowSession(event.sender, data?.sessionId)
      if (session && data) this.positionPopover(session, data)
    })
    ipcMain.on('floating-popover:update', (event, data?: FloatingPopoverUpdate) => {
      const session = this.getWindowSession(event.sender, data?.sessionId)
      if (!session?.positioned || !data) return

      // 按会话类型校验并保存最新值，再通知调用方。
      const { value } = data
      if (session.payload.kind === 'multi-select') {
        if (!isPopoverSelection(value)) return
        session.payload = { ...session.payload, values: [...value] }
      } else {
        if (typeof value !== 'string') return
        session.payload = { ...session.payload, value }
      }
      this.sendCallerEvent(session, { type: 'update', sessionId: session.callerId, value })
    })
    ipcMain.on('floating-popover:window-close', (event, data?: FloatingPopoverClose) => {
      const session = this.getWindowSession(event.sender, data?.sessionId)
      if (
        session &&
        (data?.reason === 'confirm' || data?.reason === 'escape' || data?.reason === 'blur')
      ) {
        this.finishPopover(data.reason)
      }
    })
  }

  /**
   * 验证消息来自当前请求中对应层级的窗口。
   * @param sender 发送消息的渲染进程。
   * @param data 请求及层级标识。
   * @returns 正在处理的菜单层级，来源过期或不匹配时为 undefined。
   */
  private getLevel(sender: WebContents, data?: ContextMenuRequest): PendingLevel | undefined {
    const pending = this.pending
    if (
      !pending ||
      !data ||
      data.requestId !== pending.id ||
      !Number.isInteger(data.depth) ||
      data.depth < 0
    )
      return
    const level = pending.levels[data.depth]
    const window = this.windows[data.depth]
    if (!level || level.levelId !== data.levelId || !window || window.isDestroyed()) return
    return window.webContents === sender ? level : undefined
  }

  /**
   * 检查系统焦点是否仍属于当前菜单栈。
   * @param pending 当前菜单请求。
   * @returns 任一已显示的菜单窗口持有焦点时为 true。
   */
  private hasMenuFocus(pending: PendingMenu): boolean {
    const focused = BrowserWindow.getFocusedWindow()
    return pending.levels.some((level) => level.positioned && this.windows[level.depth] === focused)
  }

  /**
   * 检查当前是否有浮层正在加载、测量或交互。
   * @returns 存在活动的菜单或组件浮层时为 true。
   */
  public isOpen(): boolean {
    return this.pending !== null || this.session !== null
  }

  /**
   * 判断指定宿主的浮层是否已定位并接管焦点。
   * @param host 正在处理失焦的宿主窗口。
   * @returns 仅该宿主已显示的菜单或组件浮层可阻止失焦隐藏。
   */
  public isSuppressingBlurForHost(host: BrowserWindow | null): boolean {
    // 托盘菜单没有宿主，测量中的浮层也尚未取得失焦保护。
    return (
      host !== null &&
      ((this.pending?.host === host && this.pending.levels[0]?.positioned === true) ||
        (this.session?.host === host && this.session.positioned))
    )
  }

  /**
   * 结束旧会话，准备复用根窗口。
   * @returns 无返回值。
   */
  private beginOverlay(): void {
    // 通过原生隐藏结束旧会话，再将根窗口交给新请求。
    this.finishMenu(null, false)
    this.finishPopover('replaced')

    // 回收旧会话的焦点保护，等待新页面测量时由宿主处理正常失焦。
    this.clearBlurRelease()
    this.clearWindowReset(0)
  }

  /**
   * 缓存当前主题色，供后续打开的浮层使用。
   * @param data 主窗口收到的主题色名称和自定义色值。
   * @returns 无返回值。
   */
  public setLivePrimaryColor(data: FloatingOverlayColors): void {
    // 保留实时选择，供尚未加载完成的浮层使用。
    this.primaryColor = { ...data }
  }

  /**
   * 读取浮层或独立窗口当前使用的宿主材质和主题快照。
   * @param win 需要同步外观的原生窗口。
   * @returns 包含实时背景和主题色的窗口外观。
   */
  public getWindowAppearance(win: BrowserWindow): ReturnType<typeof getFloatingOverlayAppearance> {
    return getFloatingOverlayAppearance(win, this.host.getWindowBackground, this.primaryColor)
  }

  /**
   * 监听显示器布局、调用方导航、宿主与调用方滚动，以及菜单测量期间的后续按下。
   * @param caller 调用方 WebContents，托盘菜单为 null。
   * @param host 宿主窗口，托盘菜单为 null。
   * @param onInvalidate 锚点失效时调用的关闭回调。
   * @returns 可重复调用的监听清理函数。
   */
  private watchCallerInputAndNavigation(
    caller: WebContents | null,
    host: BrowserWindow | null,
    onInvalidate: () => void
  ): () => void {
    // 调用方可能就是宿主页面；浮层自己的滚动用于浏览菜单内容。
    const targets = new Set<WebContents>()
    for (const contents of [caller, host?.webContents]) {
      if (contents && !this.windows.some((win) => win.webContents === contents)) {
        targets.add(contents)
      }
    }
    const navigationTarget = caller && targets.has(caller) ? caller : null

    /**
     * 响应锚点滚动和菜单显示前到达的新点击。
     * @param _event Electron 输入事件对象。
     * @param inputEvent 原生输入的类型及数据。
     * @returns 无返回值。
     */
    const handleInputEvent = (_event: Event, inputEvent: InputEvent): void => {
      // 定位后由宿主交互监听接管，避免焦点交接期间的原生事件误关菜单。
      const measuringMenu = this.pending && !this.pending.levels[0]?.positioned
      if (
        SCROLL_INPUT_EVENTS.has(inputEvent.type) ||
        (measuringMenu && inputEvent.type === 'mouseDown')
      ) {
        onInvalidate()
      }
    }

    // 托盘菜单没有宿主，仍需在测量或显示期间响应工作区失效。
    const stopWatchingLayout = watchDisplayLayout(onInvalidate)
    // 导航只跟踪创建浮层的页面，以免无关页面更新触发关闭。
    for (const contents of targets) contents.on('input-event', handleInputEvent)
    navigationTarget?.once('did-start-navigation', onInvalidate)
    navigationTarget?.once('did-navigate-in-page', onInvalidate)

    /**
     * 移除本次浮层安装的显示器、输入和导航监听。
     * @returns 无返回值。
     */
    return (): void => {
      stopWatchingLayout()
      for (const contents of targets) contents.removeListener('input-event', handleInputEvent)
      navigationTarget?.removeListener('did-start-navigation', onInvalidate)
      navigationTarget?.removeListener('did-navigate-in-page', onInvalidate)
    }
  }

  /**
   * 在浮层交接焦点后，监听宿主窗口及其页面重新收到的用户输入。
   * @param caller 打开浮层的页面。
   * @param host 承载调用方的宿主窗口。
   * @param onInteract 宿主收到鼠标按下或焦点时调用的关闭回调。
   * @returns 移除宿主输入与焦点监听的函数。
   */
  private watchHostInteraction(
    caller: WebContents,
    host: BrowserWindow,
    onInteract: () => void
  ): () => void {
    const targets = new Set([caller, host.webContents])

    /**
     * 收集宿主视图树中的页面，包括与调用方并列的嵌入视图。
     * @param view 当前遍历的宿主视图。
     * @returns 无返回值。
     */
    const collectContents = (view: View): void => {
      if (view instanceof WebContentsView && view.webContents) targets.add(view.webContents)
      for (const child of view.children) collectContents(child)
    }

    /**
     * 使用宿主鼠标按下事件补足原生浮层可能缺失的 blur。
     * @param _event Electron 输入事件对象。
     * @param inputEvent 原生输入的类型及数据。
     * @returns 无返回值。
     */
    const handleInputEvent = (_event: Event, inputEvent: InputEvent): void => {
      if (inputEvent.type === 'mouseDown') onInteract()
    }

    // 浮层页面继续处理自身点击，宿主拖拽区可通过窗口焦点关闭浮层。
    collectContents(host.contentView)
    for (const contents of targets) {
      if (contents.isDestroyed() || this.windows.some((win) => win.webContents === contents)) {
        targets.delete(contents)
      } else {
        contents.on('input-event', handleInputEvent)
      }
    }
    host.on('focus', onInteract)

    /**
     * 结束会话时移除本次安装的宿主交互监听。
     * @returns 无返回值。
     */
    return (): void => {
      host.removeListener('focus', onInteract)
      // 同级嵌入视图可能先于浮层销毁。
      for (const contents of targets) {
        if (!contents.isDestroyed()) contents.removeListener('input-event', handleInputEvent)
      }
    }
  }

  /**
   * 在菜单和 macOS 组件浮层未收到失焦或页面输入时处理窗外点击。
   * @param overlay 正在打开的菜单或已显示的组件浮层会话。
   * @returns 本次全局监听的清理函数，平台不支持或监听不可用时返回 undefined。
   */
  private watchOutsideClick(overlay: PendingMenu | PopoverSession): (() => void) | undefined {
    if (!platform.isMacOS && !('levels' in overlay)) return
    // E2E 仅订阅进程内回放，不检查系统权限或启动原生钩子。
    if (process.env.ZTOOLS_E2E !== '1') {
      // macOS 未授权或原生模块不可用时，保留宿主交互与窗口失焦处理。
      if (platform.isMacOS && !systemPreferences.isTrustedAccessibilityClient(false)) return
      if (!globalInputManager.acquire(OVERLAY_INPUT_CONSUMER)) return
    }

    /**
     * 鼠标在浮层栈外按下时关闭当前会话。
     * @param point 全局鼠标按下事件的屏幕坐标。
     * @returns 无返回值。
     */
    const onMouseDown = (point: ScreenPoint): void => {
      // 已经进入派发队列的旧事件不能关闭复用同一窗口的新会话。
      if (this.pending !== overlay && this.session !== overlay) return

      // 窗口边界使用 DIP。Windows 按事件所在屏幕换算，Linux 由 Electron 处理桌面缩放。
      if (platform.isWindows) point = screen.screenToDipPoint(point)
      if (platform.isLinux) point = screen.getCursorScreenPoint()

      /**
       * 检查点击是否落在仍可见的原生窗口内。
       * @param win 待检查的浮层或宿主窗口。
       * @returns 按下点位于左闭右开的窗口边界内时为 true。
       */
      const containsPoint = (win: BrowserWindow | null | undefined): boolean => {
        if (!win || win.isDestroyed() || !win.isVisible()) return false
        const { x, y, width, height } = win.getBounds()
        return point.x >= x && point.x < x + width && point.y >= y && point.y < y + height
      }

      // 初始按下可能迟于打开 IPC 到达。测量期间宿主内的新点击交给页面输入处理。
      if ('levels' in overlay && !overlay.levels[0]?.positioned) {
        if (containsPoint(overlay.host)) return
        if (point.x === overlay.cursor.x && point.y === overlay.cursor.y) return
      }

      // 只命中活动层级，忽略池中已收起或尚在测量的子窗口。
      const inside =
        'levels' in overlay
          ? overlay.levels.some(
              (level) => level.positioned && containsPoint(this.windows[level.depth])
            )
          : overlay.positioned && containsPoint(this.windows[0])
      if (inside) return

      // 宿主拖拽区或新挂载的视图未必取得焦点，此时只收起浮层。
      const recheckHostFocus = !containsPoint(overlay.host)
      if (this.pending === overlay) this.finishMenu(null, false, recheckHostFocus)
      else this.finishPopover('blur', recheckHostFocus)
    }
    globalInputManager.on(OVERLAY_INPUT_CONSUMER, 'mousedown', onMouseDown)

    /**
     * 释放浮层自己的监听，保留其他全局输入消费者。
     * @returns 无返回值。
     */
    return () => globalInputManager.release(OVERLAY_INPUT_CONSUMER)
  }

  /**
   * 请求打开独立菜单，等待用户选择或关闭。
   * @param senderWebContents 调用菜单的渲染进程，从托盘打开时为 null。
   * @param items 可跨 IPC 序列化的菜单项。
   * @param options 可选的请求序号、定位参数、宽度限制和根菜单角色。宽度使用锚点页面 CSS 像素，无页面时使用 DIP。
   * @param materialReferenceWindow 主进程指定的材质参考窗口。null 使用平台默认材质，省略时使用宿主或主窗口。
   * @param anchorContents 受信的坐标与焦点宿主页面，缺省使用原调用方。
   * @returns 选中的条目 ID，取消或失败时为 null。
   */
  public async showMenu(
    senderWebContents: WebContents | null,
    items: GlassContextMenuItem[],
    options?: GlassContextMenuShowOptions,
    materialReferenceWindow?: BrowserWindow | null,
    anchorContents = senderWebContents
  ): Promise<string | null> {
    // 只有托盘菜单可以脱离宿主窗口打开。
    if (!Array.isArray(items) || items.length === 0) return null
    if (senderWebContents?.isDestroyed() || anchorContents?.isDestroyed()) return null
    const target = anchorContents ? findWebContentsHost(anchorContents) : null
    const host = target?.window ?? null
    if (senderWebContents && (!host || host.isDestroyed() || !host.isVisible())) return null
    const hostWasFocused = !!host?.isFocusable() && host.isFocused()

    // 在渲染菜单前选定目标显示器，让菜单按该工作区尺寸测量。
    const anchor = resolveScreenAnchor(anchorContents, options?.anchor, target?.origin)
    // 子窗菜单使用该视口中的锚点，避免无效坐标退回全局光标位置。
    if (anchorContents !== senderWebContents && !anchor) return null
    const { x, y } = options ?? {}
    const cursor =
      !options?.anchor &&
      typeof x === 'number' &&
      typeof y === 'number' &&
      Number.isFinite(x) &&
      Number.isFinite(y)
        ? { x: Math.round(x), y: Math.round(y) }
        : screen.getCursorScreenPoint()
    const displayPoint = anchor ? getAnchorCenter(anchor) : cursor
    const workArea = screen.getDisplayNearestPoint(displayPoint).workArea
    // 根菜单宽度与锚点使用同一页面倍率，托盘菜单尺寸直接使用 DIP。
    const zoom = anchorContents?.getZoomFactor() ?? 1
    this.beginOverlay()
    // 在复用根窗口前解析材质来源，并保留显式传入的平台默认材质。
    const referenceWindow =
      materialReferenceWindow === undefined
        ? (host ?? this.host.mainWindow.getMainWindow())
        : materialReferenceWindow
    const liveReferenceWindow = referenceWindow?.isDestroyed() ? null : referenceWindow
    this.refreshWindowMaterial(liveReferenceWindow)
    const id = ++this.requestId
    const result = new Promise<string | null>((resolve) => {
      /**
       * 调用方退出或锚点失效、等待期间失焦时立即取消本次菜单。
       * @returns 无返回值。
       */
      const cancel = (): void => {
        if (this.pending?.id === id) this.finishMenu(null, false)
      }
      /**
       * 宿主隐藏时关闭其菜单栈。
       * @returns 无返回值。
       */
      const onHostHidden = (): void => {
        if (host) this.closeForHiddenHost(host)
      }
      // 同时跟踪调用方和宿主的生命周期与锚点变化。
      this.pending = {
        id,
        callerRequestId: options?.callerRequestId,
        sender: senderWebContents,
        anchorContents,
        host,
        materialReferenceWindow: liveReferenceWindow,
        cursor,
        anchor,
        align: options?.align,
        role: options?.role === 'listbox' ? 'listbox' : 'menu',
        sideOffset:
          typeof options?.sideOffset === 'number' && Number.isFinite(options.sideOffset)
            ? options.sideOffset
            : 4,
        minWidth: resolveOverlayWidth(options?.minWidth, zoom),
        maxWidth: resolveOverlayWidth(options?.maxWidth, zoom),
        workArea,
        resolve,
        onCallerDestroyed: cancel,
        onHostHidden,
        onHostMoved: cancel,
        onHostBlurBeforeReady: cancel,
        disposeCallerWatch: this.watchCallerInputAndNavigation(senderWebContents, host, cancel),
        hostWasFocused,
        levels: []
      }
      // 首次加载或复用窗口等待测量时，也允许窗外点击撤销此次打开。
      this.pending.disposeOutsideClickWatch = this.watchOutsideClick(this.pending)
      senderWebContents?.once('destroyed', cancel)
      senderWebContents?.once('render-process-gone', cancel)
      host?.once('hide', onHostHidden)
      host?.once('closed', cancel)
      host?.once('move', cancel)
      host?.once('resize', cancel)
      if (host?.isFocusable()) host.once('blur', cancel)
    })

    if (this.pending) void this.openLevel(this.pending, 0, items)
    return result
  }

  /**
   * 为可见宿主打开交互式浮层会话。
   * @param caller 调用方 WebContents，顶层窗口或嵌入视图均可。
   * @param request 本次调用方会话、锚点与组件数据。
   * @param anchorContents 受信的坐标与焦点宿主页面，缺省使用原调用方。
   * @returns 已接受请求时为 true，最终关闭原因通过事件返回。
   */
  public openPopover(
    caller: WebContents,
    request?: FloatingPopoverOpenRequest,
    anchorContents = caller
  ): boolean {
    // 校验请求后再替换当前浮层，避免非法请求打断交互。
    if (
      caller.isDestroyed() ||
      anchorContents.isDestroyed() ||
      this.windows.some((win) => win.webContents === caller) ||
      typeof request?.sessionId !== 'string' ||
      !request.sessionId.trim() ||
      this.getCallerSession(caller, request.sessionId)
    ) {
      return false
    }
    const payload = parsePayload(request.payload)
    const target = findWebContentsHost(anchorContents)
    if (!payload || !target || target.window.isDestroyed() || !target.window.isVisible())
      return false
    const anchor = resolveScreenAnchor(anchorContents, request.anchor, target.origin)
    if (!anchor) return false

    const workArea = screen.getDisplayNearestPoint(getAnchorCenter(anchor)).workArea
    const host = target.window
    const hostWasFocused = host.isFocusable() && host.isFocused()
    this.beginOverlay()
    this.refreshWindowMaterial(host)

    /**
     * 在原设置文档或锚点所在视口失效时关闭浮层。
     * @returns 无返回值。
     */
    const onAnchorInvalidated = (): void => {
      if (this.session === session) this.finishPopover('host-moved')
    }

    /**
     * 设置子窗随正文重新居中时同步原生浮层的位置。
     * @returns 无返回值。
     */
    const onHostMoved = (): void => {
      if (this.session !== session) return
      // 只有已验证的设置子窗允许浮层跟随自身布局调整。
      if (anchorContents === caller) return onAnchorInvalidated()
      this.updatePopover(session, session.viewportAnchor)
    }

    // 窗口会话 ID 由主进程分配，隔离不同调用方传入的同名会话。
    const session: PopoverSession = {
      callerId: request.sessionId,
      windowId: String(++this.nextWindowSessionId),
      caller,
      anchorContents,
      host,
      payload,
      anchor,
      viewportAnchor: request.anchor,
      anchorZoom: anchorContents.getZoomFactor(),
      align: request.align,
      sideOffset:
        typeof request.sideOffset === 'number' && Number.isFinite(request.sideOffset)
          ? request.sideOffset
          : 4,
      workArea,
      positioned: false,
      hostWasFocused,
      disposeCallerWatch: this.watchCallerInputAndNavigation(caller, host, onAnchorInvalidated),
      /**
       * 宿主隐藏时取消本次浮层。
       * @returns 无返回值。
       */
      onHostHidden: () => {
        if (this.session === session) this.closeForHiddenHost(host)
      },
      /**
       * 宿主关闭或调用方退出时取消本次浮层。
       * @returns 无返回值。
       */
      onHostClosed: () => {
        if (this.session === session) this.finishPopover('host-closed')
      },
      onHostMoved,
      /**
       * 宿主在测量完成前失焦时取消本次浮层。
       * @returns 无返回值。
       */
      onHostBlurBeforeReady: () => {
        if (this.session === session) this.finishPopover('blur')
      }
    }
    this.session = session
    host.once('hide', session.onHostHidden)
    host.once('close', session.onHostClosed)
    host.once('closed', session.onHostClosed)
    // 设置子窗在会话存活期间持续跟随宿主，结束会话时统一解绑。
    host.on('move', session.onHostMoved)
    host.on('resize', session.onHostMoved)
    caller.once('destroyed', session.onHostClosed)
    caller.once('render-process-gone', session.onHostClosed)
    if (host.isFocusable()) host.once('blur', session.onHostBlurBeforeReady)

    // 加载或测量超时后回收没有显示的会话。
    session.readyTimer = setTimeout(() => {
      if (this.session === session) this.finishPopover('error')
    }, 5000)
    void this.publishPopover(session)
    return true
  }

  /**
   * 同步活动会话的数据与可选锚点，加载期间保留最新状态。
   * @param caller 发出请求的 WebContents。
   * @param sessionId 调用方会话 ID。
   * @param data 更新后的浮层载荷。
   * @param anchor 可选的调用方视口锚点边界。
   * @returns 当前调用方会话接受了同类型载荷时为 true。
   */
  public syncPopover(
    caller: WebContents,
    sessionId: string,
    data: FloatingPopoverPayload,
    anchor?: FloatingPopoverAnchor
  ): boolean {
    const session = this.getCallerSession(caller, sessionId)
    const payload = parsePayload(data)
    if (!session || !payload || payload.kind !== session.payload.kind) return false
    this.updatePopover(session, anchor, payload)
    return true
  }

  /**
   * 更新活动浮层的位置，仅在数据或可用尺寸变化时重新发送选项。
   * @param session 当前受信任的浮层会话。
   * @param anchor 调用方视口中的锚点，省略时仅同步数据。
   * @param payload 已校验的新数据，宿主移动时不传入。
   * @returns 无返回值。
   */
  private updatePopover(
    session: PopoverSession,
    anchor?: FloatingPopoverAnchor,
    payload?: FloatingPopoverPayload
  ): void {
    // 重新选择锚点所在的显示器，并直接移动已显示的窗口以保留焦点。
    const win = this.windows[0]
    const nextAnchor =
      anchor === undefined || session.anchorContents.isDestroyed()
        ? null
        : resolveScreenAnchor(session.anchorContents, anchor)
    let workArea: FloatingPopoverWindowSync['workArea']
    if (anchor && nextAnchor) {
      const nextWorkArea = screen.getDisplayNearestPoint(getAnchorCenter(nextAnchor)).workArea
      const { width, height } = nextWorkArea
      if (width !== session.workArea.width || height !== session.workArea.height) {
        workArea = { width, height }
      }
      session.anchor = nextAnchor
      session.viewportAnchor = anchor
      session.workArea = nextWorkArea
      if (session.positioned && win && !win.isDestroyed()) {
        const bounds = getAnchoredBounds(session, nextAnchor, win.getBounds())
        setFloatingOverlayBounds(win, bounds)
      }
    }

    // 同一工作区内的连续拖动只更新原生边界，避免每帧复制整个列表。
    const zoom = session.anchorContents.isDestroyed() ? 1 : session.anchorContents.getZoomFactor()
    if (!payload && !workArea && zoom === session.anchorZoom) return
    session.anchorZoom = zoom
    if (payload) session.payload = payload
    if (session.windowId === this.renderedSessionId && win && !win.isDestroyed()) {
      const sync: FloatingPopoverWindowSync = {
        sessionId: session.windowId,
        payload: getPopoverWindowPayload(session.payload, session.anchorContents)
      }
      if (workArea) sync.workArea = workArea
      win.webContents.send('floating-popover:window-sync', sync)
    }
  }

  /**
   * 应调用方请求关闭其当前浮层会话。
   * @param caller 发出请求的 WebContents。
   * @param sessionId 调用方会话 ID。
   * @returns 当前会话属于该调用方且已关闭时为 true。
   */
  public closePopover(caller: WebContents, sessionId: string): boolean {
    if (!this.getCallerSession(caller, sessionId)) return false
    this.finishPopover('caller')
    return true
  }

  /**
   * 应调用方的请求立即关闭由它打开的菜单。
   * @param sender 发出关闭请求的 WebContents。
   * @param callerRequestId 可选的调用方请求序号，避免迟到的取消关闭同一页面的新菜单。
   * @returns 调用方持有活动菜单且已关闭时为 true。
   */
  public closeMenu(sender: WebContents, callerRequestId?: number): boolean {
    if (this.pending?.sender !== sender) return false
    if (callerRequestId !== undefined && this.pending.callerRequestId !== callerRequestId)
      return false

    // 页面交互取消菜单时，由当前操作决定焦点。
    this.finishMenu(null, false)
    return true
  }

  /**
   * 取消已隐藏、即将关闭或被下一模态层阻挡的宿主上的浮层会话。
   * @param host 即将失去交互能力的宿主窗口。
   * @returns 无返回值。
   */
  public closeForHiddenHost(host: BrowserWindow): void {
    // 只关闭由该宿主持有的活动会话。
    if (this.pending?.host === host) this.finishMenu(null, false)
    if (this.session?.host === host) this.finishPopover('host-hidden')
  }

  /**
   * 在插件视图脱离宿主前关闭由该视图打开的浮层。
   * @param contents 即将移出宿主视图树的调用方。
   * @returns 无返回值。
   */
  public closeForWebContents(contents: WebContents): void {
    // 仅取消该调用方的会话，并让插件退出流程决定接下来的焦点。
    if (this.pending?.sender === contents) this.finishMenu(null, false)
    if (this.session?.caller === contents) this.finishPopover('host-closed')
  }

  /**
   * 校验调用方消息的来源和会话。
   * @param sender 发出消息的 WebContents。
   * @param id 调用方会话 ID。
   * @returns 相匹配的活动会话，否则为 undefined。
   */
  private getCallerSession(sender: WebContents, id: unknown): PopoverSession | undefined {
    const session = this.session
    if (session && session.callerId === id && session.caller.id === sender.id) return session
    return undefined
  }

  /**
   * 校验消息来自载入本次会话的根窗口。
   * @param sender 发出消息的 WebContents。
   * @param id 浮层窗口会话 ID。
   * @returns 相匹配的活动会话，否则为 undefined。
   */
  private getWindowSession(sender: WebContents, id: unknown): PopoverSession | undefined {
    const session = this.session
    if (
      session &&
      session.windowId === id &&
      this.renderedSessionId === id &&
      this.windows[0]?.webContents === sender
    ) {
      return session
    }
    return undefined
  }

  /**
   * 释放原生材质已不匹配的窗口池，供下一会话按目标材质重建。
   * @param referenceWindow 提供原生材质的参考窗口，为 null 时采用平台默认材质。
   * @returns 无返回值。
   */
  private refreshWindowMaterial(referenceWindow: BrowserWindow | null): void {
    const root = this.windows[0]
    if (!platform.isWindows || !root) return

    // Windows 的原生合成配置在构造时确定，同材质下始终复用根窗口。
    const material = referenceWindow
      ? getHostWindowMaterial(referenceWindow)
      : isWindows11()
        ? 'acrylic'
        : 'none'
    if (material !== getHostWindowMaterial(root)) root.destroy()
  }

  /**
   * 加载或复用根窗口，待页面监听就绪后发布组件浮层载荷。
   * @param session 等待显示的浮层会话。
   * @returns 打开载荷发布或加载失败清理完成后结束的 Promise。
   */
  private async publishPopover(session: PopoverSession): Promise<void> {
    try {
      // 优先复用已加载的窗口，页面就绪后再发布组件数据。
      const win = this.windows[0] ?? this.createWindow(0, session.host)
      await this.loaded[0]
      if (this.session !== session || win.isDestroyed()) return

      // 采用加载期间收到的最新组件数据和主题。
      const { width, height } = session.workArea
      const data: FloatingPopoverWindowOpen = {
        sessionId: session.windowId,
        payload: getPopoverWindowPayload(session.payload, session.anchorContents),
        workArea: { width, height },
        ...this.getWindowAppearance(win)
      }
      this.renderedSessionId = session.windowId
      win.webContents.send('floating-popover:window-open', data)
    } catch (error) {
      console.error('[FloatingPopover] 打开浮层失败:', error)
      if (this.session === session) this.finishPopover('error')
    }
  }

  /**
   * 加载指定层级的菜单内容，同步该窗口的外观并应用根菜单宽度和角色。
   * @param pending 当前菜单请求。
   * @param depth 要打开的菜单深度。
   * @param items 该层的菜单项。
   * @param submenu 子菜单的父条目位置及打开方式，根菜单时省略。
   * @returns 向渲染进程提交菜单或处理加载失败后结束的 Promise。
   */
  private async openLevel(
    pending: PendingMenu,
    depth: number,
    items: GlassContextMenuItem[],
    submenu?: ContextMenuOpenSubmenu
  ): Promise<void> {
    const level: PendingLevel = {
      requestId: pending.id,
      depth,
      levelId: ++this.levelId,
      parent: submenu,
      focusFirst: submenu?.focusFirst === true,
      positioned: false
    }
    /**
     * 回收本次未能显示的菜单，保留仍有效的父菜单。
     * @returns 无返回值。
     */
    const cancel = (): void => {
      if (this.pending !== pending || pending.levels[depth] !== level) return
      if (depth === 0) this.finishMenu(null, false)
      else this.hideSubmenus(pending, depth - 1)
    }

    // 回收该深度的延迟清空任务，避免旧请求影响新菜单。
    this.clearWindowReset(depth)
    pending.levels[depth] = level
    level.readyTimer = setTimeout(cancel, 5000)
    try {
      // 各层共用同一材质来源。参考窗口在菜单打开后退出时，沿用根窗口的实际材质。
      const referenceWindow = pending.materialReferenceWindow?.isDestroyed()
        ? (this.windows[0] ?? null)
        : pending.materialReferenceWindow
      const win = this.windows[depth] ?? this.createWindow(depth, referenceWindow)
      if (submenu) this.notifySubmenuState(pending.levels[depth - 1], submenu.parentIndex)
      await this.loaded[depth]
      if (this.pending !== pending || pending.levels[depth] !== level || win.isDestroyed()) return

      // 触发器指定的尺寸和角色仅应用于根菜单，渲染外观与该层的实际材质同步。
      const data: ContextMenuOpen = {
        requestId: pending.id,
        depth,
        levelId: level.levelId,
        items,
        workArea: { width: pending.workArea.width, height: pending.workArea.height },
        minWidth: depth === 0 ? pending.minWidth : undefined,
        maxWidth: depth === 0 ? pending.maxWidth : undefined,
        role: depth === 0 ? pending.role : 'menu',
        ...this.getWindowAppearance(win),
        focusFirst: level.focusFirst
      }
      if (depth === 0) this.renderedSessionId = undefined
      win.webContents.send('context-menu:open', data)
    } catch (error) {
      console.error('[ContextMenu] 打开菜单失败:', error)
      cancel()
    }
  }

  /**
   * 延后初始化根浮层，执行时再获取仍有效的参考窗口。
   * @param getReferenceWindow 获取当前参考窗口的函数。
   * @param delayMs 预留给启动流程的等待时间，单位为毫秒。
   * @returns 无返回值。
   */
  public scheduleWarmup(getReferenceWindow: () => BrowserWindow | null, delayMs = 300): void {
    // 重复调度时只保留最新的预热任务。
    clearTimeout(this.warmupTimer)
    this.warmupTimer = setTimeout(() => {
      this.warmupTimer = undefined
      this.warmup(getReferenceWindow())
    }, delayMs)
  }

  /**
   * 后台加载菜单和组件浮层共用的隐藏根窗口。
   * @param referenceWindow 提供原生材质的参考窗口。
   * @returns 无返回值。
   * @throws Electron 创建浮层窗口时抛出的错误。
   */
  public warmup(referenceWindow: BrowserWindow | null): void {
    // 首次交互可能已开始加载，直接保留该窗口供本次和后续会话使用。
    if (!referenceWindow || referenceWindow.isDestroyed()) return
    const root = this.windows[0]
    if (root && !root.isDestroyed()) return

    this.createWindow(0, referenceWindow)
    // 加载失败会销毁窗口并清除窗口池记录；后台预热只记录错误。
    void this.loaded[0].catch((error) => {
      console.warn('[FloatingOverlay] 预热浮层窗口失败:', error)
    })
  }

  /**
   * 判断窗口是否属于可复用的浮层窗口池。
   * @param win 待检查的原生窗口。
   * @returns 窗口属于浮层池时为 true。
   */
  public isOverlayWindow(win: BrowserWindow): boolean {
    return this.windows.includes(win)
  }

  /**
   * 创建可复用的浮层窗口，并按深度登记原生生命周期。
   * @param depth 窗口深度，0 为菜单和组件浮层共用的根窗口。
   * @param referenceWindow 提供原生材质的参考窗口。
   * @returns 已开始加载浮层页面的窗口。
   */
  private createWindow(depth: number, referenceWindow: BrowserWindow | null): BrowserWindow {
    // 先安装生命周期监听，再加载统一浮层入口。
    const win = createFloatingOverlayWindow(referenceWindow)
    this.windows[depth] = win
    win.on('blur', () => {
      if (this.windows[depth] !== win) return
      if (depth === 0 && this.session?.positioned) {
        this.finishPopover('blur')
        return
      }
      const pending = this.pending
      if (!pending?.levels[depth]?.positioned) return

      // 仅在存在子菜单时保留 30ms 父子焦点切换宽限；单层菜单立即收敛，避免失活窗口残留多帧。
      clearTimeout(this.blurTimer ?? undefined)
      const blurDelay = pending.levels.length > 1 ? 30 : 0
      this.blurTimer = setTimeout(() => {
        this.blurTimer = null
        if (this.pending === pending && !this.hasMenuFocus(pending)) {
          this.finishMenu(null, false, true)
        }
      }, blurDelay)
    })
    win.on('closed', () => {
      if (this.windows[depth] !== win) return
      // 销毁后的窗口仅回收计时器，其余层级立即隐藏或销毁。
      this.clearWindowReset(depth)
      delete this.windows[depth]
      delete this.loaded[depth]
      if (this.pending?.levels[depth]) this.finishMenu(null, false)
      if (depth === 0) {
        // 根窗口退出时一并回收该池的子窗口，避免保留旧原生材质。
        this.renderedSessionId = undefined
        this.finishPopover('error')
        this.windows.forEach((child) => child.destroy())
      }
    })
    win.webContents.on('render-process-gone', () => {
      if (!win.isDestroyed()) win.destroy()
    })

    // 等页面订阅消息后再提交浮层，加载失败时允许下次重新创建窗口。
    this.loaded[depth] = loadFloatingOverlayWindow(win)
    return win
  }

  /**
   * 以实际面板尺寸定位当前窗口，并让系统在其边界之外绘制阴影。
   * @param pending 当前有效的菜单请求。
   * @param level 待显示的菜单层级。
   * @param data 菜单面板的测量尺寸。
   * @returns 无返回值。
   */
  private positionMenu(pending: PendingMenu, level: PendingLevel, data: ContextMenuReady): void {
    const { width, height } = data
    if (![width, height].every(Number.isInteger) || width <= 0 || height <= 0) return
    const { sender, anchorContents, host, cursor, anchor, workArea } = pending
    // 测量结束时要求原锚点页面仍挂载在可见宿主上。
    const currentHost =
      anchorContents && !anchorContents.isDestroyed() ? findWebContentsHost(anchorContents) : null
    if (
      sender &&
      (!host || currentHost?.window !== host || host.isDestroyed() || !host.isVisible())
    ) {
      this.finishMenu(null, false)
      return
    }

    const right = workArea.x + workArea.width
    const bottom = workArea.y + workArea.height
    let bounds: MenuBounds
    if (level.parent) {
      // 从父窗口当前边界计算间距，右侧不足时翻到左侧。
      const parentDepth = level.depth - 1
      const parentBounds = this.windows[parentDepth].getBounds()
      const x = parentBounds.x + parentBounds.width + 4
      bounds = clampBounds(
        {
          x: x + width <= right ? x : parentBounds.x - width - 4,
          y: parentBounds.y + level.parent.parentRowRect.top - 4,
          width,
          height
        },
        workArea
      )
    } else if (anchor) {
      bounds = getAnchoredBounds(pending, anchor, data)
    } else {
      // 指针可能在任务栏内，先把锚点移到工作区边缘再判断展开方向。
      const x = Math.max(workArea.x, Math.min(cursor.x, right))
      const y = Math.max(workArea.y, Math.min(cursor.y, bottom))
      bounds = clampBounds(
        {
          x: x + width > right ? x - width : x,
          y: y + height > bottom ? y - height : y,
          width,
          height
        },
        workArea
      )
    }

    const win = this.windows[level.depth]
    // 在交接焦点前应用测量尺寸和原生窗口层级。
    if (anchorContents !== sender && host) win.setParentWindow(host)
    setFloatingOverlayBounds(win, bounds)
    if (this.pending !== pending) return
    if (level.depth === 0) {
      // 复查可能尚未派发 blur 的焦点变化，再允许根菜单接管焦点。
      if (pending.hostWasFocused && !host?.isFocused()) {
        this.finishMenu(null, false)
        return
      }
      host?.removeListener('blur', pending.onHostBlurBeforeReady)
      pending.releaseBlurProtection = this.host.mainWindow.acquireBlurHideSuppression()
    }
    clearTimeout(level.readyTimer)
    level.positioned = true
    this.showPositionedWindow(level)

    // 根窗口完成焦点交接后再监听宿主视图树和宿主重新聚焦。
    if (level.depth !== 0 || this.pending !== pending) return
    if (host && sender) {
      /**
       * 用户返回宿主时结束本次菜单，不要求宿主取得系统焦点。
       * @returns 无返回值。
       */
      const onHostInteraction = (): void => {
        if (this.pending === pending) this.finishMenu(null, false)
      }
      pending.disposeHostInteractionWatch = this.watchHostInteraction(
        sender,
        host,
        onHostInteraction
      )
    }
  }

  /**
   * 根据渲染页面测量尺寸定位组件浮层，首次就绪时交接焦点。
   * @param session 已验证的活动会话。
   * @param size 浮层页面测量尺寸。
   * @returns 无返回值。
   */
  private positionPopover(session: PopoverSession, size: FloatingPopoverReady): void {
    const win = this.windows[0]
    const { width, height } = size
    if (
      !win ||
      win.isDestroyed() ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0
    )
      return
    // 页面测量期间锚点所在的页面可能退出或迁移到另一宿主。
    const { caller, anchorContents, host } = session
    const currentHost = anchorContents.isDestroyed() ? null : findWebContentsHost(anchorContents)
    if (currentHost?.window !== host || host.isDestroyed()) {
      this.finishPopover('host-closed')
      return
    }
    if (!host.isVisible()) {
      this.finishPopover('host-hidden')
      return
    }

    // 后续测量只更新屏幕边界，保留当前焦点。
    const bounds = getAnchoredBounds(session, session.anchor, size)
    if (session.positioned) {
      setFloatingOverlayBounds(win, bounds)
      return
    }

    // 复查尚未派发 blur 的焦点变化，只在交接焦点时启用宿主失焦保护。
    if (session.hostWasFocused && !host.isFocused()) {
      this.finishPopover('blur')
      return
    }
    host.removeListener('blur', session.onHostBlurBeforeReady)
    session.releaseBlurProtection = this.host.mainWindow.acquireBlurHideSuppression()
    clearTimeout(session.readyTimer)
    // 设置子窗的浮层加入原生模态窗口层级，确保可见且可接收鼠标与键盘。
    if (anchorContents !== caller) win.setParentWindow(host)
    setFloatingOverlayBounds(win, bounds)
    if (this.session !== session) return
    session.positioned = true
    win.show()
    win.focus()

    // 宿主收到交互时即使未取得原生焦点，也应继续保持可见。
    if (this.session === session) {
      session.disposeOutsideClickWatch = this.watchOutsideClick(session)
      /**
       * 用户返回宿主时结束本次组件浮层，跳过宿主焦点复查。
       * @returns 无返回值。
       */
      const onHostInteraction = (): void => {
        if (this.session === session) this.finishPopover('blur', false)
      }
      session.disposeHostInteractionWatch = this.watchHostInteraction(
        caller,
        host,
        onHostInteraction
      )
    }
  }

  /**
   * 将会话事件发送给仍存活的原始调用方。
   * @param session 产生事件的会话。
   * @param event 调用方可接收的更新或关闭事件。
   * @returns 无返回值。
   */
  private sendCallerEvent(session: PopoverSession, event: FloatingPopoverCallerEvent): void {
    if (!session.caller.isDestroyed() && !session.caller.isCrashed()) {
      session.caller.send('floating-popover:event', event)
    }
  }

  /**
   * 显示已定位的窗口，并按打开方式决定是否交接焦点。
   * @param level 待显示或通过键盘重新进入的菜单层级。
   * @returns 无返回值。
   */
  private showPositionedWindow({ depth, requestId, levelId, focusFirst }: PendingLevel): void {
    const win = this.windows[depth]
    const data: ContextMenuPositioned = { depth, requestId, levelId, focusFirst }
    // 通知菜单页面其原生窗口已定位，可以结束测量状态。
    win.webContents.send('context-menu:positioned', data)

    // 悬停打开子菜单时保留父级键盘焦点，避免鼠标经过时来回切换焦点；on('show') 会自动同步材质。
    if (depth === 0 || focusFirst) {
      win.show()
      win.focus()
    } else {
      win.showInactive()
      // 悬停子菜单进入可见状态后，再让 DWM 刷新原生边框。
      if (platform.isWindows && getHostWindowMaterial(win) === 'acrylic') {
        syncWindowsHostWindowMaterial(win)
      }
    }
  }

  /**
   * 同步父菜单当前展开的条目。
   * @param level 父菜单层级。
   * @param parentIndex 展开的条目索引，收起时为 null。
   * @returns 无返回值。
   */
  private notifySubmenuState(
    { depth, requestId, levelId }: PendingLevel,
    parentIndex: number | null
  ): void {
    const data: ContextMenuSubmenuState = { depth, requestId, levelId, parentIndex }
    this.windows[depth].webContents.send('context-menu:submenu-state', data)
  }

  /**
   * 取消指定浮层窗口尚未执行的延迟状态重置。
   * @param depth 浮层窗口深度。
   * @returns 无返回值。
   */
  private clearWindowReset(depth: number): void {
    const timer = this.resetTimers[depth]
    if (!timer) return
    clearTimeout(timer)
    delete this.resetTimers[depth]
  }

  /**
   * 延后清空隐藏后的浮层窗口，避免系统隐藏过渡期间出现空白帧。
   * @param depth 浮层窗口深度。
   * @param win 已隐藏的浮层窗口实例。
   * @returns 无返回值。
   */
  private scheduleWindowReset(depth: number, win: BrowserWindow): void {
    this.clearWindowReset(depth)
    const sessionId = depth === 0 ? this.renderedSessionId : undefined
    this.resetTimers[depth] = setTimeout(() => {
      delete this.resetTimers[depth]
      // 仅在窗口仍存活、处于隐藏态且未被新请求复用时卸载旧 DOM。
      if (
        this.windows[depth] !== win ||
        win.isDestroyed() ||
        win.webContents.isDestroyed() ||
        win.isVisible() ||
        this.pending?.levels[depth] ||
        (depth === 0 && this.session)
      ) {
        return
      }
      // 按隐藏页面实际渲染的模式清空，组件浮层还需携带对应会话标识。
      if (sessionId === undefined) {
        win.webContents.send('context-menu:reset')
      } else if (sessionId === this.renderedSessionId) {
        this.renderedSessionId = undefined
        win.webContents.send('floating-popover:reset', sessionId)
      }
    }, WINDOW_RESET_DELAY_MS)
  }

  /**
   * 原生隐藏指定深度的浮层，并延后清空复用页面。
   * @param depth 浮层窗口深度。
   * @returns 无返回值。
   * @throws Electron 隐藏窗口时抛出的错误。
   */
  private dismissWindow(depth: number): void {
    const win = this.windows[depth]
    if (!win || win.isDestroyed()) return

    // 隐藏后解除设置子窗的所有权，保留该窗口供其他浮层会话复用。
    hideFloatingOverlayWindow(win)
    if (win.getParentWindow()) win.setParentWindow(null)
    this.scheduleWindowReset(depth, win)
  }

  /**
   * 收起指定深度以下的窗口，延后重置复用页面并回收计时器。
   * @param pending 当前菜单请求。
   * @param depth 要保留的最深菜单层级，全部关闭时为 -1。
   * @returns 无返回值。
   */
  private hideSubmenus(pending: PendingMenu, depth: number): void {
    const parent = pending.levels[depth]
    clearTimeout(parent?.closeTimer)
    const removed = pending.levels.splice(depth + 1)
    if (!removed.length) return

    // 如需移交焦点，先恢复父窗口，再隐藏持有焦点的子窗口。
    if (parent && removed.some((level) => this.windows[level.depth]?.isFocused())) {
      this.windows[depth].focus()
    }
    for (const level of removed.reverse()) {
      clearTimeout(level.readyTimer)
      clearTimeout(level.closeTimer)
      this.dismissWindow(level.depth)
    }
    if (parent) this.notifySubmenuState(parent, null)
  }

  /**
   * 结束当前选择，在焦点稳定后释放失焦保护并按关闭原因复查宿主焦点。
   * @param id 选中的条目 ID，取消时为 null。
   * @param refocusCaller 是否将焦点交还给仍可见的调用窗口。
   * @param recheckHostFocus 是否在失焦保护释放后复查宿主焦点。
   * @returns 无返回值。
   */
  private finishMenu(id: string | null, refocusCaller: boolean, recheckHostFocus = false): void {
    const pending = this.pending
    if (!pending) return

    // 关闭窗口前解除请求和监听，避免窗口隐藏时重复关闭。
    this.pending = null
    pending.disposeOutsideClickWatch?.()
    clearTimeout(this.blurTimer ?? undefined)
    this.blurTimer = null
    pending.disposeCallerWatch()
    pending.disposeHostInteractionWatch?.()
    pending.sender?.removeListener('destroyed', pending.onCallerDestroyed)
    pending.sender?.removeListener('render-process-gone', pending.onCallerDestroyed)
    pending.host?.removeListener('hide', pending.onHostHidden)
    pending.host?.removeListener('closed', pending.onCallerDestroyed)
    pending.host?.removeListener('move', pending.onHostMoved)
    pending.host?.removeListener('resize', pending.onHostMoved)
    pending.host?.removeListener('blur', pending.onHostBlurBeforeReady)
    const hadFocusHandoff = pending.levels[0]?.positioned
    // 先隐藏整栈菜单，再按需要交还焦点。
    this.hideSubmenus(pending, -1)
    const { anchorContents } = pending
    if (refocusCaller && hadFocusHandoff && anchorContents && !anchorContents.isDestroyed()) {
      const anchorHost = findWebContentsHost(anchorContents)?.window
      if (
        anchorHost &&
        anchorHost === pending.host &&
        anchorHost.isVisible() &&
        (platform.isLinux || anchorHost.isFocusable())
      ) {
        // 宿主接回系统焦点，嵌入视图接回键盘输入。
        anchorHost.focus()
        if (anchorHost.webContents !== anchorContents) anchorContents.focus()
      }
    }
    if (pending.releaseBlurProtection) {
      this.deferBlurRelease(pending.releaseBlurProtection, recheckHostFocus)
    }
    pending.resolve(id)
  }

  /**
   * 结束组件浮层会话，并按关闭原因清理保护和焦点。
   * @param reason 关闭原因。
   * @param recheckHostFocus 因失焦关闭时，是否在释放保护后复查宿主焦点。
   * @returns 无返回值。
   */
  private finishPopover(reason: FloatingPopoverCloseReason, recheckHostFocus = true): void {
    const session = this.session
    if (!session) return

    // 先解除会话和原生事件订阅，避免隐藏窗口时再次进入关闭逻辑。
    this.session = null
    session.disposeOutsideClickWatch?.()
    clearTimeout(session.readyTimer)
    const { host, caller, anchorContents, releaseBlurProtection } = session
    session.disposeCallerWatch()
    session.disposeHostInteractionWatch?.()
    host.removeListener('hide', session.onHostHidden)
    host.removeListener('close', session.onHostClosed)
    host.removeListener('closed', session.onHostClosed)
    host.removeListener('move', session.onHostMoved)
    host.removeListener('resize', session.onHostMoved)
    host.removeListener('blur', session.onHostBlurBeforeReady)
    caller.removeListener('destroyed', session.onHostClosed)
    caller.removeListener('render-process-gone', session.onHostClosed)

    // 隐藏浮层后再按关闭原因决定是否交还焦点。
    this.dismissWindow(0)

    if (
      (reason === 'confirm' || reason === 'escape') &&
      session.positioned &&
      !caller.isDestroyed() &&
      !anchorContents.isDestroyed() &&
      !host.isDestroyed() &&
      host.isVisible() &&
      findWebContentsHost(anchorContents)?.window === host &&
      (platform.isLinux || host.isFocusable())
    ) {
      // 系统焦点回到实际锚点窗口，只有锚点位于嵌入视图时才单独聚焦其页面。
      host.focus()
      if (host.webContents !== anchorContents) anchorContents.focus()
    }

    if (releaseBlurProtection) {
      if (reason === 'blur') this.deferBlurRelease(releaseBlurProtection, recheckHostFocus)
      else releaseBlurProtection()
    }
    this.sendCallerEvent(session, { type: 'closed', sessionId: session.callerId, reason })
  }

  /**
   * 等待系统焦点稳定后释放失焦保护，必要时复查宿主可见性。
   * @param release 结束会话持有的失焦保护释放函数。
   * @param recheck 是否在释放后复查主窗口和超级面板的焦点。
   * @returns 无返回值。
   */
  private deferBlurRelease(release: () => void, recheck: boolean): void {
    this.clearBlurRelease()
    // 只释放结束会话的令牌，外部失焦时再补查宿主窗口。
    const timer = setTimeout(() => {
      this.blurRelease = null
      release()
      if (recheck) {
        // 释放令牌后再依次检查两个宿主的失焦隐藏条件。
        this.host.mainWindow.recheckBlurHideAfterFloatingOverlay()
        this.host.superPanel.recheckBlurHideAfterFloatingOverlay()
      }
    }, 50)
    this.blurRelease = { timer, release }
  }

  /**
   * 停止旧浮层的焦点等待并释放它持有的令牌。
   * @returns 无返回值。
   */
  private clearBlurRelease(): void {
    if (!this.blurRelease) return
    clearTimeout(this.blurRelease.timer)
    this.blurRelease.release()
    this.blurRelease = null
  }

  /**
   * 在应用退出时取消预热、结束活动会话并销毁所有复用的浮层窗口。
   * @returns 无返回值。
   */
  public cleanup(): void {
    // 先取消待执行的预热，避免退出时新建浮层窗口。
    clearTimeout(this.warmupTimer)
    this.warmupTimer = undefined
    this.finishMenu(null, false)
    this.finishPopover('host-closed')
    // 退出时不必等待焦点稳定，立即清除计时器和保护状态。
    this.clearBlurRelease()
    for (const timer of this.resetTimers) clearTimeout(timer)
    this.resetTimers = []
    const windows = this.windows
    this.windows = []
    this.loaded = []
    this.renderedSessionId = undefined
    windows.forEach((win) => win.destroy())
  }
}

export default new FloatingOverlayWindowManager()
