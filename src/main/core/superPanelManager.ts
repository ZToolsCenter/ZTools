import { HiddenWindowSleep } from '../common/hiddenWindowSleep'
import { MainWindowClient, type MainWindowSource } from '../common/mainWindowClient'
import { BrowserWindow, ipcMain, screen } from 'electron'
import { getPreloadPath, getRendererPath } from '../utils/appBundlePath'
import { is, platform } from '@electron-toolkit/utils'
import {
  ClipboardMonitor,
  MouseMonitor,
  WindowManager,
  type FileLocationWindowInfo,
  type MouseMonitorResult
} from './native/index.js'
import databaseAPI from '../api/shared/database.js'
import dndManager from './dndManager.js'
import pluginsAPI from '../api/renderer/plugins.js'
import windowManager from '../managers/windowManager.js'
import clipboardManager, { type LastCopiedContent } from '../managers/clipboardManager.js'
import {
  getHostWindowMaterial,
  getWindowsHostWindowOptions,
  initializeWindowsHostWindowMaterial,
  MACOS_HOST_WINDOW_OPTIONS
} from '../utils/windowMaterial'
import { isWindows11 } from '../utils/windowUtils'
import providerManager from './provider/providerManager.js'
import { filterSuperPanelPinnedCommands } from './superPanelPinnedCommands.js'
import { decodeFileUrlToPath } from '../utils/common'
import { getCommandService, registerCommandHost } from './commands/runtime'
import type { CommandContext, PanelSearchSnapshot } from '../../shared/commandService'
import { normalizePanelState } from './commands/panelState'
import { prepareMacPanelForShow } from '../utils/macPanelSpace'
import floatingOverlayWindowManager from './floatingOverlayWindowManager'
import globalInputManager from './globalInputManager.js'
import { applyWindowBlurOnShow, clearWindowBlur, handleWindowMoved } from '../utils/windowBlur'
import { recordWindowHide, recordWindowShow } from './screenCapture'

// 超级面板窗口尺寸
const SUPER_PANEL_WIDTH = 250
const SUPER_PANEL_HEIGHT = 400

// 模拟复制后等待剪贴板更新的时间窗口
const CLIPBOARD_WAIT_MS = 180
// 仅长按保留两帧等待，减少快速复制时的列表切换。
const WINDOWS_PINNED_DELAY_MS = 32
const WINDOWS_PANEL_REVEAL_TIMEOUT_MS = 120
const PANEL_INPUT_CONSUMER = 'super-panel-dismiss'
const TRIGGER_BUTTONS = { right: 2, middle: 3, back: 4, forward: 5 }

// 剪贴板内容类型
interface ClipboardContent {
  type: 'text' | 'image' | 'file'
  text?: string
  image?: string // base64
  files?: Array<{ path: string; name: string; isDirectory: boolean }>
}

interface BlockedApp {
  app: string
  bundleId?: string
  label?: string
}

interface SuperPanelConfig {
  enabled: boolean
  mouseButton: 'middle' | 'right' | 'back' | 'forward'
  longPressMs: number
  blockedApps: BlockedApp[]
}

/** 设置页可更新的超级面板触发方式配置。 */
export interface SuperPanelTriggerConfigUpdate {
  enabled?: boolean
  mouseButton?: string
  longPressMs?: number
}

/**
 * 超级面板管理器
 * 负责鼠标监听、模拟复制与面板窗口，直接调用主进程指令服务。
 */
class SuperPanelManager extends MainWindowClient {
  private superPanelWindow: BrowserWindow | null = null
  private readonly sleep = new HiddenWindowSleep(() => this.destroyHiddenPanel())
  private pendingMouseTrigger: number | null = null
  private clipboardPending = false
  private warmupTimer?: ReturnType<typeof setTimeout>
  private windowsShow: { startedAt: number; revealing: boolean } | null = null
  private releaseRevealMask?: () => void
  private windowReady = false
  private initialized = false
  private isPreparingMacSpace = false
  private pendingMessages: Array<{ channel: string; data: any }> = []
  private windowCommandRequestId = 0
  private panelRequestId = 0
  private panelContext: CommandContext = {
    searchQuery: '',
    pastedImage: null,
    pastedFiles: null,
    pastedText: null
  }
  private config: SuperPanelConfig = {
    enabled: false,
    mouseButton: 'middle',
    longPressMs: 500,
    blockedApps: []
  }

  /**
   * 初始化超级面板管理器。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @returns 无返回值。
   */
  init(mainWindow: MainWindowSource): void {
    this.mainWindow = mainWindow
    this.setupIPC()
    this.loadConfig()
    // 指令服务与 IPC 就绪后才允许手动触发创建面板。
    this.initialized = true
  }

  /**
   * 从数据库加载配置并启动监听
   */
  private loadConfig(): void {
    try {
      const data = databaseAPI.dbGet('settings-general')
      if (data) {
        this.config = {
          enabled: data.superPanelEnabled ?? false,
          mouseButton: data.superPanelMouseButton ?? 'middle',
          longPressMs: data.superPanelLongPressMs ?? 500,
          blockedApps: data.superPanelBlockedApps ?? []
        }
        if (this.config.enabled) {
          this.startMonitor()
        }
        console.log('[SuperPanel] 超级面板配置已加载:', this.config)
      }
    } catch (error) {
      console.error('[SuperPanel] 加载超级面板配置失败:', error)
    }
  }

  /**
   * 设置变更时调用（从设置页面触发），未提供的字段沿用当前值。
   * @param config 超级面板触发方式与行为配置。
   * @returns 无返回值。
   */
  updateConfig(config: SuperPanelTriggerConfigUpdate): void {
    const next: SuperPanelConfig = {
      enabled: config.enabled ?? this.config.enabled,
      mouseButton: (config.mouseButton ??
        this.config.mouseButton) as SuperPanelConfig['mouseButton'],
      longPressMs: config.longPressMs ?? this.config.longPressMs,
      blockedApps: this.config.blockedApps
    }
    const monitorChanged =
      next.enabled !== this.config.enabled ||
      next.mouseButton !== this.config.mouseButton ||
      next.longPressMs !== this.config.longPressMs
    this.config = next

    if (monitorChanged) {
      if (this.config.enabled) {
        this.startMonitor()
      } else {
        this.stopMonitor()
        this.hideWindow()
      }
    }

    console.log('[SuperPanel] 超级面板配置已更新:', this.config)
  }

  /**
   * 获取当前超级面板窗口，供截图流程在启动前隐藏面板并取新帧。
   * @returns 存活的面板窗口，未创建或已销毁时返回 null。
   */
  getWindow(): BrowserWindow | null {
    return this.superPanelWindow && !this.superPanelWindow.isDestroyed()
      ? this.superPanelWindow
      : null
  }

