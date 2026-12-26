import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { app, dialog, IpcMainInvokeEvent, ipcMain, type WebContents } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import windowManager from '../../managers/windowManager.js'
import floatingOverlayWindowManager from '../../core/floatingOverlayWindowManager'
import dndManager from '../../core/dndManager.js'
import logCollector from '../../core/logCollector.js'
import { NativeLogger } from '../../core/native/index.js'
import clipboardManager from '../../managers/clipboardManager.js'
import detachedWindowManager from '../../core/detachedWindowManager.js'
import floatingBallManager from '../../core/floatingBallManager.js'
import httpServer from '../../core/httpServer.js'
import mcpServer from '../../core/mcpServer.js'
import superPanelManager from '../../core/superPanelManager.js'
import translationManager from '../../core/translationManager.js'
import providerManager from '../../core/provider/providerManager.js'
import aiModelsAPI from '../renderer/aiModels.js'
import commandsAPI from '../renderer/commands.js'
import pluginsAPI from '../renderer/plugins.js'
import type { DeletePluginOptions } from '../renderer/plugins'
import { promises as fs } from 'fs'
import settingsAPI from '../renderer/settings.js'
import systemAPI from '../renderer/system.js'
import windowAPI from '../renderer/window.js'
import { getPluginHostWindow } from './pluginHostWindow'
import { getHostWindowMaterial } from '../../utils/windowMaterial'
import pluginToolsAPI from './tools'
import databaseAPI from '../shared/database'
import { analyzeImage } from '../shared/imageAnalysis'
import updaterAPI from '../updater.js'
import notificationsAPI from '../renderer/notifications.js'
import {
  COMMAND_ALIASES_KEY,
  normalizeCommandAliases,
  type CommandAliasStore
} from '@shared/commandShared'
import { normalizeSearchWallpaperConfig, type SearchWallpaperConfig } from '@shared/searchWallpaper'
import type { WindowBackground } from '@shared/windowBackground'
import type {
  FloatingPopoverAnchor,
  FloatingPopoverOpenRequest,
  FloatingPopoverPayload
} from '@shared/floatingPopover'
import { registerInternalApiChannel } from '../../core/internalPlugins'
import { getScheduledTaskService } from '../../core/scheduledTasks/runtime'
import {
  previewScheduledTask,
  type ScheduledTaskDraft,
  type ScheduledTaskSchedule
} from '@shared/scheduledTasks'
import { getMarketInstallHistory } from '../../core/storage/marketInstallHistory'
import type { GlassContextMenuItem, GlassContextMenuShowOptions } from '@shared/contextMenu'

interface WindowBackgroundHost {
  getCurrentWindowBackground(): Partial<WindowBackground>
  updateWindowBackground(
    mode: keyof WindowBackground,
    color: string | null,
    preview: boolean,
    sender: WebContents
  ): void
}

/**
 * 权限错误类
 */
export class PermissionDeniedError extends Error {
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
   * @returns 无返回值。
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
   */
  private setupIPC(): void {
    // ==================== 数据库 API (ZTOOLS/ 命名空间) ====================
    this.handleProtectedInternal('internal:db-put', (_event, key: string, value: any) => {
      return databaseAPI.dbPut(key, value)
    })

    this.handleProtectedInternal('internal:db-get', (_event, key: string) => {
      return databaseAPI.dbGet(key)
    })

    this.handleProtectedInternal(
      'internal:patch-general-settings',
      /**
       * 将提交的字段合并到最新的通用设置。
       * @param _event 发起更新的 IPC 事件。
       * @param patch 本次要写入的字段。
       * @returns 数据库写入结果。
       * @throws 调用方无权写入、提交的数据无效或数据库写入失败时拒绝请求。
       */
      (_event, patch: Record<string, unknown>) => {
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
          throw new TypeError('通用设置更新必须是对象')
        }

        // 在同一个 IPC 回调内同步读写，保留托盘等入口已经写入的字段。
        const current = databaseAPI.dbGet('settings-general')
        return databaseAPI.dbPut('settings-general', { ...current, ...patch })
      }
    )

    // ==================== 应用启动 API ====================
    this.handleProtectedInternal('internal:launch', async (_event, options: any) => {
      console.log('[Internal] 启动应用', options)
      return await commandsAPI.launch(options)
    })

    this.handleProtectedInternal('internal:quit-app', async (_event) => {
      // 与托盘「退出」一致：设置退出标志后再 quit，否则 before-quit 会阻止并只隐藏窗口
      windowManager.setQuitting(true)
      app.quit()
      return { success: true }
    })

    // ==================== 指令管理 API ====================
    this.handleProtectedInternal('internal:get-commands', (_event) => {
      // 读取设置页目标所用的原始指令目录，由数据变更通知触发目录更新。
      return commandsAPI.getCommands()
    })

    this.handleProtectedInternal(
      'internal:update-command-aliases',
      async (_event, aliases: CommandAliasStore) => {
        const inputCommandCount = Object.keys(aliases || {}).length
        const inputAliasCount = Object.values(aliases || {}).reduce(
          (count, entries) => count + (Array.isArray(entries) ? entries.length : 0),
          0
        )
        console.log('[Internal] 收到更新指令别名请求:', {
          commandCount: inputCommandCount,
          aliasCount: inputAliasCount
        })

        // alias 保存链路：归一化 -> 持久化 -> 通知主窗口按当前缓存重建 alias 搜索索引。
        const normalizedAliases = normalizeCommandAliases(aliases)
        const normalizedCommandCount = Object.keys(normalizedAliases).length
        const normalizedAliasEntries = Object.values(normalizedAliases).flat()
        console.log('[Internal] 指令别名归一化完成:', {
          commandCount: normalizedCommandCount,
          aliasCount: normalizedAliasEntries.length,
          aliasWithIconCount: normalizedAliasEntries.filter((entry) => Boolean(entry.icon)).length
        })

        try {
          const saveResult = databaseAPI.dbPut(COMMAND_ALIASES_KEY, normalizedAliases)
          if (!saveResult?.ok) {
            console.error('[Internal] 指令别名写入数据库失败:', saveResult)
            throw new Error(saveResult?.message || '指令别名写入数据库失败')
          }

          console.log('[Internal] 指令别名已写入数据库:', {
            key: COMMAND_ALIASES_KEY,
            commandCount: normalizedCommandCount,
            aliasCount: normalizedAliasEntries.length
          })
          this.mainWindow?.webContents.send('command-aliases-changed')
          console.log('[Internal] 已通知主窗口按当前缓存刷新 alias 搜索索引')

          return { success: true }
        } catch (error) {
          console.error('[Internal] 更新指令别名失败:', error)
          throw error
        }
      }
    )

