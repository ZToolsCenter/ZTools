import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import databaseAPI from '../shared/database'
import {
  CUSTOM_INTERNAL_API_DISABLED_KEY,
  CUSTOM_INTERNAL_API_PERMISSIONS_KEY,
  CUSTOM_INTERNAL_API_PLUGIN_NAMES_KEY,
  INTERNAL_API_PLUGIN_NAMES,
  INTERNAL_API_REQUESTS_KEY,
  getRegisteredInternalApiChannels,
  isTrustedInternalApiPlugin,
  normalizeCustomInternalApiPluginNames,
  normalizeInternalApiChannelList,
  normalizeInternalApiDisabledPluginList,
  normalizeInternalApiPermissionsMap,
  normalizeInternalApiPluginKey,
  normalizeInternalApiRequestsMap,
  registerInternalApiChannel,
  type InternalApiRequestEntry
} from '../../core/internalPlugins'
import { PermissionDeniedError, requireInternalPlugin } from './internal'
import internalApiRequestDialog from './internalApiRequestDialog'

/** 权限数据变化时向主窗口广播的通道名（设置页据此实时刷新） */
const PERMISSIONS_CHANGED_CHANNEL = 'internal-api-permissions-changed'

type ReviewDecision = 'approved' | 'rejected' | 'pending' | 'cancelled'
type PermissionRequestResult =
  | { success: false; error: string }
  | { success: true; pluginName: string; status: 'pending'; requestedApis: string[] }
  | {
      success: true
      pluginName: string
      status: 'granted' | 'partial' | 'rejected' | 'pending'
      grantedApis: string[]
    }

/**
 * 插件高级 API 权限管理模块。
 * 一侧面向所有插件：提交授权申请、查询自身授权状态；
 * 另一侧面向设置插件：审批申请、维护按通道授权名单。
 * 新申请写入后会立即触发授权弹窗供用户当场处理。
 */
class PluginInternalApiPermissionsAPI extends MainWindowClient {
  private pluginManager: PluginManager | null = null
  private reviewWaiters = new Map<string, Set<(decision: ReviewDecision) => void>>()

  /**
   * 初始化模块并注册 IPC 通道。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @param pluginManager 插件管理器实例，用于识别调用插件身份
   * @returns 无返回值
   */
  public init(mainWindow: MainWindowSource, pluginManager: PluginManager): void {
    this.mainWindow = mainWindow
    this.pluginManager = pluginManager
    // 授权弹窗的动作回调复用本模块的审批逻辑，保证弹窗与设置页行为一致。
    internalApiRequestDialog.init({
      isPending: (pluginName) => Boolean(this.readRequests()[pluginName]),
      onApprove: (pluginName, apis) => this.applyApproval(pluginName, apis),
      onReject: (pluginName) => this.applyRejection(pluginName),
      onDismiss: (pluginName) => this.finishReview(pluginName, 'pending')
    })
    this.setupIPC()
  }

