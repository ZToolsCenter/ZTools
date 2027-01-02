import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { ipcMain } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import { getPluginInstanceContext } from '../../core/commands/pluginLaunchContext'

/**
 * 插件生命周期API - 插件专用
 */
export class PluginLifecycleAPI extends MainWindowClient {
  private pluginManager: PluginManager | null = null

  /**
   * 绑定主窗口来源，初始化本模块的宿主服务。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @param pluginManager 管理插件视图与生命周期的实例。
   * @returns 无返回值。
   */
  public init(mainWindow: MainWindowSource, pluginManager: PluginManager): void {
    this.pluginManager = pluginManager
    this.mainWindow = mainWindow
    this.setupIPC()
  }

  /**
   * 注册实例级生命周期上下文查询与插件退出接口。
   * @returns 无返回值
   */
  private setupIPC(): void {
    // 插件进入事件
    ipcMain.handle('onPluginEnter', (event) => getPluginInstanceContext(event.sender))

    // 让视图管理器按发起请求的实例处理退出和搜索页切换。
    ipcMain.handle(
      'out-plugin',
      (event, isKill: boolean = false) =>
        this.pluginManager?.outPlugin(event.sender, isKill) ?? false
    )
  }
}

export default new PluginLifecycleAPI()