    // ==================== 插件管理 API ====================
    this.handleProtectedInternal('internal:get-plugins', async (_event) => {
      return await pluginsAPI.getPlugins()
    })

    this.handleProtectedInternal('internal:get-disabled-plugins', async (_event) => {
      return pluginsAPI.getDisabledPlugins()
    })

    this.handleProtectedInternal(
      'internal:set-plugin-disabled',
      async (_event, pluginPath: string, disabled: boolean) => {
        return await pluginsAPI.setPluginDisabled(pluginPath, disabled)
      }
    )

    this.handleProtectedInternal('internal:get-all-plugins', async (_event) => {
      return await pluginsAPI.getAllPlugins()
    })

    this.handleProtectedInternal(
      'internal:set-plugin-main-push-enabled',
      async (_event, pluginName: string, enabled: boolean) => {
        return await pluginsAPI.setPluginMainPushEnabled(pluginName, enabled)
      }
    )

    this.handleProtectedInternal('internal:select-plugin-file', async (_event) => {
      return await pluginsAPI.installer.selectPluginFile()
    })

    this.handleProtectedInternal('internal:import-plugin', async (_event) => {
      return await pluginsAPI.installer.importPlugin()
    })

    this.handleProtectedInternal(
      'internal:read-plugin-info-from-zpx',
      async (_event, zpxPath: string) => {
        return await pluginsAPI.installer.readPluginInfoFromZpx(zpxPath)
      }
    )

    this.handleProtectedInternal(
      'internal:install-plugin-from-path',
      async (_event, zpxPath: string) => {
        return await pluginsAPI.installer.installPluginFromPath(zpxPath)
      }
    )

    this.handleProtectedInternal(
      'internal:import-dev-plugin',
      async (_event, pluginJsonPath?: string) => {
        return await pluginsAPI.devProjects.importDevPlugin(pluginJsonPath)
      }
    )

    this.handleProtectedInternal(
      'internal:update-dev-project-meta',
      async (
        _event,
        projectName: string,
        meta: { title?: string; description?: string; platform?: string[]; author?: string }
      ) => {
        return await pluginsAPI.devProjects.updateDevProjectMeta(projectName, meta)
      }
    )

    this.handleProtectedInternal(
      'internal:upsert-dev-project-by-config-path',
      async (_event, pluginJsonPath: string) => {
        return await pluginsAPI.devProjects.upsertDevProjectByConfigPath(pluginJsonPath)
      }
    )

    this.handleProtectedInternal('internal:get-dev-projects', async (_event) => {
      return await pluginsAPI.devProjects.getDevProjects()
    })

    this.handleProtectedInternal(
      'internal:update-dev-projects-order',
      async (_event, pluginNames: string[]) => {
        return await pluginsAPI.devProjects.updateDevProjectsOrder(pluginNames)
      }
    )

    this.handleProtectedInternal(
      'internal:remove-dev-project',
      async (_event, pluginName: string) => {
        return await pluginsAPI.devProjects.removeDevProject(pluginName)
      }
    )

    this.handleProtectedInternal(
      'internal:install-dev-plugin',
      async (_event, pluginName: string) => {
        return await pluginsAPI.devProjects.installDevPlugin(pluginName)
      }
    )

    this.handleProtectedInternal(
      'internal:uninstall-dev-plugin',
      async (_event, pluginName: string) => {
        return await pluginsAPI.devProjects.uninstallDevPlugin(pluginName)
      }
    )

    this.handleProtectedInternal(
      'internal:validate-dev-project',
      async (_event, pluginName: string) => {
        return await pluginsAPI.devProjects.validateDevProject(pluginName)
      }
    )

    this.handleProtectedInternal(
      'internal:select-dev-project-config',
      async (_event, pluginName: string, configPath?: string) => {
        return await pluginsAPI.devProjects.selectDevProjectConfig(pluginName, configPath)
      }
    )

    this.handleProtectedInternal(
      'internal:package-dev-project',
      async (
        _event,
        pluginName: string,
        packagePath?: string,
        version?: string,
        outputMode?: 'save' | 'temporary'
      ) => {
        return await pluginsAPI.devProjects.packageDevProject(
          pluginName,
          packagePath,
          version,
          outputMode
        )
      }
    )

    this.handleProtectedInternal(
      'internal:delete-plugin',
      async (_event, pluginPath: string, options?: DeletePluginOptions) => {
        return await pluginsAPI.deletePlugin(pluginPath, options)
      }
    )

    this.handleProtectedInternal('internal:get-running-plugins', async (_event) => {
      return pluginsAPI.getRunningPlugins()
    })

    this.handleProtectedInternal('internal:kill-plugin', async (_event, pluginPath: string) => {
      return pluginsAPI.killPlugin(pluginPath)
    })

    this.handleProtectedInternal('internal:get-market-install-history', (_event) => {
      return getMarketInstallHistory()
    })

    this.handleProtectedInternal(
      'internal:delete-market-install-history',
      (_event, username: string, names: string[]) => {
        return pluginsAPI.deleteMarketInstallHistory(username, names)
      },
      'bundled-setting'
    )

    this.handleProtectedInternal(
      'internal:merge-local-market-install-history',
      (_event, username: string) => {
        return pluginsAPI.mergeLocalMarketInstallHistory(username)
      },
      'bundled-setting'
    )

