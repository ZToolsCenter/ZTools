import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import { registerInternalApiChannel } from '../../core/internalPlugins'
import { registerCommandsAndApps } from './internal/commandsAndApps'
import { registerPlugins } from './internal/plugins'
import { registerMarket } from './internal/market'
import { registerAiAndProviders } from './internal/aiAndProviders'
import { registerSettingsAndShortcuts } from './internal/settingsAndShortcuts'
import { registerWindowAndTheme } from './internal/windowAndTheme'
import { registerServicesAndSystem } from './internal/servicesAndSystem'
import { registerSuperPanel } from './internal/superPanel'
import type { InternalRegistrarContext, WindowBackgroundHost } from './internal/types'

/**
 * 权限错误类
 */
export class PermissionDeniedError extends Error {
  /**
   * 构造携带被拒绝通道名的权限错误。
   * @param apiName 被拒绝的内部通道。
   * @returns 权限错误实例。
   */
  constructor(apiName: string) {
    super(`API "${apiName}" 仅限内置插件调用`)
    this.name = 'PermissionDeniedError'
  }
}

/**
 * 检查调用方是否有权访问 internal API
 * @param pluginManager 插件管理器实例
 * @param event IPC 事件对象
 * @param apiName 可选的通道名；提供时按通道粒度判定（完全授权或该通道被单独授权均放行），
 *                缺省时退化为仅完全授权（内置名单 / 手动名单）可调用
 * @returns 是否允许调用；仅已识别且获得授权的插件可调用，无法确认身份的调用方一律拒绝
 */
export function requireInternalPlugin(
  pluginManager: PluginManager | null,
  event: IpcMainInvokeEvent,
  apiName?: string
): boolean {
  // 没有 pluginManager 就无法确认调用方身份，按拒绝处理。
  if (!pluginManager) return false
  // 插件创建的子窗口也按所属插件鉴权，避免被误判成宿主页面而绕过授权。
  const pluginInfo = pluginManager.getInternalApiCallerInfo(event.sender)

  // 宿主页面不会调用 internal 通道；无法识别为插件的页面（例如共享插件会话的 webview）
  // 同样会加载宿主 preload，不能因为"不是插件"就默认放行。
  if (!pluginInfo) return false

  // 完全授权（内置插件或手动录入名单）放行所有通道
  if (pluginInfo.canUseInternalApi) return true

  // 未指定通道名时保持既有语义：仅完全授权可调用
  if (apiName === undefined) return false

  // 按通道授权：仅放行名单中登记的 API
  return pluginInfo.internalApiPermissions.includes(apiName)
}

/**
 * 内置插件专用 API 类
 * 提供与主渲染进程相同的 API，但仅限内置插件调用
 * 采用转发策略：将内置插件的 API 调用转发到已有的 renderer API
 */
export class InternalPluginAPI extends MainWindowClient {
  /** 当前用于鉴权和插件查询的插件管理器。 */
  private pluginManager: PluginManager | null = null
  private windowBackgroundHost!: WindowBackgroundHost

  /**
   * 绑定读取背景、预览及保存操作使用的宿主接口。
   * @param host 宿主窗口的背景读写能力。
   * @returns 无返回值。
   */
  public setWindowBackgroundHost(host: WindowBackgroundHost): void {
    this.windowBackgroundHost = host
  }

  /**
   * 初始化内置插件专用 API，并注册对应的 IPC 通道。
   * @param mainWindow 主窗口实例或按需解析窗口的来源。
   * @param pluginManager 提供调用方身份与插件运行状态的管理器。
   * @returns 无返回值。
   * @throws Electron 拒绝注册重复的通道时抛出异常。
   */
  public init(mainWindow: MainWindowSource, pluginManager: PluginManager): void {
    this.mainWindow = mainWindow
    this.pluginManager = pluginManager
    this.setupIPC()
  }

  /**
   * 注册通道并执行其授权策略，校验成功后才调用实际处理器。
   * @param channel 通道名，同时用于通道级授权。
   * @param handler 已授权调用的处理函数。
   * @param policy 调用方需要满足的权限策略。
   * @returns 无返回值。
   */
  private handleProtectedInternal(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: any[]) => any,
    policy: 'granted' | 'bundled-setting' = 'granted'
  ): void {
    registerInternalApiChannel(channel)
    ipcMain.handle(channel, (event, ...args) => {
      // 设置插件专属通道根据内置包身份放行，通道授权由通用策略单独处理。
      const caller =
        policy === 'bundled-setting'
          ? this.pluginManager?.getInternalApiCallerInfo(event.sender)
          : undefined
      const allowed =
        policy === 'bundled-setting'
          ? caller?.name === 'setting' && caller.isBundledInternal
          : requireInternalPlugin(this.pluginManager, event, channel)
      if (!allowed) throw new PermissionDeniedError(channel)
      return handler(event, ...args)
    })
  }

  /**
   * 注册仅允许内置插件访问的 IPC 能力。
   * @returns 无返回值
   * @throws Electron 拒绝注册重复的通道时抛出异常。
   */
  private setupIPC(): void {
    // 在处理请求时解析宿主状态，窗口休眠恢复或背景宿主替换后仍使用当前实例。
    const context: InternalRegistrarContext = {
      handleProtectedInternal: this.handleProtectedInternal.bind(this),
      /**
       * 解析当前可用的主窗口。
       * @returns 主窗口，休眠期间为 null。
       */
      getMainWindow: () => this.mainWindow,
      /**
       * 获取处理插件运行状态所需的管理器。
       * @returns 当前插件管理器，未初始化时为 null。
       */
      getPluginManager: () => this.pluginManager,
      /**
       * 获取当前绑定的背景读写宿主。
       * @returns 当前背景宿主。
       */
      getWindowBackgroundHost: () => this.windowBackgroundHost
    }

    registerCommandsAndApps(context)
    registerPlugins(context)
    registerMarket(context)
    registerAiAndProviders(context)
    registerSettingsAndShortcuts(context)
    registerWindowAndTheme(context)
    registerServicesAndSystem(context)
    registerSuperPanel(context)

    // 同步通道同样登记到注册表，保持通道清单完整
    registerInternalApiChannel('internal:get-platform')
    ipcMain.on('internal:get-platform', (event) => {
      if (!requireInternalPlugin(this.pluginManager, event, 'internal:get-platform')) {
        event.returnValue = null
        return
      }
      event.returnValue = process.platform
    })
  }
}

export default new InternalPluginAPI()
