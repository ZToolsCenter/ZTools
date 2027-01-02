import { is, platform } from '@electron-toolkit/utils'
import { app, BrowserWindow, screen } from 'electron'
import { getPreloadPath, getRendererPath } from '../utils/appBundlePath'

import databaseAPI from '../api/shared/database'
import { FloatingDialogWindow } from '../core/floatingDialogWindow'
import floatingOverlayWindowManager from '../core/floatingOverlayWindowManager'

import globalInputManager from '../core/globalInputManager.js'
import { WindowManager as NativeWindowManager } from '../core/native/index.js'
import { recordWindowHide, recordWindowShow } from '../core/screenCapture'
import clipboardManager from './clipboardManager'

import { watchDisplayLayout } from '../utils/displayLayout'
import {
  applyHostWindowOpacity,
  broadcastToTrustedHostWindows,
  getHostWindowMaterial,
  getWindowsHostWindowOptions,
  initializeWindowsHostWindowMaterial,
  MACOS_HOST_WINDOW_OPTIONS
} from '../utils/windowMaterial'
import { isWindows11 } from '../utils/windowUtils'
import pluginManager from './pluginManager'
import { prepareMacPanelForShow } from '../utils/macPanelSpace'
import { applyWindowBlurOnShow, clearWindowBlur, handleWindowMoved } from '../utils/windowBlur'
import { installWindowHoverReset } from '../utils/windowHover'
import {
  normalizeCompactMainWindowHeader,
  resolveMainWindowHeaderHeight
} from '../../shared/mainWindowLayout'
import { MODIFIER_NAMES, normalizeShortcutModifiers } from '../../shared/shortcut'
import type { ReservedQuickLaunchDigits } from '../../shared/searchPreferences'

import type { SleepingSearch } from '../../shared/mainWindowSleep'
import type { MainSearchInput } from '../../shared/mainSearch'

import type { PluginLaunchOptions } from '../common/pluginLaunch'
import { BlurHidePolicy } from './window/blurHidePolicy'
import { MainWindowShortcut } from './window/mainWindowShortcut'
import { MainWindowSleepController } from './window/mainWindowSleepController'
import { TrayController } from './window/trayController'
import { WindowPlacement } from './window/windowPlacement'

const WINDOW_BLUR_DRAG_INPUT_CONSUMER = 'window-blur-drag'
// 主窗口隐藏后等待多久释放模糊背景：等应用内部切到超级面板之类的后续唤出。
const BLUR_RELEASE_DELAY_MS = 800

const WINDOWS_HOTKEY_REFOCUS_DELAY_MS = 80
const WINDOWS_SEARCH_REVEAL_TIMEOUT_MS = 120
const HOTKEY_TRANSIENT_BLUR_MS = 350

interface WindowShowOptions {
  windowsHotkey?: boolean
  doubleTap?: boolean
  searchInput?: MainSearchInput
}

interface WindowsHotkeyFocus {
  window: BrowserWindow
  blurUntil: number
  retry: ReturnType<typeof setTimeout> | null
  showing: boolean
  blurRefocusScheduled: boolean
}

/**
 * 应用快捷键触发时携带的文件输入
 */
interface AppShortcutInputFile {
  path: string
  name: string
  isDirectory: boolean
  isFile?: boolean
}

/**
 * 应用快捷键触发时携带的当前输入上下文
 */
interface AppShortcutLaunchContext {
  searchQuery: string
  pastedImage: string | null
  pastedFiles: AppShortcutInputFile[] | null
  pastedText: string | null
}

interface WindowManagerHost {
  bindRecreatedMainWindow(window: BrowserWindow): void
  launchPlugin(options: PluginLaunchOptions): Promise<{ success: boolean; error?: string }>
  handleGlobalShortcutTrigger(target: string, context: AppShortcutLaunchContext): Promise<void>
  openSuperPanelAtCursor(): void
  isFloatingBallEnabled(): boolean
  /**
   * 将悬浮球保持在目标主窗口上方，避免主窗口显示或重新聚焦后遮挡悬浮球。
   * @param window 需要作为相对参考的主窗口实例。
   * @returns 无返回值。
   */
  raiseFloatingBallAboveMainWindow(window: BrowserWindow): void
  toggleFloatingBall(): Promise<void>
  updateFloatingBallTheme(data: { primaryColor: string; customColor?: string }): void
  checkUpdate(): Promise<{ hasUpdate: boolean; success?: boolean; error?: string }>
}

/**
 * 窗口管理器
 * 负责主窗口的创建、显示/隐藏、快捷键注册等
 */
class WindowManager {
  private host!: WindowManagerHost
  private mainWindow: BrowserWindow | null = null
  private pendingFloatingBallRaise?: {
    window: BrowserWindow
    repaintPlugin: boolean
    immediate: NodeJS.Immediate
  }
  private readonly placement = new WindowPlacement(() => this.mainWindow)
  private readonly blurHide = new BlurHidePolicy()
  private readonly mainWindowSleep = new MainWindowSleepController({
    getWindow: () => this.mainWindow,
    clearWindow: () => {
      this.mainWindow = null
    },
    createWindow: () => this.createWindow(),
    bindRecreatedWindow: (window) => this.host.bindRecreatedMainWindow(window),
    isQuitting: () => this.isQuitting,
    hasAttachedPlugin: () => !!pluginManager.getCurrentPluginPath(),
    cancelAutoBackToSearch: () => this.cancelAutoBackToSearchTimer(),
    getSearchContext: () => this.appShortcutLaunchContext
  })
  private readonly tray = new TrayController({
    getShortcut: () => this.getCurrentShortcut(),
    toggleFromClick: () => this.toggleWindow(),
    toggleFromMenu: () => this.toggleFromTrayMenu(),
    showSettings: () => this.showSettings(),
    markQuitting: () => this.setQuitting(true),
    getHost: () => this.host
  })
  private readonly shortcut = new MainWindowShortcut({
    toggleWindow: () => this.toggleWindow(),
    toggleWindowFromDoubleTap: () => this.toggleWindowFromDoubleTap(),
    refreshTrayMenu: () => this.refreshTrayMenu(),
    releaseMouseTracking: () => this.releaseMouseStateTracking()
  })
  private wakeRequest = 0
  private pendingSearchInput?: MainSearchInput
  private searchRevealRequest: number | undefined
  private isQuitting = false // 是否正在退出应用
  private previousActiveWindow: {
    app?: string
    platform?: 'win32' | 'darwin'
    kind?: 'windows-explorer' | 'windows-file-dialog' | 'mac-finder' | 'mac-file-dialog'
    preciseTarget?: boolean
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
    windowId?: number
    finderId?: number
    path?: string
    url?: string
    axRole?: string
    axSubrole?: string
  } | null = null // 打开应用前激活的窗口
  // private _shouldRestoreFocus = true // TODO: 是否在隐藏窗口时恢复焦点（待实现）

  private autoBackToSearchTimer: NodeJS.Timeout | null = null // 自动返回搜索定时器
  private autoBackToSearchConfig: string = 'never' // 自动返回搜索配置

  private lastFocusTarget: 'mainWindow' | 'plugin' | null = null // 窗口隐藏前的焦点状态
  private isRestoringFocus: boolean = false // 是否正在恢复焦点状态（防止 focus 事件监听器干扰）

  private lastBlurHideTime: number = 0 // blur 导致隐藏窗口的时间戳（用于解决托盘点击竞态）
  private blurHideTimer: ReturnType<typeof setTimeout> | null = null // Linux blur 延迟隐藏定时器
  private blurReleaseTimer?: ReturnType<typeof setTimeout>
  private isPreparingMacSpace = false // 透明迁移阶段不恢复输入焦点，正式显示时再恢复
  private windowsHotkeyFocus: WindowsHotkeyFocus | null = null
  private transientBlurSuppressTimer: ReturnType<typeof setTimeout> | null = null
  private pendingMacSummonBlur = false // macOS 唤出期间未由鼠标操作处理的失焦
  // 全局左键状态用于区分“点击外部关闭”和“从外部拖文件进窗口”。拖拽时 blur 先挂起，等 mouseup 再判断。
  private leftMouseDown: boolean = false // 全局左键是否按下，用于拖拽时延迟 blur 隐藏
  private windowsOutsideMouseDown = false // 等待 mouseup 确认 Windows 前台是否已切走
  private pendingBlurHideOnMouseUp: boolean = false // 有待处理的窗外操作，等待 mouseup 再决定是否隐藏
  private pendingBlurHideTimer: ReturnType<typeof setTimeout> | null = null // mouseup 兜底定时器
  private mouseStateTrackingStarted: boolean = false
  private appShortcuts: Map<string, string> = new Map() // 应用快捷键映射表 (快捷键 -> 目标指令)
  private wakeupBlacklist: Array<{ app: string; bundleId?: string; label?: string }> = [] // 唤醒黑名单
  private onThemeInfoChanged: (() => void) | null = null // 主题信息变更回调钩子
  private compactMainWindowHeader = false // 主窗口是否使用紧凑顶部栏
  // 应用快捷键触发时携带的当前输入上下文
  private appShortcutLaunchContext: AppShortcutLaunchContext = {
    searchQuery: '',
    pastedImage: null,
    pastedFiles: null,
    pastedText: null
  }

  /**
   * 绑定主窗口重建和指令启动所需的服务。
   * @param host 主进程入口提供的窗口重绑定与启动接口。
   * @returns 无返回值。
   */
  public setHost(host: WindowManagerHost): void {
    this.host = host
  }

  /**
   * 更新焦点目标（供外部调用,如 pluginManager）
   */
  public updateFocusTarget(target: 'mainWindow' | 'plugin'): void {
    this.lastFocusTarget = target
    console.log('[Window] 焦点目标已更新:', target)
  }

  /**
   * 通知渲染进程返回搜索页面。
   * @returns 无返回值。
   */
  public notifyBackToSearch(): void {
    this.mainWindow?.webContents.send('back-to-search')
  }

  /**
   * 更新主窗口顶部栏密度，后续窗口尺寸和插件视图布局统一读取该状态。
   * @param enabled 是否启用紧凑顶部栏。
   * @returns 无返回值。
   */
  public setCompactMainWindowHeader(enabled: boolean): void {
    this.compactMainWindowHeader = normalizeCompactMainWindowHeader(enabled)
  }

  /**
   * 获取当前主窗口顶部栏高度。
   * @returns 当前主窗口顶部栏高度，单位为像素。
   */
  public getMainWindowHeaderHeight(): number {
    return resolveMainWindowHeaderHeight(this.compactMainWindowHeader)
  }

  private isLeftMouseButton(button: unknown): boolean {
    return Number(button) === 1
  }