    this.handleProtectedInternal('internal:fetch-plugin-market', async (_event) => {
      return await pluginsAPI.market.fetchPluginMarket()
    })

    this.handleProtectedInternal(
      'internal:fetch-plugin-market-recommendations',
      async (_event, limit?: number) => {
        return await pluginsAPI.market.fetchPluginMarketRecommendations(limit)
      }
    )

    this.handleProtectedInternal(
      'internal:fetch-plugin-market-comments',
      async (_event, pluginName: string, page?: number, pageSize?: number, anchorId?: number) => {
        return await pluginsAPI.market.fetchComments(pluginName, page, pageSize, anchorId)
      }
    )

    this.handleProtectedInternal(
      'internal:create-plugin-market-comment',
      async (_event, input: { pluginName: string; content: string; parentId?: number | null }) => {
        return await pluginsAPI.market.createComment(input)
      }
    )

    this.handleProtectedInternal(
      'internal:toggle-plugin-market-comment-like',
      async (_event, commentId: number) => {
        return await pluginsAPI.market.toggleCommentLike(commentId)
      }
    )

    this.handleProtectedInternal(
      'internal:delete-plugin-market-comment',
      async (_event, commentId: number) => {
        return await pluginsAPI.market.deleteComment(commentId)
      }
    )

    this.handleProtectedInternal('internal:notification-summary', async (_event) => {
      return await notificationsAPI.summary()
    })

    this.handleProtectedInternal(
      'internal:notification-list',
      async (_event, beforeId?: number, limit?: number, unreadOnly?: boolean) => {
        return await notificationsAPI.list(beforeId, limit, unreadOnly)
      }
    )

    this.handleProtectedInternal('internal:notification-mark-read', async (_event, id: number) => {
      return await notificationsAPI.markRead(id)
    })

    this.handleProtectedInternal('internal:notification-mark-all-read', async (_event) => {
      return await notificationsAPI.markAllRead()
    })

    this.handleProtectedInternal('internal:notification-archive', async (_event, id: number) => {
      return await notificationsAPI.archive(id)
    })

    this.handleProtectedInternal(
      'internal:install-plugin-from-market',
      async (event, plugin: any) => {
        return await pluginsAPI.installer.installPluginFromMarket(plugin, event.sender)
      }
    )

    this.handleProtectedInternal(
      'internal:cancel-plugin-market-download',
      async (_event, pluginNameOrTaskId: string) => {
        return pluginsAPI.installer.cancelPluginMarketDownload(pluginNameOrTaskId)
      }
    )

    this.handleProtectedInternal(
      'internal:install-plugin-from-npm',
      async (_event, options: { packageName: string; useChinaMirror?: boolean }) => {
        return await pluginsAPI.installer.installPluginFromNpm(
          options.packageName,
          options.useChinaMirror
        )
      }
    )

    this.handleProtectedInternal(
      'internal:get-plugin-readme',
      async (_event, pluginPathOrName: string, pluginName?: string) => {
        return await pluginsAPI.getPluginReadme(pluginPathOrName, pluginName)
      }
    )

    this.handleProtectedInternal(
      'internal:get-plugin-release-history',
      async (_event, pluginName: string, offset?: number) => {
        return await pluginsAPI.market.fetchReleaseHistory(pluginName, offset)
      }
    )

    this.handleProtectedInternal(
      'internal:get-plugin-doc-keys',
      async (_event, pluginName: string) => {
        return await databaseAPI.getPluginDocKeys(pluginName)
      }
    )

    this.handleProtectedInternal(
      'internal:get-plugin-doc',
      async (_event, pluginName: string, docKey: string) => {
        return await databaseAPI.getPluginDoc(pluginName, docKey)
      }
    )

    this.handleProtectedInternal(
      'internal:delete-plugin-doc',
      async (_event, pluginName: string, docKey: string) => {
        return await databaseAPI.deletePluginDoc(pluginName, docKey)
      }
    )

