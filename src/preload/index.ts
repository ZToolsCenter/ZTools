import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { rendererClipboardContracts, windowContracts } from '@shared/ipc/contracts'
import type { SearchWallpaperConfig } from '@shared/searchWallpaper'
import type { ReservedQuickLaunchDigits, SearchPreferences } from '@shared/searchPreferences'
import type { AiRequestStatusChange } from '@shared/aiRequestStatus'
import type { FloatingDialogHostBridge } from '@shared/floatingDialog'
import type { CommandServiceClient, PanelSearchSnapshot } from '@shared/commandService'
import type {
  FloatingPopoverBridge,
  FloatingPopoverAnchor,
  FloatingPopoverCallerEvent,
  FloatingPopoverClose,
  FloatingPopoverOpenRequest,
  FloatingPopoverPayload,
  FloatingPopoverReady,
  FloatingPopoverUpdate,
  FloatingPopoverWindowOpen,
  FloatingPopoverWindowSync
} from '@shared/floatingPopover'
import type { PluginMainWindowLaunchState } from '@shared/pluginLaunch'
import type { MainSearchInput } from '@shared/mainSearch'
import type { WindowBackground } from '@shared/windowBackground'
import { isWindowInsideBlurCoverage, type WindowBlurPayload } from '@shared/windowBlur'
import { invokeIpcContract } from './ipcClient'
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
  GlassContextMenuBridge,
  GlassContextMenuItem,
  GlassContextMenuShowOptions
} from '@shared/contextMenu'

/**
 * 将浮层消息交给渲染进程，并提供对应的解绑函数。
 * @param channel 主进程的浮层消息通道。
 * @param callback 接收有效载荷的处理函数。
 * @returns 移除此次监听的函数。
 */
function listenForFloatingOverlay<T>(channel: string, callback: (data: T) => void): () => void {
  /**
   * 转发浮层载荷，隔离 Electron 事件对象。
   * @param _event IPC 原始事件。
   * @param data 浮层消息载荷。
   * @returns 无返回值。
   */
  const handler = (_event: Electron.IpcRendererEvent, data: T): void => callback(data)
  // 保留本次订阅的处理函数，供调用方单独解绑。
  ipcRenderer.on(channel, handler)
  /**
   * 移除本次浮层消息订阅。
   * @returns 无返回值。
   */
  return (): void => {
    ipcRenderer.removeListener(channel, handler)
  }
}

/**
 * 为宿主文档应用两种主题各自设定的 RGBA 背景色。
 * @param background 主进程校验后的浅色和深色覆盖值
 * @returns 无返回值
 */
function applyWindowBackground(background: Partial<WindowBackground>): void {
  const { style } = document.documentElement
  // 移除未配置的覆盖值，让窗口恢复当前材质的默认颜色。
  for (const mode of ['light', 'dark'] as const) {
    style.setProperty(`--window-background-${mode}`, background[mode] ?? '')
  }
}

// 快照覆盖区域左上角的屏幕坐标（CSS px）：背景图层必须摆在这里才能与桌面逐像素重合。
let blurOrigin: { x: number; y: number } | null = null
// 最近一次快照的桌面尺寸与出血量：窗口移动或尺寸变化时据此重新铺放。
let blurMetrics: { width: number; height: number; bleed: number } | null = null
// 主进程推送的权威窗口位置：X11 拖拽时 window.screenX 会落后于合成帧，铺放一律用它。
let blurWindowPos: { x: number; y: number; width: number; height: number } | null = null
// 解码期间可能收到清除、新快照或半径调整，旧图片不能覆盖最新状态。
let latestBlurToken = 0
let blurRadius = 0
let layoutRaf = 0
let lastLayoutKey = ''
let blurListeners: AbortController | null = null

/**
 * 清除根元素上的模糊图层变量。
 * @returns 无返回值
 */
function clearWindowBlurStyles(): void {
  // 停止仅供快照使用的逐帧跟随，隐藏或关闭模糊后不再空转。
  if (layoutRaf) cancelAnimationFrame(layoutRaf)
  layoutRaf = 0
  lastLayoutKey = ''
  blurListeners?.abort()
  blurListeners = null
  const root = document.documentElement
  root.removeAttribute('data-window-blur')
  root.style.removeProperty('--window-blur-image')
  root.style.removeProperty('--window-blur-left')
  root.style.removeProperty('--window-blur-top')
  root.style.removeProperty('--window-blur-width')
  root.style.removeProperty('--window-blur-height')
  root.style.removeProperty('--window-blur-radius')
  blurOrigin = null
  blurMetrics = null
  blurWindowPos = null
}

/**
 * 按屏幕坐标摆放模糊层：层向左上各扩展出血量，覆盖「桌面 + 出血」的真实尺寸后摆回原位。
 * X11 下 CSS px 即物理像素，尺寸直接取快照尺寸，位置直接取窗口屏幕坐标。
 * 窗口被拖出快照覆盖的范围（例如拖到另一块显示器）时先隐藏旧背景，
 * 等主进程按新屏幕重新截屏再显示，避免露出错位的画面。
 * @returns 无返回值；没有快照时直接返回
 */
function layoutWindowBlur(): void {
  if (!blurOrigin || !blurMetrics) return
  const root = document.documentElement
  const { bleed, width, height } = blurMetrics
  const pos = currentWindowPos()
  const inside = isWindowInsideBlurCoverage(
    { x: pos.x, y: pos.y, width: pos.width, height: pos.height },
    {
      // blurOrigin 已包含出血：覆盖范围就是「显示器 + 四周出血」这一整块快照。
      left: blurOrigin.x,
      top: blurOrigin.y,
      right: blurOrigin.x + width + bleed * 2,
      bottom: blurOrigin.y + height + bleed * 2
    }
  )
  if (!inside) {
    root.removeAttribute('data-window-blur')
    return
  }
  // 窗口移动后按新的窗口位置对齐同一块桌面画面。
  root.setAttribute('data-window-blur', 'on')
  // 图层相对窗口定位：快照左上角 - 窗口左上角（窗口坐标即图层坐标系原点）。
  root.style.setProperty('--window-blur-left', `${blurOrigin.x - pos.x}px`)
  root.style.setProperty('--window-blur-top', `${blurOrigin.y - pos.y}px`)
  root.style.setProperty('--window-blur-width', `${width + bleed * 2}px`)
  root.style.setProperty('--window-blur-height', `${height + bleed * 2}px`)
}

/**
 * 解码并应用当前窗口的快照，清除指令立即生效。
 * @param _event 主进程下发快照的事件
 * @param payload 桌面快照或清除指令
 * @param token 区分异步解码任务的令牌
 * @returns 无返回值
 */
function updateWindowBlur(
  _event: Electron.IpcRendererEvent,
  payload: WindowBlurPayload | null,
  token: number
): void {
  latestBlurToken = token
  if (!payload) {
    clearWindowBlurStyles()
    ipcRenderer.send('window-blur-applied', token)
    return
  }
  const root = document.documentElement
  blurRadius = payload.radius

  // 先解码图片，确保窗口显示那一帧就带上模糊背景。
  const image = new Image()
  image.src = payload.image
  /**
   * 仅将尚未被替换的快照发布到文档，并启动窗口位置跟随。
   * @returns 无返回值
   */
  const apply = (): void => {
    // 过期任务仍确认完成，避免主进程等待超时。
    if (token !== latestBlurToken) {
      ipcRenderer.send('window-blur-applied', token)
      return
    }
    blurMetrics = {
      width: payload.backgroundWidth,
      height: payload.backgroundHeight,
      bleed: payload.bleed
    }
    // 主进程给出的是快照覆盖区域的左上角，背景直接摆在该屏幕位置。
    blurOrigin = { x: payload.originX, y: payload.originY }
    root.style.setProperty('--window-blur-image', `url("${payload.image}")`)
    root.style.setProperty('--window-blur-radius', `${blurRadius}px`)
    // 是否显示由 layoutWindowBlur 按覆盖范围决定：跨屏瞬间旧快照可能已不再覆盖窗口。
    layoutWindowBlur()
    startWindowBlurTracking()
    ipcRenderer.send('window-blur-applied', token)
  }
  // 解码失败也照常应用（图片本身可能仍可显示），避免主进程一直等待超时。
  image.decode().then(apply, apply)
}

