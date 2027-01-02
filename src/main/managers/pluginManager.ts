import { MainWindowClient, type MainWindowSource } from '../common/mainWindowClient'
import type { BrowserWindow, WebContents, WebContentsView } from 'electron'
import path from 'path'
import { pathToFileURL } from 'url'
import { invalidatePluginManifest } from '../core/pluginManifestCache'
import { WINDOW_DEFAULT_HEIGHT, WINDOW_WIDTH } from '../common/constants'
import type { PluginLaunchOptions } from '../common/pluginLaunch'
import { STANDARD_MAIN_WINDOW_HEADER_HEIGHT } from '../../shared/mainWindowLayout'
import detachedWindowManager, {
  type DetachedPluginUpgradeSnapshot,
  type DetachedWindowInfo
} from '../core/detachedWindowManager'
import floatingOverlayWindowManager from '../core/floatingOverlayWindowManager'
import pluginWindowManager from '../core/pluginWindowManager'
import { waitForPluginContentsDestroyed } from '../utils/pluginOperations'
import databaseAPI from '../api/shared/database'
import type {
  PluginEnterPayload,
  PluginLaunchSource,
  PluginMainWindowLaunchState
} from '../../shared/pluginLaunch'
import type { ScheduledTaskTrigger } from '../../shared/scheduledTasks'
import { sendPluginLifecycle } from '../core/pluginLifecycle'
import { createPluginViewReadiness, waitForPluginViewReady } from '../core/pluginViewReadiness'
import { activateWindowsPluginView } from '../core/pluginViewVisibility'
import { getDevToolsMode } from '../utils/devToolsShortcut'
import { clearWebContentsHover } from '../utils/windowHover'
import aiRequestStatusTracker from '../core/aiRequestStatusTracker'
import {
  normalizePluginCloseDelay,
  PLUGIN_CLOSE_DELAY_UNIT_MS
} from '../../shared/pluginCloseDelay'

import { invokePluginCallback, requestPluginReply } from './plugin/pluginCallbacks'
import {
  buildPluginLogoUrl,
  fetchPluginInfoFromDB,
  getCustomInternalApiPermissions,
  isClosedSourcePlugin,
  isFeatureMainHide,
  readPluginConfig,
  resolveInternalApiAuth,
  resolvePluginUrl
} from './plugin/pluginConfigAndPermissions'
import { getStoredDetachedSize } from './plugin/pluginDetachedWindow'
import { snapshotPluginUpgradeEntry } from './plugin/pluginUpgradeHelpers'
import {
  applyPluginViewStyles,
  createPluginWebContentsView,
  getSettingDialogs,
  registerMainWindowPluginEvents,
  setupPluginSession
} from './plugin/pluginViewFactory'
import type { PluginLastEnterState, PluginLaunchRequest, PluginViewInfo } from './plugin/types'

const PLUGIN_OUT_GRACE_MS = 200
// 单次启动等待页面就绪的上限；超时只结束本次启动，页面继续加载，后续启动重新等待。
const PLUGIN_LAUNCH_READY_TIMEOUT_MS = 15000
// 搜索结果不能被慢插件长时间阻塞，mainPush 查询使用更短的等待。
const PLUGIN_MAIN_PUSH_READY_TIMEOUT_MS = 5000
const IDLE_CLOSE_RETRY_MS = 1000
const DETACHED_PLUGIN_LOAD_RETRY_MS = 200

export interface PluginUpgradeRelaunchContext {
  surface: 'main' | 'detached'
  pluginName: string
  pluginPath: string
  featureCode: string
  cmdName?: string
  cmdType: string
  param: any
  height: number
  detachedSnapshot?: DetachedPluginUpgradeSnapshot
}

interface PluginManagerHost {
  mainWindow: {
    acquireBlurHideSuppression(): () => void
    getMainWindowHeaderHeight(): number
    notifyBackToSearch(): void
    updateFocusTarget(target: 'plugin'): void
    hideWindow(restoreFocus?: boolean): void
  }
  getLaunchParam(pluginPath: string): any
  launchPlugin(options: PluginLaunchOptions): Promise<{ success: boolean; error?: string }>
  resizeWindow(height: number): void
}

export class PluginManager extends MainWindowClient {
  private host!: PluginManagerHost

  /**
   * 绑定插件视图需要的主窗操作和指令启动入口。
   * @param host 主进程入口提供的主窗口与指令接口。
   * @returns 无返回值。
   */
  public setHost(host: PluginManagerHost): void {
    this.host = host
  }

  /**
   * 获取插件开发者工具权限。
   * @param pluginPath 插件物理路径。
   * @returns 是否允许调试以及拒绝原因。
   */
  public getPluginDevToolsPermission(pluginPath: string): {
    allowed: boolean
    error?: string
  } {
    if (isClosedSourcePlugin(pluginPath)) {
      return { allowed: false, error: '闭源插件不支持打开开发者工具' }
    }
    return { allowed: true }
  }

  /**
   * 判断启动指定 feature 时是否应保持主窗口隐藏。
   * @param pluginPath 插件目录路径。
   * @param featureCode 要启动的 feature code。
   * @returns feature 设置了 `mainHide: true` 时返回 true，否则返回 false。
   */
  public shouldKeepMainWindowHidden(pluginPath: string, featureCode: string): boolean {
    return isFeatureMainHide(pluginPath, featureCode)
  }

  /**
   * 优先按运行实例的配置判断插件是否允许多开。
   * @param pluginPath 插件物理路径。
   * @returns 显式配置 single 为 false 时返回 true。
   */
  private isPluginMultiOpenAllowed(pluginPath: string): boolean {
    const cached = this.pluginViews.find((v) => v.path === pluginPath)
    if (cached) return cached.single === false
    try {
      const pluginConfig = readPluginConfig(pluginPath)
      return pluginConfig.pluginSetting?.single === false
    } catch {
      return false
    }
  }

  /**
   * 按插件后台运行策略设置 WebContents 节流
   * @param view 插件视图
   * @param pluginPath 插件路径（用于读取缓存中的 backgroundRunning 配置）
   * @param hidden true=视图处于后台/隐藏态；false=视图处于前台展示态
   * @returns 无返回值。
   */
  private applyBackgroundThrottlingByPolicy(
    view: WebContentsView,
    pluginPath: string | null | undefined,
    hidden: boolean
  ): void {
    if (view.webContents.isDestroyed()) return

    // 前台展示时始终关闭节流，保证交互响应
    if (!hidden) {
      view.webContents.backgroundThrottling = false
      return
    }

    // 后台态：仅当插件声明 backgroundRunning=true 时保持不节流
    const backgroundRunning =
      !!pluginPath && !!this.pluginViews.find((v) => v.path === pluginPath)?.backgroundRunning
    view.webContents.backgroundThrottling = !backgroundRunning
  }

  /**
   * 向主窗口发布已打开插件的标题栏信息。
   * @param pluginConfig 插件清单。
   * @param pluginPath 插件物理路径。
   * @param logoUrl 插件图标 URL。
   * @param cmdName 功能名称。
   * @param subInputPlaceholder 搜索框占位文本。
   * @param subInputVisible 是否显示搜索框。
   * @returns 无返回值。
   */
  private sendPluginOpenedEvent(
    pluginConfig: any,
    pluginPath: string,
    logoUrl: string,
    cmdName: string,
    subInputPlaceholder: string,
    subInputVisible: boolean
  ): void {
    const pluginInfoFromDB = fetchPluginInfoFromDB(pluginPath)
    const sourceType =
      pluginInfoFromDB?.isDevelopment === true
        ? 'open_source'
        : pluginInfoFromDB?.sourceType === 'closed_source' ||
            pluginConfig.sourceType === 'closed_source'
          ? 'closed_source'
          : 'open_source'
    this.mainWindow?.webContents.send('plugin-opened', {
      name: pluginConfig.name,
      title: pluginConfig.title || pluginConfig.name,
      logo: logoUrl,
      path: pluginPath,
      cmdName,
      subInputPlaceholder,
      subInputVisible,
      sourceType
    })
  }

  /**
   * 通知渲染进程：插件页面已加载完成
   */
  private sendPluginLoadedEvent(pluginName: string, pluginPath: string): void {
    this.mainWindow?.webContents.send('plugin-loaded', {
      name: pluginName,
      path: pluginPath
    })
  }
  private pluginView: WebContentsView | null = null
  // 当前挂载视图的请求高度独立于可见高度和缓存，mainHide 可临时请求零高度。
  private requestedPluginHeight = 0
  private currentPluginPath: string | null = null
  private pluginViews: Array<PluginViewInfo> = []
  private closingPluginContents = new Map<string, Set<WebContents>>()
  private activeLaunch: PluginLaunchRequest | null = null
  private mainWindowExitVersion = 0
  private onMainWindowReleased?: () => void
  private nextLaunchId = 0
  // 记录最近一次插件 ESC 触发的时间，用于短时间内抑制主窗口 hide
  private lastPluginEscTime: number | null = null
  // 插件默认高度（可配置）
  private pluginDefaultHeight: number = WINDOW_DEFAULT_HEIGHT - STANDARD_MAIN_WINDOW_HEADER_HEIGHT
  // 跟踪每个插件上次进入的状态（用于单例重入判断）
  private pluginLastEnterState = new WeakMap<WebContentsView, PluginLastEnterState>()
  // 记录分离窗口实例的最新进入快照及首次加载派发资格，防止加载期退出又重入后旧回调覆盖新指令。
  private detachedEnterSnapshots = new WeakMap<
    WebContentsView,
    { featureCode: string; payload: PluginEnterPayload; pendingInitialEnter: boolean }
  >()
  private preloadTasks = new Map<string, Promise<void>>()
  private detachedLaunches = new Map<string, Set<symbol>>()
  private activeScheduledCalls = new Set<string>()
  private activePluginCalls = new WeakMap<WebContents, number>()

  /**
   * 获取插件默认高度
   */
  public getPluginDefaultHeight(): number {
    return this.pluginDefaultHeight
  }

  /**
   * 设置插件默认高度
   */
  public setPluginDefaultHeight(height: number): void {
    this.pluginDefaultHeight = Math.max(200, height) // 最小 200px
  }

  /**
   * 判断本次搜索是否只需聚焦相同输入的文本功能。
   * @param view 本次复用的插件视图
   * @param featureCode 功能代码
   * @param snapshot 本次启动快照
   * @param launchSource 本次指令的启动来源
   * @returns 是否跳过重入
   */
  private shouldSkipReEnter(
    view: WebContentsView,
    featureCode: string,
    snapshot: PluginEnterPayload | undefined,
    launchSource?: PluginLaunchSource
  ): boolean {
    // 显式入口每次都触发指令，只有搜索结果可以仅聚焦。
    if (launchSource !== undefined && launchSource !== 'search') return false
    const lastState = this.pluginLastEnterState.get(view)
    if (!lastState) return false
    // 插件触发的指令和携带选项的结果即使文本相同也需要进入回调。
    if (snapshot?.from !== undefined || snapshot?.option !== undefined) return false
    const currentCmdType = snapshot?.type || 'text'
    const payload = typeof snapshot?.payload === 'string' ? snapshot.payload : ''
    return (
      lastState.cmdType === 'text' &&
      currentCmdType === 'text' &&
      lastState.featureCode === featureCode &&
      lastState.payload === payload
    )
  }

  /**
   * 在唤起窗口前确定进入行为，只有前台同文本复用才保留搜索状态。
   * @param pluginPath 目标插件路径
   * @param featureCode 本次功能代码
   * @param enterParam 本次进入参数
   * @param launchSource 本次指令的启动来源
   * @returns 本次启动行为及宿主应显示的搜索词
   */
  public getMainWindowLaunchState(
    pluginPath: string,
    featureCode: string,
    enterParam?: PluginEnterPayload,
    launchSource?: PluginLaunchSource
  ): PluginMainWindowLaunchState {
    const cached = this.pluginViews.find((plugin) => plugin.path === pluginPath)
    // 隐藏后的再次启动需要进入回调；不能在 showWindow 后重新判断可见性。
    if (
      this.mainWindow?.isVisible() &&
      !this.mainWindow.isMinimized() &&
      this.currentPluginPath === pluginPath &&
      cached?.view === this.pluginView &&
      cached?.loading.isReady &&
      !cached.view.webContents.isDestroyed() &&
      this.shouldSkipReEnter(
        cached.view,
        featureCode,
        enterParam ?? this.host.getLaunchParam(pluginPath),
        launchSource
      )
    ) {
      // 用插件缓存恢复搜索词，覆盖其它尚未提交的启动请求留下的顶部栏占位。
      return { mode: 'focus', subInputValue: cached.subInputValue ?? '' }
    }
    return { mode: 'enter', subInputValue: '' }
  }

  /**
   * 记录本次进入的功能、指令类型和文本，避免异步加载读取后续启动的参数。
   * @param view 完成本次进入的插件视图
   * @param featureCode 功能代码
   * @param snapshot 当前进入快照
   * @returns 无返回值
   */
  private recordEnterState(
    view: WebContentsView,
    featureCode: string,
    snapshot: PluginEnterPayload
  ): void {
    // 非文本指令只记录类型，后续重入仍须交付完整参数。
    const cmdType = snapshot.type || 'text'
    const payload =
      cmdType === 'text'
        ? typeof snapshot.payload === 'string'
          ? snapshot.payload
          : ''
        : undefined
    this.pluginLastEnterState.set(view, { featureCode, cmdType, payload })
  }

