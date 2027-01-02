import { app, BrowserWindow, ipcMain, nativeTheme, screen, WebContentsView } from 'electron'
import { fileURLToPath, pathToFileURL } from 'url'
import { randomUUID } from 'node:crypto'
import databaseAPI from '../api/shared/database'
import { WindowManager as NativeWindowManager } from './native/index.js'
import { isWindows11 } from '../utils/windowUtils'
import {
  getHostWindowMaterial,
  getWindowsHostWindowOptions,
  initializeWindowsHostWindowMaterial,
  MACOS_HOST_WINDOW_OPTIONS
} from '../utils/windowMaterial'
import { getCurrentPluginThemeState } from './pluginTheme'
import { activateWindowsPluginView } from './pluginViewVisibility'
import { GLOBAL_SCROLLBAR_CSS } from './globalStyles.js'
import devToolsShortcut, { getDevToolsMode } from '../utils/devToolsShortcut'
import { WINDOW_WIDTH } from '../common/constants'
import pluginWindowManager from './pluginWindowManager'
import { getDetachedWindowSizeKey } from '../../shared/pluginRuntimeNamespace'
import { getPreloadPath, getRendererPath } from '../utils/appBundlePath'
import { installWindowHoverReset } from '../utils/windowHover'
import type { AiRequestStatus } from '../../shared/aiRequestStatus'
import type { GlassContextMenuItem } from '@shared/contextMenu'
import floatingOverlayWindowManager from './floatingOverlayWindowManager'
import {
  STANDARD_DETACHED_WINDOW_TITLEBAR_HEIGHT,
  normalizeCompactMainWindowHeader,
  resolveDetachedWindowTitlebarHeight
} from '../../shared/mainWindowLayout'

export const DETACHED_TITLEBAR_HEIGHT = STANDARD_DETACHED_WINDOW_TITLEBAR_HEIGHT
const MIN_WINDOW_WIDTH = 400
const MIN_WINDOW_HEIGHT = 300
const MIN_VIEW_HEIGHT = MIN_WINDOW_HEIGHT - DETACHED_TITLEBAR_HEIGHT
const MAC_TRAFFIC_LIGHT_X = 15
// AppKit 对普通分离窗口的原生退场时长。
const MAC_WINDOW_ORDER_OUT_MS = 250

type DetachedFocusRequest = 'plugin' | 'focus-sub-input' | 'select-sub-input'

/**
 * 分离窗口信息
 */
export interface DetachedWindowInfo {
  window: BrowserWindow
  view: WebContentsView
  pluginPath: string
  pluginName: string
  single?: boolean
  pluginLogo?: string
  toggleDevTools?: (
    webContents: Electron.WebContents,
    pluginPath: string
  ) => { success: boolean; error?: string }
  isAlwaysOnTop: boolean
  waitingForFirstPaint: boolean
  hiddenByPlugin?: boolean
  titlebarReady: boolean
  // 每个实例独立保留最新输入，标题栏首载和重载都从此处恢复。
  subInput: {
    searchQuery: string
    searchPlaceholder: string
    subInputVisible: boolean
  }
  pendingPluginLoadError?: string
  pendingFocus?: DetachedFocusRequest
  isClosing: boolean
  closeTimer?: NodeJS.Timeout
  terminationTimer?: NodeJS.Timeout
  idleClose?: { since: number; timer?: NodeJS.Timeout }
  lastFocusTarget: 'titlebar' | 'plugin' // 记录最后一次焦点位置，用于窗口恢复
  savedFocusTarget: 'titlebar' | 'plugin' // 窗口失焦时快照的焦点状态
}

export interface DetachedPluginUpgradeSnapshot {
  windowId: string
  pluginName: string
  pluginPath: string
  width: number
  viewHeight: number
}

/**
 * 分离窗口管理器 - 专门管理从主窗口分离出来的插件窗口
 */
class DetachedWindowManager {
  private detachedWindowMap: Map<string, DetachedWindowInfo> = new Map()
  private resizeSaveTimers: Map<string, NodeJS.Timeout> = new Map()
  private viewBoundsSyncTimers = new Map<string, { timer: NodeJS.Timeout; persist: boolean }>()
  private lastSavedSizeByPlugin: Map<string, { width: number; height: number }> = new Map()
  private suppressedSizePersistenceWindows = new Set<string>()
  private compactWindowHeader = false
  private isQuitting = false

  /**
   * 在应用退出时放行 Electron 的窗口关闭流程。
   * @returns 无返回值。
   */
  public prepareForQuit(): void {
    this.isQuitting = true
  }

  /**
   * 将插件页面挂到分离窗口正文，保留现有 WebContents 和页面状态。
   * @param windowId 分离窗口标识。
   * @returns 无返回值。
   */
  private attachPluginView(windowId: string): void {
    const info = this.detachedWindowMap.get(windowId)
    if (!info) return
    const { window, view } = info
    if (window.isDestroyed() || view.webContents.isDestroyed()) return

    // 标题栏重载只同步边界，不重新切换已经显示的插件的可见性。
    const firstAttach = !window.contentView.children.includes(view)
    if (firstAttach) window.contentView.addChildView(view)
    this.syncPluginViewBounds(windowId, false)
    if (firstAttach) activateWindowsPluginView(window, view)
  }

  /**
   * 在标题栏可接收 IPC 且窗口已进入显示流程后应用最新的焦点请求。
   * @param info 接收焦点的分离窗口。
   * @returns 无返回值。
   */
  private applyPendingFocus(info: DetachedWindowInfo): void {
    const { window, view, pendingFocus } = info
    if (
      !pendingFocus ||
      !info.titlebarReady ||
      info.waitingForFirstPaint ||
      info.isClosing ||
      window.isDestroyed()
    ) {
      return
    }

    // 先记录目标，避免原生窗口的 focus 事件把已请求的标题栏焦点还给插件。
    info.pendingFocus = undefined
    const target = pendingFocus === 'plugin' ? 'plugin' : 'titlebar'
    info.lastFocusTarget = target
    info.savedFocusTarget = target
    if (pendingFocus === 'plugin') {
      if (!view.webContents.isDestroyed()) view.webContents.focus()
    } else {
      window.webContents.focus()
      window.webContents.send(pendingFocus)
    }
  }

