import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { ipcMain } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import type { CommandCatalogListing } from '../../core/commands/catalogRead'
import { AppsCacheController } from './commands/appsCacheController'
import { HistoryAndPinsStore } from './commands/historyAndPinsStore'
import { LaunchController, type CommandLaunchOptions } from './commands/launchController'

/**
 * 应用管理API - 主程序专用
 */
export class AppsAPI extends MainWindowClient {
  private catalogProvider?: () => Promise<CommandCatalogListing>
  private catalogInvalidator?: () => void
  private readonly appsCache = new AppsCacheController({
    notifyChanged: () => this.notifyRenderer('apps-changed'),
    invalidate: () => this.invalidateCommandsCache(true)
  })
  private readonly history = new HistoryAndPinsStore(
    () => this.appsCache.getRuntimeCachedApps(),
    (channel) => this.notifyRenderer(channel)
  )
  private readonly launcher = new LaunchController(
    () => this.mainWindow,
    (channel, ...args) => this.notifyRenderer(channel, ...args),
    this.history
  )

  /**
   * 注入统一目录入口，保留设置页 getCommands 的兼容返回结构。
   * @param provider 主进程统一目录提供器
   * @param invalidate 目录来源变化回调
   * @returns 无返回值
   */
  public setCatalogProvider(
    provider: () => Promise<CommandCatalogListing>,
    invalidate: () => void
  ): void {
    this.catalogProvider = provider
    this.catalogInvalidator = invalidate
  }

  /**
   * 注入正常唤醒与隐藏重建入口，后台插件可单独等待宿主就绪。
   * @param show 显示并激活窗口的回调。
   * @param ensure 创建并等待可接收消息的宿主。
   * @returns 无返回值。
   */
  public setWindowCallbacks(
    show: () => void,
    ensure: () => Promise<Electron.BrowserWindow | null>
  ): void {
    this.launcher.setWindowCallbacks(show, ensure)
  }

  /**
   * 绑定首批应用可用后执行的一次性回调。
   * @param callback 收到首批应用列表后执行的函数。
   * @returns 无返回值。
   */
  public setAfterFirstAppsReadyCallback(callback: () => void): void {
    this.appsCache.setAfterFirstAppsReadyCallback(callback)
  }