  /**
   * 复用已存在的分离窗口单例插件。
   * 必须在主窗口切换/隐藏当前插件之前调用，避免“只是聚焦已有分离窗口”却误退主窗口当前插件。
   * @param pluginPath 插件路径
   * @param featureCode 功能代码
   * @param source 调用此预检查的流程，用于日志
   * @param enterParam 本次进入快照
   * @param launchSource 本次指令的启动来源
   * @returns 是否已复用现有实例
   */
  public reuseDetachedSingletonIfExists(
    pluginPath: string,
    featureCode: string,
    source: 'main-window' | 'detached-window' | 'launch-precheck',
    enterParam?: PluginEnterPayload,
    launchSource?: PluginLaunchSource
  ): boolean {
    const launchSnapshot = structuredClone(enterParam ?? this.host.getLaunchParam(pluginPath))
    if (this.isPluginMultiOpenAllowed(pluginPath)) {
      return false
    }

    const detachedView = detachedWindowManager.getViewByPlugin(pluginPath)
    if (!detachedView) {
      return false
    }

    console.log('[Plugin] 复用已存在的分离窗口单例插件:', {
      pluginPath,
      featureCode,
      source
    })
    // 聚焦会显示或还原窗口，必须先保存进入前的可见状态。
    const window = detachedWindowManager.getWindowByPluginWebContents(detachedView.webContents.id)
    const wasVisible = window?.isVisible() && !window.isMinimized()
    if (!detachedWindowManager.focusByPlugin(pluginPath)) return false

    if (
      !wasVisible ||
      !this.shouldSkipReEnter(detachedView, featureCode, launchSnapshot, launchSource)
    ) {
      console.log('[Plugin] 分离窗口单例重入，触发 onPluginEnter:', {
        pluginPath,
        featureCode,
        source
      })
      sendPluginLifecycle(detachedView, 'PluginEnter', launchSnapshot)
      this.recordEnterState(detachedView, featureCode, launchSnapshot)
      // 同步更新分离实例的最新快照并撤销尚未落地的旧首次加载派发，避免旧加载完成回调覆盖本次重入。
      this.detachedEnterSnapshots.set(detachedView, {
        featureCode,
        payload: launchSnapshot,
        pendingInitialEnter: false
      })
    } else {
      console.log('[Plugin] 分离窗口单例同文本指令重入，仅聚焦:', {
        pluginPath,
        featureCode,
        source
      })
    }

    return true
  }

  /**
   * 绑定宿主来源和插件离开主窗口后的资源回收通知。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @param onReleased 插件解除占用后重新检查隐藏窗口的回调。
   * @returns 无返回值。
   */
  public init(mainWindow: MainWindowSource, onReleased?: () => void): void {
    this.mainWindow = mainWindow
    this.onMainWindowReleased = onReleased
  }

  /**
   * 取消当前启动，并在插件视图拆卸完成后重新检查宿主的休眠期限。
   * @returns 无返回值。
   */
  private releaseMainWindowLaunch(): void {
    if (!this.activeLaunch) return
    this.activeLaunch = null
    // 等调用方拆完视图再检查，避免终止或分离插件时销毁仍在使用的窗口。
    if (this.onMainWindowReleased) setImmediate(this.onMainWindowReleased)
  }

  /**
   * 固定本次启动参数并准备插件视图，仅页面尚未就绪时显示顶部栏占位。
   * @param pluginPath 目标插件路径
   * @param featureCode 功能代码
   * @param cmdName 显示名称
   * @param enterParam 本次进入参数
   * @param launchMode 唤起主窗口前确定的启动行为；省略时按当前状态判断
   * @param launchSource 本次指令的启动来源
   * @returns 视图创建准备完成的 Promise；插件就绪后由当前请求提交显示
   */
  public async createPluginView(
    pluginPath: string,
    featureCode: string,
    cmdName?: string,
    enterParam?: PluginEnterPayload,
    launchMode?: PluginMainWindowLaunchState['mode'],
    launchSource?: PluginLaunchSource
  ): Promise<void> {
    if (!this.mainWindow) return
    const payload = structuredClone(enterParam ?? this.host.getLaunchParam(pluginPath))
    const mode =
      launchMode ??
      this.getMainWindowLaunchState(pluginPath, featureCode, payload, launchSource).mode

    // 聚焦已有独立窗口不改变主窗口的视图或待完成请求。
    if (
      this.currentPluginPath !== pluginPath &&
      this.reuseDetachedSingletonIfExists(
        pluginPath,
        featureCode,
        'main-window',
        payload,
        launchSource
      )
    )
      return
    // 每次主窗口选择都替换旧请求，包括无需再次触发进入回调的同功能选择。
    const request: PluginLaunchRequest = {
      id: ++this.nextLaunchId,
      pluginPath,
      featureCode,
      payload
    }
    this.activeLaunch = request

    try {
      // 隐藏旧视图只释放其展示位置，不取消刚建立的新请求。
      if (this.currentPluginPath && this.currentPluginPath !== pluginPath) {
        this.hideCurrentPluginView()
      }
      const config = readPluginConfig(pluginPath)
      const cached = this.pluginViews.find((plugin) => plugin.path === pluginPath)
      this.sendPluginOpenedEvent(
        config,
        pluginPath,
        buildPluginLogoUrl(pluginPath, config.logo),
        cmdName || '',
        cached?.subInputPlaceholder || '搜索',
        cached?.subInputVisible ?? false
      )
      if (cached && this.currentPluginPath === pluginPath && mode === 'focus') {
        // 仅前台同功能复用跳过进入；隐藏后的呼出继续走缓存展示和进入通知。
        cached.cmdName = cmdName || ''
        this.sendPluginLoadedEvent(cached.name, pluginPath)
        return
      }
      console.log('[Plugin] 准备启动:', { requestId: request.id, pluginPath, featureCode })

      // 已就绪的缓存直接恢复；冷加载时各平台统一使用顶部栏高度加 1 DIP 的占位。
      if (!this.pluginView && !cached?.loading.isReady) {
        this.host.resizeWindow(this.host.mainWindow.getMainWindowHeaderHeight() + 1)
      }
      this.reloadStalledPluginView(cached)

      // 与 mainPush 共用实例创建，避免前台启动与后台预加载各建一份视图。
      await this.preloadPlugin(pluginPath)
      if (this.activeLaunch !== request) return
      const plugin = this.pluginViews.find((item) => item.path === pluginPath)
      if (!plugin) throw new Error('插件视图创建失败')
      // 返回接受启动的结果，不让慢页面阻塞后续切换请求。
      void this.showPluginView(plugin, request, cmdName).catch((error) => {
        this.handleLaunchFailure(request, error)
      })
    } catch (error) {
      this.handleLaunchFailure(request, error)
    }
  }

  /**
   * 重新加载已停止加载却仍未就绪的缓存页面。
   * 这类页面不会再收到就绪事件，直接复用只会让每次启动都立即失败。
   * @param plugin 本次启动前已缓存的插件实例
   * @returns 无返回值
   */
  private reloadStalledPluginView(plugin: PluginViewInfo | undefined): void {
    const contents = plugin?.view.webContents
    if (!plugin || !contents || contents.isDestroyed()) return
    if (plugin.loading.isReady || contents.isLoading()) return
    // 重载会重新执行 preload，先让能力声明读取最新清单。
    invalidatePluginManifest(plugin.path)
    console.warn('[Plugin] 缓存插件页面未就绪且已停止加载，重新加载:', {
      pluginPath: plugin.path,
      url: contents.getURL()
    })
    plugin.loading.reload()
  }

  /**
   * 仅为仍有效的请求报告失败并结束主窗口占位。
   * @param request 失败的启动请求
   * @param error 页面准备或展示失败原因
   * @returns 无返回值
   */
  private handleLaunchFailure(request: PluginLaunchRequest, error: unknown): void {
    console.error(
      '[Plugin] 启动失败:',
      { requestId: request.id, pluginPath: request.pluginPath },
      error
    )
    // 旧请求失败不得隐藏后来启动的插件，也不得清除其占位状态。
    if (this.activeLaunch !== request) return
    this.hidePluginView()
    this.host.mainWindow.notifyBackToSearch()
  }

  /**
   * 等待页面与运行模式就绪，再将仍有效的请求提交到主窗口。
   * @param plugin 已创建或缓存的插件实例
   * @param request 本次启动请求及不可变参数
   * @param cmdName 本次指令显示名称
   * @returns 页面准备及当前请求展示结束的 Promise
   * @throws 当前页面未能完成加载或展示失败时抛错
   */
  private async showPluginView(
    plugin: PluginViewInfo,
    request: PluginLaunchRequest,
    cmdName?: string
  ): Promise<void> {
    const { view } = plugin
    let mode: string | undefined
    while (this.activeLaunch === request) {
      const documentReady = plugin.loading.ready
      const ready = await waitForPluginViewReady(documentReady, PLUGIN_LAUNCH_READY_TIMEOUT_MS)
      if (this.activeLaunch !== request) return
      // 页面可能重定向或重载；继续等待新文档，不提交旧页面的准备结果。
      if (documentReady !== plugin.loading.ready) continue
      if (!ready || view.webContents.isDestroyed()) throw new Error('插件页面未能加载完成')
      mode = await this.getPluginMode(view.webContents, request.featureCode)
      if (documentReady !== plugin.loading.ready) continue
      break
    }

    // 所有异步准备完成后统一检查；过期请求不挂载、不清理别人正在复用的视图。
    if (
      this.activeLaunch !== request ||
      !this.mainWindow ||
      this.mainWindow.isDestroyed() ||
      this.mainWindow.webContents.isDestroyed() ||
      view.webContents.isDestroyed() ||
      !this.pluginViews.includes(plugin)
    )
      return

    this.cancelPluginClose(plugin)
    this.mainWindow.contentView.addChildView(view)
    this.pluginView = view
    this.currentPluginPath = plugin.path
    plugin.cmdName = cmdName || ''
    // 新进入已提交，之后的仅聚焦请求只能恢复这次进入设置的子输入。
    plugin.subInputValue = ''
    this.applyBackgroundThrottlingByPolicy(view, plugin.path, false)
    // 提交后到事件发送之间没有异步让步，避免其它请求插入共享状态修改。
    this.processPluginMode(plugin, request, mode)
    // 启动过程中隐藏了主窗口时，原生 hide 事件可能早于视图挂载。
    if (!this.mainWindow.isVisible()) this.startPluginClose(plugin)
    this.sendPluginLoadedEvent(plugin.name, plugin.path)
    this.forceRepaintView(view)
    console.log('[Plugin] 已进入:', { requestId: request.id, pluginPath: plugin.path })
  }

  /**
   * 清理退出的插件进程持有的视图状态与子窗口。
   * @param view 退出的插件实例。
   * @param pluginPath 实例对应的插件路径。
   * @returns 无返回值。
   */
  private handlePluginRenderExit(view: WebContentsView, pluginPath: string): void {
    // 只释放崩溃实例，后台旧实例退出不能向当前其它插件发送退出通知。
    const index = this.pluginViews.findIndex((v) => v.view === view)
    if (index !== -1) {
      this.cancelPluginClose(this.pluginViews[index])
      this.pluginViews.splice(index, 1)
      this.pluginLastEnterState.delete(view)
      console.log('[Plugin] 已从缓存中移除崩溃的插件:', pluginPath)

      if (this.pluginView === view || this.activeLaunch?.pluginPath === pluginPath) {
        this.hidePluginView()
        this.host.mainWindow.notifyBackToSearch()
        console.log('[Plugin] 插件崩溃，已返回搜索页面')
      }
    }

    pluginWindowManager.closeByParentWebContents(view.webContents)
  }

  // 发送消息到插件
  public sendPluginMessage(eventName: string, data: any): void {
    if (this.pluginView && this.pluginView.webContents) {
      this.pluginView.webContents.send(eventName, data)
    }
  }

  /**
   * 读取主窗口最近一次退出版本，供异步启动预检在登记视图前判断请求是否过期。
   * @returns 当前退出版本。
   */
  public getMainWindowExitVersion(): number {
    return this.mainWindowExitVersion
  }

  /**
   * 让尚在读取配置或等待宿主的旧启动失效，保留当前已显示的插件。
   * @returns 无返回值。
   */
  public invalidateLaunchPrechecks(): void {
    // 等显式搜索通过唤醒检查后，才由 hidePluginView 拆卸原生视图。
    this.mainWindowExitVersion++
  }

  /**
   * 取消主窗口待完成的启动，并退出当前插件或加载占位。
   * @returns 无返回值
   */
  public hidePluginView(): void {
    // 即使还未创建 activeLaunch，正在读取配置或等待宿主的旧指令也不能再挂载。
    this.invalidateLaunchPrechecks()
    // 用户退出在页面尚未挂载时同样有效，不能让慢加载随后重新打开插件。
    this.releaseMainWindowLaunch()
    if (!this.pluginView) {
      this.mainWindow?.webContents.send('plugin-closed')
      return
    }
    this.hideCurrentPluginView()
  }