  /**
   * 在销毁渲染器前让 AppKit 隐藏分离窗口，保留原生退场所需的画面。
   * @param info 分离窗口及其关闭状态。
   * @returns 无返回值。
   */
  private installMacCloseAnimation(info: DetachedWindowInfo): void {
    const { window } = info

    /**
     * 拦截首次关闭请求，让原生退场先完成。
     * @param event Electron 的关闭事件。
     * @returns 无返回值。
     */
    const hideBeforeClose = (event: Electron.Event): void => {
      // 应用退出和已经隐藏的窗口可直接关闭，避免阻断 Electron 的退出流程。
      if (this.isQuitting || (!info.isClosing && (!window.isVisible() || window.isMinimized()))) {
        return
      }

      // 系统按钮和重复关闭请求共用同一次原生退场。
      event.preventDefault()
      if (info.isClosing) return
      info.isClosing = true
      info.closeTimer = setTimeout(() => {
        info.closeTimer = undefined
        // 窗口已隐藏，下一次 close 继续走 Electron 的正常资源清理。
        if (window.isDestroyed()) return
        window.removeListener('close', hideBeforeClose)
        window.close()
      }, MAC_WINDOW_ORDER_OUT_MS)
      window.hide()
    }

    window.on('close', hideBeforeClose)
    window.once('closed', () => clearTimeout(info.closeTimer))
  }

  /**
   * 获取当前分离插件窗口的标题栏高度。
   * @returns 当前标题栏高度，单位为像素。
   */
  public getTitlebarHeight(): number {
    return resolveDetachedWindowTitlebarHeight(this.compactWindowHeader)
  }

  /**
   * 计算 macOS 系统交通灯在当前标题栏中的垂直居中位置。
   * @param titlebarHeight 当前分离窗口标题栏高度，单位为像素。
   * @returns Electron 交通灯左上角坐标。
   */
  private resolveTrafficLightPosition(titlebarHeight: number): Electron.Point {
    return {
      x: MAC_TRAFFIC_LIGHT_X,
      y: Math.max(8, Math.round((titlebarHeight - 16) / 2))
    }
  }

  /**
   * 更新所有分离插件窗口的标题栏密度，并保持插件正文高度不变。
   * @param enabled 是否启用紧凑顶部栏。
   * @returns 无返回值。
   */
  public setCompactWindowHeader(enabled: boolean): void {
    const compactWindowHeader = normalizeCompactMainWindowHeader(enabled)
    if (this.compactWindowHeader === compactWindowHeader) return

    // 先切换共享状态，确保 resize 回调使用新的标题栏高度。
    this.compactWindowHeader = compactWindowHeader
    const titlebarHeight = this.getTitlebarHeight()

    for (const info of this.detachedWindowMap.values()) {
      if (info.window.isDestroyed()) continue

      // 使用视图真实高度，避免覆盖插件主动设置或用户保存的正文尺寸。
      const windowBounds = info.window.getContentBounds()
      const viewBounds = info.view.getBounds()
      info.window.webContents.send('update-compact-main-window-header', compactWindowHeader)
      if (process.platform === 'darwin') {
        info.window.setWindowButtonPosition(this.resolveTrafficLightPosition(titlebarHeight))
      }
      info.window.setMinimumSize(WINDOW_WIDTH, titlebarHeight)
      info.window.setContentSize(windowBounds.width, viewBounds.height + titlebarHeight)
      info.view.setBounds({
        x: 0,
        y: titlebarHeight,
        width: windowBounds.width,
        height: viewBounds.height
      })
    }
  }

  /**
   * 将分离窗口尺寸持久化到数据库（按插件名归档）
   */
  private persistWindowSize(pluginName: string, width: number, viewHeight: number): void {
    try {
      const normalizedWidth = Math.max(MIN_WINDOW_WIDTH, Math.round(width))
      const normalizedHeight = Math.max(MIN_VIEW_HEIGHT, Math.round(viewHeight))
      const sizeKey = getDetachedWindowSizeKey(pluginName)

      const lastSaved = this.lastSavedSizeByPlugin.get(sizeKey)
      if (
        lastSaved &&
        lastSaved.width === normalizedWidth &&
        lastSaved.height === normalizedHeight
      ) {
        return
      }

      const existing = databaseAPI.dbGet('detached-window-sizes') || {}
      const next = {
        ...(typeof existing === 'object' && existing !== null ? existing : {}),
        [sizeKey]: {
          width: normalizedWidth,
          height: normalizedHeight
        }
      }

      databaseAPI.dbPut('detached-window-sizes', next)
      this.lastSavedSizeByPlugin.set(sizeKey, {
        width: normalizedWidth,
        height: normalizedHeight
      })
    } catch (error) {
      console.error('[DetachedWindow] 保存分离窗口尺寸失败:', error)
    }
  }

  /**
   * 防抖保存尺寸，避免频繁写入
   */
  private schedulePersistWindowSize(
    windowId: string,
    pluginName: string,
    width: number,
    viewHeight: number
  ): void {
    const existingTimer = this.resizeSaveTimers.get(windowId)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }

    const timer = setTimeout(() => {
      this.persistWindowSize(pluginName, width, viewHeight)
      this.resizeSaveTimers.delete(windowId)
    }, 300)