  private clearPendingBlurHideTimer(): void {
    if (this.pendingBlurHideTimer) {
      clearTimeout(this.pendingBlurHideTimer)
      this.pendingBlurHideTimer = null
    }
  }

  /**
   * 检查文件关联、模态对话框、独立浮层和 E2E 是否要求保留主窗口。
   * @returns 需要忽略失焦和窗外点击时返回 true。
   */
  private isBlurHideSuppressed(): boolean {
    return this.blurHide.isBlurHideSuppressed()
  }

  /**
   * 在独立浮层接管焦点前取得一次主窗口失焦保护。
   * @returns 仅释放本次保护的函数。
   */
  public acquireBlurHideSuppression(): () => void {
    return this.blurHide.acquireBlurHideSuppression()
  }

  /**
   * 独立浮层因外部失焦关闭后，重新判断是否需要隐藏主窗口。
   * @returns 无返回值。
   */
  public recheckBlurHideAfterFloatingOverlay(): void {
    const host = this.mainWindow
    // 主窗口或插件已接回焦点，或仍有其他操作持有失焦保护时，保留窗口。
    if (
      !host ||
      host.isDestroyed() ||
      !host.isVisible() ||
      this.isPreparingMacSpace ||
      (!platform.isMacOS && this.transientBlurSuppressTimer) ||
      this.isBlurHideSuppressed() ||
      host.isFocused() ||
      pluginManager.isPluginViewFocused()
    ) {
      return
    }

    // macOS 浮层会在按下时关闭，复查时拖拽或本次唤出可能仍未结束。
    if (platform.isMacOS && this.deferBlurHideIfNeeded()) return
    this.hideWindowAfterBlur()
  }

  /**
   * 为常规失焦和 macOS 浮层关闭后的复查统一处理唤出保护与拖拽。
   * @returns 需要等待鼠标松开或唤出保护结束时返回 true。
   */
  private deferBlurHideIfNeeded(): boolean {
    // 其他平台在唤出保护期内直接忽略失焦，保持原有激活流程。
    if (this.transientBlurSuppressTimer && !platform.isMacOS) return true

    // 拖入文件时以最终落点为准，即使 macOS 的唤出保护尚未结束。
    if (this.leftMouseDown) {
      this.deferBlurHideUntilMouseUp()
      return true
    }

    // 浮层释放保护前鼠标可能已经松开，保留这次失焦供唤出计时器复查。
    if (this.transientBlurSuppressTimer) {
      this.pendingMacSummonBlur = true
      return true
    }
    return false
  }

  /**
   * 为本次窗口唤出保留短暂的焦点稳定时间。
   * @param window 本次唤出的宿主窗口。
   * @param durationMs 保护时长，单位为毫秒。
   * @returns 无返回值。
   */
  private suppressBlurHideTransiently(window: BrowserWindow, durationMs: number): void {
    if (this.transientBlurSuppressTimer) {
      clearTimeout(this.transientBlurSuppressTimer)
    }
    this.transientBlurSuppressTimer = setTimeout(() => {
      this.transientBlurSuppressTimer = null
      const pendingBlur = this.pendingMacSummonBlur
      this.pendingMacSummonBlur = false

      // 忽略过期窗口的事件，以及系统已经恢复焦点的瞬时失焦。
      if (
        !pendingBlur ||
        this.isQuitting ||
        this.mainWindow !== window ||
        window.isDestroyed() ||
        !window.isVisible() ||
        this.isBlurHideSuppressed() ||
        window.isFocused() ||
        pluginManager.isPluginViewFocused()
      ) {
        return
      }

      // 按住左键时仍可能拖文件进窗口，由鼠标松开的位置决定。
      if (this.leftMouseDown) {
        this.deferBlurHideUntilMouseUp()
      } else {
        this.hideWindowAfterBlur()
      }
    }, durationMs)
  }

  /**
   * 清理 macOS 的失焦保护和 macOS、Windows 当前窗口的待处理鼠标操作。
   * @returns 无返回值。
   */
  private cancelSummonBlur(): void {
    if (!platform.isMacOS && !platform.isWindows) return

    // 新一轮窗口显示不得继承上一轮的失焦或鼠标松开处理。
    if (this.transientBlurSuppressTimer) clearTimeout(this.transientBlurSuppressTimer)
    this.transientBlurSuppressTimer = null
    this.pendingMacSummonBlur = false
    this.windowsOutsideMouseDown = false
    this.pendingBlurHideOnMouseUp = false
    this.clearPendingBlurHideTimer()
  }

  /**
   * 失焦后隐藏主窗口，让用户刚切换到的应用保留焦点。
   * @returns 无返回值。
   */
  private hideWindowAfterBlur(): void {
    // 记录自动隐藏时刻以避免同一次托盘点击又唤出窗口。
    this.lastBlurHideTime = Date.now()
    this.hideWindow(false)
  }

  /**
   * 将本次外部鼠标操作留到松开时处理。
   * @returns 无返回值。
   */
  private deferBlurHideUntilMouseUp(): void {
    this.pendingBlurHideOnMouseUp = true
    this.clearPendingBlurHideTimer()

    // 兜底：如果系统没有发出 mouseup，不让 pending 状态永久阻止窗口关闭。
    this.pendingBlurHideTimer = setTimeout(() => {
      this.pendingBlurHideTimer = null
      if (!this.pendingBlurHideOnMouseUp) return

      this.pendingBlurHideOnMouseUp = false
      if (this.isBlurHideSuppressed() || this.transientBlurSuppressTimer) return
      if (this.mainWindow?.isFocused()) return
      if (pluginManager.isPluginViewFocused()) return

      this.hideWindowAfterBlur()
    }, 15000)
  }

  /**
   * 按外部鼠标操作的落点决定保留主窗口或隐藏。
   * @returns 无返回值。
   */
  private resolveDeferredBlurHideOnMouseUp(): void {
    // 本次鼠标操作已经决定窗口去留，清除保护期内的待处理失焦。
    this.pendingBlurHideOnMouseUp = false
    this.pendingMacSummonBlur = false
    this.clearPendingBlurHideTimer()

    if (!this.mainWindow?.isVisible()) return
    if (this.isBlurHideSuppressed()) return
    if (!platform.isMacOS && this.transientBlurSuppressTimer) return

    // 拖拽最终落在窗口内时保持窗口；落在窗口外时按普通外部点击处理并关闭。
    const cursorPoint = screen.getCursorScreenPoint()
    if (this.placement.isPointInsideMainWindow(cursorPoint)) {
      if (!this.mainWindow.isFocused() && !pluginManager.isPluginViewFocused()) {
        this.mainWindow.focus()
      }
      return
    }

    this.hideWindowAfterBlur()
  }

  /**
   * 跟踪全局左键，兼顾窗外点击和从其他应用拖入文件。
   * @returns 无返回值。
   */
  private startMouseStateTracking(): void {
    if (this.mouseStateTrackingStarted) return
    this.mouseStateTrackingStarted = true

    // 使用主进程的全局鼠标事件，而不是渲染层 drag 事件，因为 blur 会早于文件进入渲染层发生。
    globalInputManager.on(WINDOW_BLUR_DRAG_INPUT_CONSUMER, 'mousedown', (event) => {
      if (!this.isLeftMouseButton(event.button)) return
      this.leftMouseDown = true

      const host = this.mainWindow
      if (!host?.isVisible() || this.isBlurHideSuppressed()) return

      if (platform.isWindows) {
        this.windowsOutsideMouseDown = !this.placement.isPointInsideMainWindow(
          screen.getCursorScreenPoint()
        )
        if (this.windowsOutsideMouseDown && !this.isWindowsForeground(host)) {
          // 用户已在操作窗外内容，取消补激活，避免抢回前台。
          this.cancelWindowsHotkeyFocus()
          this.deferBlurHideUntilMouseUp()
        }
      } else if (
        platform.isMacOS &&
        this.transientBlurSuppressTimer &&
        !this.isPreparingMacSpace &&
        !this.placement.isPointInsideMainWindow(screen.getCursorScreenPoint())
      ) {
        this.deferBlurHideUntilMouseUp()
      }
    })

    globalInputManager.on(WINDOW_BLUR_DRAG_INPUT_CONSUMER, 'mouseup', (event) => {
      if (!this.isLeftMouseButton(event.button)) return

      this.leftMouseDown = false
      const outsideWindowsPress = this.windowsOutsideMouseDown
      this.windowsOutsideMouseDown = false

      // 原生补激活后可能只切换了 Win32 前台，Electron 没发出 blur。
      const host = this.mainWindow
      if (
        this.pendingBlurHideOnMouseUp ||
        (outsideWindowsPress && host?.isVisible() && !this.isWindowsForeground(host))
      ) {
        this.resolveDeferredBlurHideOnMouseUp()
      }
    })

    globalInputManager.acquire(WINDOW_BLUR_DRAG_INPUT_CONSUMER)
  }

  /**
   * 获取主窗口所在的显示器。
   * @returns 显示器 ID，没有主窗口时为 null。
   */
  public getCurrentDisplayId(): number | null {
    return this.placement.getCurrentDisplayId()
  }

  /**
   * 判断最后一个窗口消失是否由后台休眠触发。
   * @returns 主进程应继续驻留时为 true。
   */
  public isMainWindowSleeping(): boolean {
    return this.mainWindowSleep.isMainWindowSleeping()
  }

  /**
   * 读取休眠前的搜索状态，恢复原有自动清空语义。
   * @returns 休眠快照，普通启动时为 null。
   */
  public takeSleepingSearch(): SleepingSearch | null {
    return this.mainWindowSleep.takeSleepingSearch()
  }

  /**
   * 根据实际隐藏时长和最近保存的设置调整回收时间。
   * @returns 无返回值。
   */
  public scheduleMainWindowSleep(): void {
    this.mainWindowSleep.scheduleMainWindowSleep()
  }

  /**
   * 按需重建休眠的宿主；并发唤醒等待同一个页面装好事件监听。
   * @returns 可接收搜索和插件指令的宿主；退出或加载失败时为 null。
   */
  public ensureMainWindowReady(): Promise<BrowserWindow | null> {
    return this.mainWindowSleep.ensureMainWindowReady()
  }

  /**
   * 等待可接收输入的搜索页，只允许最近一次唤出请求接管主窗口。
   * @param input 要直接显示的文件或搜索词。
   * @returns 宿主就绪并调度显示后返回 true，被取消或加载失败时返回 false。
   */
  public async showSearch(input: MainSearchInput): Promise<boolean> {
    const request = ++this.wakeRequest
    // 旧插件可能更早等待同一个重建回执，必须在让出执行权前阻止它先唤出窗口。
    pluginManager.invalidateLaunchPrechecks()
    const win = await this.ensureMainWindowReady()
    // 等待重建期间可能出现新的唤出或隐藏操作，不能再拆卸新插件。
    if (!win || win !== this.mainWindow || win.isDestroyed() || request !== this.wakeRequest)
      return false
    return this.showWindow({ searchInput: input })
  }