  /**
   * 根据调用页面退出所属插件，并在退出主窗口当前插件时恢复搜索。
   * @param sender 调用退出接口的插件页面或子窗口页面。
   * @param isKill 是否终止插件及其窗口。
   * @returns 找到调用方所属插件并成功处理退出时返回 true。
   */
  public outPlugin(sender: WebContents, isKill: boolean): boolean {
    // 子窗口按创建它的页面定位所属实例，避免同路径的分离实例误退前台。
    const owner = pluginWindowManager.getParentWebContents(sender) ?? sender
    const cached = this.pluginViews.find(({ view }) => view.webContents === owner)
    if (!cached) {
      const detached = detachedWindowManager
        .getAllWindows()
        .find(({ view }) => view.webContents === owner)
      return detached ? this.outDetachedPlugin(detached, isKill) : false
    }

    // 已接受的启动即使还没挂载，也拥有顶部栏占位，退出时必须取消。
    const isCurrent = cached.view === this.pluginView
    const isPending = this.activeLaunch?.pluginPath === cached.path
    const returnsToSearch = isCurrent || isPending
    if (isCurrent && !isKill) {
      this.hidePluginView()
    } else {
      if (returnsToSearch) {
        this.invalidateLaunchPrechecks()
        this.releaseMainWindowLaunch()
      }
      if (isKill || this.shouldTerminateOnExit(cached.name, owner)) {
        this.terminateMainPlugin(cached)
      } else {
        // 后台页面只收到自身的退出通知，并继续按缓存策略回收。
        sendPluginLifecycle(cached.view, 'PluginOut', false)
        this.startPluginClose(cached)
      }
      if (returnsToSearch) this.mainWindow?.webContents.send('plugin-closed')
    }

    if (returnsToSearch) {
      this.host.mainWindow.notifyBackToSearch()
      this.mainWindow?.webContents.focus()
    }
    return true
  }

  /**
   * 按退出策略隐藏或终止指定的分离插件实例。
   * @param plugin 调用方所属的分离实例。
   * @param isKill 调用方是否请求终止。
   * @returns 成功受理退出时返回 true。
   */
  private outDetachedPlugin(plugin: DetachedWindowInfo, isKill: boolean): boolean {
    const { view } = plugin
    const contents = view.webContents
    // 退出后作废此前尚未完成的首次加载派发，避免再次唤醒后旧加载回调回放旧指令。
    const enterSnapshot = this.detachedEnterSnapshots.get(view)
    if (enterSnapshot) enterSnapshot.pendingInitialEnter = false
    // 多开页面无法从单例入口找回。退出即终止时也只保留仍有自己子窗口的实例。
    if (
      isKill ||
      plugin.single === false ||
      this.shouldTerminateOnExit(plugin.pluginName, contents)
    ) {
      return this.terminateDetachedPlugin(view)
    }

    // 可复用的单例进入闲置，续用时由分离窗口管理器撤销计时。
    if (!detachedWindowManager.hideByPluginWebContents(contents.id)) return false
    getSettingDialogs(view)?.closeAll()
    floatingOverlayWindowManager.closeForWebContents(contents)
    sendPluginLifecycle(view, 'PluginOut', false)
    plugin.idleClose ??= { since: Date.now() }
    this.schedulePluginClose(plugin, this.getPluginCloseDelayMs(), () =>
      this.closeIdleDetachedPlugin(plugin)
    )
    return true
  }

  /**
   * 隐藏当前已挂载视图并处理退出后的回收，不取消其它待完成的启动请求。
   * @returns 无返回值
   */
  private hideCurrentPluginView(): void {
    if (this.pluginView && this.mainWindow) {
      const currentPath = this.currentPluginPath
      const pluginView = this.pluginView
      console.log('[Plugin] 隐藏插件视图:', { currentPath })
      const cached = this.pluginViews.find((v) => v.view === pluginView)

      // 先确定是否立刻终止，避免一次退出同时发布普通和终止通知。
      if (cached && this.shouldTerminateOnExit(cached.name, pluginView.webContents)) {
        this.terminateMainPlugin(cached)
        this.mainWindow.webContents.send('plugin-closed')
        return
      }

      // 插件将进入缓存，先关闭依赖当前宿主的浮层及模态窗口。
      getSettingDialogs(pluginView)?.closeAll()
      floatingOverlayWindowManager.closeForWebContents(pluginView.webContents)

      // 发送插件退出事件（isKill=false 表示正常退出）
      if (!pluginView.webContents.isDestroyed()) {
        sendPluginLifecycle(pluginView, 'PluginOut', false)
      }

      // 先清除悬停，再移除并缓存视图，防止重新挂载后出现旧高亮。
      clearWebContentsHover(pluginView.webContents)
      this.mainWindow.contentView.removeChildView(pluginView)
      // 隐藏时按策略决定是否启用节流
      this.applyBackgroundThrottlingByPolicy(pluginView, currentPath, true)
      console.log('[Plugin] Plugin WebContentsView 已隐藏，缓存保留')

      // 将当前引用清空，但缓存仍保留
      this.pluginView = null
      this.currentPluginPath = null

      // 通知渲染进程插件已关闭
      this.mainWindow.webContents.send('plugin-closed')

      if (cached) this.startPluginClose(cached)
    }
  }

  /**
   * 判断插件退出时是否应按设置立即终止。
   * @param name 插件运行时名称。
   * @param contents 实例正文页面。
   * @returns 配置了退出即终止且本实例没有活动子窗口时返回 true。
   */
  private shouldTerminateOnExit(name: string, contents: WebContents): boolean {
    try {
      // 用户配置按插件名称启用，子窗口保护则仅适用于创建它的实例。
      const data = databaseAPI.dbGet('out-kill-plugin')
      return (
        Array.isArray(data) &&
        data.includes(name) &&
        !pluginWindowManager.hasWindowsByParentWebContents(contents)
      )
    } catch (error) {
      console.log('[Plugin] 读取 outKillPlugin 配置失败:', error)
    }
    return false
  }

  /**
   * 依据主窗口的实际可见状态开始或取消当前插件的关闭计时。
   * @param visible 主窗口当前是否显示。
   * @returns 无返回值。
   */
  public onMainWindowVisibilityChanged(visible: boolean): void {
    const plugin = this.pluginViews.find((item) => item.view === this.pluginView)
    if (!plugin) return
    // 呼出搜索页时没有附着的插件，已经退出的其它实例继续各自计时。
    if (visible) this.cancelPluginClose(plugin)
    else this.startPluginClose(plugin)
  }

  /**
   * 保存设置后，按插件原本退出或隐藏的时间重新计算期限。
   * @returns 无返回值。
   */
  public refreshPluginCloseTimers(): void {
    const delay = this.getPluginCloseDelayMs()
    // 设置改变后沿用两类视图各自开始闲置的时间。
    for (const plugin of this.pluginViews) {
      this.schedulePluginClose(plugin, delay, () => this.closeIdlePlugin(plugin))
    }
    for (const plugin of detachedWindowManager.getAllWindows()) {
      this.schedulePluginClose(plugin, delay, () => this.closeIdleDetachedPlugin(plugin))
    }
  }

  /**
   * 读取当前设备的插件关闭延时。
   * @returns 毫秒数，零表示停用。
   */
  private getPluginCloseDelayMs(): number {
    const delay = normalizePluginCloseDelay(databaseAPI.dbGet('settings-general')?.pluginCloseDelay)
    return delay.value * PLUGIN_CLOSE_DELAY_UNIT_MS[delay.unit]
  }

  /**
   * 开始计算该实例的连续闲置时间。
   * @param plugin 已退出或随宿主隐藏的插件实例。
   * @returns 无返回值。
   */
  private startPluginClose(plugin: PluginViewInfo): void {
    // 隐藏后触发自动返回搜索时，沿用第一次隐藏的时间。
    if (plugin.idleClose || plugin.view.webContents.isDestroyed()) return
    plugin.idleClose = { since: Date.now() }
    this.schedulePluginClose(plugin, this.getPluginCloseDelayMs(), () =>
      this.closeIdlePlugin(plugin)
    )
  }

  /**
   * 设置或更新一个闲置实例的关闭期限。
   * @param plugin 插件实例。
   * @param delay 当前配置的延时毫秒数。
   * @param close 到期时处理该实例的回调。
   * @returns 无返回值。
   */
  private schedulePluginClose(
    plugin: Pick<PluginViewInfo, 'idleClose'>,
    delay: number,
    close: () => void
  ): void {
    const idle = plugin.idleClose
    if (!idle) return
    clearTimeout(idle.timer)
    idle.timer = undefined
    if (!delay) return

    // 延时从第一次离开开始计算，重新配置时不会重置已累计的等待。
    const remaining = Math.max(0, idle.since + delay - Date.now())
    idle.timer = setTimeout(close, remaining)
    idle.timer.unref()
  }

  /**
   * 清理不再闲置或已离开缓存的插件实例的关闭计时。
   * @param plugin 持有闲置计时的实例。
   * @returns 无返回值。
   */
  private cancelPluginClose(plugin: Pick<PluginViewInfo, 'idleClose'>): void {
    clearTimeout(plugin.idleClose?.timer)
    plugin.idleClose = undefined
  }

  /**
   * 关闭已到期且没有正在执行功能或打开子窗口的缓存实例。
   * @param plugin 计时器对应的原实例。
   * @returns 无返回值。
   */
  private closeIdlePlugin(plugin: PluginViewInfo): void {
    const idle = plugin.idleClose
    if (!idle || !this.pluginViews.includes(plugin)) return
    const isCurrent = this.pluginView === plugin.view
    if (plugin.view.webContents.isDestroyed() || (isCurrent && this.mainWindow?.isVisible())) {
      this.cancelPluginClose(plugin)
      return
    }
    if (
      (!isCurrent && this.activeLaunch?.pluginPath === plugin.path) ||
      this.activePluginCalls.has(plugin.view.webContents) ||
      getSettingDialogs(plugin.view)?.isOpen() ||
      pluginWindowManager.hasWindowsByParentWebContents(plugin.view.webContents)
    ) {
      // 已经开始的打开请求、后台调用和子窗口继续使用原实例，空闲后再检查。
      idle.timer = setTimeout(() => this.closeIdlePlugin(plugin), IDLE_CLOSE_RETRY_MS)
      idle.timer.unref()
      return
    }
    this.terminateMainPlugin(plugin)
    if (isCurrent) this.host.mainWindow.notifyBackToSearch()
  }

  /**
   * 回收达到闲置期限的分离插件实例。
   * @param plugin 本次计时对应的分离窗口。
   * @returns 无返回值。
   */
  private closeIdleDetachedPlugin(plugin: DetachedWindowInfo): void {
    const { idleClose, view, window } = plugin
    if (!idleClose) return
    if (plugin.isClosing || window.isDestroyed() || window.isVisible()) {
      this.cancelPluginClose(plugin)
      return
    }

    // 活动调用和属于此实例的子窗口延后回收。
    const contents = view.webContents
    if (
      this.activePluginCalls.has(contents) ||
      getSettingDialogs(view)?.isOpen() ||
      pluginWindowManager.hasWindowsByParentWebContents(contents)
    ) {
      idleClose.timer = setTimeout(() => this.closeIdleDetachedPlugin(plugin), IDLE_CLOSE_RETRY_MS)
      idleClose.timer.unref()
      return
    }
    this.terminateDetachedPlugin(view)
  }

  /**
   * 主窗口渲染进程刷新时，仅将当前插件视图从 contentView 移除（不发送生命周期事件、不销毁）。
   * 避免渲染进程状态重置后与插件视图产生叠层问题。
   * @returns 无返回值
   */
  public detachPluginViewOnRefresh(): void {
    // 宿主重载也取消尚未挂载的启动；已有插件仅移除展示关系。
    this.releaseMainWindowLaunch()
    if (!this.pluginView || !this.mainWindow) return
    const pluginView = this.pluginView
    console.log('[Plugin] 检测到主渲染进程刷新，移除当前插件视图以防叠层:', this.currentPluginPath)
    // 宿主刷新会保留插件实例，移除前关闭浮层和模态窗口并清除悬停。
    getSettingDialogs(pluginView)?.closeAll()
    floatingOverlayWindowManager.closeForWebContents(pluginView.webContents)
    clearWebContentsHover(pluginView.webContents)
    this.mainWindow.contentView.removeChildView(pluginView)
    this.pluginView = null
    this.currentPluginPath = null
  }

  /**
   * 获取主窗口当前插件路径，包含已接受但尚未挂载的启动目标。
   * @returns 当前或加载中的插件路径；搜索页返回 null
   */
  public getCurrentPluginPath(): string | null {
    // 加载占位仍属于插件页面，关闭和退出快捷键应能取消它。
    return this.currentPluginPath ?? this.activeLaunch?.pluginPath ?? null
  }