  /**
   * 读取包含文件夹结构的超级面板内容列表。
   * @returns 规范化后的面板项目树。
   */
  getPanelItems(): any[] {
    try {
      return getCommandService().getPanelState()
    } catch (error) {
      console.error('[SuperPanel] 读取面板内容失败:', error)
      return []
    }
  }

  /**
   * 在设置页执行面板内容操作，并同步刷新主窗口与已打开的面板。
   * @param operation 新增、排序、文件夹或删除操作。
   * @returns 操作结果与最新完整列表。
   */
  mutatePanel(operation: any): { success: boolean; items: any[]; error?: string } {
    const result = getCommandService().panelMutation(operation)
    if (result.success) {
      this.notifyPanelChanged()
      if (
        this.superPanelWindow &&
        !this.superPanelWindow.isDestroyed() &&
        this.superPanelWindow.isVisible()
      ) {
        this.loadPinnedCommands()
      }
    }
    return result
  }

  /**
   * 通知主渲染进程固定内容已变化。
   * @returns 无返回值。
   */
  notifyPanelChanged(): void {
    this.mainWindow?.webContents.send('super-panel-pinned-changed')
  }

  /**
   * 单独更新屏蔽列表
   */
  updateBlockedApps(blockedApps: BlockedApp[]): void {
    this.config.blockedApps = blockedApps
    console.log('[SuperPanel] 超级面板屏蔽列表已更新:', blockedApps.length, '项')
  }

  /**
   * 判断当前窗口是否被屏蔽
   */
  private isWindowBlocked(windowInfo: { app: string; bundleId?: string }): boolean {
    if (!this.config.blockedApps || this.config.blockedApps.length === 0) {
      return false
    }

    const appName = windowInfo.app.toLowerCase()

    for (const blocked of this.config.blockedApps) {
      // macOS 优先匹配 bundleId
      if (blocked.bundleId && windowInfo.bundleId) {
        if (blocked.bundleId.toLowerCase() === windowInfo.bundleId.toLowerCase()) {
          return true
        }
      }
      // 进程名大小写不敏感匹配
      if (blocked.app.toLowerCase() === appName) {
        return true
      }
    }

    return false
  }

  private enrichFileLocationWindowInfo<
    T extends { className?: string; hwnd?: number | null; path?: string; url?: string }
  >(windowInfo: T | null): T | null {
    if (process.platform !== 'win32' || !windowInfo) {
      return windowInfo
    }

    if (windowInfo.className !== 'CabinetWClass' && windowInfo.className !== 'ExploreWClass') {
      return windowInfo
    }

    if (
      typeof windowInfo.hwnd !== 'number' ||
      !Number.isFinite(windowInfo.hwnd) ||
      windowInfo.hwnd <= 0
    ) {
      return windowInfo
    }

    try {
      const folderUrl = WindowManager.getExplorerFolderPath(windowInfo.hwnd)
      if (!folderUrl) {
        return windowInfo
      }

      return {
        ...windowInfo,
        url: folderUrl,
        path: decodeFileUrlToPath(folderUrl)
      }
    } catch (error) {
      console.error('[SuperPanel] Explorer 当前目录读取异常:', error)
      return windowInfo
    }
  }

  /**
   * 注册鼠标触发器，Windows 单击模式在启动高峰后提前加载隐藏页面。
   * @returns 无返回值。
   */
  private startMonitor(): void {
    // 先停止已有的监听
    clearTimeout(this.warmupTimer)
    if (MouseMonitor.isMonitoring) {
      MouseMonitor.stop()
    }

    try {
      MouseMonitor.start(this.config.mouseButton, this.config.longPressMs, (cursor) => {
        return this.onMouseTrigger(cursor)
      })
      // 只在启用时预热一次，不在休眠回收后重新创建进程。
      if (platform.isWindows && this.config.longPressMs === 0 && !this.getWindow()) {
        this.warmupTimer = setTimeout(() => {
          if (this.getWindow() || windowManager.getQuitting()) return
          try {
            const { x, y } = screen.getCursorScreenPoint()
            this.superPanelWindow = this.createWindow(x, y)
            this.sleep.hide()
          } catch (error) {
            console.warn('[SuperPanel] 预加载失败，首次触发时重试:', error)
          }
        }, 600)
      }
      console.log(
        `[SuperPanel] 超级面板鼠标监听已启动: ${this.config.mouseButton}, ${this.config.longPressMs}ms`
      )
    } catch (error) {
      console.error('[SuperPanel] 启动超级面板鼠标监听失败:', error)
    }
  }

  /**
   * 停止鼠标监听，取消尚未开始的后台预热。
   * @returns 无返回值。
   */
  private stopMonitor(): void {
    clearTimeout(this.warmupTimer)
    if (MouseMonitor.isMonitoring) {
      MouseMonitor.stop()
      console.log('[SuperPanel] 超级面板鼠标监听已停止')
    }
  }

  // 当前剪贴板内容（在模拟复制后读取）
  // 触发时的完整窗口信息
  private currentWindowInfo:
    | (FileLocationWindowInfo & {
        x?: number
        y?: number
        width?: number
        height?: number
        appPath?: string
      })
    | null = null

  /**
   * 将剪贴板管理器返回的数据转换为超级面板使用的结构
   */
  private convertLastCopiedContent(content: LastCopiedContent | null): ClipboardContent | null {
    if (!content) {
      return null
    }

    if (content.type === 'text') {
      return typeof content.data === 'string' && content.data.trim() !== ''
        ? { type: 'text', text: content.data }
        : null
    }

    if (content.type === 'image') {
      return typeof content.data === 'string' && content.data
        ? { type: 'image', image: content.data }
        : null
    }

    return Array.isArray(content.data) && content.data.length > 0
      ? { type: 'file', files: content.data }
      : null
  }