ipcRenderer.on('update-window-blur', updateWindowBlur)
ipcRenderer.on(
  'update-window-blur-radius',
  /**
   * 同步当前快照和正在解码的下一张快照的模糊半径。
   * @param _event 主进程下发设置的事件
   * @param radius 最新模糊半径
   * @returns 无返回值
   */
  (_event, radius: number) => {
    // 已显示的快照直接复用现有图片。
    blurRadius = radius
    if (blurMetrics) {
      document.documentElement.style.setProperty('--window-blur-radius', `${radius}px`)
    }
  }
)

/**
 * 取窗口当前的屏幕位置与尺寸：优先用主进程推送的权威值，缺失时退回渲染层自身读数。
 * @returns 窗口的屏幕矩形（CSS px）
 */
function currentWindowPos(): { x: number; y: number; width: number; height: number } {
  if (blurWindowPos) return blurWindowPos
  return {
    x: window.screenX,
    y: window.screenY,
    width: window.innerWidth,
    height: window.innerHeight
  }
}

/**
 * 判断背景是否仍覆盖当前窗口。
 * @returns 窗口完整落在快照覆盖区域内时为 true
 */
function isBlurCovering(): boolean {
  if (!blurOrigin || !blurMetrics) return false
  const { bleed, width, height } = blurMetrics
  const pos = currentWindowPos()
  return isWindowInsideBlurCoverage(
    { x: pos.x, y: pos.y, width: pos.width, height: pos.height },
    {
      // blurOrigin 已包含出血：覆盖范围就是「显示器 + 四周出血」这一整块快照。
      left: blurOrigin.x,
      top: blurOrigin.y,
      right: blurOrigin.x + width + bleed * 2,
      bottom: blurOrigin.y + height + bleed * 2
    }
  )
}

// 主进程在每次窗口移动时推送真实位置：收到即铺放，不等下一帧，避免背景落后于窗口。
ipcRenderer.on(
  'update-window-blur-position',
  (_event, position: { x: number; y: number; width: number; height: number }) => {
    blurWindowPos = position
    if (!blurOrigin || !blurMetrics) return
    lastLayoutKey = ''
    layoutWindowBlur()
  }
)

/**
 * 逐帧检测窗口位置变化并重新铺放背景；X11 拖动不会派发 resize/move，只能主动轮询。
 * @returns 无返回值
 */
function followWindowBlur(): void {
  // 只有快照发布时才启动循环，清除后不再申请下一帧。
  if (!blurOrigin || !blurMetrics) return
  const pos = currentWindowPos()
  const key = `${pos.x},${pos.y},${pos.width},${pos.height},${isBlurCovering()}`
  if (key !== lastLayoutKey) {
    lastLayoutKey = key
    layoutWindowBlur()
  }
  layoutRaf = requestAnimationFrame(followWindowBlur)
}

/**
 * 立即按当前位置重新铺放背景（窗口尺寸变化后使用）。
 * @returns 无返回值
 */
function scheduleLayoutWindowBlur(): void {
  lastLayoutKey = ''
  layoutWindowBlur()
}

/**
 * 仅在主窗口或超级面板收到快照后跟随位置并上报尺寸与主题变化。
 * @returns 无返回值
 */
function startWindowBlurTracking(): void {
  if (process.platform !== 'linux' || !process.isMainFrame || blurListeners) return
  // 跨屏替换快照时复用同一组监听，独立浮层不会启动监听或逐帧轮询。
  blurListeners = new AbortController()
  const { signal } = blurListeners
  const theme = window.matchMedia('(prefers-color-scheme: dark)')
  /**
   * 通知主进程校正窗口位置并检查当前主题的叠色。
   * @returns 无返回值
   */
  const report = (): void => {
    ipcRenderer.send('window-blur:refresh', {
      width: window.innerWidth,
      height: window.innerHeight,
      dark: theme.matches
    })
  }
  window.addEventListener('resize', scheduleLayoutWindowBlur, { signal })
  window.addEventListener('focus', scheduleLayoutWindowBlur, { signal })
  window.addEventListener('resize', report, { signal })
  theme.addEventListener('change', report, { signal })
  layoutRaf = requestAnimationFrame(followWindowBlur)
}

// Linux 同样由宿主透明窗口承载明暗叠色，需要把叠色变量应用到页面根节点。
if (
  (process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux') &&
  process.isMainFrame
) {
  window.addEventListener(
    'DOMContentLoaded',
    () => {
      // 先订阅实时更新，避免延迟返回的初始化配置覆盖刚保存的颜色。
      let updated = false
      ipcRenderer.on('update-window-background', (_event, background) => {
        updated = true
        applyWindowBackground(background)
      })
      void ipcRenderer
        .invoke('get-window-background')
        .then((background) => {
          if (!updated) applyWindowBackground(background)
        })
        .catch((error) => console.error('读取窗口背景色失败:', error))
    },
    { once: true }
  )
}

const commands: CommandServiceClient = {
  /**
   * 查询统一搜索结果。
   * @param request 输入快照与版本
   * @returns 搜索结果
   */
  query: (request) => ipcRenderer.invoke('commands:query', request),
  /**
   * 推进取消版本，立即丢弃旧动态请求。
   * @param sessionId 会话身份
   * @param requestId 当前版本
   * @returns 无返回值
   */
  cancel: (sessionId, requestId) => ipcRenderer.send('commands:cancel', sessionId, requestId),
  /**
   * 释放已被展示层替换或丢弃的查询快照。
   * @param sessionId 会话身份
   * @param requestId 不再展示的查询身份
   * @returns 无返回值
   */
  releaseSearch: (sessionId, requestId) =>
    ipcRenderer.send('commands:release-search', sessionId, requestId),
  /**
   * 交由主进程校验并执行选择。
   * @param request 结果身份或固定项
   * @returns 执行结果
   */
  execute: (request) => ipcRenderer.invoke('commands:execute', request),
  /**
   * 获取主页显示状态。
   * @returns 历史与固定快照
   */
  getHome: () => ipcRenderer.invoke('commands:home'),
  /**
   * 获取设置操作需要的指令目录。
   * @returns 原始指令声明
   */
  getCatalog: () => ipcRenderer.invoke('commands:catalog'),
  /**
   * 更新推荐置顶状态。
   * @param operation 置顶动作
   * @returns 更新后的状态
   */
  recommendation: (operation) => ipcRenderer.invoke('commands:recommendation', operation),
  /**
   * 订阅按查询身份发布的单个动态分组增量。
   * @param callback 展示更新回调
   * @returns 解除订阅函数
   */
  onSearchUpdate: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, result): void => callback(result)
    ipcRenderer.on('commands:search-update', handler)
    return () => ipcRenderer.removeListener('commands:search-update', handler)
  },
  /**
   * 订阅主进程状态失效通知。
   * @param callback 刷新展示的回调
   * @returns 解除订阅函数
   */
  onStateChanged: (callback) => {
    const handler = (): void => callback()
    ipcRenderer.on('commands:state-changed', handler)
    return () => ipcRenderer.removeListener('commands:state-changed', handler)
  }
}

export interface Command {
  name: string
  path: string
  icon?: string
  type?: string
  subType?: string
  cmdType?: string
  originalName?: string
  persistedName?: string
}

export interface PluginUpdateCheckResult {
  success: boolean
  updateAvailable: boolean
  currentVersion?: string
  latestVersion?: string
  plugin?: {
    name: string
    version: string
    title?: string
    logo?: string
    updatedAt?: number
  }
  reason?: string
  error?: string
}

export interface PluginMarketDownloadProgress {
  pluginName: string
  taskId: string
  status: 'downloading' | 'installing' | 'success' | 'error' | 'cancelled'
  progress: number | null
  receivedBytes?: number
  totalBytes?: number
  error?: string
}