  // 获取当前加载的插件视图
  public getCurrentPluginView(): WebContentsView | null {
    return this.pluginView
  }

  /**
   * 保存发起升级的插件重启上下文，并把对应插件区域收起到 0 高度。
   * @param pluginName 需要升级的插件名称
   * @param pluginPath 当前插件物理路径
   * @param webContents 发起升级请求的渲染进程
   * @returns 可用于升级后重新打开插件的上下文；调用来源不匹配时返回 null
   */
  public collapseCurrentPluginForUpgrade(
    pluginName: string,
    pluginPath: string,
    webContents?: WebContents
  ): PluginUpgradeRelaunchContext | null {
    // 独立标题栏发起升级时，保存其窗口尺寸并只收起对应的插件内容区。
    const detachedSnapshot = webContents
      ? detachedWindowManager.collapsePluginForUpgrade(pluginName, pluginPath, webContents)
      : null
    if (detachedSnapshot) {
      const detached = detachedWindowManager
        .getAllWindows()
        .find(({ window }) => window.webContents === webContents)
      const lastEnterState = detached && this.pluginLastEnterState.get(detached.view)
      return {
        surface: 'detached',
        pluginName,
        pluginPath,
        ...snapshotPluginUpgradeEntry(lastEnterState, () => this.host.getLaunchParam(pluginPath)),
        height: detachedSnapshot.viewHeight,
        detachedSnapshot
      }
    }

    if (
      !this.pluginView ||
      this.currentPluginPath !== pluginPath ||
      this.pluginViews.find((plugin) => plugin.path === pluginPath)?.name !== pluginName
    ) {
      return null
    }

    // 在安装器销毁旧视图前保存原指令和高度，避免升级完成后丢失进入状态。
    const cached = this.pluginViews.find((plugin) => plugin.path === pluginPath)
    const lastEnterState = this.pluginLastEnterState.get(this.pluginView)
    const height =
      this.requestedPluginHeight > 0
        ? this.requestedPluginHeight
        : cached?.height && cached.height > 0
          ? cached.height
          : this.pluginDefaultHeight
    const { featureCode, cmdType, param } = snapshotPluginUpgradeEntry(lastEnterState, () =>
      this.host.getLaunchParam(pluginPath)
    )
    const context: PluginUpgradeRelaunchContext = {
      surface: 'main',
      pluginName,
      pluginPath,
      featureCode,
      cmdName: cached?.cmdName,
      cmdType,
      param,
      height
    }

    // 保留主搜索栏和升级进度，同时彻底隐藏即将被替换的插件内容。
    this.setExpendHeight(0, false)
    return context
  }

  /**
   * 升级结束后恢复仍存活的旧视图，或按保存的进入状态重新启动插件。
   * @param context 升级开始前保存的插件进入上下文
   * @param pluginPath 安装完成后应打开的插件物理路径
   * @param installSucceeded 市场安装是否成功完成
   * @returns 恢复或重新启动结果
   */
  public async reopenPluginAfterUpgrade(
    context: PluginUpgradeRelaunchContext,
    pluginPath: string,
    installSucceeded: boolean
  ): Promise<{ success: boolean; error?: string }> {
    if (context.surface === 'detached' && context.detachedSnapshot) {
      // 安装器通过延迟关闭发布 PluginOut，等待旧独立窗口完成清理后再决定恢复或重建。
      await new Promise<void>((resolve) => {
        setTimeout(resolve, PLUGIN_OUT_GRACE_MS + 20)
      })

      // 下载或安装失败且旧窗口仍存活时，原地恢复以保留窗口位置和焦点。
      if (
        !installSucceeded &&
        detachedWindowManager.restorePluginAfterFailedUpgrade(context.detachedSnapshot)
      ) {
        return { success: true }
      }

      // 发布成功或旧窗口已退出时，始终重新创建独立窗口并复用升级前的进入参数。
      return await this.createPluginInDetachedWindow(
        pluginPath,
        context.featureCode,
        context.param as PluginEnterPayload
      )
    }

    if (this.pluginView && this.currentPluginPath === pluginPath) {
      // 下载或安装失败但旧视图仍存活时，直接恢复原高度和焦点。
      this.setExpendHeight(context.height, false)
      this.pluginView.webContents.focus()
      this.forceRepaintView(this.pluginView)
      return { success: true }
    }

    // 旧视图已被安装器销毁时，从当前注册路径创建新版本视图。
    return await this.host.launchPlugin({
      path: pluginPath,
      type: 'plugin',
      featureCode: context.featureCode || undefined,
      param: context.param,
      name: context.cmdName,
      cmdType: context.cmdType
    })
  }

  /**
   * 在主窗口显示时按需恢复当前插件视图高度。
   * mainHide feature 在启动阶段会先把高度压成 0，后续若通过 showWindow 唤起主窗口，
   * 需要把插件视图恢复到缓存高度或默认高度。
   */
  public restoreCurrentPluginViewHeightOnWindowShow(): void {
    if (!this.mainWindow || !this.pluginView || !this.currentPluginPath) {
      return
    }

    const lastState = this.pluginLastEnterState.get(this.pluginView)
    if (!lastState) return

    if (!isFeatureMainHide(this.currentPluginPath, lastState.featureCode)) {
      return
    }

    const bounds = this.pluginView.getBounds()
    if (bounds.height > 0) {
      return
    }

    const cached = this.pluginViews.find((v) => v.path === this.currentPluginPath)
    const targetHeight =
      cached?.height && cached.height > 0 ? cached.height : this.pluginDefaultHeight

    console.log('[Plugin] showWindow 时恢复 mainHide 插件高度:', targetHeight)
    this.setExpendHeight(targetHeight, true)
    this.forceRepaintView(this.pluginView)
  }

  public focusPluginView(): void {
    if (this.pluginView && this.pluginView.webContents) {
      console.log('[Plugin] 插件视图获取焦点')
      this.pluginView.webContents.focus()
    }
  }

  /**
   * 检查主窗口当前已挂载的插件是否显示顶部子输入框。
   * @returns 当前插件可恢复子输入框焦点时返回 true。
   */
  public isCurrentPluginSubInputVisible(): boolean {
    // 加载占位或后台插件的输入框状态不能用来恢复当前窗口的焦点。
    return (
      this.pluginView !== null &&
      this.pluginViews.some((plugin) => plugin.view === this.pluginView && plugin.subInputVisible)
    )
  }

  /**
   * 检查插件 WebContentsView 是否当前北有焦点
   * 供 Linux blur 事件处理器判断是否是应用内部焦点转移
   */
  public isPluginViewFocused(): boolean {
    if (!this.pluginView || this.pluginView.webContents.isDestroyed()) {
      return false
    }
    return this.pluginView.webContents.isFocused()
  }

  /**
   * 合并同一插件的并发预加载，跨搜索会话共享一个后台实例。
   * @param pluginPath 插件路径
   * @returns 实例创建完成的 Promise，页面是否就绪由实例的 loading.ready 表示
   */
  public async preloadPlugin(pluginPath: string): Promise<void> {
    const pending = this.preloadTasks.get(pluginPath)
    if (pending) return pending
    const task = this.preloadPluginOnce(
      pluginPath,
      () => this.preloadTasks.get(pluginPath) === task
    )
    this.preloadTasks.set(pluginPath, task)
    try {
      await task
    } finally {
      if (this.preloadTasks.get(pluginPath) === task) this.preloadTasks.delete(pluginPath)
    }
  }

  /**
   * 创建可在主窗口与分离窗口之间迁移的插件主视图。
   * @param session 已完成配置的插件会话。
   * @param preloadPath 插件自定义 preload 的绝对路径。
   * @param name 实例登记名称。
   * @param pluginPath 插件实体目录。
   * @returns 已绑定按需查询宿主能力的插件主视图。
   */
  private createView(
    session: Electron.Session,
    preloadPath: string | undefined,
    name: string,
    pluginPath: string
  ): WebContentsView {
    return createPluginWebContentsView(session, preloadPath, {
      name,
      path: pluginPath,
      /**
       * 只匹配实际活动的主视图或分离窗口正文，排除缓存实例。
       * @param view 发起请求的视图。
       * @returns 当前有效宿主，没有匹配时返回 null。
       */
      getParent: (view): BrowserWindow | null => {
        if (this.pluginView === view && this.currentPluginPath === pluginPath) {
          return this.mainWindow
        }
        const detached = detachedWindowManager.getAllWindows().find((info) => info.view === view)
        return detached && !detached.isClosing ? detached.window : null
      },
      /**
       * 分离窗口没有主窗失焦隐藏策略，不应影响其他正在使用的插件。
       * @param parent 当前模态窗口的宿主。
       * @returns 仅主窗口需要的保护释放函数。
       */
      acquireBlurProtection: (parent) =>
        parent === this.mainWindow ? this.host.mainWindow.acquireBlurHideSuppression() : undefined
    })
  }

  /**
   * 创建一个不附着到主窗口的后台插件视图。
   * @param pluginPath 插件路径
   * @param canCreate 检查创建任务是否仍未被终止操作取消
   * @returns 视图创建结束的 Promise
   */
  private async preloadPluginOnce(pluginPath: string, canCreate: () => boolean): Promise<void> {
    if (!this.mainWindow) return

    // 如果已经在缓存中，跳过
    const existing = this.pluginViews.find((v) => v.path === pluginPath)
    if (existing && !existing.view.webContents.isDestroyed()) {
      console.log('[Plugin] 插件已在运行中，跳过预加载:', pluginPath)
      return
    }
    if (existing) this.pluginViews.splice(this.pluginViews.indexOf(existing), 1)

    try {
      console.log('[Plugin] 开始后台预加载插件:', { pluginPath })
      const pluginInfoFromDB = fetchPluginInfoFromDB(pluginPath)
      const pluginConfig = readPluginConfig(pluginPath)
      const isDevelopment = !!pluginInfoFromDB?.isDevelopment
      const effectiveName = pluginInfoFromDB?.name || pluginConfig.name
      const { pluginUrl } = resolvePluginUrl(pluginPath, pluginConfig, isDevelopment)

      const preloadPath = pluginConfig.preload
        ? path.join(pluginPath, pluginConfig.preload)
        : undefined

      const sess = await setupPluginSession(effectiveName, pluginPath)
      // 创建期间的终止请求必须生效，不能在 await 后重新生成已被终止的实例。
      if (!canCreate() || !this.mainWindow || this.mainWindow.isDestroyed()) return
      const view = this.createView(sess, preloadPath, effectiveName, pluginPath)
      const loading = createPluginViewReadiness(view.webContents)

      // 视图负责监听 Electron 事件，实例状态变更仍在管理器内执行。
      registerMainWindowPluginEvents(view, pluginPath, {
        isCurrentView: () => this.pluginView === view,
        canOpenDevTools: () => this.getPluginDevToolsPermission(pluginPath).allowed,
        toggleDevTools: () => void this.togglePluginDevTools(view.webContents, pluginPath),
        focus: () => this.host.mainWindow.updateFocusTarget('plugin'),
        detach: () => void this.detachCurrentPlugin(),
        kill: () => this.killCurrentPlugin(),
        renderExit: () => this.handlePluginRenderExit(view, pluginPath)
      })

      // 缓存视图（但不添加到主窗口、不设为当前插件）
      const logoUrl = buildPluginLogoUrl(pluginPath, pluginConfig.logo)
      const pluginInfo: PluginViewInfo = {
        path: pluginPath,
        name: effectiveName,
        view,
        loading,
        subInputPlaceholder: '搜索',
        subInputVisible: false,
        logo: logoUrl,
        isDevelopment,
        backgroundRunning: !!pluginConfig.pluginSetting?.backgroundRunning,
        single: pluginConfig.pluginSetting?.single
      }
      this.pluginViews.push(pluginInfo)

      // 预加载后视图处于后台态，按策略设置节流（默认启用，backgroundRunning=true 例外）
      this.applyBackgroundThrottlingByPolicy(view, pluginPath, true)

      // 就绪监听先于导航建立；主题在每次导航后恢复，不依赖当前主窗口请求。
      view.webContents.on('dom-ready', () => {
        // 后台页面也需要先具备主题色，避免首次切到前台时出现颜色闪烁。
        applyPluginViewStyles(view)
        console.log('[Plugin] 后台预加载插件完成:', {
          pluginName: effectiveName,
          pluginPath,
          webContentsId: view.webContents.id
        })
      })

      void view.webContents.loadURL(pluginUrl).catch((error) => {
        // 加载失败仅记录所属实例；就绪等待会返回失败，由当前请求结束占位。
        console.error('[Plugin] 页面加载失败:', { pluginPath }, error)
      })

      console.log('[Plugin] 后台预加载插件:', {
        pluginName: effectiveName,
        pluginPath
      })
    } catch (error) {
      console.error('[Plugin] 后台预加载插件失败:', pluginPath, error)
    }
  }

  // 获取所有运行中的插件路径（包括分离窗口中的插件）
  public getRunningPlugins(): string[] {
    const mainWindowPlugins = this.pluginViews.map((v) => v.path)
    const detachedPlugins = detachedWindowManager.getAllWindows().map((w) => w.pluginPath)
    return [...new Set([...mainWindowPlugins, ...detachedPlugins])]
  }