  /**
   * 向当前有效的主窗口发送兼容 IPC 事件。
   * @param channel 渲染进程事件通道。
   * @param args 事件参数。
   * @returns 无返回值。
   */
  private notifyRenderer(channel: string, ...args: any[]): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, ...args)
    }
  }

  /**
   * 绑定主窗口来源，初始化本模块的宿主服务。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @param pluginManager 管理插件视图与生命周期的实例。
   * @returns 无返回值。
   */
  public init(mainWindow: MainWindowSource, pluginManager: PluginManager): void {
    this.mainWindow = mainWindow
    this.launcher.setPluginManager(pluginManager)
    this.setupIPC()
    // IPC 就绪后加载已保存的匹配状态和应用扫描配置。
    this.history.loadLastMatchState()
    this.appsCache.loadLocalAppSearchSetting()
  }

  /**
   * 返回目标插件的进入快照，兼容无路径的旧内部调用。
   * @param pluginPath 目标插件路径
   * @returns 启动参数副本。
   * @throws 启动参数无法结构化克隆时抛出。
   */
  public getLaunchParam(pluginPath?: string): any {
    return this.launcher.getLaunchParam(pluginPath)
  }

  /**
   * 通知统一服务重建目录，并按需刷新兼容页面。
   * @param notifyRenderer 是否发送旧版应用列表通知
   * @returns 无返回值
   */
  public invalidateCommandsCache(notifyRenderer = false): void {
    this.catalogInvalidator?.()
    console.log('[Commands] 指令缓存已清空:', { notifyRenderer })

    if (notifyRenderer) {
      console.log('[Commands] 发送 apps-changed 通知，触发主窗口重载指令与 alias 搜索索引')
      this.notifyRenderer('apps-changed')
    }
  }

  /**
   * 根据名称查找直接启动指令（系统应用、系统设置等）
   */
  public async findDirectCommandByName(name: string): Promise<any | null> {
    const { commands } = await this.getCommands()
    return commands.find((cmd: any) => cmd.type === 'direct' && cmd.name === name) || null
  }

  /**
   * 注册主程序渲染进程使用的指令兼容通道。
   * @returns 无返回值。
   */
  private setupIPC(): void {
    ipcMain.handle('get-apps', () => this.getApps())
    ipcMain.handle('get-commands', () => this.getCommands())
    ipcMain.handle('launch', (_event, options: any) => this.launch(options))
    ipcMain.handle('launch-as-admin', (_event, appPath: string, name?: string) =>
      this.launcher.launchAsAdmin(appPath, name)
    )
    ipcMain.handle('refresh-apps-cache', () => this.refreshAppsCache())

    // 历史记录管理
    ipcMain.handle(
      'remove-from-history',
      (_event, appPath: string, featureCode?: string, name?: string) =>
        this.history.removeFromHistory(appPath, featureCode, name)
    )

    // 固定应用管理
    ipcMain.handle('pin-app', (_event, app: any) => this.pinApp(app))
    ipcMain.handle('unpin-app', (_event, appPath: string, featureCode?: string, name?: string) =>
      this.unpinApp(appPath, featureCode, name)
    )
    ipcMain.handle('update-pinned-order', (_event, newOrder: any[]) =>
      this.history.updatePinnedOrder(newOrder)
    )

    // 上次匹配状态管理
    ipcMain.handle('get-last-match-state', () => this.history.getLastMatchState())
    ipcMain.handle('restore-last-match', () => this.history.getLastMatchState())

    // 使用统计管理
    ipcMain.handle('get-usage-stats', () => this.history.getUsageStats())
  }

  /**
   * 更新本地应用搜索开关。
   * @param enabled 是否启用本地应用搜索。
   * @returns 无返回值。
   */
  public setLocalAppSearch(enabled: boolean): void {
    this.appsCache.setLocalAppSearch(enabled)
  }

  /**
   * 获取当前应用列表。
   * @returns 运行时或持久化缓存中的应用列表。
   */
  public getApps(): Promise<any[]> {
    return this.appsCache.getApps()
  }

  /**
   * 读取可直接用于首屏显示的持久化应用缓存。
   * @returns 有效的应用列表，缓存不可用时为 null。
   */
  public readPersistedApps(): any[] | null {
    return this.appsCache.readPersistedApps()
  }

  /**
   * 请求重新扫描本地应用并发布结果。
   * @returns 刷新完成后结束的 Promise。
   */
  public refreshAppsCache(): Promise<void> {
    return this.appsCache.refreshAppsCache()
  }

  /**
   * 处理 Windows UWP 包变更事件。
   * @returns UWP 缓存检查完成后结束的 Promise。
   */
  public refreshUwpAppsCache(): Promise<void> {
    return this.appsCache.refreshUwpAppsCache()
  }

  /**
   * 在 Windows 应用监听补偿时复核 UWP 缓存。
   * @returns UWP 缓存检查完成后结束的 Promise。
   */
  public refreshAppsCacheIfUwpPackagesChanged(): Promise<void> {
    return this.appsCache.refreshAppsCacheIfUwpPackagesChanged()
  }

  /**
   * 启动应用、插件或系统指令。
   * @param options 启动路径、参数和启动来源。
   * @returns 底层启动结果。
   * @throws 启动失败时拒绝 Promise。
   */
  public launch(options: CommandLaunchOptions): Promise<any> {
    return this.launcher.launch(options)
  }

  /**
   * 将指令加入固定列表。
   * @param app 待固定的应用或插件指令。
   * @returns 无返回值。
   */
  public pinApp(app: any): void {
    this.history.pinApp(app)
  }

  /**
   * 从固定列表中移除指定指令。
   * @param appPath 应用或插件路径。
   * @param featureCode 可选的插件功能代码。
   * @param name 用于区分同路径指令的可选名称。
   * @returns 无返回值。
   */
  public unpinApp(appPath: string, featureCode?: string, name?: string): void {
    this.history.unpinApp(appPath, featureCode, name)
  }

  /**
   * 为 AllCommands 和设置页提供统一目录的兼容返回结构。
   * @returns 原始指令、匹配规则与插件列表，不包含内部搜索索引字段
   */
  public async getCommands(): Promise<{
    commands: any[]
    regexCommands: any[]
    plugins: any[]
  }> {
    if (!this.catalogProvider) return { commands: [], regexCommands: [], plugins: [] }
    const catalog = await this.catalogProvider()
    return {
      commands: catalog.canonical.filter((command) => !command.matchCmd),
      regexCommands: catalog.canonical.filter((command) => !!command.matchCmd),
      plugins: catalog.plugins
    }
  }
}

export default new AppsAPI()