const api = {
  commands,
  /**
   * 提交超级面板项目操作。
   * @param operation 基于身份的文件夹或排序动作
   * @returns 更新列表与执行状态
   */
  mutateSuperPanelPinned: (
    operation: import('@shared/commandService').PanelMutation
  ): Promise<import('@shared/commandService').PanelMutationResult> =>
    ipcRenderer.invoke('super-panel:mutate-pinned', operation),
  getApps: () => ipcRenderer.invoke('get-apps'),
  getSystemSettings: () => ipcRenderer.invoke('get-system-settings'),
  isWindows: () => ipcRenderer.invoke('is-windows'),
  launch: (options: {
    path: string
    type?: 'direct' | 'plugin' | 'builtin' | 'file'
    featureCode?: string
    param?: any
    name?: string
    cmdType?: string
    confirmDialog?: any
    launchSource?: 'search' | 'global-shortcut' | 'super-panel' | 'scheduled-task'
  }) => ipcRenderer.invoke('launch', options),
  launchAsAdmin: (appPath: string, name?: string) =>
    ipcRenderer.invoke('launch-as-admin', appPath, name),
  /**
   * 领取休眠前保存的主窗口搜索状态。
   * @returns 待恢复的搜索状态或 null。
   */
  takeSleepingSearch: () => invokeIpcContract(windowContracts.takeSleepingSearch),
  mainSearchReady: () => ipcRenderer.send('main-search-ready'),
  hideWindow: () => ipcRenderer.send('hide-window'),
  resizeWindow: (height: number) => ipcRenderer.send('resize-window', height),
  /**
   * 同步主搜索外观弹窗状态，交由宿主控制失焦隐藏和应用快捷键。
   * @param editing 是否正在编辑指令外观
   * @returns 无返回值
   */
  floatingDialog: {
    /**
     * 请求主进程打开独立弹窗。
     * @param request 本次弹窗数据及标识。
     * @returns 无返回值。
     */
    open: (request) => ipcRenderer.send('floating-dialog:open', request),
    /**
     * 宿主切换上下文时取消当前弹窗。
     * @param id 要关闭的请求标识。
     * @returns 无返回值。
     */
    close: (id) => ipcRenderer.send('floating-dialog:host-close', id),
    /**
     * 报告宿主保存操作的完成状态。
     * @param result 对应请求的保存结果。
     * @returns 无返回值。
     */
    finishSubmit: (result) => ipcRenderer.send('floating-dialog:submit-result', result),
    /**
     * 订阅独立窗口的保存请求。
     * @param callback 接收外观草稿的回调。
     * @returns 解除本次订阅的函数。
     */
    onSubmit: (callback) => listenForFloatingOverlay('floating-dialog:host-submit', callback),
    /**
     * 订阅独立窗口的关闭结果。
     * @param callback 接收会话关闭信息的回调。
     * @returns 解除本次订阅的函数。
     */
    onClosed: (callback) => listenForFloatingOverlay('floating-dialog:closed', callback)
  } satisfies FloatingDialogHostBridge,
  updateLaunchContext: (context: {
    searchQuery: string
    pastedImage: string | null
    pastedFiles: Array<{ path: string; name: string; isDirectory: boolean }> | null
    pastedText: string | null
  }) => ipcRenderer.send('update-launch-context', context),
  /**
   * 查询主窗口的当前屏幕坐标。
   * @returns 窗口左上角坐标。
   */
  getWindowPosition: () => invokeIpcContract(windowContracts.getWindowPosition),
  setWindowPosition: (x: number, y: number) => ipcRenderer.send('set-window-position', x, y),
  setWindowSizeLock: (lock: boolean) => ipcRenderer.send('set-window-size-lock', lock),
  /**
   * 查询当前页面所在窗口的原生材质。
   * @returns 当前窗口材质。
   */
  getWindowMaterial: () => invokeIpcContract(windowContracts.getWindowMaterial),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  /**
   * 写入纯文本到系统剪贴板。
   * @param text 待复制的内容。
   * @returns 写入完成后结束的 Promise。
   * @throws 主进程写入失败时拒绝 Promise。
   */
  copyToClipboard: (text: string) =>
    invokeIpcContract(rendererClipboardContracts.copyToClipboard, text),
  openTerminal: (path: string) => ipcRenderer.invoke('open-terminal', path),
  getFinderPath: () => ipcRenderer.invoke('get-finder-path'),
  analyzeImage: (imagePath: string) => ipcRenderer.invoke('analyze-image', imagePath),
  /**
   * 读取剪贴板监听器最近捕获的内容。
   * @param timeLimit 可选的内容有效期，单位为毫秒。
   * @returns 有效期内的内容或 null。
   */
  getLastCopiedContent: (timeLimit?: number) =>
    invokeIpcContract(rendererClipboardContracts.getLastCopiedContent, timeLimit),
  getFrontmostApp: () => ipcRenderer.invoke('get-frontmost-app'),
  activateApp: (identifier: string, type?: 'name' | 'bundleId' | 'path') =>
    ipcRenderer.invoke('activate-app', identifier, type),
  revealInFinder: (filePath: string) => ipcRenderer.invoke('reveal-in-finder', filePath),
  showContextMenu: (menuItems: any[]) => ipcRenderer.invoke('show-context-menu', menuItems),
  /**
   * 请求主进程显示独立的 Glass 右键菜单。
   * @param menuItems 可序列化的菜单项。
   * @param options 可选的菜单锚点或右键屏幕坐标。
   * @returns 选择的菜单项 ID，取消时为 null。
   */
  showGlassContextMenu: (
    menuItems: GlassContextMenuItem[],
    options?: GlassContextMenuShowOptions
  ): Promise<string | null> => ipcRenderer.invoke('show-glass-context-menu', menuItems, options),
  /**
   * 请求立即关闭当前页面打开的独立菜单。
   * @param callerRequestId 可选的调用方请求序号，传入时仅取消该次打开。
   * @returns 菜单已关闭时返回 true 的 Promise。
   */
  closeGlassContextMenu: (callerRequestId?: number): Promise<boolean> =>
    ipcRenderer.invoke('close-glass-context-menu', callerRequestId),
  /**
   * 请求打开一个通用浮层会话。
   * @param request 调用方生成的会话 ID、锚点和载荷。
   * @returns 主进程是否接受请求。
   */
  openFloatingPopover: (request: FloatingPopoverOpenRequest): Promise<boolean> =>
    ipcRenderer.invoke('floating-popover:open', request),
  /**
   * 将最新载荷同步给当前浮层会话。
   * @param sessionId 调用方会话 ID。
   * @param payload 更新后的组件载荷。
   * @param anchor 可选的调用方视口锚点。
   * @returns 主进程是否接收更新。
   */
  syncFloatingPopover: (
    sessionId: string,
    payload: FloatingPopoverPayload,
    anchor?: FloatingPopoverAnchor
  ): Promise<boolean> => ipcRenderer.invoke('floating-popover:sync', sessionId, payload, anchor),
  /**
   * 从调用方关闭当前浮层会话。
   * @param sessionId 调用方会话 ID。
   * @returns 主进程是否关闭了该会话。
   */
  closeFloatingPopover: (sessionId: string): Promise<boolean> =>
    ipcRenderer.invoke('floating-popover:close', sessionId),
  /**
   * 订阅属于调用方的浮层更新和关闭事件。
   * @param callback 接收会话事件的函数。
   * @returns 解绑函数。
   */
  onFloatingPopoverEvent: (callback: (event: FloatingPopoverCallerEvent) => void) =>
    listenForFloatingOverlay('floating-popover:event', callback),
  /**
   * 在独立浮层页面接收待展示的内容。
   * @param callback 接收会话打开请求的函数。
   * @returns 解绑函数。
   */
  onFloatingPopoverOpen: (callback: (data: FloatingPopoverWindowOpen) => void) =>
    listenForFloatingOverlay('floating-popover:window-open', callback),
  /**
   * 在独立浮层页面接收调用方同步的载荷。
   * @param callback 接收会话更新的函数。
   * @returns 解绑函数。
   */
  onFloatingPopoverSync: (callback: (data: FloatingPopoverWindowSync) => void) =>
    listenForFloatingOverlay('floating-popover:window-sync', callback),
  /**
   * 订阅组件浮层的首次定位与展开方向。
   * @param callback 接收定位消息的函数。
   * @returns 解绑函数。
   */
  /**
   * 订阅组件浮层的退出动画通知。
   * @param callback 接收退出方向和时长的函数。
   * @returns 解绑函数。
   */
  /**
   * 在隐藏动画后清理独立浮层页面。
   * @param callback 接收需清理会话 ID 的函数。
   * @returns 解绑函数。
   */
  onFloatingPopoverReset: (callback: (sessionId: string) => void) =>
    listenForFloatingOverlay('floating-popover:reset', callback),
  /**
   * 上报浮层页面的测量尺寸。
   * @param data 浮层窗口会话 ID 和测量尺寸。
   * @returns 无返回值。
   */
  sendFloatingPopoverReady: (data: FloatingPopoverReady): void =>
    ipcRenderer.send('floating-popover:ready', data),
  /**
   * 将浮层用户输入转发给当前调用方。
   * @param data 浮层窗口会话 ID 和当前值。
   * @returns 无返回值。
   */
  sendFloatingPopoverUpdate: (data: FloatingPopoverUpdate): void =>
    ipcRenderer.send('floating-popover:update', data),
  /**
   * 请求结束当前浮层窗口会话。
   * @param data 浮层窗口会话 ID 和关闭原因。
   * @returns 无返回值。
   */
  sendFloatingPopoverClose: (data: FloatingPopoverClose): void =>
    ipcRenderer.send('floating-popover:window-close', data),
  /**
   * 请求主进程展示非阻塞全局 Toast 提示。
   * @param message 提示文案。
   * @param options 可选的语义类型、持续时长与位置。
   * @returns 提交展示后返回是否成功。
   */
  showToast: (
    message: string,
    options?: {
      type?: 'info' | 'success' | 'warning' | 'error'
      duration?: number
      position?: 'top' | 'bottom'
    }
  ): Promise<boolean> => ipcRenderer.invoke('show-toast', { ...options, message }),
  /**
   * 订阅弹窗菜单内容。
   * @param callback 接收菜单打开请求的函数。
   * @returns 解绑函数。
   */
  onContextMenuOpen: (callback: (data: ContextMenuOpen) => void) =>
    listenForFloatingOverlay('context-menu:open', callback),
  /**
   * 订阅菜单窗口隐藏后的状态重置通知。
   * @param callback 清理上一次菜单状态的函数。
   * @returns 解绑函数。
   */
  onContextMenuReset: (callback: () => void): (() => void) =>
    listenForFloatingOverlay<void>('context-menu:reset', callback),
  /**
   * 订阅当前层的定位完成及键盘进入消息。
   * @param callback 接收菜单显示状态的函数。
   * @returns 解绑函数。
   */
  onContextMenuPositioned: (callback: (data: ContextMenuPositioned) => void) =>
    listenForFloatingOverlay('context-menu:positioned', callback),
  /**
   * 订阅菜单层的退出动画通知。
   * @param callback 接收退出方向和时长的函数。
   * @returns 解绑函数。
   */
  /**
   * 订阅子菜单的展开状态，以同步父条目的高亮和无障碍属性。
   * @param callback 接收当前展开条目索引的函数。
   * @returns 解绑函数。
   */
  onContextMenuSubmenuState: (callback: (data: ContextMenuSubmenuState) => void) =>
    listenForFloatingOverlay('context-menu:submenu-state', callback),
  /**
   * 提交当前层菜单的测量结果。
   * @param data 菜单面板的实际尺寸。
   * @returns 无返回值。
   */
  sendContextMenuReady: (data: ContextMenuReady): void =>
    ipcRenderer.send('context-menu:ready', data),
  /**
   * 请求在父菜单旁打开独立的子菜单窗口。
   * @param data 子菜单条目、父条目边界及键盘进入选项。
   * @returns 无返回值。
   */
  sendContextMenuOpenSubmenu: (data: ContextMenuOpenSubmenu): void =>
    ipcRenderer.send('context-menu:open-submenu', data),
  /**
   * 通知主进程收起当前层之后的子菜单。
   * @param data 当前层标识及是否保留指针跨窗的宽限时间。
   * @returns 无返回值。
   */
  sendContextMenuCloseSubmenus: (data: ContextMenuCloseSubmenus): void =>
    ipcRenderer.send('context-menu:close-submenus', data),
  /**
   * 通知主进程指针已到达菜单窗口，以取消待处理的收起操作。
   * @param data 指针所在层级的请求标识。
   * @returns 无返回值。
   */
  sendContextMenuSubmenuEnter: (data: ContextMenuRequest): void =>
    ipcRenderer.send('context-menu:submenu-enter', data),
  /**
   * 提交选中的叶子菜单项。
   * @param data 请求序号和条目 ID。
   * @returns 无返回值。
   */
  sendContextMenuSelect: (data: ContextMenuSelect): void =>
    ipcRenderer.send('context-menu:select', data),
  /**
   * 通知主进程关闭当前菜单。
   * @param data 层级标识及关闭范围和焦点恢复选项。
   * @returns 无返回值。
   */
  sendContextMenuClose: (data: ContextMenuClose): void =>
    ipcRenderer.send('context-menu:close', data),
  getAllPlugins: () => ipcRenderer.invoke('get-all-plugins'),
  getDisabledPlugins: () => ipcRenderer.invoke('get-disabled-plugins'),
  setPluginMainPushEnabled: (pluginName: string, enabled: boolean) =>
    ipcRenderer.invoke('set-plugin-main-push-enabled', pluginName, enabled),
  killPluginAndReturn: (pluginPath: string, options?: { mainWindowOnly?: boolean }) =>
    ipcRenderer.invoke('kill-plugin-and-return', pluginPath, options),
  pluginUpdates: {
    /**
     * 检查当前插件是否存在市场新版本。
     * @param pluginName 当前插件名称
     * @param pluginPath 当前插件物理路径
     * @returns 更新检查结果
     */
    check: (pluginName: string, pluginPath: string): Promise<PluginUpdateCheckResult> =>
      ipcRenderer.invoke('check-plugin-update', pluginName, pluginPath),
    /**
     * 从插件市场升级指定插件。
     * @param pluginName 需要升级的插件名称
     * @param pluginPath 当前插件物理路径
     * @returns 安装结果
     */
    upgrade: (pluginName: string, pluginPath: string): Promise<any> =>
      ipcRenderer.invoke('upgrade-plugin-from-market', pluginName, pluginPath),
    /**
     * 打开指定插件的市场详情页。
     * @param pluginName 需要查看的插件名称
     * @returns 打开结果
     */
    openMarket: (pluginName: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('open-plugin-market-detail', pluginName),
    /**
     * 监听当前窗口发起的市场升级进度。
     * @param callback 接收下载和安装进度的回调函数
     * @returns 用于移除监听器的清理函数
     */
    onProgress: (callback: (payload: PluginMarketDownloadProgress) => void): (() => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: PluginMarketDownloadProgress
      ): void => callback(payload)
      ipcRenderer.on('plugin-market-download-progress', handler)
      return (): void => {
        ipcRenderer.removeListener('plugin-market-download-progress', handler)
      }
    }
  },
  // mainPush 功能
  queryMainPush: (pluginPath: string, featureCode: string, queryData: any) =>
    ipcRenderer.invoke('query-main-push', pluginPath, featureCode, queryData),
  selectMainPush: (pluginPath: string, featureCode: string, selectData: any) =>
    ipcRenderer.invoke('select-main-push', pluginPath, featureCode, selectData),
  sendInputEvent: (event: any) => ipcRenderer.invoke('send-input-event', event),
  openSettings: () => ipcRenderer.send('open-settings'),
  // 历史记录管理
  removeFromHistory: (appPath: string, featureCode?: string, name?: string) =>
    ipcRenderer.invoke('remove-from-history', appPath, featureCode, name),
  // 固定应用管理
  pinApp: (app: any) => ipcRenderer.invoke('pin-app', app),
  unpinApp: (appPath: string, featureCode?: string, name?: string) =>
    ipcRenderer.invoke('unpin-app', appPath, featureCode, name),
  updatePinnedOrder: (newOrder: any[]) => ipcRenderer.invoke('update-pinned-order', newOrder),
  hidePlugin: () => ipcRenderer.send('hide-plugin'),
  onContextMenuCommand: (callback: (command: string) => void) => {
    const handler = (_event: any, command: string): void => callback(command)
    ipcRenderer.on('context-menu-command', handler)
    return (): void => {
      ipcRenderer.removeListener('context-menu-command', handler)
    }
  },
  /**
   * 恢复搜索页输入，并按需在渲染帧之后通知 Windows 显示画面。
   * @param callback 处理前台窗口上下文并恢复搜索布局和焦点。
   * @returns 无返回值。
   */
  onFocusSearch: (
    callback: (
      windowInfo?: {
        app: string
        bundleId?: string
        pid?: number
        title?: string
        x?: number
        y?: number
        width?: number
        height?: number
        appPath?: string
        className?: string
        hwnd?: number
      } | null,
      input?: MainSearchInput
    ) => void | Promise<void>
  ) => {
    /**
     * 在输入恢复、尺寸请求和后续绘制之后回执本次唤出。
     * @param _event IPC 通知事件。
     * @param windowInfo 唤出前的活动窗口信息。
     * @param revealRequest 需要等待画面时携带的唤出编号。
     * @param input 显式搜索输入，普通唤出不传。
     * @returns 处理完成后结束的 Promise。
     */
    ipcRenderer.on(
      'focus-search',
      async (_event, windowInfo, revealRequest?: number, input?: MainSearchInput) => {
        const preparation = callback(windowInfo, input)
        if (revealRequest === undefined) return
        await preparation

        // 给搜索结果和窗口尺寸留出两次绘制机会，避免单帧回执露出旧内容。
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => ipcRenderer.send('main-search-frame-ready', revealRequest))
          })
        })
      }
    )
  },
  onBackToSearch: (callback: () => void) => {
    ipcRenderer.on('back-to-search', callback)
  },
  onRedirectSearch: (callback: (data: { cmdName: string; payload?: any }) => void) => {
    ipcRenderer.on('redirect-search', (_event, data) => callback(data))
  },
  onPluginOpened: (
    callback: (plugin: {
      name: string
      logo: string
      path: string
      sourceType?: 'open_source' | 'closed_source'
    }) => void
  ) => {
    ipcRenderer.on('plugin-opened', (_event, plugin) => callback(plugin))
  },
  onPluginLoaded: (callback: (plugin: { name: string; path: string }) => void) => {
    ipcRenderer.on('plugin-loaded', (_event, plugin) => callback(plugin))
  },
  onPluginClosed: (callback: () => void) => {
    ipcRenderer.on('plugin-closed', callback)
  },
  onWindowInfoChanged: (
    callback: (windowInfo: {
      app: string
      bundleId?: string
      pid?: number
      title?: string
      x?: number
      y?: number
      width?: number
      height?: number
      appPath?: string
      timestamp?: number
      className?: string
      hwnd?: number
    }) => void
  ) => {
    ipcRenderer.on('window-info-changed', (_event, windowInfo) => callback(windowInfo))
  },
  onPluginsChanged: (callback: () => void) => {
    ipcRenderer.on('plugins-changed', callback)
  },
  onAppsChanged: (callback: () => void) => {
    ipcRenderer.on('apps-changed', callback)
  },
  onLocalShortcutsChanged: (callback: () => void) => {
    ipcRenderer.on('local-shortcuts-changed', callback)
  },
  onCommandAliasesChanged: (callback: () => void) => {
    ipcRenderer.on('command-aliases-changed', callback)
  },
  /**
   * 订阅主进程在唤起窗口前确定的插件启动状态。
   * @param callback 接收进入行为和搜索词的宿主回调
   * @returns 无返回值
   */
  onShowPluginPlaceholder: (callback: (state: PluginMainWindowLaunchState) => void) => {
    // 只转交启动数据，避免将 Electron 事件对象暴露给渲染页面。
    ipcRenderer.on('show-plugin-placeholder', (_event, state) => callback(state))
  },
  onShowSettings: (callback: () => void) => {
    ipcRenderer.on('show-settings', callback)
  },
  onAppLaunched: (callback: () => void) => {
    ipcRenderer.on('app-launched', callback)
  },
  onHistoryChanged: (callback: () => void) => {
    ipcRenderer.on('history-changed', callback)
  },
  onPinnedChanged: (callback: () => void) => {
    ipcRenderer.on('pinned-changed', callback)
  },
  onSuperPanelPinnedChanged: (callback: () => void) => {
    ipcRenderer.on('super-panel-pinned-changed', callback)
  },
  onDisabledCommandsChanged: (callback: () => void) => {
    ipcRenderer.on('disabled-commands-changed', callback)
  },
  onUpdatePlaceholder: (callback: (placeholder: string) => void) => {
    ipcRenderer.on('update-placeholder', (_event, placeholder) => callback(placeholder))
  },
  onUpdateAvatar: (callback: (avatar: string) => void) => {
    ipcRenderer.on('update-avatar', (_event, avatar) => callback(avatar))
  },
  /**
   * 监听主搜索窗口壁纸的实时配置更新。
   * @param callback 接收已规范化壁纸配置的回调函数
   * @returns 用于移除监听器的清理函数
   */
  onUpdateSearchWallpaper: (
    callback: (wallpaper: SearchWallpaperConfig | null) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      wallpaper: SearchWallpaperConfig | null
    ): void => callback(wallpaper)
    ipcRenderer.on('update-search-wallpaper', handler)
    return (): void => {
      ipcRenderer.removeListener('update-search-wallpaper', handler)
    }
  },
  /**
   * 监听带插件身份的 AI 请求状态变化。
   * @param callback 接收插件级状态变化的回调
   * @returns 无返回值
   */
  onAiStatusChanged: (callback: (change: AiRequestStatusChange) => void): void => {
    ipcRenderer.on('ai-status-changed', (_event, change) => callback(change))
  },
  onUpdateAutoPaste: (callback: (autoPaste: string) => void) => {
    ipcRenderer.on('update-auto-paste', (_event, autoPaste) => callback(autoPaste))
  },
  onUpdateAutoClear: (callback: (autoClear: string) => void) => {
    ipcRenderer.on('update-auto-clear', (_event, autoClear) => callback(autoClear))
  },
  onUpdateShowRecentInSearch: (callback: (showRecentInSearch: boolean) => void) => {
    ipcRenderer.on('update-show-recent-in-search', (_event, showRecentInSearch) =>
      callback(showRecentInSearch)
    )
  },
  onUpdateMatchRecommendation: (callback: (showMatchRecommendation: boolean) => void) => {
    ipcRenderer.on('update-match-recommendation', (_event, showMatchRecommendation) =>
      callback(showMatchRecommendation)
    )
  },
  onUpdateRecentRows: (callback: (rows: number) => void) => {
    ipcRenderer.on('update-recent-rows', (_event, rows) => callback(rows))
  },
  onUpdatePinnedRows: (callback: (rows: number) => void) => {
    ipcRenderer.on('update-pinned-rows', (_event, rows) => callback(rows))
  },
  onUpdateTabTarget: (callback: (target: string) => void) => {
    ipcRenderer.on('update-tab-target', (_event, target) => callback(target))
  },
  onUpdateTabKeyFunction: (callback: (mode: 'navigate' | 'target-command') => void) => {
    ipcRenderer.on('update-tab-key-function', (_event, mode) => callback(mode))
  },
  onUpdateSpaceOpenCommand: (callback: (enabled: boolean) => void) => {
    ipcRenderer.on('update-space-open-command', (_event, enabled) => callback(enabled))
  },
  onUpdateFloatingBallDoubleClickCommand: (callback: (command: string) => void) => {
    ipcRenderer.on('update-floating-ball-double-click-command', (_event, command) =>
      callback(command)
    )
  },
  onUpdateSearchMode: (callback: (mode: string) => void) => {
    ipcRenderer.on('update-search-mode', (_event, mode) => callback(mode))
  },
  /**
   * 订阅主进程已占用的列表数字键并请求初始快照。
   * @param callback 接收按修饰键分组的占用数字。
   * @returns 移除本次订阅的函数。
   */
  onReservedQuickLaunchDigits: (callback: (digits: ReservedQuickLaunchDigits) => void) => {
    /**
     * 仅转发快捷键占用状态。
     * @param _event 主进程消息事件。
     * @param digits 各修饰键已占用的数字。
     * @returns 无返回值。
     */
    const handler = (_event: Electron.IpcRendererEvent, digits: ReservedQuickLaunchDigits): void =>
      callback(digits)
    // 初始值和注册变更使用相同通道，避免异步初始值覆盖后续变更。
    ipcRenderer.on('reserved-quick-launch-digits', handler)
    ipcRenderer.send('request-reserved-quick-launch-digits')
    /**
     * 随搜索页卸载解除订阅。
     * @returns 无返回值。
     */
    return (): void => {
      ipcRenderer.removeListener('reserved-quick-launch-digits', handler)
    }
  },
  /**
   * 订阅宿主主搜索偏好的实时更新。
   * @param callback 接收完整偏好快照的回调。
   * @returns 移除此订阅的清理函数。
   */
  onUpdateSearchPreferences: (callback: (preferences: SearchPreferences) => void): (() => void) => {
    /**
     * 转发搜索偏好快照，隔离原生 IPC 事件。
     * @param _event Electron 发出的 IPC 事件。
     * @param preferences 已规范化的搜索偏好。
     * @returns 无返回值。
     */
    const handler = (_event: Electron.IpcRendererEvent, preferences: SearchPreferences): void => {
      callback(preferences)
    }
    // 订阅和解绑使用同一个函数引用。
    ipcRenderer.on('update-search-preferences', handler)
    /**
     * 清理此次注册的搜索偏好监听。
     * @returns 无返回值。
     */
    return (): void => {
      ipcRenderer.removeListener('update-search-preferences', handler)
    }
  },
  /**
   * 监听宿主的主色变化。
   * @param callback 接收主色和可选自定义色的回调函数。
   * @returns 用于移除本次监听的清理函数。
   */
  onUpdatePrimaryColor: (
    callback: (data: { primaryColor: string; customColor?: string }) => void
  ): (() => void) => {
    /**
     * 将主色数据传给渲染进程回调。
     * @param _event IPC 事件，仅在预加载侧使用。
     * @param data 更新后的主色和可选自定义色。
     * @returns 无返回值。
     */
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)

    // 保留同一处理函数的引用，以便调用方清理自己的订阅。
    ipcRenderer.on('update-primary-color', handler)
    /**
     * 移除本次注册的主色监听。
     * @returns 无返回值。
     */
    return (): void => {
      ipcRenderer.removeListener('update-primary-color', handler)
    }
  },
  onUpdateAcrylicOpacity: (
    callback: (data: { lightOpacity: number; darkOpacity: number }) => void
  ) => {
    ipcRenderer.on('update-acrylic-opacity', (_event, data) => callback(data))
  },
  /**
   * 监听主窗口顶部栏密度的实时变化。
   * @param callback 接收紧凑模式开关的回调函数。
   * @returns 用于移除监听器的清理函数。
   */
  onUpdateCompactMainWindowHeader: (callback: (enabled: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, enabled: boolean): void => callback(enabled)
    ipcRenderer.on('update-compact-main-window-header', handler)
    return (): void => {
      ipcRenderer.removeListener('update-compact-main-window-header', handler)
    }
  },
  /**
   * 监听插件内 ESC 直接隐藏设置的实时变化。
   * @param callback 接收开关状态的回调函数。
   * @returns 用于移除监听器的清理函数。
   */
  onUpdateHideMainWindowOnPluginEsc: (callback: (enabled: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, enabled: boolean): void => callback(enabled)
    ipcRenderer.on('update-hide-main-window-on-plugin-esc', handler)
    return (): void => {
      ipcRenderer.removeListener('update-hide-main-window-on-plugin-esc', handler)
    }
  },
  onIpcLaunch: (
    callback: (options: {
      path: string
      type?: 'app' | 'direct' | 'plugin' | 'builtin' | 'file'
      featureCode?: string
      param?: any
      name?: string
      cmdType?: string
    }) => void
  ) => {
    ipcRenderer.on('ipc-launch', (_event, options) => callback(options))
  },
  openPluginDevTools: () => ipcRenderer.invoke('open-plugin-devtools'),
  detachPlugin: () => ipcRenderer.invoke('detach-plugin'),
  // 快捷键相关
  updateShortcut: (shortcut: string) => ipcRenderer.invoke('update-shortcut', shortcut),
  getCurrentShortcut: () => ipcRenderer.invoke('get-current-shortcut'),
  registerGlobalShortcut: (
    shortcut: string,
    target: string,
    autoCopy?: boolean,
    preScreenshotOptimization?: boolean
  ) =>
    ipcRenderer.invoke(
      'register-global-shortcut',
      shortcut,
      target,
      autoCopy,
      preScreenshotOptimization
    ),
  unregisterGlobalShortcut: (shortcut: string) =>
    ipcRenderer.invoke('unregister-global-shortcut', shortcut),
  updateGlobalShortcutConfig: (
    shortcut: string,
    config: { autoCopy: boolean; preScreenshotOptimization: boolean }
  ) => ipcRenderer.invoke('update-global-shortcut-config', shortcut, config),
  // 快捷键录制（临时注册，触发后自动注销）
  startHotkeyRecording: () => ipcRenderer.invoke('start-hotkey-recording'),
  /**
   * 监听主进程捕获到的录制快捷键事件。
   *
   * @param callback 接收快捷键字符串的回调函数。
   * @returns 移除当前快捷键录制监听器的取消订阅函数。
   */
  onHotkeyRecorded: (callback: (shortcut: string) => void): (() => void) => {
    // 包装独立监听器引用，以便组件卸载时精确移除避免累计泄漏。
    const listener = (_event: Electron.IpcRendererEvent, shortcut: string): void => {
      callback(shortcut)
    }
    ipcRenderer.on('hotkey-recorded', listener)
    return () => {
      ipcRenderer.removeListener('hotkey-recorded', listener)
    }
  },
  // 子输入框相关
  notifySubInputChange: (text: string) => ipcRenderer.send('notify-sub-input-change', text),
  setSubInputValue: (text: string) => ipcRenderer.invoke('set-sub-input-value', text),
  onSetSubInputValue: (callback: (text: string) => void) => {
    ipcRenderer.on('set-sub-input-value', (_event, text) => callback(text))
  },
  onFocusSubInput: (callback: () => void) => {
    ipcRenderer.on('focus-sub-input', callback)
  },
  onSelectSubInput: (callback: () => void) => {
    ipcRenderer.on('select-sub-input', callback)
  },
  onUpdateSubInputPlaceholder: (
    callback: (data: { pluginPath: string; placeholder: string }) => void
  ) => {
    ipcRenderer.on('update-sub-input-placeholder', (_event, data) => callback(data))
  },
  onUpdateSubInputVisible: (callback: (visible: boolean) => void) => {
    ipcRenderer.on('update-sub-input-visible', (_event, visible) => callback(visible))
  },
  // 数据库相关（主程序专用，直接操作 ZTOOLS 命名空间）
  dbPut: (key: string, data: any) => ipcRenderer.invoke('ztools:db-put', key, data),
  dbGet: (key: string) => ipcRenderer.invoke('ztools:db-get', key),
  // 软件更新
  updater: {
    checkUpdate: () => ipcRenderer.invoke('updater:check-update'),
    showUpdateWindow: () => ipcRenderer.invoke('updater:show-update-window'),
    startUpdate: (sourceID?: number) => ipcRenderer.invoke('updater:start-update', sourceID),
    /**
     * 取消当前正在进行的应用更新下载。
     * @returns 主进程确认下载已停止后的结果。
     */
    cancelUpdate: () => ipcRenderer.invoke('updater:cancel-update'),
    openDownloadSource: (sourceID: number) =>
      ipcRenderer.invoke('updater:open-download-source', sourceID),
    installDownloadedUpdate: () => ipcRenderer.invoke('updater:install-downloaded-update'),
    getDownloadStatus: () => ipcRenderer.invoke('updater:get-download-status')
  },
  onUpdateAvailable: (callback: (data: { version: string; changelog: string }) => void) => {
    ipcRenderer.on('update-available', (_event, data) => callback(data))
  },
  /**
   * 监听自动检查更新开关变化。
   * @param callback 接收最新开关状态的回调函数
   * @returns 用于移除当前监听器的清理函数
   */
  onAutoCheckUpdateChanged: (callback: (enabled: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, enabled: boolean): void => callback(enabled)
    ipcRenderer.on('auto-check-update-changed', handler)
    return (): void => {
      ipcRenderer.removeListener('auto-check-update-changed', handler)
    }
  },
  onUpdateDownloaded: (callback: (data: { version: string; changelog: string }) => void) => {
    ipcRenderer.on('update-downloaded', (_event, data) => callback(data))
  },
  onUpdateDownloadStart: (callback: (data: { version: string }) => void) => {
    ipcRenderer.on('update-download-start', (_event, data) => callback(data))
  },
  onUpdateDownloadFailed: (callback: (data: { error: string }) => void) => {
    ipcRenderer.on('update-download-failed', (_event, data) => callback(data))
  },
  // 获取系统平台 (darwin, win32, linux)
  getPlatform: () => ipcRenderer.sendSync('get-platform'),
  // 上次匹配状态管理
  getLastMatchState: () => ipcRenderer.invoke('get-last-match-state'),
  restoreLastMatch: () => ipcRenderer.invoke('restore-last-match'),
  // 使用统计管理
  getUsageStats: () => ipcRenderer.invoke('get-usage-stats'),
  // 本地启动管理
  localShortcuts: {
    getAll: () => ipcRenderer.invoke('local-shortcuts:get-all'),
    add: (type: 'file' | 'folder' | 'scan') => ipcRenderer.invoke('local-shortcuts:add', type),
    delete: (id: string) => ipcRenderer.invoke('local-shortcuts:delete', id),
    deleteWhenNotExist: () => ipcRenderer.invoke('local-shortcuts:delete-when-not-exist'),
    open: (path: string) => ipcRenderer.invoke('local-shortcuts:open', path),
    updateAlias: (id: string, alias: string) =>
      ipcRenderer.invoke('local-shortcuts:update-alias', id, alias),
    // 手动重新扫描单个扫描范围，返回本次读取状态
    rescan: (id: string) => ipcRenderer.invoke('local-shortcuts:rescan', id),
    // 请求主进程后台校验所有扫描范围签名
    verifyScanScopes: () => ipcRenderer.invoke('local-shortcuts:verify-scan-scopes')
  },
  // 文件系统检查（异步，通过主进程）
  checkFilePaths: (paths: string[]) => ipcRenderer.invoke('check-file-paths', paths),
  // 获取拖放文件的路径（Electron webUtils）
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  // 超级面板相关
  onSuperPanelData: (
    callback: (data: {
      type: string
      commands?: any[]
      results?: any[]
      snapshot?: PanelSearchSnapshot
      clipboardContent?: any
    }) => void
  ) => {
    ipcRenderer.on('super-panel-data', (_event, data) => callback(data))
  },
  /**
   * 执行面板当前展示项，查询快照独立于可持久化的指令数据。
   * @param command 所选指令
   * @param snapshot 所选项所属的展示快照
   * @returns 启动结果
   */
  superPanelLaunch: (command: any, snapshot?: PanelSearchSnapshot) =>
    ipcRenderer.invoke('super-panel:launch', command, snapshot),
  /**
   * 页面替换结果后释放不再展示的面板查询。
   * @param snapshot 被替换的展示快照
   * @returns 无返回值
   */
  superPanelReleaseSearch: (snapshot: PanelSearchSnapshot) =>
    ipcRenderer.send('super-panel:release-search', snapshot),
  superPanelReady: () => ipcRenderer.send('super-panel:ready'),
  superPanelShowPinned: () => ipcRenderer.send('super-panel:show-pinned'),
  superPanelShowMainWindow: () => ipcRenderer.send('super-panel:show-main-window'),
  // 悬浮球
  floatingBall: {
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('floating-ball:set-enabled', enabled),
    getEnabled: () => ipcRenderer.invoke('floating-ball:get-enabled')
  },
  onFloatingBallDoubleClickCommand: (callback: (command: string) => void) => {
    ipcRenderer.on('floating-ball-double-click-command', (_event, command) => callback(command))
  },
  updateSuperPanelPinnedOrder: (commands: any[]) =>
    ipcRenderer.invoke('super-panel:update-pinned-order', commands),
  unpinSuperPanelCommand: (path: string, featureCode?: string) =>
    ipcRenderer.invoke('super-panel:unpin-command', path, featureCode),
  pinToSuperPanel: (command: any) => ipcRenderer.invoke('super-panel:pin-command', command),
  getSuperPanelPinned: () => ipcRenderer.invoke('super-panel:get-pinned'),
  superPanelAddBlockedApp: () => ipcRenderer.invoke('super-panel:add-blocked-app'),
  // 超级面板窗口匹配
  superPanelGetFileLocationWindows: () =>
    ipcRenderer.invoke('super-panel:get-file-location-windows'),
  superPanelIsFileLocationWindow: (hwnd: number) =>
    ipcRenderer.invoke('super-panel:is-file-location-window', hwnd),
  superPanelSetFileLocationAddressBar: (target: number | FileLocationWindowInfo, address: string) =>
    ipcRenderer.invoke('super-panel:set-file-location-address-bar', target, address),
  superPanelSearchWindowCommands: (windowInfo: SuperPanelWindowInfo) =>
    ipcRenderer.invoke('super-panel:search-window-commands', windowInfo),
  onSuperPanelWindowCommandsData: (
    callback: (data: { results: any[]; snapshot?: PanelSearchSnapshot }) => void
  ) => {
    ipcRenderer.on('super-panel-window-commands-data', (_event, data) => callback(data))
  },
  onSuperPanelTranslation: (callback: (data: { text: string; sourceText?: string }) => void) => {
    ipcRenderer.on('super-panel-translation', (_event, data) => callback(data))
  }
}