  // 获取所有运行中的插件信息（包括分离窗口中的插件）
  public getRunningPluginsInfo(): Array<{ path: string; name: string }> {
    const mainWindowPlugins = this.pluginViews.map((v) => ({ path: v.path, name: v.name }))
    const detachedPlugins = detachedWindowManager
      .getAllWindows()
      .map((w) => ({ path: w.pluginPath, name: w.pluginName }))
    const seen = new Set<string>()
    return [...mainWindowPlugins, ...detachedPlugins].filter((p) => {
      if (seen.has(p.path)) return false
      seen.add(p.path)
      return true
    })
  }

  // 获取所有插件视图
  public getAllPluginViews(): Array<PluginViewInfo> {
    return this.pluginViews
  }

  // 通过 webContents 查找插件名称
  public getPluginNameByWebContents(webContents: any): string | null {
    const plugin = this.pluginViews.find((v) => v.view.webContents === webContents)
    return plugin ? plugin.name : null
  }

  /**
   * 终止卸载目标并等待其页面销毁。
   * @param pluginPath 待卸载的插件路径
   * @returns 插件页面全部销毁后结束的 Promise
   * @throws 等待窗口销毁超时后抛出错误
   */
  public async stopPluginForUninstall(pluginPath: string): Promise<void> {
    // 已排队关闭且移出缓存的主视图也可能持有文件句柄。
    const contents = new Set(this.closingPluginContents.get(pluginPath))
    const views = this.pluginViews.filter((view) => view.path === pluginPath)
    const detached = detachedWindowManager
      .getAllWindows()
      .filter((win) => win.pluginPath === pluginPath)
    for (const item of [...views, ...detached]) contents.add(item.view.webContents)
    for (const child of pluginWindowManager.getContentsByPlugin(pluginPath)) contents.add(child)
    // 路径级终止会一次关闭所有现有实例及子窗口，并取消尚未完成的启动。
    await waitForPluginContentsDestroyed(
      contents,
      () => this.killPlugin(pluginPath),
      PLUGIN_OUT_GRACE_MS + 1800
    )
  }

  /**
   * 终止指定插件及尚未完成的实例创建，保留退出通知的处理时间。
   * @param pluginPath 插件路径
   * @returns 是否找到并终止运行中或准备中的插件
   */
  public killPlugin(pluginPath: string): boolean {
    try {
      // 重启开发插件时，新 preload 应读取最新的能力声明。
      invalidatePluginManifest(pluginPath)
      console.log('[Plugin] killPlugin 开始:', { pluginPath })
      const wasPreparing = this.preloadTasks.delete(pluginPath)
      // 分离窗口可能还在等待 Session 配置，此时还没有视图可关闭。
      const wasLaunchingDetached = this.detachedLaunches.delete(pluginPath)
      if (this.activeLaunch?.pluginPath === pluginPath) this.releaseMainWindowLaunch()
      // 路径级终止处理当时存在的所有实例，新创建的窗口不受旧计时器影响。
      const cached = this.pluginViews.filter((plugin) => plugin.path === pluginPath)
      const detached = detachedWindowManager
        .getAllWindows()
        .filter((plugin) => plugin.pluginPath === pluginPath)
      for (const plugin of cached) this.terminateMainPlugin(plugin)
      for (const { view } of detached) this.terminateDetachedPlugin(view)
      pluginWindowManager.closeByPlugin(pluginPath)
      return wasPreparing || wasLaunchingDetached || cached.length > 0 || detached.length > 0
    } catch (error) {
      console.error('[Plugin] 终止插件失败:', error)
      return false
    }
  }

  /**
   * 终止主窗口当前显示或正在加载的插件实例。
   * @param pluginPath 主窗口当前插件的路径。
   * @returns 成功终止实例或取消加载时返回 true。
   */
  public killMainWindowPlugin(pluginPath: string): boolean {
    if (this.getCurrentPluginPath() !== pluginPath) return false

    try {
      // 取消尚未完成的准备任务，避免返回搜索后才登记旧视图。
      this.invalidateLaunchPrechecks()
      this.preloadTasks.delete(pluginPath)
      if (this.activeLaunch?.pluginPath === pluginPath) this.releaseMainWindowLaunch()

      const cached = this.pluginViews.find(({ path }) => path === pluginPath)
      if (cached) this.terminateMainPlugin(cached)
      this.mainWindow?.webContents.send('plugin-closed')
      return true
    } catch (error) {
      console.error('[Plugin] 终止主窗口插件失败:', error)
      return false
    }
  }

  /**
   * 终止主窗口侧的一个插件实例并释放其子窗口和缓存。
   * @param plugin 要终止的主窗口侧插件缓存记录。
   * @returns 无返回值。
   */
  private terminateMainPlugin(plugin: PluginViewInfo): void {
    const { view, path } = plugin
    invalidatePluginManifest(path)
    this.cancelPluginClose(plugin)
    if (this.activeLaunch?.pluginPath === path) this.releaseMainWindowLaunch()

    // 先解除缓存与宿主的引用，宽限期内不再复用旧页面。
    this.pluginViews = this.pluginViews.filter((entry) => entry !== plugin)
    this.pluginLastEnterState.delete(view)
    if (this.pluginView === view) {
      this.mainWindow?.contentView.removeChildView(view)
      this.pluginView = null
      this.currentPluginPath = null
    }
    this.dispatchPluginOutBeforeClose(view, true, path)
    pluginWindowManager.closeByParentWebContents(view.webContents)
  }

  /**
   * 给一个分离实例发送终止通知并安排销毁。
   * @param view 待终止的分离插件视图。
   * @returns 成功将该实例标为终止时返回 true。
   */
  private terminateDetachedPlugin(view: WebContentsView): boolean {
    const contents = view.webContents
    // 先锁定这一实例的终止状态，避免通知后仍能被重入预检选中。
    if (!detachedWindowManager.terminatePluginInstance(contents, PLUGIN_OUT_GRACE_MS)) return false
    this.pluginLastEnterState.delete(view)
    getSettingDialogs(view)?.closeAll()
    floatingOverlayWindowManager.closeForWebContents(contents)
    sendPluginLifecycle(view, 'PluginOut', true)
    return true
  }

  // 通过插件名称终止插件
  public killPluginByName(pluginName: string): boolean {
    const plugin = this.pluginViews.find((v) => v.name === pluginName)
    if (plugin) {
      return this.killPlugin(plugin.path)
    }
    // 查找分离窗口中的插件
    const detachedWindow = detachedWindowManager
      .getAllWindows()
      .find((w) => w.pluginName === pluginName)
    if (detachedWindow) {
      return this.killPlugin(detachedWindow.pluginPath)
    }
    console.log('[Plugin] 未找到插件:', pluginName)
    return false
  }

  /**
   * 终止所有插件及准备任务，关闭前先通知实例退出。
   * @returns 无返回值
   */
  public killAllPlugins(): void {
    this.releaseMainWindowLaunch()
    this.preloadTasks.clear()
    this.detachedLaunches.clear()
    console.log('[Plugin] killAllPlugins 开始:', { total: this.pluginViews.length })
    for (const plugin of this.pluginViews) {
      const { view, path } = plugin
      this.cancelPluginClose(plugin)
      try {
        // 发送插件退出事件（isKill=true 表示进程结束）
        this.dispatchPluginOutBeforeClose(view, true, path)
        // 关闭该插件创建的所有窗口
        pluginWindowManager.closeByPlugin(path)
        console.log('[Plugin] 插件已终止:', path)
      } catch (error) {
        console.error('[Plugin] 终止插件失败:', path, error)
      }
    }

    if (this.mainWindow && this.pluginView) {
      this.mainWindow.contentView.removeChildView(this.pluginView)
    }

    this.pluginViews = []
    this.pluginView = null
    this.currentPluginPath = null
    this.pluginLastEnterState = new WeakMap()

    // 关闭所有分离窗口中的插件
    for (const { view } of detachedWindowManager.getAllWindows()) this.terminateDetachedPlugin(view)

    console.log('[Plugin] killAllPlugins 完成')
  }

  /**
   * 关闭插件浮层，通知插件退出并在宽限时间后关闭实例。
   * @param view 待关闭的插件视图
   * @param isKill 是否终止插件
   * @param pluginPath 插件实体路径，用于跟踪延迟关闭中的页面
   * @returns 无返回值
   */
  private dispatchPluginOutBeforeClose(
    view: WebContentsView,
    isKill: boolean,
    pluginPath: string
  ): void {
    const webContents = view.webContents
    if (webContents.isDestroyed()) return

    // 视图移出插件缓存后仍跟踪到实际销毁，便于卸载等待之前发起的退出。
    const pending = this.closingPluginContents.get(pluginPath) ?? new Set<WebContents>()
    pending.add(webContents)
    this.closingPluginContents.set(pluginPath, pending)
    webContents.once('destroyed', () => {
      pending.delete(webContents)
      if (pending.size === 0) this.closingPluginContents.delete(pluginPath)
    })

    // 插件视图即将被移除，退出事件处理期间不再保留旧浮层和模态窗口。
    getSettingDialogs(view)?.closeAll()
    floatingOverlayWindowManager.closeForWebContents(webContents)
    sendPluginLifecycle(view, 'PluginOut', isKill)
    setTimeout(() => {
      if (!webContents.isDestroyed()) {
        webContents.close()
      }
    }, PLUGIN_OUT_GRACE_MS)
  }

  /**
   * 终止当前或加载中的插件并返回搜索页面，供退出快捷键使用。
   * @returns 无返回值
   */
  public killCurrentPlugin(): void {
    const pluginPath = this.getCurrentPluginPath()
    if (!pluginPath) {
      console.log('[Plugin] 没有正在运行的插件')
      return
    }

    // 页面尚未就绪时也终止其准备任务，防止快捷键返回后重新出现。
    const success = this.killMainWindowPlugin(pluginPath)

    if (success && this.mainWindow) {
      this.host.mainWindow.notifyBackToSearch()
      // 主窗口获取焦点
      this.mainWindow.webContents.focus()
      console.log('[Plugin] 已终止插件并返回搜索页面')
    }
  }

  // 发送输入事件到当前插件（统一接口）
  public sendInputEvent(
    event: Electron.MouseInputEvent | Electron.MouseWheelInputEvent | Electron.KeyboardInputEvent
  ): boolean {
    try {
      if (!this.pluginView || this.pluginView.webContents.isDestroyed()) {
        console.log('[Plugin] 没有活动的插件视图')
        return false
      }

      this.pluginView.webContents.sendInputEvent(event)

      console.log('[Plugin] 发送输入事件:', event)
      return true
    } catch (error) {
      console.error('[Plugin] 发送输入事件失败:', error)
      return false
    }
  }