  /**
   * 在即将显示搜索页时释放原生插件和加载占位，交由本轮焦点恢复提交输入。
   * @param input 本次显式输入。
   * @returns 无返回值。
   */
  private prepareSearchInput(input: MainSearchInput): void {
    // 先取消旧启动，防止异步就绪的插件在搜索内容提交后重新挂载。
    pluginManager.hidePluginView()
    this.updateFocusTarget('mainWindow')
    this.pendingSearchInput = input
  }

  /**
   * 创建主窗口，绑定当前宿主的显示器、插件尺寸与焦点生命周期。
   * @returns 创建完成的主窗口实例。
   */
  public createWindow(): BrowserWindow {
    // 创建窗口前读取布局偏好，避免首次显示后再跳变高度。
    const settings = databaseAPI.dbGet('settings-general')
    this.setCompactMainWindowHeader(settings?.compactMainWindowHeader === true)

    // 根据平台设置不同的窗口配置
    const windowConfig: Electron.BrowserWindowConstructorOptions = {
      type: 'panel',
      title: 'ZTools',
      ...this.placement.getInitialBounds(this.getMainWindowHeaderHeight()),
      alwaysOnTop: true,
      frame: false, // 无边框
      resizable: false, // 禁止用户手动调整窗口大小
      maximizable: false, // 禁用最大化
      skipTaskbar: true,
      show: false,
      hasShadow: true, // 启用窗口阴影（可调整为 false 来移除阴影）
      webPreferences: {
        preload: getPreloadPath(),
        backgroundThrottling: false, // 窗口最小化时是否继续动画和定时器
        contextIsolation: true, // 禁用上下文隔离, 渲染进程和preload共用window对象
        nodeIntegration: false, // 渲染进程禁止直接使用 Node
        spellcheck: false, // 禁用拼写检查
        webSecurity: false
      }
    }

    // 让跨窗菜单获取焦点时仍能透出主窗口背后的内容。
    if (platform.isMacOS) {
      Object.assign(windowConfig, MACOS_HOST_WINDOW_OPTIONS)
    }
    // 在创建 HWND 前选择与系统合成方式匹配的材质参数。
    else if (platform.isWindows) {
      Object.assign(windowConfig, getWindowsHostWindowOptions())
    }
    // Linux 系统配置
    else if (platform.isLinux) {
      // 不设置 type: 'panel'：X11 下 panel 类型会启用 focus-follows-mouse，
      // 会导致鼠标移出窗口时 blur 就被触发从而隐藏窗口。
      // Linux 下我们通过 setAlwaysOnTop 保持置顶层级，不需要 panel 类型。
      delete windowConfig.type
      // Linux 没有原生亚克力/毛玻璃：改用透明窗口，正文叠色按用户设置的明暗 alpha 透出桌面。
      windowConfig.transparent = true
      windowConfig.backgroundColor = '#00000000'
    }

    this.mainWindow = new BrowserWindow(windowConfig)
    initializeWindowsHostWindowMaterial(this.mainWindow)
    if (isWindows11()) {
      // 在首次显示前指定原生圆角，避免 DWM 隐藏过渡回退为直角矩形。
      NativeWindowManager.setNativeWindowRoundedCorners(this.mainWindow.getNativeWindowHandle())
    }

    // 强化置顶层级并允许在所有桌面和全屏应用上显示。
    // 跳过进程类型变换（skipTransformProcessType）：本应用以 LSUIElement + app.dock.hide()
    // 自行维持 accessory 状态，而该变换是异步的，会在窗口显示后异步隐藏/重排窗口，是面板
    // “一闪而过”或落到桌面 Space 的根源。
    this.mainWindow.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
    if (platform.isMacOS) {
      this.mainWindow.setAlwaysOnTop(true, 'modal-panel', 1)
    } else {
      this.mainWindow.setAlwaysOnTop(true)
    }

    // 生命周期以原生可见性为准，覆盖快捷键、失焦、插件和直接 hide()。
    const host = this.mainWindow
    /**
     * 显示器变化时校正可见宿主，隐藏窗口留到下次呼出按用户策略定位。
     * @returns 无返回值。
     */
    const onLayoutChange = (): void => {
      if (this.mainWindow !== host || host.isDestroyed() || !host.isVisible()) return
      this.placement.fitCurrentDisplay()
    }
    const stopWatchingLayout = watchDisplayLayout(onLayoutChange)
    /**
     * 在原生窗口完成尺寸调整后，将实际内容区同步给当前嵌入视图。
     * @returns 无返回值。
     */
    const onHostResize = (): void => {
      if (this.mainWindow === host && !host.isDestroyed()) pluginManager.updatePluginViewBounds()
    }
    host.on('resize', onHostResize)
    this.mainWindowSleep.trackSearchPage(host)
    // macOS Space 迁移会临时显示和隐藏窗口，只在实际退出时清除悬停。
    installWindowHoverReset(host, () => !this.isPreparingMacSpace)
    // Linux 毛玻璃：跨屏移动后按新屏幕重新截取桌面。
    if (platform.isLinux) {
      /**
       * 窗口移动时检查当前快照是否还覆盖主窗口。
       * @returns 无返回值。
       */
      const onHostMoved = (): void => {
        handleWindowMoved(host, () => databaseAPI.dbGet('settings-general'))
      }
      host.on('move', onHostMoved)
    }
    /**
     * 记录主窗口隐藏时刻，释放拖动尺寸锁、关闭浮层、清理焦点并安排后台资源回收。
     * @returns 无返回值。
     */
    const onHostHidden = (): void => {
      // 直接调用原生 hide() 的路径也要解锁，保留隐藏窗口的边界。
      if (this.mainWindow === host) this.placement.clearSizeLock()
      // 宿主已隐藏，立即取消该宿主的浮层会话。
      floatingOverlayWindowManager.closeForHiddenHost(host)
      // 插件可能先自行隐藏宿主，再发起截图。保留这次隐藏的时刻供取帧判断。
      recordWindowHide(host)
      if (this.isPreparingMacSpace || this.mainWindow !== host) return
      this.cancelWindowsHotkeyFocus()
      this.cancelSummonBlur()
      pluginManager.onMainWindowVisibilityChanged(false)
      if (platform.isLinux) this.releaseHiddenWindowBlur(host)
      this.mainWindowSleep.onHidden()
    }
    host.on('hide', onHostHidden)
    host.once('closed', () => {
      stopWatchingLayout()
      // 休眠或退出销毁宿主后，取消针对旧窗口的重绘与重排。
      if (this.pendingFloatingBallRaise?.window === host) {
        clearImmediate(this.pendingFloatingBallRaise.immediate)
        this.pendingFloatingBallRaise = undefined
      }
      if (this.windowsHotkeyFocus?.window === host) this.cancelWindowsHotkeyFocus()
      if (this.mainWindow === host) this.cancelSummonBlur()
    })
    /**
     * 在主窗口正式显示时取消回收计时并记录显示时间。
     * @returns 无返回值。
     */
    host.on('show', () => {
      // 记录原生显示事件，供截图判断已有预抓帧是否覆盖该宿主。
      recordWindowShow(host)
      if (this.isPreparingMacSpace || this.mainWindow !== host) return
      pluginManager.onMainWindowVisibilityChanged(true)
      this.mainWindowSleep.onShown()
    })
    host.once('ready-to-show', () => {
      if (host.isDestroyed() || host.isVisible() || this.mainWindowSleep.isRestoring()) return
      this.mainWindowSleep.onHidden()
    })
    // 重建时恢复适用的不透明度，不把亚克力窗口切成分层窗口。
    if (this.isMainWindowSleeping() && settings?.opacity !== undefined) {
      applyHostWindowOpacity(host, settings.opacity)
    }

    // 禁用缩放功能
    this.mainWindow.webContents.setZoomFactor(1.0) // 重置缩放为 100%
    this.mainWindow.webContents.setVisualZoomLevelLimits(1, 1) // 禁用未来缩放

    // 每次创建主搜索窗口时，绑定该宿主自己的独立弹窗及失焦保护。
    const floatingDialog = new FloatingDialogWindow(host, {
      acquireBlurHideSuppression: this.acquireBlurHideSuppression.bind(this),
      /**
       * 读取弹窗各项外观设置的当前值。
       * @param window 等待显示的弹窗。
       * @returns 当前宿主外观快照。
       */
      getWindowAppearance: (window) => floatingOverlayWindowManager.getWindowAppearance(window)
    })

    /**
     * 拦截宿主窗口的缩放按键并按当前视图分发应用快捷键。
     * @param event Electron 按键分发事件。
     * @param input 按键及修饰键信息。
     * @returns 无返回值。
     */
    this.mainWindow.webContents.on('before-input-event', (event, input) => {
      // 法语键盘的 Digit6 会产生减号，搜索页按录制时的物理键分发，插件仍沿用原行为。
      const hasActivePlugin = pluginManager.getCurrentPluginPath() !== null
      const physicalDigit = hasActivePlugin ? undefined : /^Digit([1-9])$/.exec(input.code)?.[1]
      if (physicalDigit && (input.isComposing || input.key === 'AltGraph')) return
      const digit =
        !input.shift && [input.control, input.alt, input.meta].filter(Boolean).length === 1
          ? physicalDigit
          : undefined
      // 保留真正的缩放快捷键拦截，包括 Ctrl+0 和小键盘减号。
      if (
        (input.control || input.meta) &&
        !digit &&
        ['=', '+', '-', '_', '0'].includes(input.key)
      ) {
        event.preventDefault()
        return
      }

      // 弹窗编辑按键由页面处理，不能提前执行用户绑定的搜索快捷键。
      if (floatingDialog.isOpen()) return
      // 快捷键只在按下时触发。
      if (input.type === 'keyDown') {
        if (
          (input.key === 'w' || input.key === 'W') &&
          (input.meta || input.control) &&
          !input.shift &&
          !input.alt
        ) {
          const settings = databaseAPI.dbGet('settings-general') || {}
          const closeShortcutEnabled = settings?.builtinAppShortcutsEnabled?.closePlugin !== false
          if (!closeShortcutEnabled) {
            // 禁用时不拦截，让按键正常传到渲染进程（供 HotkeyInput 录制）
            return
          }
        }

        // 搜索页优先分发已配置的应用快捷键，插件运行期间仅处理内置快捷键。
        const shortcut = this.buildShortcutString(digit ? { ...input, key: digit } : input)
        const target = hasActivePlugin ? undefined : this.appShortcuts.get(shortcut)
        if (target) {
          console.log(`应用快捷键触发: ${shortcut} -> ${target}`)
          event.preventDefault()
          this.handleAppShortcut(target)
          return
        }

        // macOS 的内置 ⌘Q 留在窗口内处理，避免触发应用退出。
        if (platform.isMacOS && shortcut === 'Command+Q' && this.isKillPluginShortcutEnabled()) {
          event.preventDefault()
          if (hasActivePlugin) {
            pluginManager.killCurrentPlugin()
          } else {
            this.hideWindow(false)
          }
        }
      }
    })

    // 加载页面
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      this.mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
    } else {
      const rendererPath = getRendererPath('index.html')
      console.log('[Window] 生产模式下加载文件:', rendererPath)
      this.mainWindow.loadFile(rendererPath)
    }