    this.resizeSaveTimers.set(windowId, timer)
  }

  /**
   * 依据窗口当前内容尺寸同步插件视图，并在尺寸落定后再校正一次。
   *
   * Linux 下窗口管理器触发的 resize 回调可能先于新尺寸生效，此时
   * `getContentBounds()` 仍返回旧尺寸；若只依赖该次回调，插件视图会停留在旧大小，
   * 最大化后就会出现正文只占窗口一角、其余区域空白的“显示不全”。
   * 因此这里先按当前值同步，再延迟一次读取落定后的尺寸兜底。
   * @param windowId 分离窗口标识。
   * @param persistSettledSize 是否在尺寸落定后安排持久化。
   * @returns 无返回值。
   */
  private syncPluginViewBounds(windowId: string, persistSettledSize = true): void {
    const info = this.detachedWindowMap.get(windowId)
    if (!info) return

    const { window: win, view, pluginName } = info

    /**
     * 读取原生内容区并同步视图，必要时保存落定后的用户尺寸。
     * @param persist 是否安排尺寸防抖保存。
     * @returns 无返回值。
     */
    const applyBounds = (persist: boolean): void => {
      if (win.isDestroyed() || view.webContents.isDestroyed()) return

      const bounds = win.getContentBounds()
      const titlebarHeight = this.getTitlebarHeight()
      const viewHeight = Math.max(0, bounds.height - titlebarHeight)
      view.setBounds({ x: 0, y: titlebarHeight, width: bounds.width, height: viewHeight })

      // 最大化/最小化/全屏不是用户选定的正文尺寸，不得覆盖已保存的窗口尺寸。
      if (
        persist &&
        viewHeight > 0 &&
        !win.isMaximized() &&
        !win.isMinimized() &&
        !win.isFullScreen() &&
        !this.suppressedSizePersistenceWindows.has(windowId)
      ) {
        this.schedulePersistWindowSize(windowId, pluginName, bounds.width, viewHeight)
      }
    }

    // 立即同步保证拖动缩放时视图跟手。
    applyBounds(false)

    // 覆盖 Linux 下回调读到旧尺寸、且之后不再触发 resize 的情况。
    const pending = this.viewBoundsSyncTimers.get(windowId)
    if (pending) clearTimeout(pending.timer)
    // 首次显示或挂载本身不保存尺寸，也不丢弃 resize 已安排的最终保存。
    const persist = persistSettledSize || pending?.persist === true
    const timer = setTimeout(() => {
      this.viewBoundsSyncTimers.delete(windowId)
      applyBounds(persist)
    }, 120)
    this.viewBoundsSyncTimers.set(windowId, { timer, persist })
  }

  /**
   * 在鼠标所在显示器创建独立窗口，承载插件视图并初始化自定义标题栏。
   * @param pluginPath 插件物理路径
   * @param pluginName 插件运行时名称
   * @param pluginView 待迁移的插件 WebContentsView
   * @param options 独立窗口尺寸、标题栏和焦点配置
   * @returns 创建成功的独立窗口；创建失败时返回 null
   */
  public createDetachedWindow(
    pluginPath: string,
    pluginName: string,
    pluginView: WebContentsView,
    options: {
      width: number
      height: number
      title: string
      logo?: string
      searchQuery?: string // 搜索框当前值
      searchPlaceholder?: string // 搜索框占位符
      subInputVisible?: boolean // 子输入框是否可见
      autoFocusSubInput?: boolean // 是否自动聚焦子输入框
      single?: boolean // 是否可作为单例重新唤醒
      aiRequestStatus?: AiRequestStatus // 分离前该插件已有的 AI 请求状态
      toggleDevTools?: (
        webContents: Electron.WebContents,
        pluginPath: string
      ) => { success: boolean; error?: string }
    }
  ): BrowserWindow | null {
    let createdWindow: BrowserWindow | undefined
    let ownsView = false
    try {
      const windowId = randomUUID()

      // 新窗口直接使用持久化密度，避免标题栏首次显示后再跳变。
      const settings = databaseAPI.dbGet('settings-general')
      this.compactWindowHeader = normalizeCompactMainWindowHeader(settings?.compactMainWindowHeader)
      const titlebarHeight = this.getTitlebarHeight()

      // 创建窗口（macOS 和 Windows 都使用无边框，macOS 保留交通灯）
      const isMac = process.platform === 'darwin'
      const isWindows = process.platform === 'win32'

      // 以鼠标所在显示器的工作区为基准，超出工作区的尺寸从该屏的起点放置。
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const height = options.height + titlebarHeight
      const x = workArea.x + Math.max(0, Math.floor((workArea.width - options.width) / 2))
      const y = workArea.y + Math.max(0, Math.floor((workArea.height - height) / 2))

      const windowConfig: Electron.BrowserWindowConstructorOptions = {
        width: options.width,
        height,
        x,
        y,
        title: options.title,
        show: false, // 安装窗口事件后再显示。
        frame: false, // 两个平台都无边框
        titleBarStyle: isMac ? 'hiddenInset' : undefined, // macOS 保留交通灯按钮
        ...(isMac && {
          trafficLightPosition: this.resolveTrafficLightPosition(titlebarHeight)
        }),
        resizable: true,
        minWidth: WINDOW_WIDTH,
        minHeight: titlebarHeight,
        hasShadow: true, // 启用窗口阴影（可调整为 false 来移除阴影）
        webPreferences: {
          preload: getPreloadPath(),
          backgroundThrottling: false, // 窗口最小化时是否继续动画和定时器
          contextIsolation: true, // 启用上下文隔离
          nodeIntegration: false, // 渲染进程禁止直接使用 Node
          spellcheck: false, // 禁用拼写检查
          webSecurity: false
        }
      }

      // 分离窗口沿用主窗口的材质，同时保留独立标题栏和交通灯按钮。
      if (isMac) {
        Object.assign(windowConfig, MACOS_HOST_WINDOW_OPTIONS)
      }
      // 分离后的窗口沿用主搜索窗口的原生 Accent 路径。
      else if (isWindows) {
        Object.assign(windowConfig, getWindowsHostWindowOptions())
        // 设置插件窗口独立图标
        if (options.logo) {
          try {
            windowConfig.icon = options.logo.startsWith('file:')
              ? fileURLToPath(options.logo)
              : options.logo
          } catch (error) {
            console.warn('[DetachedWindow] 设置窗口图标失败:', error)
          }
        }
      }
      // Linux 没有系统窗口材质：给出与明暗主题一致的实色底，
      // 否则透明正文会透出默认白底，暗色主题下白字看不清。
      else {
        windowConfig.backgroundColor = nativeTheme.shouldUseDarkColors ? '#303133' : '#f4f4f4'
      }

      const win = new BrowserWindow(windowConfig)
      createdWindow = win
      installWindowHoverReset(win)

      if (isWindows) {
        initializeWindowsHostWindowMaterial(win)
        if (isWindows11()) {
          // 首次显示前指定原生圆角，避免 DWM 关闭过渡回退为直角矩形。
          NativeWindowManager.setNativeWindowRoundedCorners(win.getNativeWindowHandle())
        }

        // 设置插件窗口ID，避免任务栏窗口合并
        win.setAppDetails({
          appId: 'ZTools.' + pluginName
        })
      }

      // Linux 宿主底色要跟随系统明暗切换，否则切到另一主题后正文与底色不匹配。
      if (!isMac && !isWindows) {
        /**
         * 按当前系统明暗主题刷新窗口实色底。
         * @returns 无返回值。
         */
        const syncHostBackgroundColor = (): void => {
          if (win.isDestroyed()) return
          win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#303133' : '#f4f4f4')
        }
        nativeTheme.on('updated', syncHostBackgroundColor)
        win.on('closed', () => {
          nativeTheme.removeListener('updated', syncHostBackgroundColor)
        })
      }

      // 窗口直接加载标题栏 HTML
      const titlebarUrl =
        process.env.NODE_ENV === 'development'
          ? 'http://localhost:5174/detached-titlebar.html'
          : pathToFileURL(getRendererPath('detached-titlebar.html')).href

      win.webContents.on('did-start-navigation', ({ isSameDocument, isMainFrame }) => {
        // 新文档的监听器尚未注册，暂存这期间的焦点请求。
        if (isMainFrame && !isSameDocument) windowInfo.titlebarReady = false
      })
      /**
       * 在标题栏首次加载或重载后恢复插件信息、正文布局和待派发消息。
       * @returns 无返回值。
       */
      win.webContents.on('did-finish-load', () => {
        console.log('[DetachedWindow] 标题栏加载完成，发送插件信息', {
          pluginName,
          options
        })
        win.webContents.send('init-titlebar', {
          pluginName,
          pluginPath,
          pluginLogo: options.logo,
          platform: process.platform,
          title: options.title, // 窗口标题
          ...windowInfo.subInput,
          aiRequestStatus: options.aiRequestStatus ?? 'idle',
          compactWindowHeader: this.compactWindowHeader
        })

        // 注入全局滚动条样式到独立窗口的标题栏
        win.webContents.insertCSS(GLOBAL_SCROLLBAR_CSS)

        if (!isMac) this.attachPluginView(windowId)

        // 页面随视图迁移，不会重新加载；通知它切换到分离宿主的实际材质。
        if (isWindows && !pluginView.webContents.isDestroyed()) {
          pluginView.webContents.send('update-theme-info', {
            ...getCurrentPluginThemeState(),
            windowMaterial: getHostWindowMaterial(win)
          })
        }

        // 初始化消息先于焦点消息，插件的显式请求已覆盖初始默认目标。
        windowInfo.titlebarReady = true
        if (windowInfo.pendingPluginLoadError) {
          win.webContents.send('show-plugin-error', windowInfo.pendingPluginLoadError)
          windowInfo.pendingPluginLoadError = undefined
        }
        this.applyPendingFocus(windowInfo)
      })

      // 监听窗口大小变化：统一走 syncPluginViewBounds，兼容 Linux 上 resize 回调的先发行为。
      win.on('resize', () => {
        this.syncPluginViewBounds(windowId)
      })

      // 最大化/还原/全屏切换在部分窗口管理器上不保证补发 resize，需主动同步。
      win.on('maximize', () => {
        this.syncPluginViewBounds(windowId)
      })
      win.on('unmaximize', () => {
        this.syncPluginViewBounds(windowId)
      })
      win.on('restore', () => {
        this.syncPluginViewBounds(windowId)
      })
      win.on('enter-full-screen', () => {
        this.syncPluginViewBounds(windowId)
      })
      win.on('leave-full-screen', () => {
        this.syncPluginViewBounds(windowId)
      })

      // 保存窗口信息
      const windowInfo: DetachedWindowInfo = {
        window: win,
        view: pluginView,
        pluginPath,
        pluginName,
        single: options.single,
        pluginLogo: options.logo,
        toggleDevTools: options.toggleDevTools,
        isAlwaysOnTop: false,
        waitingForFirstPaint: true,
        titlebarReady: false,
        subInput: {
          searchQuery: options.searchQuery ?? '',
          searchPlaceholder: options.searchPlaceholder || '搜索...',
          subInputVisible: options.subInputVisible ?? true
        },
        pendingFocus: options.autoFocusSubInput ? 'focus-sub-input' : 'plugin',
        isClosing: false,
        lastFocusTarget: options.autoFocusSubInput ? 'titlebar' : 'plugin',
        savedFocusTarget: options.autoFocusSubInput ? 'titlebar' : 'plugin'
      }
      this.detachedWindowMap.set(windowId, windowInfo)

      // 监听窗口关闭
      win.on('closed', () => {
        this.detachedWindowMap.delete(windowId)
        this.suppressedSizePersistenceWindows.delete(windowId)
        const timer = this.resizeSaveTimers.get(windowId)
        if (timer) {
          clearTimeout(timer)
          this.resizeSaveTimers.delete(windowId)
        }
        const viewSyncTimer = this.viewBoundsSyncTimers.get(windowId)
        if (viewSyncTimer) {
          clearTimeout(viewSyncTimer.timer)
          this.viewBoundsSyncTimers.delete(windowId)
        }
        // 同路径的其他实例可能仍在运行，只清理当前页面持有的窗口和计时器。
        clearTimeout(windowInfo.terminationTimer)
        clearTimeout(windowInfo.idleClose?.timer)
        // 创建失败时只销毁未完成的宿主，原正文及其子窗口仍归调用方。
        if (!ownsView) return
        pluginWindowManager.closeByParentWebContents(pluginView.webContents)
        // 销毁插件视图的 webContents
        if (!pluginView.webContents.isDestroyed()) {
          pluginView.webContents.close()
        }
        console.log(`[DetachedWindow] 分离窗口已关闭: ${pluginName}`)
        // 更新 Dock 图标显示状态
        this.updateDockVisibility()
      })

      // 设置 IPC 通信（标题栏控制窗口）
      this.setupTitlebarIPC(windowId)

      if (isMac) this.installMacCloseAnimation(windowInfo)

      // 焦点跟踪：实时记录焦点在标题栏还是插件视图
      win.webContents.on('focus', () => {
        windowInfo.lastFocusTarget = 'titlebar'
      })

      /**
       * 只在独立宿主持有视图时接管正文焦点与开发者工具。
       * @returns 无返回值。
       */
      const onPluginFocus = (): void => {
        windowInfo.lastFocusTarget = 'plugin'
        if (!pluginView.webContents.isDestroyed()) {
          devToolsShortcut.register(pluginView.webContents, () => {
            if (windowInfo.toggleDevTools) {
              const result = windowInfo.toggleDevTools(pluginView.webContents, pluginPath)
              if (!result.success && result.error) {
                win.webContents.send('show-plugin-error', result.error)
              }
              return
            }

            if (pluginView.webContents.isDevToolsOpened()) {
              pluginView.webContents.closeDevTools()
            } else {
              pluginView.webContents.openDevTools({ mode: getDevToolsMode() })
            }
          })
        }
      }
      /**
       * 释放独立窗口正文的开发者工具快捷键。
       * @returns 无返回值。
       */
      const onPluginBlur = (): void => devToolsShortcut.unregister()
      pluginView.webContents.on('focus', onPluginFocus)
      pluginView.webContents.on('blur', onPluginBlur)
      win.once('closed', () => {
        // 回滚时正文继续存活，不要让失败的宿主继续接收它的焦点事件。
        pluginView.webContents.off('focus', onPluginFocus)
        pluginView.webContents.off('blur', onPluginBlur)
      })

      // 窗口失焦时快照焦点状态（此时 lastFocusTarget 还是正确的）
      win.on('blur', () => {
        windowInfo.savedFocusTarget = windowInfo.lastFocusTarget
      })

      // 窗口从后台恢复时，用快照状态恢复焦点
      // （此时 webContents focus 事件已经把 lastFocusTarget 覆盖成 titlebar 了）
      win.on('focus', () => {
        if (!windowInfo.pendingFocus && windowInfo.savedFocusTarget === 'plugin') {
          if (!pluginView.webContents.isDestroyed()) {
            pluginView.webContents.focus()
          }
        }
      })

      /**
       * 显示已就绪的分离窗口，并更新 Dock 图标。
       * @returns 无返回值。
       */
      const showWindow = (): void => {
        if (win.isDestroyed()) return
        // 仍在等首帧时也可能收到插件的退出请求，标题栏就绪不能覆盖退出意图。
        if (!windowInfo.isClosing && !windowInfo.hiddenByPlugin && !win.isVisible()) {
          win.show()
          this.updateDockVisibility()
        }
        windowInfo.waitingForFirstPaint = false
        if (!windowInfo.hiddenByPlugin) this.applyPendingFocus(windowInfo)
      }

      // macOS 先挂载正文，再等待标题栏首帧。这样原生进场从一开始就能处理插件表面。
      if (isMac) {
        win.once('ready-to-show', showWindow)
        this.attachPluginView(windowId)
      } else if (!isWindows) {
        /**
         * 在 Linux 窗口首次映射后补读窗口管理器落定的正文尺寸。
         * @returns 无返回值。
         */
        win.once('show', () => this.syncPluginViewBounds(windowId, false))
      }
      /**
       * 标题栏加载失败时保留分离窗口的插件正文。
       * @param error 标题栏导航失败原因。
       * @returns 无返回值。
       */
      void win.loadURL(titlebarUrl).catch((error) => {
        if (win.isDestroyed()) return
        // 标题栏加载失败时，保留插件正文和系统窗口按钮可用。
        console.error('[DetachedWindow] 加载分离窗口标题栏失败:', error)
        if (isMac) {
          windowInfo.pendingFocus = undefined
          windowInfo.savedFocusTarget = 'plugin'
          showWindow()
        } else {
          this.attachPluginView(windowId)
        }
      })
      if (!isMac) showWindow()

      // 到此才接管正文的销毁责任；后续异步标题栏失败仍由上面的降级流程处理。
      ownsView = true
      console.log(`[DetachedWindow] 创建分离窗口成功: ${pluginName}`)
      return win
    } catch (error) {
      console.error('[DetachedWindow] 创建分离窗口失败:', error)
      // 构造完成后的同步初始化也可能失败。macOS 此时可能已经挂载了正文。
      if (createdWindow && !createdWindow.isDestroyed()) {
        if (createdWindow.contentView.children.includes(pluginView)) {
          createdWindow.contentView.removeChildView(pluginView)
        }
        createdWindow.destroy()
      }
      return null
    }
  }

  /**
   * 为指定的独立窗口注册标题栏 IPC 处理器。
   * @param windowId 独立窗口 ID。
   * @returns 无返回值。
   */
  private setupTitlebarIPC(windowId: string): void {
    const windowInfo = this.detachedWindowMap.get(windowId)
    if (!windowInfo) return

    const { window: win, view: pluginView } = windowInfo

    // 使用闭包保存 windowInfo，避免后续查找
    const handleTitlebarAction = (_event: Electron.IpcMainEvent, action: string): void => {
      // 验证事件来自这个窗口
      if (_event.sender.id !== win.webContents.id) return
      if (win.isDestroyed()) return

      switch (action) {
        case 'minimize':
          win.minimize()
          break
        case 'maximize':
          if (win.isMaximized()) {
            win.unmaximize()
          } else {
            win.maximize()
          }
          break
        case 'close':
          win.close()
          break
        case 'toggle-pin':
          windowInfo.isAlwaysOnTop = !windowInfo.isAlwaysOnTop
          win.setAlwaysOnTop(windowInfo.isAlwaysOnTop)
          win.webContents.send('pin-state-changed', windowInfo.isAlwaysOnTop)
          break
        case 'open-devtools':
          if (!pluginView.webContents.isDestroyed()) {
            if (windowInfo.toggleDevTools) {
              const result = windowInfo.toggleDevTools(
                pluginView.webContents,
                windowInfo.pluginPath
              )
              if (!result.success && result.error) {
                win.webContents.send('show-plugin-error', result.error)
              }
            } else if (pluginView.webContents.isDevToolsOpened()) {
              pluginView.webContents.closeDevTools()
            } else {
              pluginView.webContents.openDevTools({ mode: getDevToolsMode() })
            }
          }
          break
      }
    }

    /**
     * 只同步本标题栏的用户输入，重载时不回放旧的程序赋值。
     * @param event 标题栏的输入事件。
     * @param value 当前文本，包含清空时的空字符串。
     * @returns 无返回值。
     */
    const handleSearchInput = (event: Electron.IpcMainEvent, value: string): void => {
      if (win.isDestroyed() || event.sender !== win.webContents || !windowInfo.titlebarReady) return
      windowInfo.subInput.searchQuery = value
      if (!pluginView.webContents.isDestroyed()) {
        // 发送对象格式，和主窗口保持一致
        pluginView.webContents.send('sub-input-change', { text: value })
      }
    }

    const handleTitlebarDblClick = (_event: Electron.IpcMainEvent): void => {
      // 验证事件来自这个窗口
      if (_event.sender.id !== win.webContents.id) return
      if (win.isMaximized()) {
        win.unmaximize()
      } else {
        win.maximize()
      }
    }

    const handleSendArrowKey = (_event: Electron.IpcMainEvent, keyEvent: any): void => {
      // 验证事件来自这个窗口
      if (_event.sender.id !== win.webContents.id) return
      if (!pluginView.webContents.isDestroyed()) {
        // 发送方向键到插件
        pluginView.webContents.sendInputEvent(keyEvent)
      }
    }

    /**
     * 打开独立窗口对应的插件菜单，并把选择回传给标题栏。
     * @param event 标题栏发出的 IPC 事件。
     * @param menuItems 标题栏提供的菜单项。
     * @returns 菜单选择或关闭后结束的 Promise。
     */
    const handleShowPluginMenu = async (
      event: Electron.IpcMainEvent,
      menuItems: GlassContextMenuItem[]
    ): Promise<void> => {
      // 每个窗口都监听此通道，只接受来自自身标题栏的请求。
      const { sender } = event
      if (win.isDestroyed() || sender !== win.webContents) return

      const selectedId = await floatingOverlayWindowManager.showMenu(sender, menuItems)
      if (selectedId !== null && !sender.isDestroyed()) {
        sender.send('detached-menu-result', { id: selectedId })
      }
    }

    // 监听标题栏发送的窗口控制命令
    ipcMain.on('titlebar-action', handleTitlebarAction)

    // 监听搜索框输入
    ipcMain.on('search-input', handleSearchInput)

    // 监听双击标题栏（macOS 行为：最大化/还原）
    if (process.platform === 'darwin') {
      ipcMain.on('titlebar-dblclick', handleTitlebarDblClick)
    }

    // 监听方向键事件
    ipcMain.on('send-arrow-key', handleSendArrowKey)

    // 监听插件设置菜单请求
    ipcMain.on('show-plugin-menu', handleShowPluginMenu)

    // 窗口关闭时移除监听器
    win.once('closed', () => {
      ipcMain.off('titlebar-action', handleTitlebarAction)
      ipcMain.off('search-input', handleSearchInput)
      ipcMain.off('send-arrow-key', handleSendArrowKey)
      ipcMain.off('show-plugin-menu', handleShowPluginMenu)
      if (process.platform === 'darwin') {
        ipcMain.off('titlebar-dblclick', handleTitlebarDblClick)
      }
    })
  }

  /**
   * 在单例插件重入时显示并聚焦已有的分离窗口，必要时撤销尚未提交的关闭。
   * @param pluginPath 插件路径。
   * @returns 找到并唤出分离窗口时返回 true。
   */
  public focusByPlugin(pluginPath: string): boolean {
    for (const windowInfo of this.detachedWindowMap.values()) {
      const { window } = windowInfo
      if (windowInfo.pluginPath === pluginPath && !window.isDestroyed()) {
        // 退场期间重新打开时复用同一个页面，避免旧窗口的关闭清理影响新实例。
        if (windowInfo.closeTimer) {
          clearTimeout(windowInfo.closeTimer)
          windowInfo.closeTimer = undefined
          windowInfo.isClosing = false
        }
        if (windowInfo.isClosing) continue
        // 唤醒开始后，旧的闲置截止时间不再有效。
        clearTimeout(windowInfo.idleClose?.timer)
        windowInfo.idleClose = undefined
        windowInfo.hiddenByPlugin = false
        if (windowInfo.waitingForFirstPaint) return true
        // Windows 和 Linux 的隐藏窗口也必须先显示，macOS 则保留 show() 的前置行为。
        if (window.isMinimized()) window.restore()
        if (!window.isVisible() || process.platform === 'darwin') window.show()
        window.focus()
        return true
      }
    }
    return false
  }

  /**
   * 获取指定插件可复用的分离视图。
   * @param pluginPath 插件路径。
   * @returns 可复用的页面视图，找不到时返回 null。
   */
  public getViewByPlugin(pluginPath: string): WebContentsView | null {
    for (const windowInfo of this.detachedWindowMap.values()) {
      if (
        windowInfo.pluginPath === pluginPath &&
        !windowInfo.window.isDestroyed() &&
        (!windowInfo.isClosing || windowInfo.closeTimer)
      ) {
        return windowInfo.view
      }
    }
    return null
  }

  /**
   * 保存指定独立窗口的尺寸，并将插件内容区收起到 0 高度等待升级。
   * @param pluginName 需要升级的插件名称
   * @param pluginPath 当前插件物理路径
   * @param webContents 发起升级的独立标题栏 WebContents
   * @returns 独立窗口升级快照；调用来源或插件不匹配时返回 null
   */
  public collapsePluginForUpgrade(
    pluginName: string,
    pluginPath: string,
    webContents: Electron.WebContents
  ): DetachedPluginUpgradeSnapshot | null {
    for (const [windowId, info] of this.detachedWindowMap.entries()) {
      if (
        info.window.isDestroyed() ||
        info.window.webContents.id !== webContents.id ||
        info.pluginName !== pluginName ||
        info.pluginPath !== pluginPath
      ) {
        continue
      }

      // 先保存真实内容尺寸，再抑制升级收起动作触发的尺寸持久化。
      const bounds = info.window.getContentBounds()
      const titlebarHeight = this.getTitlebarHeight()
      const snapshot: DetachedPluginUpgradeSnapshot = {
        windowId,
        pluginName,
        pluginPath,
        width: bounds.width,
        viewHeight: Math.max(0, bounds.height - titlebarHeight)
      }
      this.suppressedSizePersistenceWindows.add(windowId)

      // 保留标题栏及升级进度，隐藏即将被替换的插件内容。
      info.view.setBounds({
        x: 0,
        y: titlebarHeight,
        width: bounds.width,
        height: 0
      })
      info.window.setContentSize(bounds.width, titlebarHeight)
      return snapshot
    }

    return null
  }

  /**
   * 在升级失败且旧独立窗口仍存活时恢复原插件内容高度。
   * @param snapshot 升级开始前保存的独立窗口快照
   * @returns 是否成功恢复原独立窗口
   */
  public restorePluginAfterFailedUpgrade(snapshot: DetachedPluginUpgradeSnapshot): boolean {
    const info = this.detachedWindowMap.get(snapshot.windowId)
    if (
      !info ||
      info.window.isDestroyed() ||
      info.isClosing ||
      info.pluginName !== snapshot.pluginName ||
      info.pluginPath !== snapshot.pluginPath
    ) {
      return false
    }

    // 恢复前解除持久化抑制，让原始尺寸继续作为用户窗口尺寸保存。
    this.suppressedSizePersistenceWindows.delete(snapshot.windowId)
    const titlebarHeight = this.getTitlebarHeight()
    info.window.setContentSize(snapshot.width, snapshot.viewHeight + titlebarHeight)
    info.view.setBounds({
      x: 0,
      y: titlebarHeight,
      width: snapshot.width,
      height: snapshot.viewHeight
    })
    info.window.show()
    info.window.focus()
    return true
  }

  /**
   * 将指定分离插件标为终止中，并在退出事件的宽限期后销毁该实例。
   * @param contents 分离插件的正文页面。
   * @param graceMs 允许插件处理退出事件的毫秒数。
   * @returns 成功开始终止时返回 true。
   */
  public terminatePluginInstance(contents: Electron.WebContents, graceMs: number): boolean {
    const info = this.getInfoByPluginWebContents(contents.id)
    if (!info || info.window.isDestroyed() || (info.isClosing && !info.closeTimer)) {
      return false
    }

    // 终止不能像普通 macOS 退场一样被唤醒撤销，宽限期内应跳过旧实例。
    clearTimeout(info.closeTimer)
    info.closeTimer = undefined
    clearTimeout(info.idleClose?.timer)
    info.idleClose = undefined
    info.isClosing = true
    info.terminationTimer = setTimeout(() => {
      pluginWindowManager.closeByParentWebContents(contents)
      if (!info.window.isDestroyed()) info.window.destroy()
    }, graceMs)
    return true
  }

  /**
   * 关闭所有分离窗口
   */
  public closeAll(): void {
    for (const windowInfo of this.detachedWindowMap.values()) {
      if (!windowInfo.window.isDestroyed()) {
        windowInfo.window.close()
      }
    }
    this.detachedWindowMap.clear()
    // 更新 Dock 图标显示状态
    this.updateDockVisibility()
  }

  /**
   * 获取所有分离窗口
   */
  public getAllWindows(): DetachedWindowInfo[] {
    return Array.from(this.detachedWindowMap.values())
  }

  /**
   * 获取仍可处理后台请求的分离插件实例。
   * @returns 未关闭且正文仍有效的插件实例，包括可以后台运行的隐藏实例。
   */
  public getAvailableWindows(): DetachedWindowInfo[] {
    return this.getAllWindows().filter((info) => this.isInstanceAvailable(info))
  }

  /**
   * 检查分离插件的正文加载完成后是否仍可接收进入事件。
   * @param contents 完成加载的正文页面。
   * @returns 实例仍在启动或显示且尚未退出时返回 true。
   */
  public canDispatchPluginEnter(contents: Electron.WebContents): boolean {
    const info = this.getInfoByPluginWebContents(contents.id)
    // 首次加载允许早于原生首帧完成，插件主动退出的隐藏状态不受首帧时序影响。
    return (
      info !== null &&
      this.isInstanceAvailable(info) &&
      !info.hiddenByPlugin &&
      (info.waitingForFirstPaint || info.window.isVisible())
    )
  }

  /**
   * 判断分离实例能否接收新的宿主请求。
   * @param info 待检查的分离实例。
   * @returns 窗口和正文有效且未进入关闭流程时返回 true。
   */
  private isInstanceAvailable(info: DetachedWindowInfo): boolean {
    return !info.isClosing && !info.window.isDestroyed() && !info.view.webContents.isDestroyed()
  }

  /**
   * 检查是否有分离窗口
   */
  public hasDetachedWindows(): boolean {
    return this.detachedWindowMap.size > 0
  }

  /**
   * 根据插件页面 ID 查找分离窗口。
   * @param webContentsId 插件页面 ID。
   * @returns 分离窗口，找不到时返回 null。
   */
  public getWindowByPluginWebContents(webContentsId: number): BrowserWindow | null {
    return this.getInfoByPluginWebContents(webContentsId)?.window ?? null
  }

  /**
   * 隐藏指定插件实例的分离窗口，保留页面供下次启动复用。
   * @param webContentsId 插件正文的 WebContents ID。
   * @returns 窗口仍可复用并已受理隐藏请求时返回 true。
   */
  public hideByPluginWebContents(webContentsId: number): boolean {
    const info = this.getInfoByPluginWebContents(webContentsId)
    if (!info || info.isClosing || info.window.isDestroyed()) return false

    // 首帧就绪后也应继续隐藏，直到下一次启动明确唤醒窗口。
    info.hiddenByPlugin = true
    info.window.hide()
    return true
  }

  /**
   * 通知分离窗口的标题栏正文加载失败，标题栏尚未就绪时暂存提示。
   * @param webContentsId 插件正文的 WebContents ID。
   * @param message 向用户显示的加载失败信息。
   * @returns 无返回值。
   */
  public notifyPluginLoadError(webContentsId: number, message: string): void {
    const info = this.getInfoByPluginWebContents(webContentsId)
    if (!info || info.isClosing || info.window.isDestroyed()) return

    // 标题栏脚本尚未注册 IPC 监听时，留到加载完成再派发。
    if (info.titlebarReady) {
      info.window.webContents.send('show-plugin-error', message)
    } else {
      info.pendingPluginLoadError = message
    }
  }

  /**
   * 接收分离插件的焦点请求，标题栏尚未就绪时保留最新目标。
   * @param webContentsId 请求焦点的插件页面 ID。
   * @param request 要聚焦的区域，或标题栏输入框的选择操作。
   * @returns 是否由分离窗口接管。
   */
  public requestFocus(webContentsId: number, request: DetachedFocusRequest): boolean {
    const info = this.getInfoByPluginWebContents(webContentsId)
    if (!info) return false

    // 关闭中的分离窗口仍是请求来源，避免把焦点误交给主窗口。
    if (!info.isClosing && !info.window.isDestroyed()) {
      info.pendingFocus = request
      this.applyPendingFocus(info)
    }
    return true
  }

  /**
   * 查找插件页面对应的分离窗口信息。
   * @param webContentsId 插件页面 ID。
   * @returns 窗口信息，找不到时返回 null。
   */
  public getInfoByPluginWebContents(webContentsId: number): DetachedWindowInfo | null {
    for (const windowInfo of this.detachedWindowMap.values()) {
      if (windowInfo.view.webContents.id === webContentsId) {
        return windowInfo
      }
    }
    return null
  }

  /**
   * 更新 macOS Dock 图标显示状态
   * 如果有分离窗口，显示 Dock 图标；否则隐藏
   */
  private updateDockVisibility(): void {
    if (process.platform === 'darwin') {
      if (this.hasDetachedWindows()) {
        app.dock?.show()
      } else {
        app.dock?.hide()
      }
    }
  }

  /**
   * 设置分离窗口中插件视图的高度
   */
  public setExpendHeight(webContentsId: number, height: number): void {
    for (const info of this.detachedWindowMap.values()) {
      if (info.view.webContents.id === webContentsId) {
        if (info.window.isDestroyed()) return

        const bounds = info.window.getContentBounds()
        const titlebarHeight = this.getTitlebarHeight()
        const newWindowHeight = height + titlebarHeight

        // 调整窗口大小
        info.window.setContentSize(bounds.width, newWindowHeight)

        // 调整插件视图大小
        info.view.setBounds({
          x: 0,
          y: titlebarHeight,
          width: bounds.width,
          height: height
        })

        console.log('[DetachedWindow] 设置分离窗口插件高度:', height)
        return
      }
    }
  }

  /**
   * 检查 WebContents 是否属于分离窗口
   */
  public isDetachedWindow(webContents: Electron.WebContents): boolean {
    for (const info of Array.from(this.detachedWindowMap.values())) {
      // 检查窗口的主 WebContents
      if (!info.window.isDestroyed() && info.window.webContents.id === webContents.id) {
        return true
      }
      // 检查插件视图的 WebContents
      if (!info.view.webContents.isDestroyed() && info.view.webContents.id === webContents.id) {
        return true
      }
    }
    return false
  }

  /**
   * 广播消息到所有分离窗口
   */
  public broadcastToAllWindows(channel: string, ...args: any[]): void {
    for (const [windowId, info] of this.detachedWindowMap.entries()) {
      try {
        if (!info.window.isDestroyed()) {
          // 向标题栏页面发送
          info.window.webContents.send(channel, ...args)
        }
        if (!info.view.webContents.isDestroyed()) {
          // 向插件内容页面发送
          info.view.webContents.send(channel, ...args)
        }
      } catch (error) {
        console.error(`[DetachedWindow] 广播消息到分离窗口 ${windowId} 失败:`, error)
      }
    }
  }

  /**
   * 在所有分离窗口的插件内容页面中执行主题更新脚本。
   * @param script 要在插件页面主世界执行的 JavaScript。
   * @returns 所有插件页面完成执行后的 Promise。
   */
  public async executeJavaScriptOnPluginViews(script: string): Promise<void> {
    const tasks: Promise<unknown>[] = []
    // 只操作插件内容视图，不修改分离窗口的宿主标题栏页面。
    for (const info of this.detachedWindowMap.values()) {
      if (!info.view.webContents.isDestroyed()) {
        // 捕获窗口销毁竞态导致的同步异常，避免主题广播被单个窗口中断。
        tasks.push(
          Promise.resolve().then(() => info.view.webContents.executeJavaScript(script, true))
        )
      }
    }
    await Promise.allSettled(tasks)
  }
}

export default new DetachedWindowManager()