  /**
   * 切换指定插件视图的开发者工具，并统一执行闭源插件限制。
   * @param webContents 插件视图的 WebContents
   * @param pluginPath 插件物理路径
   */
  public togglePluginDevTools(
    webContents: WebContents,
    pluginPath: string
  ): { success: boolean; error?: string } {
    try {
      if (webContents.isDestroyed()) {
        return { success: false, error: '插件视图不可用' }
      }

      // 已打开时允许关闭，避免权限变化后残留 DevTools 窗口。
      if (webContents.isDevToolsOpened()) {
        webContents.closeDevTools()
        console.log('[Plugin] 已关闭插件开发者工具')
        return { success: true }
      }

      const permission = this.getPluginDevToolsPermission(pluginPath)
      if (!permission.allowed) {
        console.warn('[Plugin] 已拒绝打开闭源插件开发者工具:', pluginPath)
        return { success: false, error: permission.error }
      }

      const mode = getDevToolsMode()
      webContents.openDevTools({ mode })
      console.log('[Plugin] 已打开插件开发者工具')
      return { success: true }
    } catch (error) {
      console.error('[Plugin] 切换插件开发者工具失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  // 切换当前插件的开发者工具（打开/关闭）
  public async openPluginDevTools(): Promise<{ success: boolean; error?: string }> {
    try {
      if (
        !this.pluginView ||
        this.pluginView.webContents.isDestroyed() ||
        !this.currentPluginPath
      ) {
        console.log('[Plugin] 没有活动的插件视图')
        return { success: false, error: '没有活动的插件' }
      }

      return this.togglePluginDevTools(this.pluginView.webContents, this.currentPluginPath)
    } catch (error) {
      console.error('[Plugin] 切换插件开发者工具失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 强制重绘 WebContentsView（修复部分 Windows 系统白屏问题）
   * 通过 bounds 微调迫使 Chromium compositor 重新合成 surface。
   *
   * 关键：两次 setBounds 必须跨 event loop tick 执行。
   * 若在同一 tick 内同步调用，Chromium compositor 会合并两次操作，
   * 只取最终值在下次 vsync 渲染，+1px 中间状态从未触达 GPU 合成阶段，修复失效。
   * 用 setImmediate 将第二次调用推入下一 tick，使两次变化各自落在不同 vsync 周期，
   * 从而确保第一次 +1px 真正触发 compositor 重绘。
   * @param view 等待重新合成的插件视图。
   * @returns 无返回值。
   */
  private forceRepaintView(view: WebContentsView): void {
    if (view.webContents.isDestroyed()) return
    const bounds = view.getBounds()
    if (bounds.height <= 0) return
    const temporary = { ...bounds, height: bounds.height + 1 }
    view.setBounds(temporary)
    setImmediate(() => {
      if (view.webContents.isDestroyed()) return
      // 跨屏或插件主动调高可能已替换临时布局，此时不能回写旧尺寸。
      const current = view.getBounds()
      if (
        current.height === temporary.height &&
        current.width === temporary.width &&
        current.y === temporary.y &&
        current.x === temporary.x
      ) {
        view.setBounds(bounds)
      }
    })
  }

  /**
   * 强制重绘当前插件视图（供外部调用，如窗口唤醒时）
   */
  public forceRepaintCurrentView(): void {
    if (this.pluginView) {
      this.forceRepaintView(this.pluginView)
    }
  }

  /**
   * 设置主窗口插件视图高度，并按当前顶部栏高度同步窗口尺寸和视图偏移。
   * @param height 插件正文期望高度，单位为 DIP。
   * @param updateCache 是否更新当前插件缓存中的正文高度。
   * @returns 无返回值。
   */
  public setExpendHeight(height: number, updateCache: boolean = true): void {
    if (!this.mainWindow || !this.pluginView || !Number.isFinite(height)) return

    // 先保存请求值，确保同步触发的 resize 事件也按新高度布局。
    this.requestedPluginHeight = Math.max(0, Math.ceil(height))
    const headerHeight = this.host.mainWindow.getMainWindowHeaderHeight()
    this.host.resizeWindow(this.requestedPluginHeight + headerHeight)
    // 相同宿主尺寸不会触发 resize，新挂载的视图仍需立即定位。
    this.updatePluginViewBounds()

    // 更新缓存中的高度
    if (updateCache) {
      const cached = this.pluginViews.find((v) => v.view === this.pluginView)
      if (cached) {
        cached.height = this.requestedPluginHeight
      }
    }
  }

  /**
   * 只有已挂载正文或正在冷启动的实例可以操作主窗口输入框。
   * @param sender 发起请求的插件正文。
   * @returns 当前主窗口是否属于该实例。
   */
  public ownsMainSubInput(sender: WebContents): boolean {
    if (this.pluginView) return this.pluginView.webContents === sender
    // setSubInput 经常在页面脚本顶层调用，早于视图挂载。
    return this.pluginViews.some(
      ({ path, view }) => path === this.activeLaunch?.pluginPath && view.webContents === sender
    )
  }

  /**
   * 只同步指定主窗口实例的输入框配置，允许后台预加载页面提前登记。
   * @param sender 注册输入框的插件正文。
   * @param visible 是否显示输入框。
   * @param placeholder 新占位符，隐藏时保留原值。
   * @returns 是否找到对应实例并更新配置。
   */
  public setSubInputVisible(sender: WebContents, visible: boolean, placeholder?: string): boolean {
    const cached = this.pluginViews.find((v) => v.view.webContents === sender)
    if (!cached) return false
    cached.subInputVisible = visible
    if (placeholder !== undefined) cached.subInputPlaceholder = placeholder
    return true
  }

  // 设置子输入框值
  public setSubInputValue(value: string): void {
    if (!this.pluginView) return

    // 更新缓存中的值
    const cached = this.pluginViews.find((v) => v.view === this.pluginView)
    if (cached) {
      cached.subInputValue = value
    }
  }

  /**
   * 按主窗口实际内容区约束嵌入视图，不将临时可见高度写回缓存。
   * @returns 无返回值。
   */
  public updatePluginViewBounds(): void {
    const win = this.mainWindow
    const view = this.pluginView
    if (!win || win.isDestroyed() || !view || view.webContents.isDestroyed()) return

    // 宿主宽度可能因工作区过窄而缩小，高度需扣除当前密度的顶部栏。
    const { width, height } = win.getContentBounds()
    const headerHeight = this.host.mainWindow.getMainWindowHeaderHeight()
    view.setBounds({
      x: 0,
      y: headerHeight,
      width: Math.min(width, WINDOW_WIDTH),
      height: Math.min(this.requestedPluginHeight, Math.max(0, height - headerHeight))
    })
  }

  /**
   * 在顶部栏密度变化后重新布局当前插件，并保持插件正文高度不变。
   * @returns 无返回值。
   */
  public refreshMainWindowHeaderLayout(): void {
    if (!this.pluginView) return

    // 保留小屏限制前的高度和 mainHide 的临时零高度。
    this.setExpendHeight(this.requestedPluginHeight, false)
  }

  /**
   * 发送插件请求，并在完成、超时或实例销毁时清理回复监听器。
   * @param contents 插件实例
   * @param requestChannel 请求通道
   * @param resultPrefix 回复通道前缀
   * @param data 请求数据
   * @param fallback 失败回退值
   * @param timeoutMs 超时预算
   * @returns 回复或回退值
   */
  private requestPluginReply<T>(
    contents: WebContents,
    requestChannel: string,
    resultPrefix: string,
    data: object,
    fallback: T,
    timeoutMs = 3000
  ): Promise<T> {
    return requestPluginReply(
      contents,
      requestChannel,
      resultPrefix,
      data,
      fallback,
      () => this.retainPluginCall(contents),
      timeoutMs
    )
  }

  /**
   * 将宿主投递的调用记为正在使用该插件实例。
   * @param contents 执行调用的插件页面。
   * @returns 调用结束时释放计数的回调。
   */
  private retainPluginCall(contents: WebContents): () => void {
    this.activePluginCalls.set(contents, (this.activePluginCalls.get(contents) ?? 0) + 1)
    return () => {
      const remaining = (this.activePluginCalls.get(contents) ?? 0) - 1
      if (remaining > 0) this.activePluginCalls.set(contents, remaining)
      else this.activePluginCalls.delete(contents)
    }
  }

  /**
   * 获取目标功能的运行模式。
   * @param webContents 插件实例
   * @param featureCode 功能代码
   * @returns 模式或超时后的 undefined
   */
  private getPluginMode(
    webContents: WebContents,
    featureCode: string
  ): Promise<string | undefined> {
    return this.requestPluginReply(
      webContents,
      'get-plugin-mode',
      'plugin-mode-result-',
      { featureCode },
      undefined,
      1000
    )
  }

  // ==================== 无界面插件相关方法 ====================

  /**
   * 在当前请求提交后同步设置展示模式并发送本次进入参数。
   * @param plugin 已挂载的插件实例
   * @param request 本次启动请求
   * @param mode 已完成查询的运行模式
   * @returns 无返回值
   */
  private processPluginMode(
    plugin: PluginViewInfo,
    request: PluginLaunchRequest,
    mode: string | undefined
  ): void {
    const { pluginPath, featureCode, payload } = request
    const { view } = plugin
    // 无界面、列表和隐藏功能都先收起内容区，列表渲染后自行报告实际高度。
    if (mode === 'none' || mode === 'list' || isFeatureMainHide(pluginPath, featureCode)) {
      this.setExpendHeight(0, false)
    } else {
      this.setExpendHeight(plugin.height || this.pluginDefaultHeight, true)
      // 必须在正文已有尺寸、插件尚未获取焦点时同步；零高度的后台功能不参与。
      if (this.mainWindow) activateWindowsPluginView(this.mainWindow, view)
    }

    if (mode === 'none') {
      // 无界面业务可能异步失败，记录错误而不影响后来进入的插件。
      void this.callHeadlessPluginMethod(pluginPath, featureCode, payload).catch((error) => {
        console.error('[Plugin] 无界面功能执行失败:', { pluginPath, featureCode }, error)
      })
    } else if (mode === 'list') {
      // 无搜索框的列表直接接收方向键；带搜索框的列表随后自行转移焦点。
      view.webContents.focus()
      view.webContents.send('activate-list-mode', { featureCode, action: payload, pluginPath })
    } else {
      view.webContents.focus()
      sendPluginLifecycle(view, 'PluginEnter', payload)
    }
    this.recordEnterState(view, featureCode, payload)
  }

  /**
   * 检查发起创建的插件页面是否已注册定时任务回调。
   * @param contents 插件页面
   * @returns 已注册定时任务回调时为 true
   */
  public hasScheduledTaskHandler(contents: WebContents): Promise<boolean> {
    return this.requestPluginReply(
      contents,
      'plugin:scheduled-tasks:has-handler',
      'plugin:scheduled-tasks:handler-',
      {},
      false,
      1000
    )
  }

  /**
   * 后台加载或复用插件实例，投递定时任务回调。
   * @param pluginPath 当前安装路径
   * @param taskId 宿主用来避免任务重叠运行的内部标识
   * @param trigger 定时任务的触发信息
   * @param isAvailable 等待完成后重新校验安装状态
   * @returns 已完成为 true，前一次调用仍未结束时为 false
   * @throws 目标不可用、加载失败、回调缺失、执行异常或超时
   */
  public async runScheduledTask(
    pluginPath: string,
    taskId: string,
    trigger: ScheduledTaskTrigger,
    isAvailable: () => boolean
  ): Promise<boolean> {
    if (this.activeScheduledCalls.has(taskId)) return false
    // 优先复用现有文档，冷启动时等待后台页面及 preload 就绪。
    const detached = detachedWindowManager
      .getAvailableWindows()
      .find((item) => item.pluginPath === pluginPath && !item.view.webContents.isLoadingMainFrame())
    if (!detached) await this.preloadPlugin(pluginPath)
    const plugin = detached ? undefined : this.pluginViews.find((item) => item.path === pluginPath)
    const contents = detached?.view.webContents ?? plugin?.view.webContents
    const document = plugin?.loading.ready
    if (
      !contents ||
      (document && !(await waitForPluginViewReady(document, PLUGIN_LAUNCH_READY_TIMEOUT_MS)))
    ) {
      throw new Error('插件后台页面未就绪')
    }
    // 等待期间可能发生页面导航、插件更新或禁用，不向过期页面发送任务。
    if (
      !isAvailable() ||
      contents.isDestroyed() ||
      (plugin && (plugin.loading.ready !== document || !this.pluginViews.includes(plugin)))
    ) {
      throw new Error('插件已变化，无法执行定时任务')
    }
    if (this.activeScheduledCalls.has(taskId)) return false
    await this.invokePluginCallback(contents, 'plugin:scheduled-tasks:run', { trigger }, taskId)
    return true
  }

  /**
   * 调用现有插件视图的无界面功能。
   * @param pluginPath 插件路径
   * @param featureCode 功能代码
   * @param action 功能参数
   * @returns 插件执行结果
   * @throws 插件不存在、执行失败或超时
   */
  public callHeadlessPluginMethod(
    pluginPath: string,
    featureCode: string,
    action: any
  ): Promise<any> {
    const plugin = this.pluginViews.find((p) => p.path === pluginPath)
    if (!plugin) {
      throw new Error('Plugin not found')
    }

    return this.invokePluginCallback(plugin.view.webContents, 'call-plugin-method', {
      featureCode,
      action
    })
  }

  /**
   * 调用插件回调并等待回复。定时任务超时后保留运行标记，直到回调结束或文档离开。
   * @param contents 执行功能的插件页面
   * @param requestChannel 回调请求通道
   * @param data 调用参数
   * @param taskId 定时任务的运行标识
   * @returns 插件函数执行的结果
   * @throws 执行异常、超时或页面离开
   */
  private invokePluginCallback(
    contents: WebContents,
    requestChannel: 'call-plugin-method' | 'plugin:scheduled-tasks:run',
    data: object,
    taskId?: string
  ): Promise<any> {
    return invokePluginCallback(contents, requestChannel, data, Boolean(taskId), () => {
      // 管理器保留实例使用计数和定时任务标记，IPC 结束时统一释放。
      if (taskId) this.activeScheduledCalls.add(taskId)
      const release = this.retainPluginCall(contents)
      /**
       * 释放管理器对该调用的运行登记。
       * @returns 无返回值。
       */
      return () => {
        if (taskId) this.activeScheduledCalls.delete(taskId)
        release()
      }
    })
  }

  // ==================== mainPush 相关方法 ====================

  /**
   * 查询插件的 mainPush 回调，获取动态搜索结果
   * 如果插件尚未加载，会先预加载
   * @param pluginPath 插件路径
   * @param _featureCode 功能代码
   * @param queryData 查询快照
   * @returns 动态结果项
   */
  public async queryMainPush(
    pluginPath: string,
    _featureCode: string,
    queryData: { code: string; type: string; payload: string }
  ): Promise<any[]> {
    console.log('[Plugin][MainPush] query start:', { pluginPath, queryData })
    // 确保插件已加载
    let plugin = this.pluginViews.find((v) => v.path === pluginPath)
    if (!plugin) {
      console.log('[Plugin][MainPush] plugin not loaded, preload first:', { pluginPath })
      await this.preloadPlugin(pluginPath)
      plugin = this.pluginViews.find((v) => v.path === pluginPath)
    }

    if (!plugin || plugin.view.webContents.isDestroyed()) {
      console.warn('[Plugin][MainPush] query aborted: plugin unavailable', { pluginPath })
      return []
    }

    // 其它请求可能已创建视图但仍在加载，查询跟随重定向等待当前文档的回调就绪。
    while (true) {
      const documentReady = plugin.loading.ready
      const ready = await waitForPluginViewReady(documentReady, PLUGIN_MAIN_PUSH_READY_TIMEOUT_MS)
      if (plugin.view.webContents.isDestroyed() || !this.pluginViews.includes(plugin)) return []
      if (documentReady !== plugin.loading.ready) continue
      if (!ready) return []
      break
    }
    const result = await this.requestPluginReply<any>(
      plugin.view.webContents,
      'main-push-query',
      'main-push-result-',
      { queryData },
      null
    )
    if (!result?.success || !Array.isArray(result.results)) return []
    // 保存原始 icon，仅将本地显示 URL 放进内部展示字段。
    return result.results.map((item: any) =>
      item.icon && !/^(http|file:|data:)/.test(item.icon)
        ? { ...item, _resolvedIcon: pathToFileURL(path.join(pluginPath, item.icon)).href }
        : item
    )
  }

  /**
   * 通知插件用户选择了 mainPush 结果
   * @param pluginPath 插件路径
   * @param _featureCode 功能代码
   * @param selectData 选择快照
   * @returns 是否需要进入插件界面
   */
  public selectMainPush(
    pluginPath: string,
    _featureCode: string,
    selectData: { code: string; type: string; payload: string; option: any }
  ): Promise<boolean> {
    const plugin = this.pluginViews.find((v) => v.path === pluginPath)
    if (!plugin || plugin.view.webContents.isDestroyed()) {
      return Promise.resolve(false)
    }

    return this.requestPluginReply<any>(
      plugin.view.webContents,
      'main-push-select',
      'main-push-select-result-',
      { selectData },
      null
    ).then((result) => !!(result?.success && result.shouldEnterPlugin))
  }

  /**
   * 处理主窗口插件 WebContents 上报的 ESC，并按用户设置返回搜索或直接隐藏。
   * @returns 无返回值。
   */
  public handlePluginEsc(): void {
    // 记录 ESC 触发时间
    this.lastPluginEscTime = Date.now()

    const settings = databaseAPI.dbGet('settings-general') || {}
    if (settings.hideMainWindowOnPluginEsc === true) {
      // 隐藏流程会按已强制为 immediately 的自动返回配置在后台退出插件。
      console.log('[Plugin] 插件按下 ESC，直接隐藏主窗口')
      this.host.mainWindow.hideWindow()
      return
    }

    console.log('[Plugin] 插件按下 ESC 键 (Main Process)，返回搜索页面')
    this.hidePluginView()
    this.host.mainWindow.notifyBackToSearch()
    // 主窗口获取焦点
    this.mainWindow?.webContents.focus()
  }

  /**
   * 在插件 ESC 之后的极短时间内（默认 100ms）抑制主窗口 hide
   */
  public shouldSuppressMainHide(withinMs: number = 100): boolean {
    if (this.lastPluginEscTime == null) return false
    const diff = Date.now() - this.lastPluginEscTime
    if (diff <= withinMs) {
      return true
    }
    return false
  }
  // 检查插件是否处于开发模式
  public isPluginDev(webContentsId: number): boolean {
    // 首先检查是否是插件视图
    const plugin = this.pluginViews.find((v) => v.view.webContents.id === webContentsId)
    if (plugin) {
      return !!plugin.isDevelopment
    }

    // 然后检查是否是插件创建的窗口
    const pluginPath = pluginWindowManager.getPluginPathByWebContentsId(webContentsId)
    if (pluginPath) {
      // 根据插件路径查找对应的插件视图，确认是否处于开发模式
      const pluginView = this.pluginViews.find((v) => v.path === pluginPath)
      return !!pluginView?.isDevelopment
    }

    return false
  }

  /**
   * 直接在独立窗口中创建插件（用于自动分离模式）
   * @param pluginPath 插件路径
   * @param featureCode 功能代码
   * @param enterParam 插件进入参数；省略时捕获目标插件的启动快照
   * @param launchSource 本次指令的启动来源
   * @returns 创建结果
   */
  public async createPluginInDetachedWindow(
    pluginPath: string,
    featureCode: string,
    enterParam?: PluginEnterPayload,
    launchSource?: PluginLaunchSource
  ): Promise<{ success: boolean; error?: string }> {
    const launchSnapshot = structuredClone(enterParam ?? this.host.getLaunchParam(pluginPath))
    // 先登记启动任务，使 killPlugin 能取消任何仍在等待的分离窗口创建。
    const launch = Symbol()
    const pending = this.detachedLaunches.get(pluginPath) ?? new Set<symbol>()
    pending.add(launch)
    this.detachedLaunches.set(pluginPath, pending)
    try {
      console.log('[Plugin] 直接在独立窗口中创建插件:', { pluginPath, featureCode })

      const reused = await this.reuseDetachedSingletonIfExists(
        pluginPath,
        featureCode,
        'detached-window',
        launchSnapshot,
        launchSource
      )
      if (!this.detachedLaunches.get(pluginPath)?.has(launch)) {
        return { success: false, error: '插件启动已取消' }
      }
      if (reused) return { success: true }

      const pluginInfoFromDB = fetchPluginInfoFromDB(pluginPath)
      const pluginConfig = readPluginConfig(pluginPath)
      const isDevelopment = !!pluginInfoFromDB?.isDevelopment
      const effectiveName = pluginInfoFromDB?.name || pluginConfig.name
      const { pluginUrl, isConfigHeadless } = resolvePluginUrl(
        pluginPath,
        pluginConfig,
        isDevelopment
      )

      if (isConfigHeadless) {
        return { success: false, error: '无界面插件不支持在独立窗口中打开' }
      }

      const preloadPath = pluginConfig.preload
        ? path.join(pluginPath, pluginConfig.preload)
        : undefined

      const sess = await setupPluginSession(effectiveName, pluginPath)
      // 会话就绪期间可能已卸载；取消的任务不能再创建持有旧文件的视图。
      if (!this.detachedLaunches.get(pluginPath)?.has(launch)) {
        return { success: false, error: '插件启动已取消' }
      }
      const pluginView = this.createView(sess, preloadPath, effectiveName, pluginPath)

      const storedSize = getStoredDetachedSize(effectiveName)
      const windowWidth = storedSize?.width ?? 800
      const viewHeight = storedSize?.height ?? this.pluginDefaultHeight
      const logoUrl = buildPluginLogoUrl(pluginPath, pluginConfig.logo)

      const detachedWindow = detachedWindowManager.createDetachedWindow(
        pluginPath,
        effectiveName,
        pluginView,
        {
          width: windowWidth,
          height: viewHeight,
          title: pluginConfig.title || pluginConfig.name,
          logo: logoUrl,
          single: pluginConfig.pluginSetting?.single,
          searchQuery: '',
          searchPlaceholder: '搜索...',
          toggleDevTools: (webContents, currentPluginPath) =>
            this.togglePluginDevTools(webContents, currentPluginPath)
        }
      )

      if (!detachedWindow) {
        if (!pluginView.webContents.isDestroyed()) {
          pluginView.webContents.close()
        }
        return { success: false, error: '创建独立窗口失败' }
      }

      this.detachedEnterSnapshots.set(pluginView, {
        featureCode,
        payload: launchSnapshot,
        pendingInitialEnter: true
      })

      /**
       * 为成功加载的插件文档应用主题，并按实例最新快照派发进入事件。
       * @param reason 触发原因：首次加载或后续文档导航。
       * @returns 无返回值。
       */
      const onLoaded = (reason: 'initial' | 'navigation'): void => {
        // 独立插件窗口加载完成后注入与主视图一致的主题色变量。
        applyPluginViewStyles(pluginView)
        // 首次载入和后续导航共用此检查，退出后的旧文档不能补发进入事件。
        if (!detachedWindowManager.canDispatchPluginEnter(pluginView.webContents)) return
        const latest = this.detachedEnterSnapshots.get(pluginView)
        if (!latest) return
        // 若首次加载期间已发生退出或新重入，则放弃已过期的首次派发。
        if (reason === 'initial') {
          if (!latest.pendingInitialEnter) return
          latest.pendingInitialEnter = false
        }
        // 使用该实例当前的最新快照，避免后续导航或延迟加载回放旧指令。
        sendPluginLifecycle(pluginView, 'PluginEnter', latest.payload)
        this.recordEnterState(pluginView, latest.featureCode, latest.payload)
      }
      this.loadDetachedPlugin(pluginView.webContents, pluginPath, pluginUrl, onLoaded)

      console.log('[Plugin] 插件已在独立窗口中创建:', {
        pluginName: effectiveName,
        pluginPath
      })
      return { success: true }
    } catch (error: unknown) {
      console.error('[Plugin] 在独立窗口中创建插件失败:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    } finally {
      pending.delete(launch)
      if (!pending.size && this.detachedLaunches.get(pluginPath) === pending) {
        this.detachedLaunches.delete(pluginPath)
      }
    }
  }

  /**
   * 加载分离窗口的插件页面，首次失败后重试一次，并在后续文档加载时恢复插件状态。
   * @param contents 插件正文的 WebContents。
   * @param pluginPath 插件实体路径。
   * @param pluginUrl 插件页面入口地址。
   * @param onLoaded 成功加载插件文档时的回调。
   * @returns 无返回值。
   */
  private loadDetachedPlugin(
    contents: WebContents,
    pluginPath: string,
    pluginUrl: string,
    onLoaded: (reason: 'initial' | 'navigation') => void
  ): void {
    let attempt = 0
    let launching = true
    let loadFailed = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    /**
     * 合并导航失败和 Promise 拒绝的通知，按需重试或报告终止错误。
     * @param errorCode Electron 或 Chromium 返回的错误码。
     * @param errorDescription 失败原因。
     * @returns 无返回值。
     */
    function handleFailure(errorCode: number | string | undefined, errorDescription: string): void {
      if (loadFailed || contents.isDestroyed()) return
      loadFailed = true
      const details = { pluginPath, pluginUrl, errorCode, errorDescription }
      if (launching && attempt === 1) {
        console.warn('[Plugin] 独立窗口插件加载失败，将重试:', details)
        retryTimer = setTimeout(() => void load(), DETACHED_PLUGIN_LOAD_RETRY_MS)
        return
      }

      // 终止启动等待，错误页仍不可触发进入事件，但用户随后可以重载正文。
      launching = false
      console.error('[Plugin] 独立窗口插件加载失败:', details)
      detachedWindowManager.notifyPluginLoadError(contents.id, `插件加载失败：${errorDescription}`)
    }

    /**
     * 尝试打开插件入口，等待 Electron 确认本次导航成功。
     * @returns 本次导航处理完成后结束的 Promise。
     */
    async function load(): Promise<void> {
      retryTimer = undefined
      if (contents.isDestroyed()) return

      const currentAttempt = ++attempt
      loadFailed = false
      try {
        await contents.loadURL(pluginUrl)
      } catch (error) {
        if (currentAttempt !== attempt || !launching || loadFailed || contents.isDestroyed()) return
        const { code, errno } = (error ?? {}) as { code?: string; errno?: number }
        // 取消导航通常来自跳转或关闭；让后续有效导航自行完成。
        if (errno === -3 || code === 'ERR_ABORTED') {
          launching = false
          return
        }
        handleFailure(errno ?? code, error instanceof Error ? error.message : String(error))
        return
      }

      // 首次加载只信任 loadURL 完成，错误页的 did-finish-load 不代表导航成功。
      if (currentAttempt === attempt && !loadFailed && !contents.isDestroyed()) {
        launching = false
        onLoaded('initial')
      }
    }

    /**
     * 在启动后的主框架导航开始时重置上一份文档的失败状态。
     * @param details 主框架与同文档导航标记。
     * @returns 无返回值。
     */
    contents.on('did-start-navigation', (details) => {
      if (!launching && details.isMainFrame && !details.isSameDocument) loadFailed = false
    })
    /**
     * 仅处理实际影响插件正文的导航失败。
     * @param _event Electron 事件。
     * @param errorCode Chromium 错误码。
     * @param errorDescription Chromium 错误描述。
     * @param _validatedURL 失败的导航地址。
     * @param isMainFrame 是否为主框架加载。
     * @returns 无返回值。
     */
    contents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
        if (isMainFrame && errorCode !== -3) handleFailure(errorCode, errorDescription)
      }
    )
    /**
     * 为启动后的成功导航重新派发页面状态。
     * @returns 无返回值。
     */
    contents.on('did-finish-load', () => {
      if (!launching && !loadFailed && !contents.isDestroyed()) onLoaded('navigation')
    })
    /**
     * 将渲染进程异常退出转换为可重试或可显示的载入错误。
     * @param _event Electron 事件。
     * @param details 渲染进程退出原因和状态码。
     * @returns 无返回值。
     */
    contents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
      handleFailure(details.exitCode, details.reason)
    })
    /**
     * 视图销毁后取消延迟重试。
     * @returns 无返回值。
     */
    contents.once('destroyed', () => clearTimeout(retryTimer))

    // 先安装监听，覆盖同步或极快的主框架加载失败。
    void load()
  }

  /**
   * 将当前在主窗口中运行的插件视图迁移到独立窗口。
   * @returns 分离是否成功以及可选错误信息
   */
  public async detachCurrentPlugin(): Promise<{ success: boolean; error?: string }> {
    const main = this.mainWindow
    if (!main || !this.pluginView || !this.currentPluginPath) {
      return { success: false, error: '没有正在运行的插件' }
    }

    try {
      // 按视图身份迁移，不能用同路径的其他实例代替。
      const cached = this.pluginViews.find((v) => v.view === this.pluginView)
      if (!cached) {
        return { success: false, error: '插件信息未找到' }
      }
      const request = this.activeLaunch

      // 读取插件配置
      const pluginConfig = readPluginConfig(this.currentPluginPath)

      const storedSize = getStoredDetachedSize(cached.name)
      const defaultViewHeight = this.pluginDefaultHeight

      // 若存在历史尺寸则优先使用
      const windowWidth = storedSize?.width ?? 800
      const viewHeight = storedSize?.height ?? cached.height ?? defaultViewHeight

      // 先记录主窗口焦点，再在同一分离操作中查询搜索框焦点。
      let shouldAutoFocusSubInput = false
      try {
        const isMainWindowFocused = main.webContents.isFocused()
        const isInputFocused = await main.webContents.executeJavaScript(
          'document.activeElement?.classList.contains("search-input")'
        )
        shouldAutoFocusSubInput = isMainWindowFocused && isInputFocused
        console.log('[Plugin] 主窗口聚焦状态:', {
          windowFocused: isMainWindowFocused,
          inputFocused: isInputFocused,
          shouldAutoFocus: shouldAutoFocusSubInput
        })
      } catch (error) {
        console.error('[Plugin] 检测输入框聚焦状态失败:', error)
      }

      const { view } = cached
      /**
       * 避免焦点查询或窗口事件期间发生切换后，迁移或恢复已经过期的视图。
       * @returns 本次请求是否仍拥有有效的主窗口和插件正文。
       */
      const isCurrent = (): boolean =>
        this.mainWindow === main &&
        !main.isDestroyed() &&
        this.pluginView === view &&
        this.activeLaunch === request &&
        !view.webContents.isDestroyed()
      if (!isCurrent()) {
        return { success: false, error: '当前插件已切换' }
      }
      // 浮层和模态窗口绑定原宿主，迁移插件前结束相应会话。
      getSettingDialogs(view)?.closeAll()
      floatingOverlayWindowManager.closeForWebContents(view.webContents)
      clearWebContentsHover(view.webContents)

      // 记录真实布局而非历史独立窗口尺寸。仍先摘再挂，避免改变 Windows 合成时序。
      const bounds = view.getBounds()
      let detachedWindow: BrowserWindow | null = null
      main.contentView.removeChildView(view)
      try {
        detachedWindow = detachedWindowManager.createDetachedWindow(
          cached.path,
          cached.name,
          view,
          {
            width: windowWidth,
            height: viewHeight,
            title: pluginConfig.title || pluginConfig.name,
            logo: cached.logo,
            single: cached.single,
            searchQuery: cached.subInputValue || '',
            searchPlaceholder: cached.subInputPlaceholder || '搜索...',
            subInputVisible: cached.subInputVisible ?? true,
            autoFocusSubInput: shouldAutoFocusSubInput,
            aiRequestStatus: aiRequestStatusTracker.get(view.webContents.id),
            toggleDevTools: (webContents, currentPluginPath) =>
              this.togglePluginDevTools(webContents, currentPluginPath)
          }
        )
      } finally {
        // 创建失败或同步异常时，只有原请求仍持有该页面才可回挂，不能抢走其他窗口的焦点。
        if (!detachedWindow && isCurrent()) {
          main.contentView.addChildView(view)
          view.setBounds(bounds)
          activateWindowsPluginView(main, view)
          if (main.isFocused()) {
            if (shouldAutoFocusSubInput) main.webContents.focus()
            else view.webContents.focus()
          }
        }
      }
      if (!detachedWindow) return { success: false, error: '创建独立窗口失败' }

      // 只有新宿主接管成功才通知插件，失败不应产生虚假的分离生命周期。
      sendPluginLifecycle(view, 'PluginDetach')
      this.cancelPluginClose(cached)
      const index = this.pluginViews.indexOf(cached)
      if (index !== -1) {
        this.pluginViews.splice(index, 1)
      }

      // 先解除主窗口对正文的引用，避免隐藏事件为已迁移的插件启动关闭计时。
      this.pluginView = null
      this.currentPluginPath = null
      this.releaseMainWindowLaunch()

      // macOS 会等待独立标题栏首帧，Windows 菜单可能抑制失焦。先收起主窗再重置搜索页。
      if ((process.platform === 'darwin' || process.platform === 'win32') && main.isVisible()) {
        this.host.mainWindow.hideWindow(false)
      }

      main.webContents.send('plugin-closed')
      this.host.mainWindow.notifyBackToSearch()

      console.log('[Plugin] 插件已分离到独立窗口:', {
        pluginName: cached.name
      })
      return { success: true }
    } catch (error: unknown) {
      console.error('[Plugin] 分离插件失败:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    }
  }

  /**
   * 读取「插件名 -> 已授权 internal 通道列表」映射。
   * @returns 归一化后的按通道授权映射
   */
  public getCustomInternalApiPermissions(): Record<string, string[]> {
    return getCustomInternalApiPermissions()
  }

  /**
   * 根据 WebContents 获取插件信息
   * @param webContents WebContents 实例
   * @returns 插件信息，如果不是插件则返回 null
   */
  public getPluginInfoByWebContents(webContents: WebContents): {
    name: string
    path: string
    canUseInternalApi: boolean
    internalApiPermissions: string[]
    isBundledInternal: boolean
    logo?: string
  } | null {
    // 鉴权数据每次调用实时读取，保证设置页授权变更对已打开插件立即生效。
    const settings = databaseAPI.dbGet('settings-general') || {}

    // 1. 先检查主窗口中的插件视图
    for (const pluginViewInfo of this.pluginViews) {
      if (pluginViewInfo.view.webContents === webContents) {
        return {
          name: pluginViewInfo.name,
          path: pluginViewInfo.path,
          ...resolveInternalApiAuth(pluginViewInfo.name, settings),
          logo: pluginViewInfo.logo
        }
      }
    }

    // 2. 检查分离窗口中的插件
    const detachedWindows = detachedWindowManager.getAllWindows()
    for (const windowInfo of detachedWindows) {
      if (windowInfo.view.webContents === webContents) {
        return {
          name: windowInfo.pluginName,
          path: windowInfo.pluginPath,
          ...resolveInternalApiAuth(windowInfo.pluginName, settings)
        }
      }
    }

    return null
  }

  /**
   * 获取调用方所属插件的高级 API 授权信息，覆盖插件主视图、分离窗口和插件创建的子窗口。
   * 子窗口与创建它的插件共享授权，不能因为不是插件主视图就被当作宿主页面放行。
   * @param webContents 发起调用的 WebContents 实例
   * @returns 所属插件的授权信息；不属于任何插件（如宿主主渲染进程）时返回 null
   */
  public getInternalApiCallerInfo(
    webContents: WebContents
  ): ReturnType<PluginManager['getPluginInfoByWebContents']> {
    const pluginInfo = this.getPluginInfoByWebContents(webContents)
    if (pluginInfo) return pluginInfo

    // 子窗口由 pluginWindowManager 登记，按创建它的插件名称实时解析授权。
    const pluginName = pluginWindowManager.getPluginNameByWebContentsId(webContents.id)
    const pluginPath = pluginWindowManager.getPluginPathByWebContentsId(webContents.id)
    if (!pluginName || !pluginPath) return null

    const settings = databaseAPI.dbGet('settings-general') || {}
    return {
      name: pluginName,
      path: pluginPath,
      ...resolveInternalApiAuth(pluginName, settings)
    }
  }

  /**
   * 获取调用 WebContents 对应清单中的规范插件名称。
   * @param webContents 插件页面的 WebContents 实例。
   * @returns 清单名称与运行时插件匹配时返回规范名称，否则返回 null。
   */
  public getPluginManifestNameByWebContents(webContents: WebContents): string | null {
    const pluginInfo = this.getPluginInfoByWebContents(webContents)
    if (!pluginInfo) return null

    try {
      // 开发插件会附加 __dev 后缀，鉴权身份仍使用原始清单名称。
      const manifestName = readPluginConfig(pluginInfo.path)?.name
      if (typeof manifestName !== 'string' || !manifestName.trim()) return null
      const canonicalName = manifestName.trim()
      if (pluginInfo.name !== canonicalName && pluginInfo.name !== `${canonicalName}__dev`) {
        return null
      }
      return canonicalName
    } catch {
      return null
    }
  }

  /**
   * 根据插件名称获取插件的 WebContents
   * @param name 插件名称
   * @returns WebContents 实例，如果未找到则返回 null
   */
  public getPluginWebContentsByName(name: string): WebContents | null {
    const plugin = this.pluginViews.find((v) => v.name === name)
    return plugin ? plugin.view.webContents : null
  }

  /**
   * 根据插件路径获取可处理后台请求的插件页面。
   * @param pluginPath 插件物理路径。
   * @returns 主窗口或分离窗口的可用页面，找不到时返回 null。
   */
  public getPluginWebContentsByPath(pluginPath: string): WebContents | null {
    const plugin = this.pluginViews.find(
      ({ path, view }) => path === pluginPath && !view.webContents.isDestroyed()
    )
    if (plugin) return plugin.view.webContents

    // 终止宽限期内页面仍存在，但收到退出事件后已不能再接收后台任务。
    const detachedWindow = detachedWindowManager
      .getAvailableWindows()
      .find((windowInfo) => windowInfo.pluginPath === pluginPath)
    return detachedWindow?.view.webContents ?? null
  }

  /**
   * 向所有运行中插件的 WebContents 广播消息（主窗口插件视图 + 分离窗口插件）。
   * 插件 preload 中通过 ipcRenderer.on 注册的监听由此送达。
   * @param channel IPC 通道名
   * @param args 广播参数
   * @returns 无返回值
   */
  public broadcastToPluginWebContents(channel: string, ...args: unknown[]): void {
    const targets = new Set<WebContents>()
    for (const view of this.pluginViews) targets.add(view.view.webContents)
    for (const windowInfo of detachedWindowManager.getAllWindows()) {
      targets.add(windowInfo.view.webContents)
    }
    for (const webContents of targets) {
      if (!webContents.isDestroyed()) webContents.send(channel, ...args)
    }
  }

  /**
   * 检查调用者是否为内置插件
   * @param event IPC 事件对象
   * @returns 是否为内置插件调用
   */
  public isInternalPluginCaller(event: Electron.IpcMainInvokeEvent): boolean {
    const pluginInfo = this.getPluginInfoByWebContents(event.sender)
    return pluginInfo?.canUseInternalApi ?? false
  }

  /**
   * 获取指定插件的内存使用情况
   * @param pluginPath 插件路径
   * @returns 内存信息（单位：MB）
   */
  public async getPluginMemoryInfo(pluginPath: string): Promise<{
    private: number
    shared: number
    total: number
  } | null> {
    const plugin = this.pluginViews.find((v) => v.path === pluginPath)
    if (!plugin) {
      console.warn('[Plugin] 未找到插件视图:', pluginPath)
      console.log(
        '[Plugin] 当前运行中的插件:',
        this.pluginViews.map((v) => v.path)
      )
      return null
    }

    if (plugin.view.webContents.isDestroyed()) {
      console.warn('[Plugin] 插件 webContents 已销毁:', pluginPath)
      return null
    }

    try {
      // 获取操作系统进程 ID（而不是 Chromium 内部 ID）
      const processId = plugin.view.webContents.getOSProcessId()
      // 使用 app.getAppMetrics() 获取所有进程的内存信息
      const { app } = await import('electron')
      const metrics = app.getAppMetrics()

      // 找到对应进程的内存信息
      const processMetric = metrics.find((metric) => metric.pid === processId)

      if (!processMetric) {
        console.warn('[Plugin] 未找到进程指标，进程ID:', processId)
        console.log(
          '[Plugin] 所有进程ID:',
          metrics.map((m) => m.pid)
        )
        return null
      }

      if (!processMetric.memory) {
        console.warn('[Plugin] 进程指标中没有内存信息:', processMetric)
        return null
      }
      // memory.workingSetSize 是工作集大小（KB）
      // memory.privateBytes 是私有字节数（KB）
      const workingSetSize = processMetric.memory.workingSetSize || 0
      const privateBytes = processMetric.memory.privateBytes || 0

      // 转换为 MB
      const result = {
        private: Math.round(privateBytes / 1024),
        shared: Math.round((workingSetSize - privateBytes) / 1024),
        total: Math.round(workingSetSize / 1024)
      }
      return result
    } catch (error) {
      console.error('[Plugin] 获取插件内存信息失败:', error)
      return null
    }
  }
}

export default new PluginManager()