contextBridge.exposeInMainWorld('ztools', api)

// 为标题栏暴露 electron API
contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    send: (channel: string, ...args: any[]): void => ipcRenderer.send(channel, ...args),
    on: (channel: string, callback: (...args: any[]) => void): (() => void) => {
      const subscription = (_event: any, ...args: any[]): void => callback(...args)
      ipcRenderer.on(channel, subscription)
      return (): void => {
        ipcRenderer.removeListener(channel, subscription)
      }
    }
  }
})

// TypeScript 类型定义
type SuperPanelWindowInfo = {
  platform?: 'win32' | 'darwin'
  kind?: 'windows-explorer' | 'windows-file-dialog' | 'mac-finder' | 'mac-file-dialog'
  preciseTarget?: boolean
  app?: string
  title?: string
  className?: string
  hwnd?: number
  windowId?: number
  finderId?: number
  bundleId?: string
  pid?: number
  path?: string
  url?: string
  axRole?: string
  axSubrole?: string
}

type FileLocationWindowInfo = SuperPanelWindowInfo

declare global {
  interface Window {
    electron: {
      ipcRenderer: {
        send: (channel: string, ...args: any[]) => void
        on: (channel: string, callback: (...args: any[]) => void) => () => void
      }
    }
    ztools: GlassContextMenuBridge & {
      commands: CommandServiceClient
      mutateSuperPanelPinned: (
        operation: import('@shared/commandService').PanelMutation
      ) => Promise<import('@shared/commandService').PanelMutationResult>
      getApps: () => Promise<Command[]>
      getSystemSettings: () => Promise<any[]>
      isWindows: () => Promise<boolean>
      launch: (options: {
        path: string
        type?: 'direct' | 'plugin' | 'builtin' | 'file'
        featureCode?: string
        param?: any
        name?: string
        cmdType?: string
        confirmDialog?: any
        launchSource?: 'search' | 'global-shortcut' | 'super-panel' | 'scheduled-task'
      }) => Promise<void>
      takeSleepingSearch: () => Promise<import('@shared/mainWindowSleep').SleepingSearch | null>
      mainSearchReady: () => void
      hideWindow: () => void
      resizeWindow: (height: number) => void
      floatingDialog: FloatingDialogHostBridge
      onUpdateCompactMainWindowHeader: (callback: (enabled: boolean) => void) => () => void
      onUpdateSearchPreferences: (callback: (preferences: SearchPreferences) => void) => () => void
      onReservedQuickLaunchDigits: (
        callback: (digits: ReservedQuickLaunchDigits) => void
      ) => () => void
      onUpdateHideMainWindowOnPluginEsc: (callback: (enabled: boolean) => void) => () => void
      updateLaunchContext: (context: {
        searchQuery: string
        pastedImage: string | null
        pastedFiles: Array<{ path: string; name: string; isDirectory: boolean }> | null
        pastedText: string | null
      }) => void
      getWindowMaterial: () => Promise<'acrylic' | 'none'>
      openExternal: (url: string) => Promise<void>
      copyToClipboard: (text: string) => Promise<void>
      openTerminal: (path: string) => Promise<void>
      getFinderPath: () => Promise<string | null>
      getLastCopiedText: (timeLimit: number) => Promise<string | null>
      getFrontmostApp: () => Promise<{
        name: string
        bundleId: string
        path: string
      } | null>
      activateApp: (
        identifier: string,
        type?: 'name' | 'bundleId' | 'path'
      ) => Promise<{ success: boolean; error?: string }>
      revealInFinder: (filePath: string) => Promise<void>
      showContextMenu: (menuItems: any[]) => Promise<void>
      getAllPlugins: () => Promise<any[]>
      getDisabledPlugins: () => Promise<string[]>
      setPluginMainPushEnabled: (
        pluginName: string,
        enabled: boolean
      ) => Promise<{ success: boolean; error?: string }>
      killPluginAndReturn: (
        pluginPath: string,
        options?: { mainWindowOnly?: boolean }
      ) => Promise<{ success: boolean; error?: string }>
      pluginUpdates: {
        check: (pluginName: string, pluginPath: string) => Promise<PluginUpdateCheckResult>
        upgrade: (
          pluginName: string,
          pluginPath: string
        ) => Promise<{
          success: boolean
          error?: string
          plugin?: any
          cancelled?: boolean
        }>
        openMarket: (pluginName: string) => Promise<{ success: boolean; error?: string }>
        onProgress: (callback: (payload: PluginMarketDownloadProgress) => void) => () => void
      }
      // mainPush 功能
      queryMainPush: (
        pluginPath: string,
        featureCode: string,
        queryData: { code: string; type: string; payload: string }
      ) => Promise<any[]>
      selectMainPush: (
        pluginPath: string,
        featureCode: string,
        selectData: { code: string; type: string; payload: string; option: any }
      ) => Promise<boolean>
      sendInputEvent: (event: {
        type: 'keyDown' | 'keyUp' | 'char' | 'mouseDown' | 'mouseUp' | 'mouseMove'
        keyCode?: string
        modifiers?: Array<'shift' | 'ctrl' | 'alt' | 'meta'>
        x?: number
        y?: number
        button?: 'left' | 'right' | 'middle'
        clickCount?: number
      }) => Promise<{ success: boolean; error?: string }>
      // 历史记录管理
      removeFromHistory: (appPath: string, featureCode?: string, name?: string) => Promise<void>
      // 固定应用管理
      pinApp: (app: any) => Promise<void>
      unpinApp: (appPath: string, featureCode?: string, name?: string) => Promise<void>
      updatePinnedOrder: (newOrder: any[]) => Promise<void>
      hidePlugin: () => void
      onContextMenuCommand: (callback: (command: string) => void) => () => void
      onFocusSearch: (
        callback: (
          windowInfo?: {
            app: string
            bundleId?: string
            pid?: number
            title?: string
            x?: number
            y?: number
            width?: number
            height?: number
            appPath?: string
            timestamp?: number
            className?: string
            hwnd?: number
          } | null,
          input?: MainSearchInput
        ) => void
      ) => void
      onBackToSearch: (callback: () => void) => void
      onPluginOpened: (
        callback: (plugin: { name: string; logo: string; path: string }) => void
      ) => void
      onPluginClosed: (callback: () => void) => void
      onWindowInfoChanged: (
        callback: (windowInfo: {
          app: string
          bundleId?: string
          pid?: number
          title?: string
          x?: number
          y?: number
          width?: number
          height?: number
          appPath?: string
          timestamp?: number
          className?: string
          hwnd?: number
        }) => void
      ) => void
      onPluginsChanged: (callback: () => void) => void
      onAppsChanged: (callback: () => void) => void
      onLocalShortcutsChanged: (callback: () => void) => void
      onCommandAliasesChanged: (callback: () => void) => void
      onShowPluginPlaceholder: (callback: (state: PluginMainWindowLaunchState) => void) => void
      onShowSettings: (callback: () => void) => void
      onAppLaunched: (callback: () => void) => void
      onHistoryChanged: (callback: () => void) => void
      onPinnedChanged: (callback: () => void) => void
      onSuperPanelPinnedChanged: (callback: () => void) => void
      onIpcLaunch: (
        callback: (options: {
          path: string
          type?: 'app' | 'direct' | 'plugin' | 'builtin' | 'file'
          featureCode?: string
          param?: any
          name?: string
          cmdType?: string
        }) => void
      ) => void
      onRedirectSearch: (callback: (data: { cmdName: string; payload?: any }) => void) => void
      onSetSubInputValue: (callback: (text: string) => void) => void
      onFocusSubInput: (callback: () => void) => void
      openPluginDevTools: () => Promise<{ success: boolean; error?: string }>
      detachPlugin: () => Promise<{ success: boolean; error?: string }>
      // 快捷键相关
      updateShortcut: (shortcut: string) => Promise<{ success: boolean; error?: string }>
      getCurrentShortcut: () => Promise<string>
      registerGlobalShortcut: (
        shortcut: string,
        target: string,
        autoCopy?: boolean,
        preScreenshotOptimization?: boolean
      ) => Promise<{ success: boolean; error?: string }>
      unregisterGlobalShortcut: (shortcut: string) => Promise<{ success: boolean; error?: string }>
      updateGlobalShortcutConfig: (
        shortcut: string,
        config: { autoCopy: boolean; preScreenshotOptimization: boolean }
      ) => Promise<{ success: boolean; error?: string }>
      // 子输入框相关
      notifySubInputChange: (text: string) => void
      onUpdateSubInputPlaceholder: (
        callback: (data: { pluginPath: string; placeholder: string }) => void
      ) => void
      onUpdateSubInputVisible: (callback: (visible: boolean) => void) => void
      onUpdateTabTarget: (callback: (target: string) => void) => void
      onUpdateTabKeyFunction: (callback: (mode: 'navigate' | 'target-command') => void) => void
      onUpdateSpaceOpenCommand: (callback: (enabled: boolean) => void) => void
      onUpdateShowRecentInSearch: (callback: (showRecentInSearch: boolean) => void) => void
      onUpdateMatchRecommendation: (callback: (showMatchRecommendation: boolean) => void) => void
      onAutoCheckUpdateChanged: (callback: (enabled: boolean) => void) => () => void
      // 数据库相关（主程序专用，直接操作 ZTOOLS 命名空间）
      dbPut: (key: string, data: any) => Promise<any>
      dbGet: (key: string) => Promise<any>
      // 应用信息
      getPlatform: () => NodeJS.Platform
      // 上次匹配状态管理
      getLastMatchState: () => Promise<any>
      restoreLastMatch: () => Promise<any>
      // 使用统计管理
      getUsageStats: () => Promise<
        Array<{
          path: string
          type: string
          featureCode?: string | null
          name: string
          lastUsed: number
          useCount: number
        }>
      >
      // 超级面板相关
      updateSuperPanelPinnedOrder: (
        commands: any[]
      ) => Promise<{ success: boolean; error?: string }>
      superPanelShowMainWindow: () => void
      unpinSuperPanelCommand: (
        path: string,
        featureCode?: string
      ) => Promise<{ success: boolean; error?: string }>
      superPanelGetFileLocationWindows: () => Promise<Array<FileLocationWindowInfo | string>>
      superPanelIsFileLocationWindow: (
        hwnd: number
      ) => Promise<{ supported: boolean; isFileLocation: boolean }>
      superPanelSetFileLocationAddressBar: (
        target: number | FileLocationWindowInfo,
        address: string
      ) => Promise<boolean>
      superPanelSearchWindowCommands: (windowInfo: SuperPanelWindowInfo) => Promise<void>
      onSuperPanelWindowCommandsData: (
        callback: (data: {
          requestId?: number
          results: any[]
          snapshot?: PanelSearchSnapshot
        }) => void
      ) => void
      // 悬浮球
      floatingBall: {
        setEnabled: (enabled: boolean) => Promise<{ success: boolean }>
        getEnabled: () => Promise<boolean>
      }
      onFloatingBallDoubleClickCommand: (callback: (command: string) => void) => void
    } & FloatingPopoverBridge
  }
}