  /**
   * 捕获触发位置与窗口，并异步读取选区生成独立面板会话。
   * @param cursorOverride 全局鼠标事件提供的真实屏幕坐标（Linux 下优先使用）
   * @returns 供原生鼠标监听器使用的触发结果
   */
  private onMouseTrigger(cursorOverride?: { x: number; y: number }): MouseMonitorResult {
    try {
      // 1. 记录鼠标位置：优先使用鼠标事件的真实坐标，避免 Linux 下取到固定值。
      const cursorPoint = cursorOverride ?? screen.getCursorScreenPoint()

      // 1.5. 记录触发前的窗口信息
      // 优先使用 getActiveWindow() 实时获取前台窗口（更准确），回退到缓存的窗口信息
      const cachedWindow = clipboardManager.getCurrentWindow()
      const activeWindow = WindowManager.getActiveWindow()
      const windowInfo = activeWindow ? { ...cachedWindow, ...activeWindow } : cachedWindow
      // 1.6. 检查当前窗口是否被屏蔽
      const windowToCheck = activeWindow || cachedWindow
      if (windowToCheck?.app) {
        const blockedWindow = { ...windowToCheck, app: windowToCheck.app }
        if (this.isWindowBlocked(blockedWindow)) {
          console.log('[SuperPanel] 当前窗口被屏蔽，跳过触发:', blockedWindow.app)
          return { shouldBlock: false }
        }
      }

      if (dndManager.shouldIgnoreHotkeys()) {
        console.log('[SuperPanel] 游戏模式/全屏屏蔽，跳过触发')
        return { shouldBlock: false }
      }

      // 已交互的面板只需移动，保留原来用于启动命令的前台窗口。
      if (this.moveFocusedPanel(cursorPoint)) return { shouldBlock: true }
      this.currentWindowInfo = this.enrichFileLocationWindowInfo(windowInfo ?? null)

      // 新触发接管面板，Windows 单击先展示固定列表再捕获选区。
      const triggerId = ++this.panelRequestId
      // 捕获与查询期间仍保留可见结果的快照，点击始终使用所见内容。
      this.discardPendingMessages()
      this.pendingMouseTrigger = triggerId
      this.onMouseTriggerAsync(cursorPoint, triggerId)

      return { shouldBlock: true }
    } catch (error) {
      console.error('[SuperPanel] 超级面板触发失败:', error)
      return { shouldBlock: false }
    }
  }

  /**
   * 在光标位置直接弹出超级面板，供没有全局鼠标钩子的平台（如 Linux）
   * 通过托盘菜单或系统快捷键触发。
   * @returns 无返回值。
   */
  openAtCursor(): void {
    // 未完成初始化时不处理，避免在指令服务就绪前创建面板。
    if (!this.initialized) return

    // 与鼠标触发一致：先记录触发前的窗口信息，再异步生成面板会话。
    const cursorPoint = screen.getCursorScreenPoint()
    if (this.moveFocusedPanel(cursorPoint)) return
    const cachedWindow = clipboardManager.getCurrentWindow()
    const activeWindow = WindowManager.getActiveWindow()
    const windowInfo = activeWindow ? { ...cachedWindow, ...activeWindow } : cachedWindow
    this.currentWindowInfo = this.enrichFileLocationWindowInfo(windowInfo ?? null)

    const triggerId = ++this.panelRequestId
    this.discardPendingMessages()
    this.pendingMouseTrigger = triggerId
    void this.onMouseTriggerAsync(cursorPoint, triggerId)
  }

  /**
   * 面板已被用户点按激活时只移动窗口，避免向自身发送复制键。
   * @param point 本次触发位置。
   * @returns 是否已完成本次触发。
   */
  private moveFocusedPanel(point: Electron.Point): boolean {
    const win = this.getWindow()
    if (!platform.isWindows || !win?.isVisible() || !win.isFocused()) return false
    this.cancelFocusedCapture()
    this.showWindow(point.x, point.y)
    return true
  }

  /**
   * 用户开始操作固定列表时停止等待，避免迟到的选区或搜索覆盖当前导航。
   * @returns 无返回值。
   */
  private cancelFocusedCapture(): void {
    this.pendingMouseTrigger = null
    ++this.panelRequestId
    this.settleClipboard()
  }

  /**
   * 结束当前固定列表的选区等待，冷启动时直接更新尚未交付的首帧。
   * @returns 无返回值。
   */
  private settleClipboard(): void {
    if (!this.clipboardPending) return
    this.clipboardPending = false
    // 未就绪时保留列表和窗口信息，避免状态消息覆盖同通道的完整数据。
    if (!this.windowReady) {
      const pending = this.pendingMessages.find((msg) => msg.channel === 'super-panel-data')
      if (pending?.data.type === 'pinned-pending') pending.data.type = 'pinned'
      return
    }
    this.sendToSuperPanel('super-panel-data', { type: 'clipboard-settled' })
  }

  /**
   * 在本次前台窗口上下文中展示固定列表。
   * @param clipboardPending 是否仍在等待当前选区。
   * @returns 无返回值。
   */
  private showTriggerPinnedCommands(clipboardPending = false): void {
    // 清除上次选区，避免点击固定命令时复用旧内容。
    this.panelContext = {
      searchQuery: '',
      pastedText: null,
      pastedImage: null,
      pastedFiles: null,
      windowInfo: this.currentWindowInfo
    }
    this.loadPinnedCommands(clipboardPending)
  }

  /**
   * Windows 单击立即、长按超出等待期限后交付固定列表，仅向未交互的最新会话补发选区。
   * @param cursorPoint 触发位置
   * @param triggerId 本次触发版本
   * @returns 捕获处理结束的 Promise
   */
  private async onMouseTriggerAsync(
    cursorPoint: { x: number; y: number },
    triggerId: number
  ): Promise<void> {
    let pinnedTimer: ReturnType<typeof setTimeout> | undefined
    let expectedRequestId = triggerId
    const immediate = platform.isWindows && this.config.longPressMs === 0
    try {
      // 首帧提交不依赖模拟复制、剪贴板事件或延时器，冷启动时先缓存完整列表。
      if (immediate) {
        this.showWindow(cursorPoint.x, cursorPoint.y)
        this.showTriggerPinnedCommands(true)
        expectedRequestId = this.panelRequestId
      }
      const lastSequence = clipboardManager.getLastCopiedSequence()

      // Linux 不支持模拟复制，直接展示固定列表。
      let newContent: ClipboardContent | null = null
      let pinnedShown = immediate
      if (!platform.isLinux) {
        // 超级面板触发前，临时提升 macOS 剪贴板轮询频率
        if (platform.isMacOS) {
          ClipboardMonitor.setClipboardPollingBoost(20, 400)
        }

        // 长按沿用已有窗口先定位、冷启动先复制的顺序。
        const repositioned = platform.isWindows && !immediate && !!this.getWindow()
        if (repositioned) this.showWindow(cursorPoint.x, cursorPoint.y)

        // 模拟复制（Cmd+C on macOS, Ctrl+C on Windows）
        const modifier = platform.isMacOS ? 'meta' : 'ctrl'
        const copied = WindowManager.simulateKeyboardTap('c', modifier)
        if (immediate && copied === false) {
          this.settleClipboard()
          return
        }

        // Windows 直接接收复制事件，避免首轮轮询与固定列表计时器同时到期。
        const capture = platform.isWindows
          ? clipboardManager.waitForNextCopiedContent(lastSequence, CLIPBOARD_WAIT_MS)
          : clipboardManager.getLastCopiedContent(CLIPBOARD_WAIT_MS, lastSequence)
        if (platform.isWindows && !immediate) {
          if (!repositioned) this.showWindow(cursorPoint.x, cursorPoint.y)
          // 长按连击沿用首击期限，定位和模拟复制的耗时计入预算。
          const elapsed = this.windowsShow ? Date.now() - this.windowsShow.startedAt : 0
          const delay = Math.max(0, WINDOWS_PINNED_DELAY_MS - elapsed)
          pinnedTimer = setTimeout(() => {
            if (this.pendingMouseTrigger !== triggerId || this.panelRequestId !== triggerId) return
            this.showTriggerPinnedCommands(true)
            // 固定列表本身会递增请求版本，仅允许本次捕获继续补发选区。
            expectedRequestId = this.panelRequestId
            pinnedShown = true
          }, delay)
        }
        const lastCopiedContent = await capture
        if (this.pendingMouseTrigger !== triggerId || this.panelRequestId !== expectedRequestId) {
          return
        }
        newContent = this.convertLastCopiedContent(lastCopiedContent)
      }
      if (!platform.isWindows) this.showWindow(cursorPoint.x, cursorPoint.y)
      if (newContent) {
        // 先交付的固定列表要保留到搜索返回，页面先就绪时仍有可用首帧。
        if (!pinnedShown) this.discardPendingMessages('super-panel-data')
        // 使用本次选区查询主进程指令服务。
        void this.requestSearch(newContent)

        // 如果是文本内容，异步请求翻译
        if (newContent.type === 'text' && newContent.text) {
          this.requestTranslation(newContent.text)
        }
      } else if (pinnedShown) {
        // 只结束等待，保留用户的导航位置。
        this.settleClipboard()
      } else {
        this.showTriggerPinnedCommands()
      }
    } catch (error) {
      console.error('[SuperPanel] 超级面板触发失败:', error)
      // 旧捕获的异常不能结束新一轮等待。
      if (this.pendingMouseTrigger === triggerId && this.panelRequestId === expectedRequestId) {
        this.settleClipboard()
      }
    } finally {
      clearTimeout(pinnedTimer)
      // 选区捕获期间可能达到回收期限，最新一次触发结束后再检查可见状态。
      if (this.pendingMouseTrigger === triggerId) {
        this.pendingMouseTrigger = null
        this.sleep.refresh()
      }
    }
  }