    this.handleProtectedInternal(
      'internal:export-plugin-doc',
      async (event, pluginName: string, docKey: string) => {
        const result = await databaseAPI.getPluginDoc(pluginName, docKey)
        if (!result.success) return result

        const targetWindow =
          detachedWindowManager.getWindowByPluginWebContents(event.sender.id) || this.mainWindow
        if (!targetWindow) {
          return { success: false, error: '未找到窗口' }
        }

        const safePluginName = pluginName.replace(/[\\/:*?"<>|]/g, '_')
        const safeDocKey = docKey.replace(/[\\/:*?"<>|]/g, '_')
        const saveResult = await windowManager.withBlurHideSuppressed(() =>
          dialog.showSaveDialog(targetWindow, {
            title: '导出文档',
            defaultPath: `${safePluginName}-${safeDocKey}.json`,
            filters: [{ name: 'JSON', extensions: ['json'] }]
          })
        )

        if (saveResult.canceled || !saveResult.filePath) {
          return { success: false, canceled: true }
        }

        await fs.writeFile(saveResult.filePath, JSON.stringify(result.data, null, 2), 'utf-8')
        return { success: true, exportPath: saveResult.filePath }
      }
    )

    this.handleProtectedInternal('internal:get-plugin-data-stats', async (_event) => {
      return await databaseAPI.getPluginDataStats()
    })

    this.handleProtectedInternal(
      'internal:clear-plugin-data',
      async (_event, pluginName: string) => {
        return await databaseAPI.clearPluginData(pluginName)
      }
    )

    this.handleProtectedInternal('internal:export-all-plugins', async (_event) => {
      return await pluginsAPI.installer.exportAllPlugins()
    })

    this.handleProtectedInternal(
      'internal:get-plugin-memory-info',
      async (_event, pluginPath: string) => {
        try {
          const memoryInfo = await this.pluginManager?.getPluginMemoryInfo(pluginPath)
          return { success: true, data: memoryInfo }
        } catch (error: unknown) {
          console.error('[Internal API] 获取内存信息失败:', error)
          return { success: false, error: error instanceof Error ? error.message : '获取失败' }
        }
      }
    )

    // ==================== AI 供应商管理 API ====================
    this.handleProtectedInternal('internal:ai-providers-get-all', async (_event) => {
      try {
        const providers = aiModelsAPI.getAllProviders()
        return { success: true, data: providers }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    this.handleProtectedInternal('internal:ai-providers-get-official', async (_event) => {
      try {
        return { success: true, data: await aiModelsAPI.getOfficialProvider() }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '获取官方模型失败'
        }
      }
    })

    this.handleProtectedInternal('internal:ai-providers-add', async (_event, provider: any) => {
      return aiModelsAPI.addProvider(provider)
    })

    this.handleProtectedInternal(
      'internal:ai-providers-update',
      async (_event, provider: any): Promise<any> => {
        return aiModelsAPI.updateProvider(provider)
      }
    )

    this.handleProtectedInternal(
      'internal:ai-providers-delete',
      async (_event, providerId: string) => {
        return aiModelsAPI.deleteProvider(providerId)
      }
    )

    this.handleProtectedInternal(
      'internal:ai-providers-set-enabled',
      async (_event, providerId: string, enabled: boolean) => {
        return aiModelsAPI.setProviderEnabled(providerId, enabled)
      }
    )

    this.handleProtectedInternal(
      'internal:ai-providers-fetch-models',
      async (_event, apiUrl: string, apiKey: string) => {
        try {
          const data = await aiModelsAPI.fetchModels(apiUrl, apiKey)
          return { success: true, data }
        } catch (error: unknown) {
          return {
            success: false,
            error: error instanceof Error ? error.message : '获取模型列表失败'
          }
        }
      }
    )

    // ==================== Provider（翻译 / OCR 等）管理 API ====================
    this.handleProtectedInternal('internal:providers-get-all', async (_event, type?: string) => {
      try {
        const data = providerManager.getAllProviders(type as never)
        return { success: true, data }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    this.handleProtectedInternal('internal:providers-get-settings', async (_event) => {
      try {
        return { success: true, data: providerManager.getSettings() }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    this.handleProtectedInternal(
      'internal:providers-set-enabled',
      async (_event, providerId: string, enabled: boolean) => {
        try {
          const data = providerManager.setEnabled(providerId, enabled)
          return { success: true, data }
        } catch (error: unknown) {
          return {
            success: false,
            error: error instanceof Error ? error.message : '未知错误'
          }
        }
      }
    )

    this.handleProtectedInternal(
      'internal:providers-set-default',
      async (_event, type: string, providerId: string) => {
        try {
          const data = providerManager.setDefault(type as never, providerId)
          return { success: true, data }
        } catch (error: unknown) {
          return {
            success: false,
            error: error instanceof Error ? error.message : '未知错误'
          }
        }
      }
    )

    this.handleProtectedInternal(
      'internal:providers-get-params',
      async (_event, providerId: string) => {
        try {
          return { success: true, data: providerManager.getParams(providerId) }
        } catch (error: unknown) {
          return {
            success: false,
            error: error instanceof Error ? error.message : '未知错误'
          }
        }
      }
    )

    this.handleProtectedInternal(
      'internal:providers-set-params',
      async (_event, providerId: string, params: Record<string, unknown>) => {
        try {
          const data = providerManager.setParams(providerId, params)
          return { success: true, data }
        } catch (error: unknown) {
          return {
            success: false,
            error: error instanceof Error ? error.message : '未知错误'
          }
        }
      }
    )

    // 超级面板翻译状态（供翻译 tab 展示内置 Bergamot 引擎状态）
    this.handleProtectedInternal('internal:providers-translation-status', async (_event) => {
      return translationManager.getStatus()
    })

    this.handleProtectedInternal(
      'internal:providers-translation-set-enabled',
      async (_event, enabled: boolean) => {
        translationManager.updateEnabled(enabled)
        return { success: true }
      }
    )

    // ==================== 全局快捷键 API ====================
    this.handleProtectedInternal(
      'internal:register-global-shortcut',
      async (
        _event,
        shortcut: string,
        target: string,
        autoCopy?: boolean,
        preScreenshotOptimization?: boolean
      ) => {
        return settingsAPI.registerGlobalShortcut(
          shortcut,
          target,
          autoCopy ?? false,
          preScreenshotOptimization ?? false
        )
      }
    )

    this.handleProtectedInternal(
      'internal:unregister-global-shortcut',
      async (_event, shortcut: string) => {
        return settingsAPI.unregisterGlobalShortcut(shortcut)
      }
    )

    this.handleProtectedInternal('internal:start-hotkey-recording', async (_event) => {
      return await settingsAPI.startHotkeyRecording()
    })

    this.handleProtectedInternal('internal:get-current-shortcut', async (_event) => {
      return settingsAPI.getCurrentShortcutValue()
    })

    this.handleProtectedInternal('internal:update-shortcut', async (_event, shortcut: string) => {
      return await settingsAPI.updateShortcut(shortcut)
    })

    this.handleProtectedInternal(
      'internal:update-global-shortcut-config',
      async (
        _event,
        shortcut: string,
        config: { autoCopy: boolean; preScreenshotOptimization: boolean }
      ) => {
        return await settingsAPI.updateGlobalShortcutConfig(shortcut, config)
      }
    )

    // ==================== 应用快捷键 API ====================
    this.handleProtectedInternal(
      'internal:register-app-shortcut',
      async (_event, shortcut: string, target: string) => {
        return settingsAPI.registerAppShortcut(shortcut, target)
      }
    )

    this.handleProtectedInternal(
      'internal:unregister-app-shortcut',
      async (_event, shortcut: string) => {
        return settingsAPI.unregisterAppShortcut(shortcut)
      }
    )

    // ==================== 定时任务 API ====================
    this.handleProtectedInternal('internal:get-scheduled-tasks', async (_event) => {
      return getScheduledTaskService().list()
    })

    this.handleProtectedInternal(
      'internal:preview-scheduled-task',
      (_event, schedule: ScheduledTaskSchedule) => {
        return previewScheduledTask(schedule)
      }
    )

    this.handleProtectedInternal(
      'internal:save-scheduled-task',
      async (_event, draft: ScheduledTaskDraft) => {
        return await getScheduledTaskService().save(draft)
      }
    )

    this.handleProtectedInternal('internal:delete-scheduled-task', async (_event, id: string) => {
      return getScheduledTaskService().remove(id)
    })

    this.handleProtectedInternal('internal:run-scheduled-task', async (_event, id: string) => {
      return await getScheduledTaskService().runNow(id)
    })

    // ==================== 系统设置 API ====================
    this.handleProtectedInternal('internal:set-window-opacity', async (_event, opacity: number) => {
      return await windowAPI.setWindowOpacity(opacity)
    })

    this.handleProtectedInternal(
      'internal:get-window-background',
      /**
       * 读取宿主当前显示的明暗背景覆盖值，包括进行中的预览。
       * @param _event 发起请求的插件 IPC 事件。
       * @returns 当前的明暗背景覆盖值。
       * @throws 调用方未获此内部 API 的权限时抛出错误。
       */
      (_event) => {
        // 通过内置 API 鉴权后才读取宿主设置。
        return this.windowBackgroundHost.getCurrentWindowBackground()
      }
    )

    this.handleProtectedInternal(
      'internal:update-window-background',
      /**
       * 鉴权后预览或保存宿主背景，并将预览绑定到调用页面。
       * @param event 请求更新背景的 IPC 事件。
       * @param mode 要更新的主题。
       * @param color 新 RGBA 色值，null 表示重置。
       * @param preview 是否仅更新预览。
       * @returns 无返回值。
       * @throws 缺少权限或保存失败时抛出错误。
       */
      (event, mode: keyof WindowBackground, color: string | null, preview: boolean) => {
        // 使用内置设置通道的现有鉴权，避免普通插件修改宿主外观。
        this.windowBackgroundHost.updateWindowBackground(mode, color, preview, event.sender)
      }
    )

    this.handleProtectedInternal(
      'internal:set-window-default-height',
      async (_event, height: number) => {
        return await settingsAPI.setWindowDefaultHeight(height)
      }
    )

    this.handleProtectedInternal(
      'internal:set-compact-main-window-header',
      async (_event, enabled: boolean) => {
        return settingsAPI.setCompactMainWindowHeader(enabled)
      }
    )

    this.handleProtectedInternal('internal:select-avatar', async (_event) => {
      return await systemAPI.selectAvatar()
    })

    this.handleProtectedInternal('internal:select-image-file', async (_event) => {
      return await systemAPI.selectImageFile()
    })

    this.handleProtectedInternal('internal:select-search-wallpaper', async (_event) => {
      return await systemAPI.selectSearchWallpaper()
    })

    this.handleProtectedInternal('internal:set-theme', async (_event, theme: string) => {
      return await settingsAPI.setTheme(theme)
    })

    this.handleProtectedInternal(
      'internal:set-tray-icon-visible',
      async (_event, visible: boolean) => {
        return await windowAPI.setTrayIconVisible(visible)
      }
    )

    this.handleProtectedInternal('internal:get-window-material', (event) => {
      return getHostWindowMaterial(getPluginHostWindow(event.sender, this.mainWindow))
    })

    this.handleProtectedInternal(
      'internal:set-launch-at-login',
      async (_event, enabled: boolean) => {
        return await settingsAPI.setLaunchAtLogin(enabled)
      }
    )

    this.handleProtectedInternal('internal:get-launch-at-login', async (_event) => {
      return await settingsAPI.getLaunchAtLogin()
    })

    // 设置代理配置
    this.handleProtectedInternal(
      'internal:set-proxy-config',
      async (_event, config: { enabled: boolean; url: string }) => {
        return await settingsAPI.setProxyConfig(config)
      }
    )

    // 通知主渲染进程更新搜索框提示文字
    this.handleProtectedInternal(
      'internal:update-placeholder',
      async (_event, placeholder: string) => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-placeholder', placeholder)
        return { success: true }
      }
    )

    // 通知主渲染进程更新头像
    this.handleProtectedInternal('internal:update-avatar', async (_event, avatar: string) => {
      // 广播到主渲染进程
      this.mainWindow?.webContents.send('update-avatar', avatar)

      // 广播到超级面板窗口
      superPanelManager.broadcastToSuperPanel('update-avatar', avatar)

      return { success: true }
    })

    // 主搜索壁纸只属于宿主搜索视图，不向超级面板或分离窗口广播。
    this.handleProtectedInternal(
      'internal:update-search-wallpaper',
      async (_event, wallpaper: SearchWallpaperConfig | null) => {
        // 在跨进程边界再次规范化，避免无效路径配置进入主渲染进程。
        const normalizedWallpaper = normalizeSearchWallpaperConfig(wallpaper)
        this.mainWindow?.webContents.send('update-search-wallpaper', normalizedWallpaper)
        return { success: true }
      }
    )

    // 通知主渲染进程更新自动粘贴配置
    this.handleProtectedInternal(
      'internal:update-auto-paste',
      async (_event, autoPaste: string) => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-auto-paste', autoPaste)
        return { success: true }
      }
    )

    // 通知主渲染进程更新自动清空配置
    this.handleProtectedInternal(
      'internal:update-auto-clear',
      async (_event, autoClear: string) => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-auto-clear', autoClear)
        return { success: true }
      }
    )

    // 更新自动返回搜索配置（直接通知主进程）
    this.handleProtectedInternal(
      'internal:update-auto-back-to-search',
      async (_event, autoBackToSearch: string) => {
        // 直接通知 windowManager 更新配置
        await windowAPI.updateAutoBackToSearch(autoBackToSearch)
        return { success: true }
      }
    )

    this.handleProtectedInternal(
      'internal:update-hide-main-window-on-plugin-esc',
      async (_event, enabled: boolean) => {
        const hideMainWindowOnPluginEsc = enabled === true
        // 主渲染层处理顶部栏获得焦点时的 ESC，插件 WebContents 路径由主进程读取持久化配置。
        this.mainWindow?.webContents.send(
          'update-hide-main-window-on-plugin-esc',
          hideMainWindowOnPluginEsc
        )
        if (hideMainWindowOnPluginEsc) {
          // 直接隐藏后必须立即退出插件，保证下次呼出显示搜索页。
          await windowAPI.updateAutoBackToSearch('immediately')
        }
        return { success: true }
      }
    )

    // 更新窗口呼出位置策略（直接通知主进程）
    this.handleProtectedInternal(
      'internal:update-window-position-strategy',
      async (_event, strategy: string) => {
        await windowAPI.updateWindowPositionStrategy(strategy)
        return { success: true }
      }
    )

    // 通知主渲染进程更新显示最近使用配置
    this.handleProtectedInternal(
      'internal:update-show-recent-in-search',
      async (_event, showRecentInSearch: boolean) => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-show-recent-in-search', showRecentInSearch)
        return { success: true }
      }
    )

    // 通知主渲染进程更新匹配推荐配置
    this.handleProtectedInternal(
      'internal:update-match-recommendation',
      async (_event, showMatchRecommendation: boolean) => {
        this.mainWindow?.webContents.send('update-match-recommendation', showMatchRecommendation)
        return { success: true }
      }
    )

    // 通知主渲染进程更新最近使用行数
    this.handleProtectedInternal('internal:update-recent-rows', async (_event, rows: number) => {
      // 广播到主渲染进程
      this.mainWindow?.webContents.send('update-recent-rows', rows)
      return { success: true }
    })

    // 通知主渲染进程更新固定栏行数
    this.handleProtectedInternal('internal:update-pinned-rows', async (_event, rows: number) => {
      // 广播到主渲染进程
      this.mainWindow?.webContents.send('update-pinned-rows', rows)
      return { success: true }
    })

    // 通知主渲染进程更新搜索框模式
    this.handleProtectedInternal('internal:update-search-mode', async (_event, mode: string) => {
      // 广播到主渲染进程
      this.mainWindow?.webContents.send('update-search-mode', mode)
      return { success: true }
    })

    // 通知主渲染进程更新 Tab 键目标指令
    this.handleProtectedInternal('internal:update-tab-target', async (_event, target: string) => {
      // 广播到主渲染进程
      this.mainWindow?.webContents.send('update-tab-target', target)
      return { success: true }
    })

    // 通知主渲染进程更新 Tab 键功能配置
    this.handleProtectedInternal(
      'internal:update-tab-key-function',
      async (_event, mode: 'navigate' | 'target-command') => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-tab-key-function', mode)
        return { success: true }
      }
    )

    // 通知主渲染进程更新空格打开指令配置
    this.handleProtectedInternal(
      'internal:update-space-open-command',
      async (_event, enabled: boolean) => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-space-open-command', enabled)
        return { success: true }
      }
    )

    // 通知主渲染进程更新悬浮球双击目标指令
    this.handleProtectedInternal(
      'internal:update-floating-ball-double-click-command',
      async (_event, command: string) => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-floating-ball-double-click-command', command)
        // 同步更新 floatingBallManager 的双击命令，使其立即生效
        floatingBallManager.setDoubleClickCommand(command)
        return { success: true }
      }
    )

    // 通知主渲染进程更新本地应用搜索配置
    this.handleProtectedInternal(
      'internal:update-local-app-search',
      async (_event, enabled: boolean) => {
        // 更新 commandsAPI 中的配置
        commandsAPI.setLocalAppSearch(enabled)
        return { success: true }
      }
    )

    this.handleProtectedInternal(
      'internal:show-glass-context-menu',
      /**
       * 以插件视图为调用方打开独立菜单。
       * @param event 调用菜单的插件 IPC 事件。
       * @param items 可跨进程传输的菜单条目。
       * @param options 可选的锚点或屏幕坐标。
       * @returns 选中的菜单项 ID，取消时为 null。
       * @throws 调用方没有此内部 API 的权限时抛出权限错误。
       */
      async (event, items: GlassContextMenuItem[], options?: GlassContextMenuShowOptions) => {
        // 通过内部通道授权后才允许菜单接管窗口焦点。
        return floatingOverlayWindowManager.showMenu(event.sender, items, options)
      }
    )
    this.handleProtectedInternal(
      'internal:close-glass-context-menu',
      /**
       * 关闭该插件视图打开的独立菜单。
       * @param event 调用方的 IPC 事件。
       * @returns 找到并关闭该调用方的菜单时为 true。
       * @throws 调用方没有此内部 API 的权限时抛出权限错误。
       */
      (event) => {
        // 内部通道先鉴权，再由浮层管理器校验菜单归属。
        return floatingOverlayWindowManager.closeMenu(event.sender)
      }
    )
    this.handleProtectedInternal(
      'internal:floating-popover-open',
      /**
       * 以插件视图为调用方打开通用浮层。
       * @param event 调用方的 IPC 事件。
       * @param request 本次浮层请求。
       * @returns 请求是否已接受。
       * @throws 调用方未获授权时抛出 PermissionDeniedError。
       */
      (event, request: FloatingPopoverOpenRequest) => {
        // 与独立菜单共用内部权限规则，按注册通道鉴权。
        return floatingOverlayWindowManager.openPopover(event.sender, request)
      }
    )
    this.handleProtectedInternal(
      'internal:floating-popover-sync',
      /**
       * 同步插件视图所持有会话的浮层载荷。
       * @param event 调用方的 IPC 事件。
       * @param sessionId 调用方会话 ID。
       * @param payload 更新后的浮层载荷。
       * @param anchor 可选的调用方视口锚点。
       * @returns 当前调用方会话是否接收了更新。
       * @throws 调用方未获授权时抛出 PermissionDeniedError。
       */
      (
        event,
        sessionId: string,
        payload: FloatingPopoverPayload,
        anchor?: FloatingPopoverAnchor
      ) => {
        return floatingOverlayWindowManager.syncPopover(event.sender, sessionId, payload, anchor)
      }
    )
    this.handleProtectedInternal(
      'internal:floating-popover-close',
      /**
       * 关闭当前插件视图持有的浮层会话。
       * @param event 调用方的 IPC 事件。
       * @param sessionId 调用方会话 ID。
       * @returns 当前调用方会话是否已关闭。
       * @throws 调用方未获授权时抛出 PermissionDeniedError。
       */
      (event, sessionId: string) => {
        return floatingOverlayWindowManager.closePopover(event.sender, sessionId)
      }
    )

    // 通知主渲染进程更新主题色
    this.handleProtectedInternal(
      'internal:update-primary-color',
      /**
       * 校验设置页权限并发布主题色变更。
       * @param _event 发起更新的 IPC 事件。
       * @param primaryColor 主题色名称。
       * @param customColor 自定义主题色。
       * @returns 发布成功结果的 Promise。
       * @throws 调用方无权更新主题色时拒绝请求。
       */
      async (_event, primaryColor: string, customColor?: string) => {
        // 通过主窗口的广播入口，让打开的独立窗口收到同一次更新。
        windowManager.broadcastPrimaryColor(primaryColor, customColor)

        return { success: true }
      }
    )

    // 通知主渲染进程更新亚克力透明度
    this.handleProtectedInternal(
      'internal:update-acrylic-opacity',
      async (_event, lightOpacity: number, darkOpacity: number) => {
        // 广播到主渲染进程
        this.mainWindow?.webContents.send('update-acrylic-opacity', { lightOpacity, darkOpacity })

        // 广播到所有分离窗口
        detachedWindowManager.broadcastToAllWindows('update-acrylic-opacity', {
          lightOpacity,
          darkOpacity
        })

        return { success: true }
      }
    )

    // 同步通道同样登记到注册表，保持通道清单完整
    registerInternalApiChannel('internal:get-platform')
    ipcMain.on('internal:get-platform', (event) => {
      if (!requireInternalPlugin(this.pluginManager, event, 'internal:get-platform')) {
        event.returnValue = null
        return
      }
      event.returnValue = process.platform
    })

    // ==================== 应用更新 API ====================
    this.handleProtectedInternal('internal:updater-check-update', async (_event) => {
      return await updaterAPI.checkUpdate()
    })

    this.handleProtectedInternal('internal:updater-start-update', async (_event) => {
      return await updaterAPI.startUpdate()
    })

    this.handleProtectedInternal(
      'internal:updater-set-auto-check',
      async (_event, enabled: boolean) => {
        updaterAPI.setAutoCheck(enabled)
        return { success: true }
      }
    )

    // ==================== 其他 API ====================
    this.handleProtectedInternal('internal:reveal-in-finder', async (_event, path: string) => {
      return await systemAPI.revealInFinder(path)
    })

    // 通知主渲染进程禁用指令列表已更改
    this.handleProtectedInternal('internal:notify-disabled-commands-changed', async (_event) => {
      this.mainWindow?.webContents.send('disabled-commands-changed')
      return { success: true }
    })

    // 通知主渲染进程插件列表已更改：失效指令缓存并刷新已安装列表与搜索索引
    this.handleProtectedInternal('internal:notify-plugins-changed', async (_event) => {
      pluginsAPI.notifyPluginsChanged()
      return { success: true }
    })

    // 采纳已存在于插件目录的实体并登记到注册表（同名已注册时为 no-op）
    this.handleProtectedInternal(
      'internal:adopt-plugin-entity',
      async (_event, entityPath: string) => {
        return await pluginsAPI.installer.adoptExistingEntity(entityPath)
      }
    )

    // 固定指令到搜索窗口
    this.handleProtectedInternal('internal:pin-app', async (_event, app: any) => {
      return commandsAPI.pinApp(app)
    })

    // 取消固定指令
    this.handleProtectedInternal(
      'internal:unpin-app',
      async (_event, appPath: string, featureCode?: string, name?: string) => {
        return commandsAPI.unpinApp(appPath, featureCode, name)
      }
    )

    // ==================== 超级面板 API ====================
    this.handleProtectedInternal(
      'internal:update-super-panel-config',
      async (_event, config: Record<string, unknown>) => {
        const sanitized: Record<string, boolean | string | number> = {}
        if (typeof config?.enabled === 'boolean') sanitized.enabled = config.enabled
        if (typeof config?.mouseButton === 'string') sanitized.mouseButton = config.mouseButton
        if (typeof config?.longPressMs === 'number' && Number.isFinite(config.longPressMs))
          sanitized.longPressMs = config.longPressMs

        // 先转发给运行时管理器，再回写 settings-general 保持运行时与持久化配置一致。
        superPanelManager.updateConfig(sanitized)
        const stored: Record<string, unknown> = {}
        if (sanitized.enabled !== undefined) stored.superPanelEnabled = sanitized.enabled
        if (sanitized.mouseButton !== undefined)
          stored.superPanelMouseButton = sanitized.mouseButton
        if (sanitized.longPressMs !== undefined)
          stored.superPanelLongPressMs = sanitized.longPressMs
        if (Object.keys(stored).length > 0) {
          const settings = databaseAPI.dbGet('settings-general') || {}
          databaseAPI.dbPut('settings-general', { ...settings, ...stored })
        }
        return { success: true }
      }
    )

    this.handleProtectedInternal('internal:get-super-panel-state', async (_event) => {
      return superPanelManager.getPanelItems()
    })

    this.handleProtectedInternal(
      'internal:mutate-super-panel-pinned',
      async (_event, operation) => {
        const result = superPanelManager.mutatePanel(operation)
        if (result.success) {
          // 设置页内的其他视图同步刷新；主渲染进程由管理器通知。
          this.pluginManager?.broadcastToPluginWebContents('super-panel-pinned-changed')
        }
        return result
      }
    )

    this.handleProtectedInternal(
      'internal:update-super-panel-blocked-apps',
      async (_event, blockedApps: Array<{ app: string; bundleId?: string; label?: string }>) => {
        superPanelManager.updateBlockedApps(blockedApps)
        return { success: true }
      }
    )

    this.handleProtectedInternal(
      'internal:update-wakeup-blacklist',
      async (_event, blacklist: Array<{ app: string; bundleId?: string; label?: string }>) => {
        windowManager.updateWakeupBlacklist(blacklist)
        return { success: true }
      }
    )

    this.handleProtectedInternal('internal:set-game-mode', async (_event, v: boolean) => {
      dndManager.manualEnabled = v
      windowManager.refreshTrayMenu()
      return { success: true }
    })

    this.handleProtectedInternal(
      'internal:set-ignore-hotkeys-on-fullscreen',
      async (_event, v: boolean) => {
        dndManager.setIgnoreOnFullscreen(v)
        return { success: true }
      }
    )

    this.handleProtectedInternal('internal:get-current-window-info', async (_event) => {
      return clipboardManager.getCurrentWindow()
    })

    // ==================== 超级面板翻译 API ====================
    this.handleProtectedInternal(
      'internal:update-super-panel-translate',
      async (_event, enabled: boolean) => {
        translationManager.updateEnabled(enabled)
        return { success: true }
      }
    )

    this.handleProtectedInternal('internal:get-translation-status', async (_event) => {
      return translationManager.getStatus()
    })

    // ==================== 图片分析 API ====================
    this.handleProtectedInternal('internal:analyze-image', async (_event, imagePath: string) => {
      return await analyzeImage(imagePath)
    })

    // ==================== 调试日志 API ====================
    this.handleProtectedInternal('internal:log-enable', async (event) => {
      logCollector.enable(event.sender)
      // 联动原生层日志：调试控制台开启后原生日志才写入临时目录
      NativeLogger.setEnabled(true)
      return { success: true }
    })

    this.handleProtectedInternal('internal:log-disable', async (event) => {
      logCollector.disable(event.sender)
      // 联动原生层日志：调试控制台关闭后停止向临时目录写入
      NativeLogger.setEnabled(false)
      return { success: true }
    })

    this.handleProtectedInternal('internal:log-get-buffer', async (_event) => {
      return logCollector.getBufferedLogs()
    })

    this.handleProtectedInternal('internal:log-is-enabled', async (_event) => {
      return logCollector.isEnabled()
    })

    this.handleProtectedInternal('internal:log-subscribe', async (event) => {
      logCollector.addSubscriber(event.sender)
      return { success: true }
    })

    // ==================== HTTP 服务 API ====================
    this.handleProtectedInternal('internal:http-server-get-config', async (_event) => {
      try {
        const config = httpServer.getConfig()
        return { success: true, config }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '获取配置失败'
        }
      }
    })

    this.handleProtectedInternal(
      'internal:http-server-save-config',
      /**
       * 保存 HTTP 服务配置并等待服务应用启停状态。
       * @param _event 发起保存的 IPC 事件。
       * @param config 待保存的服务配置。
       * @returns 保存及启动结果，失败时附带原因。
       * @throws 调用方未获授权时拒绝请求。
       */
      async (_event, config: { enabled: boolean; port: number; apiKey: string }) => {
        try {
          const savedConfig = await httpServer.saveConfig(config)

          // 等待实际绑定结果，再向设置页返回成功。
          if (savedConfig.enabled) {
            await httpServer.start()
          } else {
            httpServer.stop()
          }

          return { success: true, config: savedConfig }
        } catch (error: unknown) {
          return {
            success: false,
            error: error instanceof Error ? error.message : '保存配置失败'
          }
        }
      }
    )

    this.handleProtectedInternal('internal:http-server-regenerate-key', async (_event) => {
      try {
        const newKey = httpServer.generateApiKey()
        await httpServer.saveConfig({ apiKey: newKey })
        return { success: true, apiKey: newKey }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '重新生成密钥失败'
        }
      }
    })

    this.handleProtectedInternal('internal:http-server-status', async (_event) => {
      return { success: true, running: httpServer.isRunning() }
    })

    // ==================== MCP 服务 API ====================
    this.handleProtectedInternal('internal:mcp-server-get-config', async (_event) => {
      try {
        // 读取当前 MCP 服务配置；缺失 API Key 时会在 getConfig 内补齐。
        const config = mcpServer.getConfig()
        return { success: true, config }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '获取配置失败'
        }
      }
    })

    this.handleProtectedInternal(
      'internal:mcp-server-save-config',
      /**
       * 保存 MCP 服务配置并等待服务应用启停状态。
       * @param _event 发起保存的 IPC 事件。
       * @param config 待保存的服务配置。
       * @returns 保存及启动结果，失败时附带原因。
       * @throws 调用方未获授权时拒绝请求。
       */
      async (_event, config: { enabled: boolean; port: number; apiKey: string }) => {
        try {
          const savedConfig = await mcpServer.saveConfig(config)

          // 等待实际绑定结果，再向设置页返回成功。
          if (savedConfig.enabled) {
            await mcpServer.start()
          } else {
            mcpServer.stop()
          }

          return { success: true, config: savedConfig }
        } catch (error: unknown) {
          return {
            success: false,
            error: error instanceof Error ? error.message : '保存配置失败'
          }
        }
      }
    )

    this.handleProtectedInternal('internal:mcp-server-regenerate-key', async (_event) => {
      try {
        // 仅更新密钥，不直接改动启停状态，由现有服务继续使用新配置。
        const newKey = mcpServer.generateApiKey()
        await mcpServer.saveConfig({ apiKey: newKey })
        return { success: true, apiKey: newKey }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '重新生成密钥失败'
        }
      }
    })

    // 查询 MCP 服务运行状态
    this.handleProtectedInternal('internal:mcp-server-status', async (_event) => {
      return { success: true, running: mcpServer.isRunning() }
    })

    // 获取所有已安装插件中声明的 MCP 工具列表
    this.handleProtectedInternal('internal:mcp-server-tools', async (_event) => {
      return {
        success: true,
        // 返回所有已安装插件声明的工具，供设置页展示与调试。
        data: pluginToolsAPI.getAllDeclaredToolEntries()
      }
    })
  }
}

export default new InternalPluginAPI()