  /**
   * 清除卸载插件的授权和申请并关闭相应弹窗。
   * @param pluginName 插件有效名称
   * @returns 无返回值
   * @throws 授权设置写入失败时抛出异常
   */
  public clearPluginPermissions(pluginName: string): void {
    const name = normalizeInternalApiPluginKey(pluginName)
    if (!name) return
    const settings = databaseAPI.dbGetStrict('settings-general')
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
      // 同一次写入删除申请与授权，其他插件的现有配置保持原样。
      const next = { ...settings }
      let changed = false
      for (const key of [CUSTOM_INTERNAL_API_PERMISSIONS_KEY, INTERNAL_API_REQUESTS_KEY]) {
        const map = settings[key]
        if (!map || !Object.hasOwn(map, name)) continue
        next[key] = { ...map }
        delete next[key][name]
        changed = true
      }
      for (const key of [CUSTOM_INTERNAL_API_PLUGIN_NAMES_KEY, CUSTOM_INTERNAL_API_DISABLED_KEY]) {
        const list = settings[key]
        if (!Array.isArray(list) || !list.includes(name)) continue
        next[key] = list.filter((item) => item !== name)
        changed = true
      }
      if (changed) {
        const result = databaseAPI.dbPut('settings-general', next)
        if (result?.error === true || result?.ok === false) {
          throw new Error(result.message || '清理插件授权设置失败')
        }
      }
    }
    // 先关闭旧申请窗口并取消排队项，再通知监听方。
    internalApiRequestDialog.removePlugin(name)
    this.finishReview(name, 'cancelled')
    this.notifyPermissionsChanged()
  }

  /**
   * 校验设置页管理通道的调用方身份，未授权时抛出与 internal API 一致的权限错误。
   * @param event IPC 事件对象
   * @param apiName 通道名
   * @returns 无返回值
   * @throws 调用方未获授权时抛出 PermissionDeniedError
   */
  private assertManagementAccess(event: IpcMainInvokeEvent, apiName: string): void {
    if (!requireInternalPlugin(this.pluginManager, event, apiName)) {
      throw new PermissionDeniedError(apiName)
    }
  }

  /**
   * 提交插件的权限申请，按所用接口立即返回或等待审批结果。
   * @param event 发起申请的插件 IPC 事件
   * @param apis 申请的内部 API 通道
   * @param reason 申请用途
   * @param waitForDecision 是否等到用户处理申请
   * @returns 申请状态或本次申请中已经生效的权限
   */
  private async requestPermissions(
    event: IpcMainInvokeEvent,
    apis: unknown,
    reason: unknown,
    waitForDecision: boolean
  ): Promise<PermissionRequestResult> {
    try {
      // 由宿主识别申请方，等待审批的调用绑定到当前插件主文档。
      const source = event.sender
      const pluginInfo = this.pluginManager?.getPluginInfoByWebContents(source)
      if (!pluginInfo || (waitForDecision && event.senderFrame !== source.mainFrame)) {
        return { success: false, error: '仅插件可提交高级 API 授权申请' }
      }

      const requestedApis = normalizeInternalApiChannelList(apis)
      if (requestedApis.length === 0) {
        return { success: false, error: '申请的 API 列表为空或均不存在' }
      }
      const reasonText =
        typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : undefined

      const pluginName = pluginInfo.name
      const granted = pluginInfo.internalApiPermissions
      const missingApis = requestedApis.filter((api) => !granted.includes(api))
      if (pluginInfo.canUseInternalApi || missingApis.length === 0) {
        return {
          success: true,
          status: 'granted',
          pluginName,
          grantedApis: waitForDecision || pluginInfo.canUseInternalApi ? requestedApis : granted
        }
      }

      // 同一插件共享一份待审申请，审批后的权限按各次调用请求的通道分别返回。
      const requests = this.readRequests()
      const previous = requests[pluginName]
      const entry = {
        apis: Array.from(new Set([...(previous?.apis ?? []), ...missingApis])).slice(0, 64),
        reason: reasonText ?? previous?.reason,
        requestedAt: Date.now()
      }
      requests[pluginName] = entry
      this.writeRequests(requests)
      internalApiRequestDialog.enqueue(pluginName, entry, source)
      console.log('[InternalApiPermissions] 收到插件高级 API 申请:', {
        plugin: pluginName,
        apis: missingApis
      })

      if (!waitForDecision) {
        return { success: true, status: 'pending', pluginName, requestedApis: missingApis }
      }

      const decision = await this.waitForReview(pluginName, source)
      if (decision === 'cancelled')
        return { success: false, error: '发起申请的插件页面已关闭或跳转' }

      // 在宿主保存审批后重新读取实际权限，避免以勾选结果替代鉴权。
      const current = this.pluginManager?.getPluginInfoByWebContents(source)
      if (current?.name !== pluginName || current.path !== pluginInfo.path) {
        return { success: false, error: '发起申请的插件页面已变化' }
      }
      const grantedApis = requestedApis.filter(
        (api) => current.canUseInternalApi || current.internalApiPermissions.includes(api)
      )
      let status: 'granted' | 'partial' | 'rejected' | 'pending' = 'rejected'
      if (grantedApis.length === requestedApis.length) status = 'granted'
      else if (decision === 'pending') status = 'pending'
      else if (decision === 'approved' && grantedApis.length > 0) status = 'partial'
      return { success: true, status, pluginName, grantedApis }
    } catch (error: unknown) {
      console.error('[InternalApiPermissions] 处理授权申请失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 等待插件的审批动作，并在请求页面离开时取消该调用的等待。
   * @param pluginName 已认证的插件名
   * @param source 发起调用的插件页面
   * @returns 用户处理结果或页面离开状态
   */
  private waitForReview(pluginName: string, source: WebContents): Promise<ReviewDecision> {
    if (source.isDestroyed()) return Promise.resolve('cancelled')

    return new Promise((resolve) => {
      const waiters = this.reviewWaiters.get(pluginName) ?? new Set()
      this.reviewWaiters.set(pluginName, waiters)

      /**
       * 结束本次调用并释放页面监听。
       * @param decision 宿主的审批结果
       * @returns 无返回值
       */
      const finish = (decision: ReviewDecision): void => {
        waiters.delete(finish)
        if (waiters.size === 0) this.reviewWaiters.delete(pluginName)
        source.removeListener('destroyed', cancel)
        source.removeListener('render-process-gone', cancel)
        source.removeListener('did-start-navigation', onNavigation)
        resolve(decision)
      }

      /**
       * 取消已失效页面的等待。
       * @returns 无返回值
       */
      const cancel = (): void => finish('cancelled')

      /**
       * 页面主文档更换时释放旧页面的等待。
       * @param event 导航事件详情
       * @returns 无返回值
       */
      const onNavigation = (
        event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
      ): void => {
        if (event.isMainFrame && !event.isSameDocument) cancel()
      }

      // 等待与文档绑定，已保存的申请仍可在授权管理中处理。
      waiters.add(finish)
      source.once('destroyed', cancel)
      source.once('render-process-gone', cancel)
      source.on('did-start-navigation', onNavigation)
    })
  }

  /**
   * 派发当前插件申请的处理结果。
   * @param pluginName 获得审批结果的插件
   * @param decision 宿主的审批结果
   * @returns 无返回值
   */
  private finishReview(pluginName: string, decision: ReviewDecision): void {
    for (const finish of this.reviewWaiters.get(pluginName) ?? []) finish(decision)
  }

  /**
   * 注册插件侧申请 / 查询通道与设置页管理通道。
   * @returns 无返回值
   */
  private setupIPC(): void {
    // ==================== 插件侧：提交高级 API 授权申请 ====================
    ipcMain.handle(
      'plugin:request-internal-api-permissions',
      (event, apis: unknown, reason?: unknown) =>
        this.requestPermissions(event, apis, reason, false)
    )
    ipcMain.handle(
      'plugin:request-internal-api-permissions-and-wait',
      (event, apis: unknown, reason?: unknown) => this.requestPermissions(event, apis, reason, true)
    )

    // ==================== 插件侧：查询自身授权状态 ====================
    ipcMain.handle('plugin:get-internal-api-permissions', async (event) => {
      try {
        // 插件子窗口沿用所属插件的授权状态；无法识别为插件的调用方没有任何授权，
        // 与 requireInternalPlugin 对这类调用方的拒绝保持一致。
        const pluginInfo = this.pluginManager?.getInternalApiCallerInfo(event.sender)
        if (!pluginInfo) {
          return { fullAccess: false, granted: [], pending: [] }
        }
        return {
          fullAccess: pluginInfo.canUseInternalApi,
          granted: this.readPermissions()[pluginInfo.name] ?? [],
          pending: this.readRequests()[pluginInfo.name]?.apis ?? []
        }
      } catch (error: unknown) {
        console.error('[InternalApiPermissions] 查询授权状态失败:', error)
        return { fullAccess: false, granted: [], pending: [] }
      }
    })

    // ==================== 设置页：读取申请与授权 ====================
    registerInternalApiChannel('internal:get-internal-api-grants')
    ipcMain.handle('internal:get-internal-api-grants', async (event) => {
      this.assertManagementAccess(event, 'internal:get-internal-api-grants')
      return {
        permissions: this.readPermissions(),
        requests: this.readRequests(),
        channels: getRegisteredInternalApiChannels(),
        // 手动录入的完全授权名单，展示在授权列表中并可逐通道调整。
        fullAccessPluginNames: this.readCustomFullAccessPluginNames(),
        // 硬编码可信插件（内置 + 开发者工具）始终完全授权，界面不展示、不可管理。
        trustedPluginNames: [...INTERNAL_API_PLUGIN_NAMES],
        // 停用名单原始值；可信插件不可停用，由主进程直接拒绝。
        disabledPluginNames: this.readDisabledPluginNames()
      }
    })

    // ==================== 设置页：维护插件完全授权（全部 API）状态 ====================
    registerInternalApiChannel('internal:set-plugin-internal-api-full-access')
    ipcMain.handle(
      'internal:set-plugin-internal-api-full-access',
      async (event, pluginName: unknown, fullAccess: unknown) => {
        try {
          this.assertManagementAccess(event, 'internal:set-plugin-internal-api-full-access')
          const name = normalizeInternalApiPluginKey(pluginName)
          if (!name) {
            return { success: false, error: '无效的插件名称' }
          }

          // 硬编码可信插件的完全授权不可通过本通道调整。
          if (isTrustedInternalApiPlugin(name)) {
            return { success: false, error: '受信插件始终拥有全部高级 API 权限' }
          }

          const names = this.readCustomFullAccessPluginNames()
          const permissions = this.readPermissions()
          if (fullAccess === true) {
            // 升级为完全授权后按通道明细不再参与判定，清掉避免列表展示混乱。
            this.writeCustomFullAccessPluginNames(Array.from(new Set([...names, name])))
            delete permissions[name]
            this.writePermissions(permissions)
          } else if (names.includes(name)) {
            // 降级仅移出完全授权名单；按通道明细由调用方随后写入。
            this.writeCustomFullAccessPluginNames(names.filter((item) => item !== name))
          }
          this.notifyPermissionsChanged()

          console.log('[InternalApiPermissions] 更新插件完全授权状态:', {
            plugin: name,
            fullAccess
          })
          return { success: true, fullAccessPluginNames: this.readCustomFullAccessPluginNames() }
        } catch (error: unknown) {
          console.error('[InternalApiPermissions] 更新完全授权状态失败:', error)
          return { success: false, error: error instanceof Error ? error.message : '未知错误' }
        }
      }
    )

    // ==================== 设置页：整体启停插件高级 API 授权 ====================
    registerInternalApiChannel('internal:set-plugin-internal-api-disabled')
    ipcMain.handle(
      'internal:set-plugin-internal-api-disabled',
      async (event, pluginName: unknown, disabled: unknown) => {
        try {
          this.assertManagementAccess(event, 'internal:set-plugin-internal-api-disabled')
          const name = normalizeInternalApiPluginKey(pluginName)
          if (!name) {
            return { success: false, error: '无效的插件名称' }
          }

          // 硬编码可信插件承载宿主核心功能，不允许停用其高级 API 授权。
          if (isTrustedInternalApiPlugin(name)) {
            return { success: false, error: '受信插件始终拥有高级 API 权限，不可停用' }
          }

          // 读改写停用名单：停用仅挂起授权配置，开启后原授权完整恢复。
          const disabledNames = this.readDisabledPluginNames()
          const nextDisabled =
            disabled === true
              ? Array.from(new Set([...disabledNames, name]))
              : disabledNames.filter((item) => item !== name)
          this.writeDisabledPluginNames(nextDisabled)
          this.notifyPermissionsChanged()

          console.log('[InternalApiPermissions] 更新插件授权启停状态:', { plugin: name, disabled })
          return { success: true, disabledPluginNames: nextDisabled }
        } catch (error: unknown) {
          console.error('[InternalApiPermissions] 更新授权启停状态失败:', error)
          return { success: false, error: error instanceof Error ? error.message : '未知错误' }
        }
      }
    )

    // ==================== 设置页：维护插件按通道授权 ====================
    registerInternalApiChannel('internal:set-plugin-internal-api-grants')
    ipcMain.handle(
      'internal:set-plugin-internal-api-grants',
      async (event, pluginName: unknown, apis: unknown) => {
        try {
          this.assertManagementAccess(event, 'internal:set-plugin-internal-api-grants')
          const name = normalizeInternalApiPluginKey(pluginName)
          if (!name) {
            return { success: false, error: '无效的插件名称' }
          }

          // 授权列表仅接受已注册通道；清空等价于移除该插件的全部授权。
          const nextApis = normalizeInternalApiChannelList(apis)
          const permissions = this.readPermissions()
          if (nextApis.length === 0) delete permissions[name]
          else permissions[name] = nextApis
          this.writePermissions(permissions)
          this.notifyPermissionsChanged()

          console.log('[InternalApiPermissions] 更新插件高级 API 授权:', { plugin: name, nextApis })
          return { success: true, permissions }
        } catch (error: unknown) {
          console.error('[InternalApiPermissions] 更新授权失败:', error)
          return { success: false, error: error instanceof Error ? error.message : '未知错误' }
        }
      }
    )

    // ==================== 设置页：审批 / 驳回申请 ====================
    registerInternalApiChannel('internal:resolve-internal-api-request')
    ipcMain.handle(
      'internal:resolve-internal-api-request',
      async (event, pluginName: unknown, grantedApis: unknown) => {
        try {
          this.assertManagementAccess(event, 'internal:resolve-internal-api-request')
          const name = normalizeInternalApiPluginKey(pluginName)
          if (!name) {
            return { success: false, error: '无效的插件名称' }
          }

          if (!this.readRequests()[name]) {
            return { success: false, error: '未找到该插件的授权申请' }
          }

          // 空列表等价驳回；非空列表按勾选项部分批准。
          const approvedApis = normalizeInternalApiChannelList(grantedApis)
          if (approvedApis.length > 0) {
            this.applyApproval(name, approvedApis)
          } else {
            this.applyRejection(name)
          }

          console.log('[InternalApiPermissions] 处理插件授权申请:', { plugin: name, approvedApis })
          return {
            success: true,
            permissions: this.readPermissions(),
            requests: this.readRequests()
          }
        } catch (error: unknown) {
          console.error('[InternalApiPermissions] 处理申请失败:', error)
          return { success: false, error: error instanceof Error ? error.message : '未知错误' }
        }
      }
    )
  }

  /**
   * 批准插件申请：将指定通道并入授权名单并移除待审条目。
   * 批准视为用户明确的授权意图，同时解除该插件的整体停用，保证「授权后立即生效」。
   * @param pluginName 插件名
   * @param approvedApis 本次批准的通道列表
   * @returns 无返回值
   * @throws 申请已不存在或授权无法写入时抛出异常
   */
  private applyApproval(pluginName: string, approvedApis: string[]): void {
    // 弹窗动作可能在卸载清理申请后到达，不能从过期动作重新创建授权。
    const requests = this.readRequests()
    if (!Object.hasOwn(requests, pluginName)) throw new Error('未找到该插件的授权申请')
    // 读改写：保留既有授权并合并本次批准项（列表长度上限由读取侧归一化兜底）。
    const permissions = this.readPermissions()
    permissions[pluginName] = Array.from(
      new Set([...(permissions[pluginName] ?? []), ...approvedApis])
    )

    delete requests[pluginName]

    // 解除整体停用，避免“已批准但权限仍被挂起”的困惑状态。
    if (this.readDisabledPluginNames().includes(pluginName)) {
      this.writeDisabledPluginNames(
        this.readDisabledPluginNames().filter((item) => item !== pluginName)
      )
    }

    this.writePermissions(permissions)
    this.writeRequests(requests)
    this.finishReview(pluginName, 'approved')
    this.notifyPermissionsChanged()
  }

  /**
   * 驳回插件申请：仅移除待审条目，不改动既有授权。
   * @param pluginName 插件名
   * @returns 无返回值
   */
  private applyRejection(pluginName: string): void {
    const requests = this.readRequests()
    delete requests[pluginName]
    this.writeRequests(requests)
    this.finishReview(pluginName, 'rejected')
    this.notifyPermissionsChanged()
  }

  /**
   * 读取手动录入的完全授权插件名单（不含硬编码可信名单）。
   * @returns 手动完全授权插件名数组
   */
  private readCustomFullAccessPluginNames(): string[] {
    const settings = databaseAPI.dbGet('settings-general') || {}
    return normalizeCustomInternalApiPluginNames(settings[CUSTOM_INTERNAL_API_PLUGIN_NAMES_KEY])
  }

  /**
   * 以读改写方式更新 settings-general 中的手动完全授权名单字段。
   * @param names 要写入的完全授权名单
   * @returns 无返回值
   */
  private writeCustomFullAccessPluginNames(names: string[]): void {
    const settings = databaseAPI.dbGet('settings-general') || {}
    settings[CUSTOM_INTERNAL_API_PLUGIN_NAMES_KEY] = names
    databaseAPI.dbPut('settings-general', settings)
  }

  /**
   * 读取被整体停用高级 API 授权的插件名列表。
   * @returns 归一化后的停用名单
   */
  private readDisabledPluginNames(): string[] {
    const settings = databaseAPI.dbGet('settings-general') || {}
    return normalizeInternalApiDisabledPluginList(settings[CUSTOM_INTERNAL_API_DISABLED_KEY])
  }

  /**
   * 以读改写方式更新 settings-general 中的停用名单字段。
   * @param disabledNames 要写入的停用名单
   * @returns 无返回值
   */
  private writeDisabledPluginNames(disabledNames: string[]): void {
    const settings = databaseAPI.dbGet('settings-general') || {}
    settings[CUSTOM_INTERNAL_API_DISABLED_KEY] = disabledNames
    databaseAPI.dbPut('settings-general', settings)
  }

  /**
   * 读取「插件名 -> 已授权通道列表」映射。
   * @returns 归一化后的授权映射
   */
  private readPermissions(): Record<string, string[]> {
    const settings = databaseAPI.dbGet('settings-general') || {}
    return normalizeInternalApiPermissionsMap(settings[CUSTOM_INTERNAL_API_PERMISSIONS_KEY])
  }

  /**
   * 读取「插件名 -> 申请条目」映射。
   * @returns 归一化后的待审申请映射
   */
  private readRequests(): Record<string, InternalApiRequestEntry> {
    const settings = databaseAPI.dbGet('settings-general') || {}
    return normalizeInternalApiRequestsMap(settings[INTERNAL_API_REQUESTS_KEY])
  }

  /**
   * 以读改写方式更新 settings-general 中的授权映射字段。
   * @param permissions 要写入的授权映射
   * @returns 无返回值
   */
  private writePermissions(permissions: Record<string, string[]>): void {
    const settings = databaseAPI.dbGet('settings-general') || {}
    settings[CUSTOM_INTERNAL_API_PERMISSIONS_KEY] = permissions
    databaseAPI.dbPut('settings-general', settings)
  }

  /**
   * 以读改写方式更新 settings-general 中的待审申请字段。
   * @param requests 要写入的申请映射
   * @returns 无返回值
   */
  private writeRequests(requests: Record<string, InternalApiRequestEntry>): void {
    const settings = databaseAPI.dbGet('settings-general') || {}
    settings[INTERNAL_API_REQUESTS_KEY] = requests
    databaseAPI.dbPut('settings-general', settings)
  }

  /**
   * 通知权限数据已变化：设置页监听方位于插件 preload（非宿主主窗口），
   * 需同时广播到主窗口与所有插件 WebContents，
   * 并同步授权弹窗：当前展示的申请若已被处理则关闭并展示下一条。
   * @returns 无返回值
   */
  private notifyPermissionsChanged(): void {
    this.mainWindow?.webContents.send(PERMISSIONS_CHANGED_CHANNEL)
    this.pluginManager?.broadcastToPluginWebContents(PERMISSIONS_CHANGED_CHANNEL)
    internalApiRequestDialog.sync()
  }
}

export default new PluginInternalApiPermissionsAPI()