  /**
   * 创建超级面板窗口
   * @param x 触发位置横坐标
   * @param y 触发位置纵坐标
   * @returns 已注册指令服务的面板窗口
   * @throws Electron 创建窗口失败时抛出原始错误。
   */
  private createWindow(x: number, y: number): BrowserWindow {
    // 新窗口，标记未就绪
    this.windowReady = false
    this.discardPendingMessages()

    // 计算窗口位置（防止超出屏幕）
    const { position } = this.adjustPosition(x, y)

    const windowConfig: Electron.BrowserWindowConstructorOptions = {
      width: SUPER_PANEL_WIDTH,
      height: SUPER_PANEL_HEIGHT,
      x: position.x,
      y: position.y,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      show: false,
      hasShadow: true,
      type: 'panel',
      webPreferences: {
        preload: getPreloadPath(),
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        webSecurity: false
      }
    }

    // 超级面板打开右键菜单时沿用主窗口的毛玻璃状态。
    if (process.platform === 'darwin') {
      Object.assign(windowConfig, MACOS_HOST_WINDOW_OPTIONS)
    } else if (process.platform === 'win32') {
      Object.assign(windowConfig, getWindowsHostWindowOptions())
    } else if (process.platform === 'linux') {
      // Linux 默认窗口底色不透明，圆角外四角会露出白边；透明窗口让圆角干净。
      windowConfig.transparent = true
      windowConfig.backgroundColor = '#00000000'
    }

    const win = new BrowserWindow(windowConfig)
    initializeWindowsHostWindowMaterial(win)
    if (process.platform === 'win32' && isWindows11()) {
      // 在首次显示前为超级面板指定 Win11 原生圆角，与主搜索窗口保持一致材质与外框。
      WindowManager.setNativeWindowRoundedCorners(win.getNativeWindowHandle())
    }
    registerCommandHost(win.webContents)
    win.webContents.on('did-start-loading', () => {
      // 重载页面丢失展示身份时，同步回收面板独立所有者下的快照。
      if (this.windowReady) {
        this.clearSearchSnapshots()
        // 重载丢弃了未显示的快照，释放本轮唤起对隐藏窗口的回收保护。
        if (platform.isWindows && this.windowsShow !== null) this.hideWindow()
      }
      this.windowReady = false
    })

    // macOS: 不在 Dock 中显示。跳过进程类型变换，避免异步变换在面板显示后隐藏/重排窗口。
    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true
      })
    }

    // 加载超级面板页面（使用独立的 HTML 入口）
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/super-panel.html`)
    } else {
      win.loadFile(getRendererPath('super-panel.html'))
    }

    // Windows 等本次面板数据送达再显示，避免加载阶段的空白帧。
    if (!platform.isWindows) {
      win.once('ready-to-show', () => {
        void this.showPanelWindow(win)
      })
    }

    // 只跟踪真正的显示与隐藏，忽略 macOS 迁移 Space 时的临时切换。
    win.on('hide', () => {
      if (platform.isWindows) this.cancelWindowsShow()
      // 面板自身失焦或被代码隐藏后截取时，强制取新帧避免残影。
      recordWindowHide(win)
      if (!this.isPreparingMacSpace) this.sleep.hide()
      // Linux：隐藏后释放本面板的快照，不给下一次唤出留下过期的画面。
      if (platform.isLinux) clearWindowBlur(win)
    })
    win.on('show', () => {
      if (!this.isPreparingMacSpace) this.sleep.reset()
      if (platform.isWindows) this.watchWindowsDismiss(win)
    })
    // 点击固定列表会激活窗口，即使不再次触发也要保留用户正在操作的内容。
    win.on('focus', () => {
      if (platform.isWindows && this.clipboardPending) this.cancelFocusedCapture()
    })

    // Linux 毛玻璃：面板被拖到其它显示器时按新屏幕重新截屏。
    if (platform.isLinux) {
      win.on('move', () => handleWindowMoved(win, () => databaseAPI.dbGet('settings-general')))
    }

    // 失去焦点时关闭
    win.on('blur', () => {
      // 只在 Space 迁移或本面板的浮层已接管焦点时保留面板。
      if (this.isPreparingMacSpace || floatingOverlayWindowManager.isSuppressingBlurForHost(win)) {
        return
      }
      this.hideWindow()
    })

    // 窗口关闭时清理引用
    win.on('closed', () => {
      if (platform.isWindows) this.cancelWindowsShow()
      this.sleep.reset()
      this.superPanelWindow = null
      this.windowReady = false
      this.clearSearchSnapshots()
      // 窗口已销毁，释放可能包含大图或文件列表的上一次选区。
      this.panelContext = {
        searchQuery: '',
        pastedImage: null,
        pastedFiles: null,
        pastedText: null
      }
      this.currentWindowInfo = null
    })

    return win
  }

  /**
   * 调整窗口位置，防止超出屏幕边界
   */
  private adjustPosition(x: number, y: number): { position: { x: number; y: number } } {
    const display = screen.getDisplayNearestPoint({ x, y })
    const { workArea } = display

    let adjustedX = x
    let adjustedY = y

    // 右边溢出
    if (adjustedX + SUPER_PANEL_WIDTH > workArea.x + workArea.width) {
      adjustedX = workArea.x + workArea.width - SUPER_PANEL_WIDTH
    }
    // 左边溢出
    if (adjustedX < workArea.x) {
      adjustedX = workArea.x
    }
    // 下边溢出
    if (adjustedY + SUPER_PANEL_HEIGHT > workArea.y + workArea.height) {
      adjustedY = workArea.y + workArea.height - SUPER_PANEL_HEIGHT
    }
    // 上边溢出
    if (adjustedY < workArea.y) {
      adjustedY = workArea.y
    }

    return { position: { x: adjustedX, y: adjustedY } }
  }

  /**
   * 创建或定位面板，Windows 仅准备窗口，其他平台按原流程显示。
   * @param x 触发位置横坐标。
   * @param y 触发位置纵坐标。
   * @returns 无返回值。
   * @throws Electron 创建或显示面板失败时抛出原始错误。
   */
  private showWindow(x: number, y: number): void {
    // 用户先于预热触发时，由本次唤出负责创建，避免回收后又被定时器唤醒。
    clearTimeout(this.warmupTimer)
    if (platform.isWindows && !this.getWindow()?.isVisible()) {
      this.windowsShow ??= { startedAt: Date.now(), revealing: false }
    }
    if (this.superPanelWindow && !this.superPanelWindow.isDestroyed()) {
      // Windows 跨缩放比例移动时同步指定 DIP 尺寸，避免反复移动引入舍入漂移。
      const { position } = this.adjustPosition(x, y)
      if (platform.isWindows) {
        this.superPanelWindow.setBounds({
          ...position,
          width: SUPER_PANEL_WIDTH,
          height: SUPER_PANEL_HEIGHT
        })
        return
      }
      this.superPanelWindow.setPosition(position.x, position.y)
      void this.showPanelWindow(this.superPanelWindow)
    } else {
      // 创建新窗口
      this.superPanelWindow = this.createWindow(x, y)
    }
  }

  /**
   * 在亚克力遮罩下以非激活方式显示面板，首帧绘制后恢复可见性。
   * @param win 已收到面板数据的隐藏窗口。
   * @returns 首帧显示或请求失效后结束的 Promise。
   */
  private async revealWindowsPanel(win: BrowserWindow): Promise<void> {
    // 同一次唤出只等待一次首帧，搜索切换数据版本不应取消固定列表已开始的显示。
    const show = this.windowsShow
    if (!show || show.revealing || win.isVisible()) return
    show.revealing = true
    const hwnd = getHostWindowMaterial(win) === 'acrylic' ? win.getNativeWindowHandle() : null
    const masked = hwnd && WindowManager.setNativeWindowRevealMask(hwnd, true)
    let timeout: ReturnType<typeof setTimeout> | undefined
    /**
     * 防止旧帧回执误揭开下一次唤出的遮罩，销毁后不再操作 HWND。
     * @returns 无返回值。
     */
    const release = (): void => {
      if (this.releaseRevealMask !== release) return
      this.releaseRevealMask = undefined
      if (hwnd && !win.isDestroyed()) WindowManager.setNativeWindowRevealMask(hwnd, false)
    }
    try {
      // DWM 在 show 时重新提交材质，先遮住空白毛玻璃，等窗口可见后再等待合成。
      if (masked) {
        this.releaseRevealMask = release
        this.windowsShow = null
        recordWindowShow(win)
        win.showInactive()
      }
      // 实色窗口或系统不支持遮罩时先绘制再显示，渲染进程卡顿也不能永久遮住窗口。
      await Promise.race([
        win.webContents.executeJavaScript(
          'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))'
        ),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, WINDOWS_PANEL_REVEAL_TIMEOUT_MS)
        })
      ])
    } catch (error) {
      // 页面重载或关闭会中断脚本，仍有效的请求允许降级显示。
      if (!win.isDestroyed()) console.warn('[SuperPanel] 等待面板绘制失败:', error)
    } finally {
      clearTimeout(timeout)
      release()
    }
    if (masked || this.windowsShow !== show || win !== this.getWindow() || win.isVisible()) {
      return
    }
    this.windowsShow = null
    recordWindowShow(win)
    win.showInactive()
  }

  /**
   * 仅在显示期间监听外部按下与 Esc，监听不可用时由面板自身处理失焦和按键。
   * @param win 当前显示的超级面板。
   * @returns 无返回值。
   */
  private watchWindowsDismiss(win: BrowserWindow): void {
    if (!globalInputManager.acquire(PANEL_INPUT_CONSUMER)) {
      // 无全局钩子时非激活窗口无法感知外部点击，退回普通聚焦窗口。
      if (win === this.getWindow() && win.isVisible()) win.focus()
      return
    }
    globalInputManager.on(PANEL_INPUT_CONSUMER, 'mousedown', (event) => {
      // 触发键的按下可能先于原生回调，交给原监听处理，避免连击时先隐藏再重开。
      if (
        this.config.enabled &&
        this.config.longPressMs === 0 &&
        Number(event.button) === TRIGGER_BUTTONS[this.config.mouseButton]
      ) {
        return
      }
      if (win !== this.getWindow() || !win.isVisible()) return
      if (floatingOverlayWindowManager.isSuppressingBlurForHost(win)) return
      const point = screen.screenToDipPoint({ x: event.x, y: event.y })
      const { x, y, width, height } = win.getBounds()
      if (point.x >= x && point.x < x + width && point.y >= y && point.y < y + height) return
      this.hideWindow()
    })
    globalInputManager.on(PANEL_INPUT_CONSUMER, 'keydown', (event) => {
      // uiohook 的 Esc 扫描码为 1。已聚焦的面板和浮层自行处理编辑与导航。
      if (event.keycode !== 1 || win !== this.getWindow() || !win.isVisible() || win.isFocused()) {
        return
      }
      if (!floatingOverlayWindowManager.isSuppressingBlurForHost(win)) this.hideWindow()
    })
  }

  /**
   * 撤销 Windows 面板尚未交付的选区、搜索和首帧，并释放全局监听。
   * @returns 无返回值。
   */
  private cancelWindowsShow(): void {
    this.releaseRevealMask?.()
    this.windowsShow = null
    this.clipboardPending = false
    this.pendingMouseTrigger = null
    ++this.panelRequestId
    this.discardPendingMessages()
    globalInputManager.release(PANEL_INPUT_CONSUMER)
  }

  /**
   * 统一新建和缓存面板的 Space 迁移与显示，迁移期间不处理失焦隐藏。
   * @param win 即将显示的新建或缓存面板。
   * @returns 面板显示或窗口已销毁后结束的 Promise。
   * @throws Electron 显示面板失败时抛出原始错误。
   */
  private async showPanelWindow(win: BrowserWindow): Promise<void> {
    this.isPreparingMacSpace = true
    try {
      // 主窗口和超级面板使用同一策略，避免缓存面板停留在旧桌面。
      prepareMacPanelForShow(win)
    } catch (error) {
      // 锚点失败后仍尝试打开面板，避免用户操作没有反应。
      console.warn('[SuperPanel] macOS Space 迁移失败，尝试直接显示超级面板:', error)
    } finally {
      // 显示前恢复正常失焦行为，避免面板永久保持显示。
      this.isPreparingMacSpace = false
    }
    if (win.isDestroyed()) return
    if (platform.isLinux) {
      // ready-to-show 可能早于加载结束，此时毛玻璃逻辑会跳过首次截屏。
      if (win.webContents.isLoading()) {
        await new Promise<void>((resolve) => win.webContents.once('did-stop-loading', resolve))
        if (win.isDestroyed()) return
      }

      // 面板保持隐藏，避免 X11 将面板自身截入毛玻璃背景。
      try {
        await applyWindowBlurOnShow(win, () => databaseAPI.dbGet('settings-general'))
      } catch (error) {
        // 背景抓取失败时仍允许用户打开面板。
        console.warn('[SuperPanel] 应用毛玻璃模糊失败:', error)
      }
      if (win.isDestroyed()) return
    }

    // 背景准备期间的预抓帧仍然干净，等到真正显示前再记录时刻。
    recordWindowShow(win)
    win.show()
    win.focus()
  }

  /**
   * 向超级面板窗口广播消息（公共方法，供外部模块调用）
   */
  broadcastToSuperPanel(channel: string, data: any): void {
    if (this.superPanelWindow && !this.superPanelWindow.isDestroyed()) {
      this.superPanelWindow.webContents.send(channel, data)
    }
  }

  /**
   * 面板隐藏期间修改通用设置时，沿用原隐藏时间调整倒计时。
   * @returns 无返回值。
   */
  refreshSleepSettings(): void {
    this.sleep.refresh()
  }

  /**
   * 回收持续隐藏的面板，保留鼠标监听供下一次触发重建窗口。
   * @returns 无返回值。
   */
  private destroyHiddenPanel(): void {
    const panel = this.superPanelWindow
    // 正在处理的鼠标触发仍需使用该窗口交付选区，等待捕获完成再决定。
    if (
      !panel ||
      panel.isDestroyed() ||
      panel.isVisible() ||
      this.pendingMouseTrigger !== null ||
      this.windowsShow !== null
    ) {
      return
    }
    panel.destroy()
  }

  /**
   * 浮层因外部失焦关闭后，重新判断是否需要隐藏超级面板。
   * @returns 无返回值。
   */
  public recheckBlurHideAfterFloatingOverlay(): void {
    const panel = this.superPanelWindow
    // 其他窗口的浮层及仍在测量的请求不能阻止面板失焦隐藏。
    if (
      !panel ||
      panel.isDestroyed() ||
      !panel.isVisible() ||
      this.isPreparingMacSpace ||
      floatingOverlayWindowManager.isSuppressingBlurForHost(panel) ||
      panel.isFocused()
    ) {
      return
    }

    this.hideWindow()
  }

  /**
   * 隐藏超级面板窗口，仅在面板可见时记录隐藏时刻供截图取帧判断。
   * @returns 无返回值。
   */
  hideWindow(): void {
    const win = this.superPanelWindow
    if (!win || win.isDestroyed()) return
    // 已隐藏时再次调用只确保状态，避免重置隐藏时刻导致截图重复等待。
    if (win.isVisible()) {
      recordWindowHide(win)
    } else if (platform.isWindows && this.windowsShow !== null) {
      // 预加载时隐藏不会触发原生 hide，主动撤销等待并恢复休眠计时。
      this.cancelWindowsShow()
      this.sleep.hide()
      return
    }
    win.hide()
  }

  /**
   * 查询选区对应的指令，固定列表仍可操作时保留其无选区上下文。
   * @param content 本次触发捕获的剪贴板快照
   * @returns 查询结果交付、失效或回退后结束的 Promise。
   */
  private async requestSearch(content: ClipboardContent): Promise<void> {
    const requestId = ++this.panelRequestId
    try {
      const windowInfo = structuredClone(this.currentWindowInfo)
      const context: CommandContext = {
        searchQuery: content.type === 'text' ? content.text || '' : '',
        pastedText: content.type === 'text' ? content.text || null : null,
        pastedImage: content.type === 'image' ? content.image || null : null,
        pastedFiles: content.type === 'file' ? content.files || null : null,
        windowInfo
      }
      // 查询完成前仍可能点击上一次交付的固定命令，保持其上下文不变。
      const result = await getCommandService().query('super-panel', {
        sessionId: 'content',
        requestId,
        context: structuredClone(context),
        intent: 'panel'
      })
      // 隐藏、聚焦或下一次触发都会撤销尚未交付的搜索快照。
      if (requestId !== this.panelRequestId) {
        getCommandService().releaseSearch('super-panel', 'content', requestId)
        return
      }
      // 指令服务也会把异常包装成带 error 的空结果，不能当作有效搜索交付。
      if (result.error !== undefined) throw new Error(result.error)
      this.sendToSuperPanel('super-panel-data', {
        type: 'search',
        snapshot: { sessionId: 'content', requestId },
        results: result.panelResults,
        clipboardContent: content,
        windowInfo
      })
      this.panelContext = context
      this.clipboardPending = false
    } catch (error) {
      console.error('[SuperPanel] 搜索失败:', error)
      // 已交付固定列表时只结束等待，否则补齐首帧。
      if (requestId !== this.panelRequestId) return
      if (this.clipboardPending) this.settleClipboard()
      else this.showTriggerPinnedCommands()
    }
  }

  /**
   * 请求翻译选中的文本
   * 经 providerManager 按用户默认翻译提供商分发（内置 Bergamot 或插件翻译 provider）。
   * @param text 本次选区文本
   * @returns 翻译完成或过期丢弃后结束的 Promise
   */
  private async requestTranslation(text: string): Promise<void> {
    const requestId = this.panelRequestId
    try {
      const result = await providerManager.invoke('translation', { text })
      if (result?.text && requestId === this.panelRequestId) {
        this.sendToSuperPanel('super-panel-translation', {
          text: result.text,
          sourceText: text
        })
      }
    } catch (error) {
      // 没有可用的翻译提供商属于正常情形（用户未启用），静默处理
      console.error('[SuperPanel] 翻译请求失败:', error)
    }
  }

  private filterPinnedCommandsForDisplay(commands: any[]): any[] {
    const disabledPluginPaths = pluginsAPI.getDisabledPluginSet()
    const visibleCommands: any[] = []

    for (const command of commands) {
      if (command?.isFolder && Array.isArray(command.items)) {
        const visibleItems = command.items.filter(
          (item: any) => !(item?.type === 'plugin' && disabledPluginPaths.has(item.path))
        )

        if (visibleItems.length === 1) {
          visibleCommands.push(visibleItems[0])
        } else if (visibleItems.length > 1) {
          visibleCommands.push({
            ...command,
            items: visibleItems
          })
        }
        continue
      }

      if (command?.type === 'plugin' && disabledPluginPaths.has(command.path)) {
        continue
      }

      visibleCommands.push(command)
    }

    return visibleCommands
  }

  /**
   * 迁移固定列表身份并发布当前面板显示快照。
   * @param clipboardPending 是否正在等待本次触发的选区。
   * @returns 无返回值
   */
  private loadPinnedCommands(clipboardPending = false): void {
    ++this.panelRequestId
    this.clipboardPending = clipboardPending
    const type = clipboardPending ? 'pinned-pending' : 'pinned'
    // 旧快照由页面替换展示后释放，避免 IPC 送达前的点击丢失。
    try {
      // 从数据库读取超级面板固定列表
      const pinnedCommands = getCommandService().getPanelState()

      const visiblePinnedCommands = this.filterPinnedCommandsForDisplay(pinnedCommands)

      // 发送固定列表到超级面板窗口
      this.sendToSuperPanel('super-panel-data', {
        type,
        commands: visiblePinnedCommands,
        windowInfo: this.currentWindowInfo
      })
    } catch (error) {
      console.error('[SuperPanel] 加载超级面板固定列表失败:', error)
      this.sendToSuperPanel('super-panel-data', {
        type,
        commands: [],
        windowInfo: this.currentWindowInfo
      })
    }
  }

  /**
   * 回收页面销毁或重载后失去所有者的搜索快照。
   * @returns 无返回值
   */
  private clearSearchSnapshots(): void {
    this.clipboardPending = false
    this.pendingMessages = []
    getCommandService().cancel('super-panel', 'content', ++this.panelRequestId)
    getCommandService().cancel('super-panel', 'window', ++this.windowCommandRequestId)
  }

  /**
   * 丢弃未送达页面的消息，并释放其中尚未展示的搜索快照。
   * @param channel 仅丢弃此通道，不传时丢弃全部待发消息
   * @returns 无返回值
   */
  private discardPendingMessages(channel?: string): void {
    this.pendingMessages = this.pendingMessages.filter((message) => {
      if (channel && message.channel !== channel) return true
      const snapshot: PanelSearchSnapshot | undefined = message.data.snapshot
      if (snapshot)
        getCommandService().releaseSearch('super-panel', snapshot.sessionId, snapshot.requestId)
      return false
    })
  }

  /**
   * 发送数据到超级面板窗口（窗口未就绪时缓存消息）
   * @param channel 面板事件通道
   * @param data 当前会话快照
   * @returns 无返回值
   */
  private sendToSuperPanel(channel: string, data: any): void {
    if (this.superPanelWindow && !this.superPanelWindow.isDestroyed() && this.windowReady) {
      this.superPanelWindow.webContents.send(channel, data)
      // 选区等待结束消息没有列表，不能单独触发首帧显示。
      if (
        platform.isWindows &&
        channel === 'super-panel-data' &&
        data.type !== 'clipboard-settled'
      ) {
        void this.revealWindowsPanel(this.superPanelWindow)
      }
    } else {
      // 未就绪窗口仅保留各通道最新快照，避免首次展示过期输入。
      this.discardPendingMessages(channel)
      this.pendingMessages.push({ channel, data })
    }
  }

  /**
   * 注册超级面板相关 IPC 处理器。
   * @returns 无返回值。
   */
  private setupIPC(): void {
    // 所有启动经过统一解析、规则校验、mainHide 和历史处理。
    ipcMain.handle(
      'super-panel:launch',
      async (_event, command: any, snapshot?: PanelSearchSnapshot) => {
        const selection = snapshot
          ? { ...snapshot, resultId: command.resultId }
          : { command, context: this.panelContext }
        // 在隐藏窗口及后续清理之前捕获点击对应的可信输入快照。
        if (this.currentWindowInfo) windowManager.setPreviousActiveWindow(this.currentWindowInfo)
        const execution = getCommandService().execute('super-panel', {
          ...selection,
          source: 'super-panel'
        })
        this.hideWindow()
        return execution
      }
    )

    ipcMain.on('super-panel:release-search', (_event, snapshot: PanelSearchSnapshot) => {
      getCommandService().releaseSearch('super-panel', snapshot.sessionId, snapshot.requestId)
    })

    // 超级面板窗口准备好接收数据
    ipcMain.on('super-panel:ready', () => {
      this.windowReady = true
      // 发送所有缓存的消息
      for (const msg of this.pendingMessages.splice(0)) {
        this.sendToSuperPanel(msg.channel, msg.data)
      }
    })

    // 超级面板请求加载固定列表（从搜索模式切换回固定模式）
    ipcMain.on('super-panel:show-pinned', () => {
      this.loadPinnedCommands()
    })

    // 超级面板头像点击：隐藏超级面板，显示主搜索窗口
    ipcMain.on('super-panel:show-main-window', () => {
      this.hideWindow()
      // 将超级面板触发前的窗口信息设置到主窗口管理器，
      // 否则 showWindow() 会获取到超级面板自身作为 previousActiveWindow
      if (this.currentWindowInfo) {
        windowManager.setPreviousActiveWindow(this.currentWindowInfo)
      }
      windowManager.showWindow()
    })

    // 更新超级面板固定列表顺序
    ipcMain.handle('super-panel:mutate-pinned', (_event, operation) => this.mutatePanel(operation))
    ipcMain.handle('super-panel:update-pinned-order', (_event, commands: any[]) => {
      try {
        databaseAPI.dbPut('super-panel-pinned', normalizePanelState(commands))
        this.notifyPanelChanged()
        return { success: true }
      } catch (error) {
        console.error('[SuperPanel] 更新超级面板固定列表顺序失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    // 取消固定命令
    ipcMain.handle('super-panel:unpin-command', (_event, path: string, featureCode?: string) => {
      try {
        console.log('[SuperPanel] 收到取消固定请求:', { path, featureCode })
        let pinnedCommands = databaseAPI.dbGet('super-panel-pinned')
        if (!Array.isArray(pinnedCommands)) {
          pinnedCommands = []
        }

        // 递归处理文件夹内部的指令
        pinnedCommands = filterSuperPanelPinnedCommands(pinnedCommands, {
          path,
          featureCode
        }).items

        console.log('[SuperPanel] 更新后的固定列表:', pinnedCommands.length, '项')
        databaseAPI.dbPut('super-panel-pinned', pinnedCommands)

        // 重新加载固定列表
        this.loadPinnedCommands()
        console.log('[SuperPanel] 已重新加载固定列表')

        this.notifyPanelChanged()

        return { success: true }
      } catch (error) {
        console.error('[SuperPanel] 取消固定失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    // 固定命令到超级面板
    ipcMain.handle('super-panel:pin-command', (_event, command: any) => {
      try {
        let pinnedCommands = databaseAPI.dbGet('super-panel-pinned')
        if (!Array.isArray(pinnedCommands)) {
          pinnedCommands = []
        }

        // 检查是否已存在（避免重复添加）
        const entries = pinnedCommands.flatMap((item: any) =>
          item.isFolder ? item.items || [] : [item]
        )
        const exists = entries.some((cmd: any) => {
          if (command.featureCode) {
            return cmd.path === command.path && cmd.featureCode === command.featureCode
          }
          return cmd.path === command.path && cmd.name === command.name
        })

        if (!exists) {
          pinnedCommands.push({
            name: command.name,
            path: command.path || '',
            icon: command.icon || '',
            type: command.type,
            // 保留直接入口的来源，避免同路径的应用和本地启动项共用外观。
            subType: command.subType,
            featureCode: command.featureCode || '',
            pluginName: command.pluginName || '',
            pluginExplain: command.pluginExplain || '',
            cmdType: command.cmdType || 'text'
          })
          databaseAPI.dbPut('super-panel-pinned', pinnedCommands)
          this.loadPinnedCommands()
          this.notifyPanelChanged()
        }

        return { success: true }
      } catch (error) {
        console.error('[SuperPanel] 固定到超级面板失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    // 获取超级面板固定列表
    ipcMain.handle('super-panel:get-pinned', () => {
      try {
        const pinnedCommands = databaseAPI.dbGet('super-panel-pinned')
        if (!Array.isArray(pinnedCommands)) return []

        const flattened: any[] = []
        for (const cmd of pinnedCommands) {
          if (cmd.isFolder && Array.isArray(cmd.items)) {
            flattened.push(...cmd.items)
          } else {
            flattened.push(cmd)
          }
        }
        return flattened
      } catch {
        return []
      }
    })

    // 超级面板添加当前窗口到屏蔽列表
    ipcMain.handle('super-panel:add-blocked-app', async () => {
      try {
        if (!this.currentWindowInfo?.app) {
          return { success: false, error: '无法获取当前窗口信息' }
        }

        const appName = this.currentWindowInfo.app

        // 去重检查（app 名称忽略大小写）
        const alreadyBlocked = this.config.blockedApps.some(
          (b) => b.app.toLowerCase() === appName.toLowerCase()
        )
        if (alreadyBlocked) {
          this.hideWindow()
          return { success: true, app: appName.replace(/\.(exe|app)$/i, '') }
        }

        // 生成 label（去掉 .exe / .app 后缀）
        const label = appName.replace(/\.(exe|app)$/i, '')

        // 构造 BlockedApp 对象
        const blockedApp: BlockedApp = {
          app: appName,
          bundleId: this.currentWindowInfo.bundleId,
          label
        }

        // 添加到内存中的屏蔽列表
        this.config.blockedApps.push(blockedApp)

        // 持久化到数据库
        const data = databaseAPI.dbGet('settings-general') || {}
        data.superPanelBlockedApps = this.config.blockedApps
        databaseAPI.dbPut('settings-general', data)

        // 隐藏超级面板窗口
        this.hideWindow()

        console.log('[SuperPanel] 已将应用添加到屏蔽列表:', label)
        return { success: true, app: label }
      } catch (error) {
        console.error('[SuperPanel] 添加屏蔽应用失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    // 超级面板文件位置快捷跳转
    ipcMain.handle('super-panel:get-file-location-windows', async () => {
      if (process.platform !== 'win32' && process.platform !== 'darwin') {
        return []
      }

      try {
        const windows = WindowManager.getAllExplorerWindows()
        console.log('[SuperPanel] 获取文件位置窗口成功:', {
          platform: process.platform,
          count: windows.length
        })
        return windows
      } catch (error) {
        console.error('[SuperPanel] 获取文件位置窗口失败:', error)
        return []
      }
    })

    ipcMain.handle('super-panel:is-file-location-window', async (_event, hwnd: number) => {
      if (
        process.platform !== 'win32' ||
        typeof hwnd !== 'number' ||
        !Number.isFinite(hwnd) ||
        hwnd <= 0
      ) {
        return { supported: false, isFileLocation: false }
      }

      try {
        return {
          supported: true,
          isFileLocation: WindowManager.isFileLocationWindow(hwnd)
        }
      } catch (error) {
        console.error('[SuperPanel] 判断文件位置窗口失败:', error)
        return { supported: false, isFileLocation: false }
      }
    })

    ipcMain.handle(
      'super-panel:set-file-location-address-bar',
      async (_event, target: number | string | FileLocationWindowInfo, address: string) => {
        if (
          (process.platform !== 'win32' && process.platform !== 'darwin') ||
          !target ||
          !address
        ) {
          return false
        }

        try {
          const success = WindowManager.setAddressBar(target, address)
          console.log('[SuperPanel] 设置文件位置地址栏结果:', {
            platform: process.platform,
            target,
            address,
            success
          })
          return success
        } catch (error) {
          console.error('[SuperPanel] 设置文件位置地址栏失败:', error)
          return false
        }
      }
    )

    // 窗口规则同样直接使用隔离搜索线程，版本检查避免旧窗口结果回流。
    ipcMain.handle('super-panel:search-window-commands', async (_event, windowInfo) => {
      const requestId = ++this.windowCommandRequestId
      const panelRequestId = this.panelRequestId
      const result = await getCommandService().query('super-panel', {
        sessionId: 'window',
        requestId,
        context: { ...this.panelContext, searchQuery: '', windowInfo },
        intent: 'window'
      })
      if (requestId !== this.windowCommandRequestId || panelRequestId !== this.panelRequestId) {
        getCommandService().releaseSearch('super-panel', 'window', requestId)
        return
      }
      this.sendToSuperPanel('super-panel-window-commands-data', {
        requestId,
        snapshot: { sessionId: 'window', requestId },
        results: result.windowCommands
      })
      return { requestId, results: result.windowCommands }
    })
  }
}

export default new SuperPanelManager()