    // 等待页面加载完成后再处理错误
    this.mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      console.error('[Window] 页面加载失败:', errorCode, errorDescription)
    })

    this.mainWindow.webContents.on('did-finish-load', () => {
      console.log('[Window] 页面加载成功!')
    })

    // 监听主渲染进程导航事件，检测刷新（跳转到自身）
    // 若当前有插件视图显示，则将其从 contentView 移除（不销毁），避免叠层问题
    this.mainWindow.webContents.on(
      'did-start-navigation',
      (_event, url, isInPlace, isMainFrame) => {
        if (!isMainFrame || isInPlace) return
        const currentUrl = this.mainWindow?.webContents.getURL()
        if (currentUrl && url === currentUrl && pluginManager.getCurrentPluginPath() !== null) {
          pluginManager.detachPluginViewOnRefresh()
        }
      }
    )

    // 监听主窗口 webContents 的焦点事件
    this.mainWindow.webContents.on('focus', () => {
      // 只在非恢复焦点状态时才更新 lastFocusTarget，避免显示窗口流程中被意外覆盖
      if (!this.isRestoringFocus) {
        this.updateFocusTarget('mainWindow')
      }
    })

    /**
     * 在宿主失焦时结束拖动，并按平台和焦点保护策略处理隐藏。
     * @returns 无返回值。
     */
    host.on('blur', () => {
      if (this.mainWindow !== host) return
      // 尺寸锁随拖动结束，即使本次失焦受到隐藏保护。
      this.setWindowSizeLock(false)
      if (this.isPreparingMacSpace || this.isBlurHideSuppressed()) return
      // 主动收起后补发的 Windows blur 不应触发防止托盘回弹的冷却。
      if (platform.isWindows && !host.isVisible()) return
      const activation = this.windowsHotkeyFocus
      if (activation?.window === host) {
        // 同步显示回调返回前，原生流程仍在切换前台，不能按中间状态关闭宿主。
        if (activation.showing) return
        // 原生激活后，排队的 blur 可能让 Electron 失去输入焦点，即使 HWND 仍在前台。
        if (Date.now() < activation.blurUntil && this.isWindowsForeground(host)) {
          if (!activation.blurRefocusScheduled) {
            activation.blurRefocusScheduled = true
            // 等当前 blur 派发完成，仅为仍在前台的本次宿主恢复一次 Electron 焦点。
            setImmediate(() => {
              if (
                this.windowsHotkeyFocus === activation &&
                this.mainWindow === host &&
                !host.isDestroyed() &&
                host.isVisible() &&
                !host.isFocused() &&
                this.isWindowsForeground(host)
              ) {
                host.focus()
                this.scheduleFloatingBallRaise(host)
              }
            })
          }
          return
        }
        this.cancelWindowsHotkeyFocus()
      }

      // 与浮层释放后的复查共用相同的鼠标落点和唤出保护判断。
      if (this.deferBlurHideIfNeeded()) return

      if (platform.isLinux) {
        // Linux 上去掉了 type:'panel'，现在 blur 只会在真正点击其他窗口时触发。
        // 但插件 WebContentsView 获焦仍会触发 blur，需延迟排除。
        if (this.blurHideTimer) {
          clearTimeout(this.blurHideTimer)
          this.blurHideTimer = null
        }
        this.blurHideTimer = setTimeout(() => {
          this.blurHideTimer = null
          if (this.isBlurHideSuppressed() || this.transientBlurSuppressTimer) return
          // 主窗口重新获焦 → 不隐藏
          if (this.mainWindow?.isFocused()) return
          // 插件视图持有焦点（应用内部切换）→ 不隐藏
          if (pluginManager.isPluginViewFocused()) return
          // 确认是点击了其他窗口，隐藏
          this.hideWindowAfterBlur()
        }, 150)
      } else {
        this.hideWindowAfterBlur()
      }
    })

    if (process.env.ZTOOLS_E2E !== '1') {
      // 系统级鼠标监听不属于界面冒烟测试范围，避免请求权限和产生全局副作用。
      this.startMouseStateTracking()
    }

    /**
     * 恢复主窗口输入焦点，并在宿主显示后安排插件重绘与悬浮球重排。
     * @returns 无返回值。
     */
    const restoreFocusOnShow = (): void => {
      // Space 迁移中的透明显示只用于登记窗口归属，避免提前聚焦搜索框或插件。
      if (this.isPreparingMacSpace) return

      // 开始恢复焦点流程，防止 focus 事件监听器修改 lastFocusTarget
      this.isRestoringFocus = true
      const savedFocusTarget = this.lastFocusTarget

      // 加载中的插件尚无视图可聚焦，先让宿主接收关闭等键盘操作。
      const focusPlugin =
        savedFocusTarget === 'plugin' && pluginManager.getCurrentPluginView() !== null
      if (focusPlugin) {
        pluginManager.focusPluginView()
      } else {
        this.restoreMainWindowInputFocus()
      }

      this.isRestoringFocus = false
      this.scheduleFloatingBallRaise(host, focusPlugin)
    }
    host.on('show', restoreFocusOnShow)
    /**
     * 在可见宿主从浮层或其他窗口取回焦点时重新安排悬浮球层级。
     * @returns 无返回值。
     */
    const raiseFloatingBallOnFocus = (): void => {
      // 忽略已失效的宿主，以及 macOS 迁移 Space 的中间阶段。
      if (
        this.isPreparingMacSpace ||
        this.mainWindow !== host ||
        host.isDestroyed() ||
        !host.isVisible()
      )
        return
      this.scheduleFloatingBallRaise(host)
    }
    host.on('focus', raiseFloatingBallOnFocus)

    // 阻止窗口被销毁（Command+W 时隐藏而不是关闭）
    this.mainWindow.on('close', (event) => {
      if (process.env.ZTOOLS_E2E !== '1' && !this.isQuitting) {
        event.preventDefault()

        // 若当前处于插件页面，先退出插件回到主搜索框
        if (pluginManager.getCurrentPluginPath() !== null) {
          pluginManager.handlePluginEsc()
          return
        }

        // 如果刚刚（100ms 内）触发过插件 ESC，则不再执行 mainWindow.hide，
        // 避免快速连续操作导致窗口被错误隐藏
        if (pluginManager.shouldSuppressMainHide()) {
          console.log('[Window] 检测到短时间内插件 ESC，跳过 mainWindow.hide')
          return
        }

        this.mainWindow?.hide()
      }
    })
    // clipboardManager.setWindowFloating(this.mainWindow.getNativeWindowHandle())

    // 从数据库加载唤醒黑名单
    const initSettings = databaseAPI.dbGet('settings-general')
    if (initSettings?.wakeupBlacklist) {
      this.wakeupBlacklist = initSettings.wakeupBlacklist
    }

    return this.mainWindow
  }

  /**
   * 创建系统托盘，绑定窗口切换和平台对应的菜单入口。
   * @returns 无返回值。
   * @throws Electron 创建托盘或菜单失败时抛出原错误。
   */
  public createTray(): void {
    this.tray.createTray()
  }

  /**
   * 将当前菜单项发布到 Linux StatusNotifierItem 托盘。
   * @returns 无返回值。
   * @throws Electron 创建菜单失败时抛出原错误。
   */
  public refreshTrayMenu(): void {
    this.tray.refreshTrayMenu()
  }

  /**
   * 窗口焦点已由托盘菜单接管时切换主窗口的可见性。
   * @returns 无返回值。
   */
  private toggleFromTrayMenu(): void {
    if (this.mainWindow?.isVisible()) this.hideWindow()
    else this.showWindow({ windowsHotkey: platform.isWindows })
  }

  /**
   * 获取主窗口实例
   */
  public getMainWindow(): BrowserWindow | null {
    return this.mainWindow
  }

  /**
   * 注册主窗口呼出快捷键，支持双击修饰键。
   * @param shortcut 新的快捷键，省略时沿用当前值。
   * @returns 是否注册成功。
   * @throws 快捷键后端抛出异常时继续抛出原错误。
   */
  public registerShortcut(shortcut?: string): boolean {
    return this.shortcut.registerShortcut(shortcut)
  }

  /**
   * 设置主窗口关闭后需要恢复的前台窗口。
   * @param windowInfo 要记录的窗口信息，传入 null 时清除已有记录。
   * @returns 无返回值。
   */
  public setPreviousActiveWindow(windowInfo: typeof this.previousActiveWindow): void {
    this.previousActiveWindow = windowInfo
  }

  /**
   * 捕获当前前台窗口，供不显示主窗口的启动链路保留本次操作目标。
   * @returns 捕获到的窗口信息；无法获取时返回 null 并清除旧记录。
   */
  public captureCurrentActiveWindow(): typeof this.previousActiveWindow {
    // 即使本次捕获失败也要清除旧值，避免后续 API 误用上一次启动留下的窗口。
    const currentWindow = clipboardManager.getCurrentWindow()
    this.previousActiveWindow = currentWindow
    return currentWindow
  }

  /**
   * 记录当前的焦点状态（在隐藏之前调用）
   * 注意：焦点状态现在通过事件监听实时跟踪,此方法仅用于确保状态正确
   */
  private recordFocusState(): void {
    // 如果没有插件在运行,焦点一定在主窗口
    if (pluginManager.getCurrentPluginPath() === null) {
      this.updateFocusTarget('mainWindow')
    }
  }

  /**
   * 按窗口可见性切换显示状态，供 `--toggle` 第二实例调用。
   * @returns 无返回值。
   */
  public toggleWindowVisibility(): void {
    // XWayland 可能显示窗口却不给它焦点，隐藏这样的窗口时保留当前前台应用。
    if (this.mainWindow?.isVisible()) {
      this.hideWindow(this.mainWindow.isFocused())
      return
    }
    this.showWindow({ windowsHotkey: platform.isWindows })
  }

  /**
   * 切换窗口可见性，休眠时保留触发方式以便窗口重建后恢复焦点。
   * @param doubleTap 是否由双击修饰键触发。
   * @returns 无返回值。
   */
  private toggleWindow(doubleTap = false): void {
    const options = { windowsHotkey: platform.isWindows, doubleTap }
    if (!this.mainWindow || this.mainWindowSleep.isRestoring()) {
      this.showWindow(options)
      return
    }

    const window = this.mainWindow
    if (
      window.isVisible() &&
      (platform.isWindows ? this.isWindowsForeground(window) : window.isFocused())
    ) {
      if (platform.isWindows) {
        // 收起时由系统交还焦点，避免先 blur 触发窗外失焦的处理。
        this.hideWindow()
      } else {
        this.cancelWindowsHotkeyFocus()
        this.recordFocusState()
        window.blur()
        window.hide()
        void this.restorePreviousWindow()
      }
      return
    }

    // 点击托盘可能已经因失焦关闭窗口，避免在同一次操作中重新显示。
    if (Date.now() - this.lastBlurHideTime < 300) return
    this.showWindow(options)
  }

  /**
   * 按双击修饰键切换窗口，并将触发方式传到实际显示阶段。
   * @returns 无返回值。
   */
  private toggleWindowFromDoubleTap(): void {
    this.toggleWindow(true)
  }

  /**
   * 合并同次宿主显示和激活的请求，在原生材质同步与插件重绘后重排悬浮球。
   * @param window 发出显示或激活请求的主窗口。
   * @param repaintPlugin 是否需要在显示动画后的下一轮重绘当前插件。
   * @returns 无返回值。
   */
  private scheduleFloatingBallRaise(window: BrowserWindow, repaintPlugin = false): void {
    const pending = this.pendingFloatingBallRaise
    if (pending?.window === window) {
      pending.repaintPlugin ||= repaintPlugin
      return
    }
    if (pending) clearImmediate(pending.immediate)

    /**
     * 在宿主窗口完成显示和激活后，同步插件画面及悬浮球层级。
     * @returns 无返回值。
     */
    const finishShow = (): void => {
      const request = this.pendingFloatingBallRaise
      if (request?.window !== window) return
      if (this.mainWindow !== window || window.isDestroyed() || !window.isVisible()) {
        this.pendingFloatingBallRaise = undefined
        return
      }

      // 重绘会把视图边界还原排入下一轮，随后再重排悬浮球。
      if (request.repaintPlugin) {
        request.repaintPlugin = false
        pluginManager.forceRepaintCurrentView()
        if (this.pendingFloatingBallRaise === request) request.immediate = setImmediate(finishShow)
        return
      }

      this.pendingFloatingBallRaise = undefined
      this.host?.raiseFloatingBallAboveMainWindow(window)
    }
    this.pendingFloatingBallRaise = { window, repaintPlugin, immediate: setImmediate(finishShow) }
  }

  /**
   * 显示并聚焦主窗口，macOS 在每次呼出前登记当前 Space 且不激活应用。
   * @param doubleTap 是否由双击修饰键触发唤出。
   * @returns 无返回值。
   * @throws Electron 设置窗口层级或显示窗口失败时抛出原始错误。
   */
  private forceActivateWindow(doubleTap = false): void {
    if (!this.mainWindow) return

    if (platform.isMacOS) {
      // 每次唤出重新开始保护，避免上一轮的失焦关闭当前窗口。
      this.cancelSummonBlur()
      this.suppressBlurHideTransiently(this.mainWindow, doubleTap ? HOTKEY_TRANSIENT_BLUR_MS : 200)
      // 全屏状态可能因 AX 权限或前台窗口缺失而未知，所有 Space 都走迁移流程。
      this.mainWindow.setAlwaysOnTop(true, 'modal-panel', 1)
      this.isPreparingMacSpace = true
      try {
        prepareMacPanelForShow(this.mainWindow)
      } catch (error) {
        // 迁移失败也尝试正常显示，普通桌面的唤起不依赖锚点可用。
        console.warn('[Window] macOS Space 迁移失败，尝试直接显示主窗口:', error)
      } finally {
        // 直接显示前恢复事件处理，让本次唤起也能恢复输入焦点。
        this.isPreparingMacSpace = false
      }
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.show()
        this.scheduleFloatingBallRaise(this.mainWindow)
      } else {
        this.isRestoringFocus = false
      }
      return
    }

    // Windows 新一轮显示前清除上一次尚未完成的点击。
    if (platform.isWindows) this.cancelSummonBlur()

    // Windows / Linux：显示后重申层级并聚焦，再安排悬浮球在同级窗口中重排。
    const window = this.mainWindow
    window.show()
    window.setAlwaysOnTop(true)
    window.focus()
    this.scheduleFloatingBallRaise(window)
  }

  /**
   * 比较 Win32 前台窗口与本次唤出的 HWND，不把应用内焦点或同 PID 当成前台切换成功。
   * @param window 要检查的主窗口。
   * @returns 该 HWND 当前在系统前台时为 true。
   */
  private isWindowsForeground(window: BrowserWindow): boolean {
    const handle = window.getNativeWindowHandle()
    const hwnd = handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE()
    return NativeWindowManager.getActiveWindow()?.hwnd === hwnd
  }

  /**
   * 取消此前唤出的补激活与瞬时失焦保护。
   * @returns 无返回值。
   */
  private cancelWindowsHotkeyFocus(): void {
    const retry = this.windowsHotkeyFocus?.retry
    if (retry) clearTimeout(retry)
    this.windowsHotkeyFocus = null
  }

  /**
   * 在 Windows 原生输入队列附加期间显示主窗口，并按本次宿主的 HWND 激活。
   * @param window 本次快捷键唤出的主窗口。
   * @returns 无返回值。
   */
  private showWindowsHotkeyWindow(window: BrowserWindow): void {
    this.cancelSummonBlur()
    const hwnd = window.getNativeWindowHandle()
    const activation: WindowsHotkeyFocus = {
      window,
      blurUntil: 0,
      retry: null,
      showing: true,
      blurRefocusScheduled: false
    }
    this.windowsHotkeyFocus = activation

    /**
     * 激活本次窗口，首次尝试同时在原生回调中显示窗口。
     * @param show 首次显示的同步回调，延迟重试时省略。
     * @returns 无返回值。
     */
    const activate = (show?: () => void): void => {
      activation.retry = null
      // 延迟调用只操作原请求中仍可见的宿主。
      if (this.windowsHotkeyFocus !== activation) return
      if (
        this.isQuitting ||
        this.mainWindow !== window ||
        window.isDestroyed() ||
        (!show && !window.isVisible())
      ) {
        this.cancelWindowsHotkeyFocus()
        return
      }

      activation.blurUntil = Date.now() + HOTKEY_TRANSIENT_BLUR_MS
      if (show || !this.isWindowsForeground(window)) {
        try {
          NativeWindowManager.activateOwnWindow(hwnd, show)
        } finally {
          activation.showing = false
        }
      }

      // 原生过程可能派发窗口事件，先确认本次请求和宿主仍有效。
      if (this.windowsHotkeyFocus !== activation || window.isDestroyed() || !window.isVisible())
        return
      // 原生激活（包括延迟重试）也可能把主窗口移到同级窗口顶部。
      this.scheduleFloatingBallRaise(window)
      if (!this.isWindowsForeground(window)) {
        if (show) {
          // Windows 可能还在处理显示消息，按同一 HWND 复查并补激活一次。
          activation.blurUntil = 0
          activation.retry = setTimeout(activate, WINDOWS_HOTKEY_REFOCUS_DELAY_MS)
        } else {
          this.cancelWindowsHotkeyFocus()
        }
        return
      }

      // 恢复现有输入目标，保持本轮 show 通知中的搜索内容和选区。
      const focusPlugin =
        pluginManager.getCurrentPluginView() !== null && this.lastFocusTarget === 'plugin'
      if (!window.isFocused()) window.focus()
      if (focusPlugin) {
        pluginManager.focusPluginView()
      } else if (!window.webContents.isFocused()) {
        window.webContents.focus()
      }
    }

    activate(() => {
      window.show()
      window.setAlwaysOnTop(true)
    })
  }

  /**
   * 在 Windows 亚克力搜索窗口激活时，暂缓呈现尚未绘制完整的画面。
   * @param window 正在唤出的隐藏宿主。
   * @param request 本次唤出的编号。
   * @returns 无返回值。
   */
  private deferWindowsSearchReveal(window: BrowserWindow, request: number): void {
    // 只有取得原生遮挡后才等待回执，无法遮挡时继续正常唤出。
    const hwnd = window.getNativeWindowHandle()
    if (!NativeWindowManager.setNativeWindowRevealMask(hwnd, true)) return
    const ipc = window.webContents.ipc

    /**
     * 恢复整窗可见性并释放本次回执和生命周期监听。
     * @returns 无返回值。
     */
    const finish = (): void => {
      clearTimeout(timeout)
      ipc.removeListener('main-search-frame-ready', onFrameReady)
      window.removeListener('hide', finish)
      window.removeListener('closed', finish)
      this.searchRevealRequest = undefined
      if (!window.isDestroyed()) NativeWindowManager.setNativeWindowRevealMask(hwnd, false)
    }

    /**
     * 只接受本次唤出的回执，避免快速重开时揭开下一次窗口。
     * @param _event 当前 WebContents 的 IPC 事件。
     * @param frameRequest 渲染页收到的唤出编号。
     * @returns 无返回值。
     */
    const onFrameReady = (_event: Electron.IpcMainEvent, frameRequest: number): void => {
      if (frameRequest === request) finish()
    }

    // 页面未就绪或绘制受阻时仍限时显示，按键焦点继续走原来的同步激活流程。
    const timeout = setTimeout(finish, WINDOWS_SEARCH_REVEAL_TIMEOUT_MS)
    this.searchRevealRequest = request
    ipc.on('main-search-frame-ready', onFrameReady)
    window.once('hide', finish)
    window.once('closed', finish)
  }

  /**
   * 恢复宿主页焦点，显式搜索输入与本次唤出共享一次布局回执。
   * @returns 无返回值。
   */
  private restoreMainWindowInputFocus(): void {
    const contents = this.mainWindow?.webContents
    if (!contents) return

    // 在聚焦 WebContents 前读取记忆目标，避免程序触发的 focus 事件改变判断。
    const input = this.pendingSearchInput
    this.pendingSearchInput = undefined
    const restoreSubInput =
      !input &&
      this.lastFocusTarget === 'mainWindow' &&
      pluginManager.isCurrentPluginSubInputVisible()
    contents.focus()
    const windowInfo = this.previousActiveWindow || null
    if (input) {
      contents.send('focus-search', windowInfo, this.searchRevealRequest, input)
    } else if (this.searchRevealRequest === undefined) {
      contents.send('focus-search', windowInfo)
    } else {
      contents.send('focus-search', windowInfo, this.searchRevealRequest)
    }
    if (restoreSubInput) {
      // 插件模式会跳过普通搜索处理；单独恢复光标，不清空插件输入。
      contents.send('focus-sub-input')
    }
  }

  /**
   * 为指定显示器记忆最近一次窗口位置。
   * @param displayId 显示器 ID。
   * @param x 窗口横坐标。
   * @param y 窗口纵坐标。
   * @returns 无返回值。
   */
  public saveWindowPosition(displayId: number, x: number, y: number): void {
    this.placement.saveWindowPosition(displayId, x, y)
  }

  /**
   * 将窗口移动到唤出策略选择的显示器。
   * @returns 无返回值。
   * @throws Electron 拒绝设置窗口位置时抛出原错误。
   */
  private moveWindowToCursor(): void {
    this.placement.moveWindowToCursor(this.previousActiveWindow ?? undefined)
  }

  /**
   * 在拖动期间固定主窗口尺寸，松手后校正到落点工作区。
   * @param lock 是否开始拖动。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口边界时抛出原错误。
   */
  public setWindowSizeLock(lock: boolean): void {
    // 忽略隐藏后才到达的拖动消息，保留隐藏窗口的边界。
    if (!this.mainWindow || this.mainWindow.isDestroyed() || !this.mainWindow.isVisible()) {
      this.placement.clearSizeLock()
      return
    }
    this.placement.setSizeLock(lock)
  }

  /**
   * 按应用布局调整主窗口尺寸。
   * @param height 已按顶部栏约束的主窗口请求高度，单位为 DIP。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口边界时抛出原错误。
   */
  public resizeMainWindow(height: number): void {
    this.placement.resizeMainWindow(height)
  }

  /**
   * 将主窗口定位到指定显示器坐标。
   * @param x 目标横坐标。
   * @param y 目标纵坐标。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口位置或边界时抛出原错误。
   */
  public applyMainWindowPosition(x: number, y: number): void {
    this.placement.applyMainWindowPosition(x, y)
  }

  /**
   * 恢复并显示主搜索窗口，重建时保留唤出方式。
   * @param options 本次唤出的前台及失焦处理选项和可选搜索输入。
   * @returns 接受显示请求时返回 true，退出、无宿主或黑名单阻止显示时返回 false。
   */
  public showWindow(options: WindowShowOptions = {}): boolean {
    // 新请求替换旧补激活；重建期间的隐藏请求仍可取消显示。
    if (this.isQuitting) return false
    this.pendingSearchInput = undefined
    this.cancelWindowsHotkeyFocus()
    const request = ++this.wakeRequest
    if (this.isMainWindowSleeping() || this.mainWindowSleep.isRestoring()) {
      void this.ensureMainWindowReady().then((win) => {
        if (win && win === this.mainWindow && request === this.wakeRequest) this.showWindow(options)
      })
      return true
    }
    const window = this.mainWindow
    if (!window || window.isDestroyed()) return false
    const wasVisible = window.isVisible()

    // 开始恢复焦点流程，防止 focus 事件监听器修改 lastFocusTarget
    this.isRestoringFocus = true

    // 取消自动返回搜索定时器
    this.cancelAutoBackToSearchTimer()

    // Windows 快捷键同步记录前台 HWND，避免使用仍在事件队列中的切换前记录。
    const useWindowsHotkey = platform.isWindows && options.windowsHotkey
    const currentWindow = useWindowsHotkey
      ? NativeWindowManager.getActiveWindow()
      : clipboardManager.getCurrentWindow()
    if (useWindowsHotkey || currentWindow) this.previousActiveWindow = currentWindow
    if (currentWindow) {
      // 唤醒黑名单检查：当前活动窗口在黑名单中时不弹出
      if (currentWindow.app) {
        const wakeupWindow = { ...currentWindow, app: currentWindow.app }
        if (this.isAppInWakeupBlacklist(wakeupWindow)) {
          this.isRestoringFocus = false
          return false
        }
      }
    }

    // Linux 截屏可能被取消，推迟到确认显示时再拆卸原生插件。
    const waitForBlur = platform.isLinux && !wasVisible
    if (options.searchInput && !waitForBlur) {
      this.prepareSearchInput(options.searchInput)
    }

    // 移动到鼠标所在显示器（恢复该显示器记忆的位置或居中）
    this.moveWindowToCursor()

    // mainHide feature 启动时可能把插件视图高度压成 0，窗口重新显示时按需恢复
    if (!options.searchInput) pluginManager.restoreCurrentPluginViewHeightOnWindowShow()

    // Linux 的双击唤出仍忽略保护期内的瞬时失焦。
    if (platform.isLinux && options.doubleTap) {
      this.suppressBlurHideTransiently(window, HOTKEY_TRANSIENT_BLUR_MS)
    }

    // 搜索宿主恢复画面的等待不影响插件视图与已可见窗口。
    if (
      platform.isWindows &&
      !window.isVisible() &&
      !pluginManager.getCurrentPluginPath() &&
      getHostWindowMaterial(window) === 'acrylic'
    ) {
      this.deferWindowsSearchReveal(window, request)
    }

    if (useWindowsHotkey) {
      // 首次 show 在原生激活过程中执行，show 事件仍负责恢复渲染页输入状态。
      this.showWindowsHotkeyWindow(window)
    } else if (waitForBlur) {
      // Linux 在主窗口仍隐藏时截取桌面，避免将窗口自身拍入毛玻璃背景。
      void this.showWindowWithBlur(window, options, request)
    } else {
      this.forceActivateWindow(options.doubleTap)
    }

    // 可见窗口再次 show 通常没有 show 事件，补发尚未被该事件消费的输入。
    if (wasVisible && this.pendingSearchInput && !window.isDestroyed() && window.isVisible()) {
      this.restoreMainWindowInputFocus()
      this.isRestoringFocus = false
    }
    return true
  }

  /**
   * Linux 半透明背景：窗口隐藏时先截取桌面并下发快照，再显示窗口。
   * 窗口一旦参与合成就会被拍进模糊背景，所以截屏必须发生在显示之前。
   * @param window 主窗口
   * @param options 本次唤出的前台及失焦处理选项
   * @param request 本次唤出的请求序号，异步过程返回后用于判断是否已被新请求取代
   * @returns 显示流程结束后 resolve 的 Promise
   */
  private async showWindowWithBlur(
    window: BrowserWindow,
    options: WindowShowOptions,
    request: number
  ): Promise<void> {
    // 新截图完成前主窗仍是隐藏状态，不能让上一轮 hide 的清理任务作废新快照。
    clearTimeout(this.blurReleaseTimer)
    this.blurReleaseTimer = undefined
    await applyWindowBlurOnShow(window, () => databaseAPI.dbGet('settings-general'))
    // 截屏期间可能已被隐藏或再次唤出，旧请求不再显示窗口。
    if (request !== this.wakeRequest || window.isDestroyed()) return
    if (options.searchInput) this.prepareSearchInput(options.searchInput)
    this.forceActivateWindow(options.doubleTap)
  }

  /**
   * 主窗口隐藏时暂留模糊背景：同一应用内部随即弹出超级面板时，两者一起显示仍以桌面为背景。
   * 前台换成其它应用时才真正清除，下次唤出重新截屏。
   * @param window 刚刚隐藏的主窗口
   * @returns 无返回值
   */
  private releaseHiddenWindowBlur(window: BrowserWindow): void {
    // 只保留最后一次隐藏的清理任务，重新唤出时会在截屏前取消。
    clearTimeout(this.blurReleaseTimer)
    this.blurReleaseTimer = setTimeout(() => {
      this.blurReleaseTimer = undefined
      // 期间又重新显示（含唤出流程）时保留当前快照。
      if (window.isDestroyed() || window.isVisible()) return
      const stillInternal =
        BrowserWindow.getFocusedWindow() !== null ||
        pluginManager.isPluginViewFocused() ||
        pluginManager.getCurrentPluginPath() !== null
      // 焦点还留在应用内（例如刚弹出的超级面板）：等真正离开后再统一释放。
      if (stillInternal) return
      clearWindowBlur(window)
    }, BLUR_RELEASE_DELAY_MS)
  }

  /**
   * 隐藏主窗口，并按需恢复隐藏前的前台窗口。
   * @param _restoreFocus 是否恢复隐藏前的前台窗口。
   * @returns 无返回值。
   */
  public hideWindow(_restoreFocus: boolean = true): void {
    console.log('[Window] 隐藏窗口', _restoreFocus)

    // 收起前结束拖动，避免隐藏后仍被遗留的尺寸锁拦住布局更新。
    this.placement.clearSizeLock()
    this.wakeRequest++
    this.pendingSearchInput = undefined
    this.cancelWindowsHotkeyFocus()
    this.cancelSummonBlur()
    const wasMainWindowVisible = this.mainWindow?.isVisible() === true

    // 只有主窗口实际显示过，才记录并恢复其隐藏前的焦点状态。
    if (wasMainWindowVisible) {
      this.recordFocusState()
    }

    // 普通隐藏保留系统过渡动画，只有截图入口才在取帧前清除窗口内容和阴影。
    this.mainWindow?.hide()
    if (_restoreFocus && wasMainWindowVisible) {
      void this.restorePreviousWindow()
    }

    // 启动自动返回搜索定时器
    this.startAutoBackToSearchTimer()
  }

  /**
   * 在原生对话框操作和关闭后的事件排队期间保留主窗口。
   * @param callback 需要失焦保护的操作。
   * @param releaseDelayMs 操作结束后继续保护的时长，单位为毫秒。
   * @returns 同步返回值，异步操作则返回承载结果的 Promise。
   * @throws 回调同步抛错时继续抛出原错误。
   */
  public withBlurHideSuppressed<T>(
    callback: () => PromiseLike<T>,
    releaseDelayMs?: number
  ): Promise<T>
  /**
   * 在原生对话框操作和关闭后的事件排队期间保留主窗口。
   * @param callback 需要失焦保护的操作。
   * @param releaseDelayMs 操作结束后继续保护的时长，单位为毫秒。
   * @returns 同步返回值，异步操作则返回承载结果的 Promise。
   * @throws 回调同步抛错时继续抛出原错误。
   */
  public withBlurHideSuppressed<T>(callback: () => T, releaseDelayMs?: number): T
  /**
   * 在原生对话框操作和关闭后的事件排队期间保留主窗口。
   * @param callback 需要失焦保护的操作。
   * @param releaseDelayMs 操作结束后继续保护的时长，单位为毫秒。
   * @returns 同步返回值，异步操作则返回承载结果的 Promise。
   * @throws 回调同步抛错时继续抛出原错误。
   */
  public withBlurHideSuppressed<T>(
    callback: () => T | PromiseLike<T>,
    releaseDelayMs?: number
  ): T | Promise<T> {
    return this.blurHide.withBlurHideSuppressed(callback, releaseDelayMs)
  }

  /**
   * 在原生对话框操作和关闭后的事件排队期间保留主窗口。
   * @param callback 需要失焦保护的操作。
   * @param releaseDelayMs 操作结束后继续保护的时长，单位为毫秒。
   * @returns 操作的同步返回值。
   * @throws 回调抛错或返回 Promise 时抛出。
   */
  public withBlurHideSuppressedSync<T>(callback: () => T, releaseDelayMs?: number): T {
    return this.blurHide.withBlurHideSuppressedSync(callback, releaseDelayMs)
  }

  /**
   * 启动自动返回搜索定时器
   */
  private startAutoBackToSearchTimer(): void {
    // 清除之前的定时器
    if (this.autoBackToSearchTimer) {
      clearTimeout(this.autoBackToSearchTimer)
      this.autoBackToSearchTimer = null
    }

    // 如果配置为"从不"，不启动定时器
    if (this.autoBackToSearchConfig === 'never') {
      return
    }

    // 获取延时时间（毫秒）
    const delay = this.getAutoBackToSearchDelay()
    if (delay === 0) {
      // 立即返回搜索
      this.backToSearch()
      return
    }

    // 启动定时器
    this.autoBackToSearchTimer = setTimeout(() => {
      this.backToSearch()
      this.autoBackToSearchTimer = null
    }, delay)

    console.log(`自动返回搜索定时器已启动，延时: ${delay}ms`)
  }

  /**
   * 取消自动返回搜索定时器
   */
  private cancelAutoBackToSearchTimer(): void {
    if (this.autoBackToSearchTimer) {
      clearTimeout(this.autoBackToSearchTimer)
      this.autoBackToSearchTimer = null
      console.log('[Window] 自动返回搜索定时器已取消')
    }
  }

  /**
   * 自动退出已显示或加载中的插件，普通搜索输入由自动清空策略单独管理。
   * @returns 无返回值。
   */
  private backToSearch(): void {
    if (!this.mainWindow) return
    // 加载占位也有当前路径；尚未登记的启动只需取消预检，不重置搜索框。
    if (pluginManager.getCurrentPluginPath() === null) {
      pluginManager.invalidateLaunchPrechecks()
      return
    }

    pluginManager.hidePluginView()
    // 通知渲染进程返回搜索并切换模式
    this.notifyBackToSearch()
    console.log('[Window] 已触发自动返回搜索')
  }

  /**
   * 获取自动返回搜索的延时时间（毫秒）
   */
  private getAutoBackToSearchDelay(): number {
    switch (this.autoBackToSearchConfig) {
      case 'immediately':
        return 0
      case '30s':
        return 30 * 1000
      case '1m':
        return 60 * 1000
      case '3m':
        return 3 * 60 * 1000
      case '5m':
        return 5 * 60 * 1000
      case '10m':
        return 10 * 60 * 1000
      case 'never':
      default:
        return -1 // 不启动定时器
    }
  }

  /**
   * 更新自动返回搜索配置
   */
  public async updateAutoBackToSearch(config: string): Promise<void> {
    this.autoBackToSearchConfig = config
    console.log('[Window] 更新自动返回搜索配置:', config)
  }

  /**
   * 更新下一次呼出时使用的定位策略。
   * @param strategy 窗口呼出位置策略。
   * @returns 更新完成后结束的 Promise。
   */
  public async updateWindowPositionStrategy(strategy: string): Promise<void> {
    this.placement.updateWindowPositionStrategy(strategy)
  }

  /**
   * 获取打开窗口前激活的窗口
   */
  public getPreviousActiveWindow(): typeof this.previousActiveWindow {
    return this.previousActiveWindow
  }

  /**
   * 更新唤醒黑名单（由设置或系统指令调用）
   */
  public updateWakeupBlacklist(
    blacklist: Array<{ app: string; bundleId?: string; label?: string }>
  ): void {
    this.wakeupBlacklist = blacklist
  }

  /**
   * 检查指定窗口是否在唤醒黑名单中
   */
  private isAppInWakeupBlacklist(windowInfo: { app: string; bundleId?: string }): boolean {
    if (this.wakeupBlacklist.length === 0) return false
    if (process.platform === 'darwin' && windowInfo.bundleId) {
      return this.wakeupBlacklist.some((item) => item.bundleId === windowInfo.bundleId)
    }
    return this.wakeupBlacklist.some(
      (item) => item.app.toLowerCase() === windowInfo.app.toLowerCase()
    )
  }

  /**
   * 恢复唤出前的窗口，Windows 按原 HWND 恢复以保留应用的控件焦点。
   * @returns 前台恢复成功或切换请求被系统接受时为 true。
   */
  public async restorePreviousWindow(): Promise<boolean> {
    const previous = this.previousActiveWindow
    if (!previous) {
      console.log('[Window] 没有记录的前一个激活窗口')
      return false
    }

    if (!previous.app && !platform.isWindows) {
      console.log('[Window] 前一个激活窗口缺少应用标识')
      return false
    }

    // 忽略同类启动器工具，避免激活冲突。
    const ignoredApps = ['uTools', 'Alfred', 'Raycast', 'Wox', 'Listary']
    if (previous.app && ignoredApps.includes(previous.app)) {
      console.log(`跳过恢复同类工具: ${previous.app}`)
      return false
    }

    try {
      // 原窗口消失时让系统保留当前焦点，不能按 PID 误激活另一个窗口。
      const success = platform.isWindows
        ? Boolean(
            previous.hwnd &&
            previous.pid &&
            NativeWindowManager.restoreForegroundWindow(previous.hwnd, previous.pid)
          )
        : clipboardManager.activateApp(previous)
      console.log(`[Window] 恢复窗口 ${previous.app || previous.pid}: ${success ? '成功' : '失败'}`)
      return success
    } catch (error) {
      console.log('[Window] 恢复激活窗口时出现异常:', error)
      return false
    }
  }

  /**
   * 读取界面显示的主窗口呼出快捷键。
   * @returns 内部格式的快捷键。
   */
  public getCurrentShortcut(): string {
    return this.shortcut.getCurrentShortcut()
  }

  /**
   * 读取最近一次快捷键注册失败的提示。
   * @returns 平台提供的失败原因，无提示时为 null。
   */
  public getShortcutRegistrationError(): string | null {
    return this.shortcut.getShortcutRegistrationError()
  }

  /**
   * 注销全局及双击快捷键并释放全局鼠标监听。
   * @returns 无返回值。
   * @throws 快捷键或全局输入后端抛出异常时继续抛出原错误。
   */
  public unregisterAllShortcuts(): void {
    this.shortcut.unregisterAllShortcuts()
  }

  /**
   * 清理快捷键注销时注册的全局鼠标监听。
   * @returns 无返回值。
   * @throws 全局输入后端抛出异常时继续抛出原错误。
   */
  private releaseMouseStateTracking(): void {
    globalInputManager.release(WINDOW_BLUR_DRAG_INPUT_CONSUMER)
    this.mouseStateTrackingStarted = false
  }

  /**
   * 设置退出标志（允许窗口真正关闭）
   */
  public setQuitting(value: boolean): void {
    this.isQuitting = value
  }

  /**
   * 获取退出标志
   */
  public getQuitting(): boolean {
    return this.isQuitting
  }

  /**
   * 按设置创建或销毁托盘图标。
   * @param visible 是否显示托盘图标。
   * @returns 无返回值。
   * @throws Electron 无法创建或销毁托盘时抛出原错误。
   */
  public setTrayIconVisible(visible: boolean): void {
    this.tray.setTrayIconVisible(visible)
  }

  /**
   * 将主题色同步到宿主窗口、悬浮球及有权限的插件。
   * @param primaryColor 主题色名称。
   * @param customColor 自定义主题色。
   * @returns 无返回值。
   */
  public broadcastPrimaryColor(primaryColor: string, customColor?: string): void {
    const data = { primaryColor, customColor }
    // 为尚未加载的浮层缓存颜色，并向存活的宿主窗口发布同一份数据。
    floatingOverlayWindowManager.setLivePrimaryColor(data)
    broadcastToTrustedHostWindows('update-primary-color', data)

    // 悬浮球使用独立页面，需要单独同步主题配置。
    this.host.updateFloatingBallTheme(data)

    // 通过插件主题订阅通道通知有权限的插件。
    this.notifyThemeInfoChanged()
  }

  /**
   * 设置主题信息变更回调钩子
   */
  public setOnThemeInfoChanged(callback: (() => void) | null): void {
    this.onThemeInfoChanged = callback
  }

  /**
   * 通知插件主题信息变更（供外部调用）
   */
  public notifyThemeInfoChanged(): void {
    this.onThemeInfoChanged?.()
  }

  /**
   * 恢复宿主并显示设置页面。
   * @returns 完成设置页调度后结束的 Promise。
   */
  public async showSettings(): Promise<void> {
    if (this.isMainWindowSleeping()) await this.ensureMainWindowReady()
    if (!this.mainWindow) return

    // 设置插件启动时可能立即展开，在发起启动前解除搜索栏的拖动锁。
    this.placement.clearSizeLock()
    // 如果当前有插件在显示，先隐藏插件
    if (pluginManager.getCurrentPluginPath() !== null) {
      console.log('[Window] 检测到插件正在显示，先隐藏插件')
      pluginManager.hidePluginView()
      // 通知渲染进程返回搜索页面
      this.notifyBackToSearch()
    }

    // 记录打开窗口前的激活窗口
    const currentWindow = clipboardManager.getCurrentWindow()
    if (currentWindow) {
      this.previousActiveWindow = currentWindow
      console.log('[Window] 记录打开前的激活窗口:', currentWindow.app)

      // 发送窗口信息到渲染进程
      this.mainWindow.webContents.send('window-info-changed', currentWindow)
    }

    // 从数据库查找设置插件
    try {
      const settingPlugin = this.findSettingPlugin()
      if (!settingPlugin) return

      console.log('[Window] 找到设置插件:', settingPlugin.path)

      // 使用统一的 launch 方法启动设置插件
      const result = await this.host.launchPlugin({
        path: settingPlugin.path,
        type: 'plugin',
        featureCode: 'main',
        name: '设置'
      })

      if (!result.success) {
        console.error('[Window] 启动设置插件失败:', result.error)
        return
      }

      // 智能定位：将窗口移动到鼠标所在的显示器（同步，从内存读取）
      this.moveWindowToCursor()
      // 使用强制激活逻辑显示窗口
      this.forceActivateWindow()
    } catch (error) {
      console.error('[Window] 打开设置插件失败:', error)
    }
  }

  /**
   * 打开设置插件中的指定插件市场详情页。
   * @param pluginName 需要展示详情的插件名称
   * @returns 打开结果；无法启动设置插件时包含错误信息
   */
  public async showPluginMarketDetail(
    pluginName: string
  ): Promise<{ success: boolean; error?: string }> {
    const normalizedName = pluginName.trim()
    if (this.isMainWindowSleeping()) await this.ensureMainWindowReady()
    if (!this.mainWindow || !normalizedName) {
      return { success: false, error: '无效的插件名称' }
    }

    // 切换到设置插件前释放当前插件视图，避免两个插件视图重叠。
    if (pluginManager.getCurrentPluginPath() !== null) {
      pluginManager.hidePluginView()
      this.notifyBackToSearch()
    }

    try {
      const settingPlugin = this.findSettingPlugin()
      if (!settingPlugin) {
        return { success: false, error: '未找到设置插件' }
      }

      // 复用设置插件现有的市场详情跳转事件协议。
      const result = await this.host.launchPlugin({
        path: settingPlugin.path,
        type: 'plugin',
        featureCode: 'function.plugin-market-search',
        name: '插件市场',
        cmdType: 'over',
        param: {
          code: 'function.plugin-market-search',
          type: 'detail',
          payload: normalizedName
        }
      })
      if (!result.success) {
        return { success: false, error: result.error || '打开插件市场失败' }
      }

      this.moveWindowToCursor()
      this.forceActivateWindow()
      return { success: true }
    } catch (error: unknown) {
      console.error('[Window] 打开插件市场详情失败:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '打开插件市场失败'
      }
    }
  }

  /**
   * 从设备插件列表查找设置插件。
   * @returns 设置插件记录，未安装时为 null。
   */
  private findSettingPlugin(): any {
    const plugins: any = databaseAPI.dbGet('plugins')
    if (!plugins || !Array.isArray(plugins)) {
      console.error('[Window] 未找到插件列表')
      return null
    }
    const settingPlugin = plugins.find((p: any) => p.name === 'setting')
    if (!settingPlugin) {
      console.error('[Window] 未找到设置插件')
      return null
    }
    return settingPlugin
  }

  /**
   * 打开插件安装页面（用于 .zpx 文件关联双击打开）
   * 流程：激活应用 → 启动设置插件 → 导航到 PluginInstaller 页面 → 传入文件路径
   * @param zpxPath .zpx 文件路径
   * @returns 安装页面启动完成后结束的 Promise。
   */
  public async openPluginInstaller(zpxPath: string): Promise<void> {
    if (this.isMainWindowSleeping()) await this.ensureMainWindowReady()
    if (!this.mainWindow) return

    console.log('[Window] 打开插件安装页面:', zpxPath)

    // 临时抑制 blur 隐藏行为，防止窗口激活过程中被 blur 事件隐藏
    this.blurHide.setSuppressed(true)

    // macOS: 先显示 Dock 图标并激活应用，否则窗口无法获取焦点
    if (platform.isMacOS) {
      await app.dock?.show()
      app.focus({ steal: true })
    }

    // 如果当前有插件在显示，先隐藏
    if (pluginManager.getCurrentPluginPath() !== null) {
      pluginManager.hidePluginView()
      this.notifyBackToSearch()
    }

    try {
      const settingPlugin = this.findSettingPlugin()
      if (!settingPlugin) {
        this.blurHide.setSuppressed(false)
        return
      }

      // 启动设置插件，使用 install-plugin feature code
      // payload 传入文件路径数组（与 "type": "files" cmd 格式一致）
      const result = await this.host.launchPlugin({
        path: settingPlugin.path,
        type: 'plugin',
        featureCode: 'function.install-plugin?router=PluginInstaller',
        name: '安装插件',
        cmdType: 'files',
        param: {
          code: 'function.install-plugin?router=PluginInstaller',
          payload: [{ path: zpxPath }]
        }
      })

      if (!result.success) {
        console.error('[Window] 启动插件安装页面失败:', result.error)
        this.blurHide.setSuppressed(false)
        return
      }

      this.moveWindowToCursor()
      if (platform.isMacOS) {
        // 先重申 Spaces/层级（跳过进程类型变换），再显示并聚焦，避免面板落到桌面 Space。
        // 本路径是插件安装页，需要 Dock 图标与常规窗口焦点，因此保留 app.focus({steal:true})。
        // 不直接调用 forceActivateWindow：本路径已用外层手动 suppressBlurHide（500ms 释放）覆盖
        // 激活期，forceActivateWindow 内部的瞬时抑制(200ms)会把它提前释放。
        this.mainWindow.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true
        })
        this.mainWindow.setAlwaysOnTop(true, 'modal-panel', 1)
        app.focus({ steal: true })
        this.mainWindow.show()
        this.mainWindow.focus()
      } else {
        this.forceActivateWindow()
      }

      // 延迟恢复 blur 隐藏行为，确保窗口已稳定获取焦点
      setTimeout(() => {
        this.blurHide.setSuppressed(false)
      }, 500)
    } catch (error) {
      console.error('[Window] 打开插件安装页面失败:', error)
      this.blurHide.setSuppressed(false)
    }
  }

  /**
   * 从 input 事件构建快捷键字符串
   * @param input Electron before-input-event 提供的按键输入信息。
   * @returns 与应用快捷键配置匹配的内部快捷键字符串。
   */
  private buildShortcutString(input: Electron.Input): string {
    const keys: string[] = []

    // 修饰键（按标准顺序）
    if (input.meta) {
      // Windows 的 Meta 对应 Windows 键，沿用内部 Command 名称以匹配录制结果和存量配置。
      keys.push(platform.isMacOS || platform.isWindows ? 'Command' : 'Meta')
    }
    if (input.control) {
      keys.push(platform.isMacOS ? 'Ctrl' : 'Ctrl')
    }
    if (input.alt) {
      keys.push(platform.isMacOS ? 'Option' : 'Alt')
    }
    if (input.shift) {
      keys.push('Shift')
    }

    // 主键（转换为标准格式）
    const mainKey = this.normalizeKey(input.key)
    if (mainKey && !MODIFIER_NAMES.includes(mainKey)) {
      keys.push(mainKey)
    }

    return keys.join('+')
  }

  /**
   * 标准化按键名称
   */
  private normalizeKey(key: string): string {
    // 字母转大写
    if (key.length === 1 && /[a-z]/.test(key)) {
      return key.toUpperCase()
    }

    // 数字键
    if (key.length === 1 && /[0-9]/.test(key)) {
      return key
    }

    // 特殊键映射
    const keyMap: Record<string, string> = {
      ' ': 'Space',
      Enter: 'Enter',
      Escape: 'Escape',
      Tab: 'Tab',
      Backspace: 'Backspace',
      Delete: 'Delete',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown'
    }

    return keyMap[key] || key
  }

  /**
   * 将应用快捷键及已捕获的输入交给统一指令服务。
   * @param target 快捷键配置的目标指令。
   * @returns 指令处理结束的 Promise。
   */
  private async handleAppShortcut(target: string): Promise<void> {
    try {
      // 两个入口共用启动逻辑，保留快捷键采集的输入。
      await this.host.handleGlobalShortcutTrigger(target, this.appShortcutLaunchContext)
    } catch (error) {
      console.error('[Window] 处理应用快捷键失败:', error)
    }
  }

  /**
   * 更新应用快捷键触发时要带给启动链路的输入上下文
   */
  public updateAppShortcutLaunchContext(context: Partial<AppShortcutLaunchContext>): void {
    this.appShortcutLaunchContext = {
      searchQuery: context.searchQuery ?? '',
      pastedImage: context.pastedImage ?? null,
      pastedFiles: context.pastedFiles ?? null,
      pastedText: context.pastedText ?? null
    }
  }

  /**
   * 读取内置结束插件快捷键的开关，关闭时让按键继续分发。
   * @returns 快捷键是否启用，默认启用。
   */
  public isKillPluginShortcutEnabled(): boolean {
    try {
      const settings = databaseAPI.dbGet('settings-general') || {}
      return settings?.builtinAppShortcutsEnabled?.killPlugin !== false
    } catch {
      return true
    }
  }

  /**
   * 汇总已被应用、全局和主窗口唤起快捷键占用的列表数字键。
   * @param globalShortcuts 已完成注册的全局快捷键名称。
   * @returns 按修饰键分组的数字，不包含快捷键绑定的目标指令。
   */
  public getReservedQuickLaunchDigits(
    globalShortcuts: Iterable<string>
  ): ReservedQuickLaunchDigits {
    const digits: ReservedQuickLaunchDigits = { ctrl: [], alt: [], meta: [] }
    // 同一组合可能同时存在于多个注册表，注销其中一个时仍需保留其余绑定。
    const shortcuts = new Set([
      this.shortcut.getRegisteredShortcut(),
      ...this.appShortcuts.keys(),
      ...globalShortcuts
    ])
    for (const shortcut of shortcuts) {
      const match = /^(Ctrl|Alt|Option|Command)\+([1-9])$/.exec(shortcut)
      if (!match) continue
      const modifier = match[1] === 'Ctrl' ? 'ctrl' : match[1] === 'Command' ? 'meta' : 'alt'
      digits[modifier].push(Number(match[2]))
    }
    return digits
  }

  /**
   * 注册应用快捷键。
   * @param shortcut 内部格式的快捷键。
   * @param target 快捷键对应的目标指令。
   * @returns 是否成功写入应用快捷键映射表。
   */
  public registerAppShortcut(shortcut: string, target: string): boolean {
    try {
      // 旧配置和新录制共用按键事件生成的查找键。
      this.appShortcuts.set(normalizeShortcutModifiers(shortcut, process.platform), target)
      console.log(`成功注册应用快捷键: ${shortcut} -> ${target}`)
      return true
    } catch (error) {
      console.error('[Window] 注册应用快捷键失败:', error)
      return false
    }
  }

  /**
   * 注销应用快捷键。
   * @param shortcut 新录制或已保存的快捷键。
   * @returns 无返回值。
   */
  public unregisterAppShortcut(shortcut: string): void {
    // 设置页可能仍传入旧配置中的 Option 名称。
    this.appShortcuts.delete(normalizeShortcutModifiers(shortcut, process.platform))
    console.log(`成功注销应用快捷键: ${shortcut}`)
  }

  /**
   * 清空所有应用快捷键
   */
  public unregisterAllAppShortcuts(): void {
    this.appShortcuts.clear()
    console.log('[Window] 已清空所有应用快捷键')
  }
}

// 导出单例
export default new WindowManager()
