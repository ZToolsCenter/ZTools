import { dialog, type WebContents } from 'electron'
import windowManager from '../../../managers/windowManager.js'
import detachedWindowManager from '../../../core/detachedWindowManager.js'
import pluginsAPI from '../../renderer/plugins.js'
import type { DeletePluginOptions } from '../../renderer/plugins'
import { promises as fs } from 'fs'
import databaseAPI from '../../shared/database'
import type { InternalRegistrarContext } from './types'

/**
 * 注册插件安装开发、插件数据与运行状态相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerPlugins(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  /**
   * 判断是否应为设置插件补全已安装插件的平台。
   * @param sender 发起列表读取的 WebContents。
   * @returns 调用方是否为内置设置插件。
   */
  const shouldReadManifestPlatform = (sender: WebContents): boolean => {
    // 保留现有通道权限，仅为设置插件调用增加磁盘读取。
    const caller = context.getPluginManager()?.getInternalApiCallerInfo(sender)
    return caller?.name === 'setting' && caller.isBundledInternal
  }

  // ==================== 插件管理 API ====================
  handleProtectedInternal('internal:get-plugins', async (event) => {
    return await pluginsAPI.getPlugins(shouldReadManifestPlatform(event.sender))
  })

  handleProtectedInternal('internal:get-disabled-plugins', async (_event) => {
    return pluginsAPI.getDisabledPlugins()
  })

  handleProtectedInternal(
    'internal:set-plugin-disabled',
    async (_event, pluginPath: string, disabled: boolean) => {
      return await pluginsAPI.setPluginDisabled(pluginPath, disabled)
    }
  )

  handleProtectedInternal('internal:get-all-plugins', async (event) => {
    return await pluginsAPI.getAllPlugins(shouldReadManifestPlatform(event.sender))
  })

  handleProtectedInternal(
    'internal:set-plugin-main-push-enabled',
    async (_event, pluginName: string, enabled: boolean) => {
      return await pluginsAPI.setPluginMainPushEnabled(pluginName, enabled)
    }
  )

  handleProtectedInternal('internal:select-plugin-file', async (_event) => {
    return await pluginsAPI.installer.selectPluginFile()
  })

  handleProtectedInternal('internal:import-plugin', async (_event) => {
    return await pluginsAPI.installer.importPlugin()
  })

  handleProtectedInternal('internal:read-plugin-info-from-zpx', async (_event, zpxPath: string) => {
    return await pluginsAPI.installer.readPluginInfoFromZpx(zpxPath)
  })

  handleProtectedInternal('internal:install-plugin-from-path', async (_event, zpxPath: string) => {
    return await pluginsAPI.installer.installPluginFromPath(zpxPath)
  })

  handleProtectedInternal('internal:import-dev-plugin', async (_event, pluginJsonPath?: string) => {
    return await pluginsAPI.devProjects.importDevPlugin(pluginJsonPath)
  })

  handleProtectedInternal(
    'internal:update-dev-project-meta',
    async (
      _event,
      projectName: string,
      meta: { title?: string; description?: string; platform?: string[]; author?: string }
    ) => {
      return await pluginsAPI.devProjects.updateDevProjectMeta(projectName, meta)
    }
  )

  handleProtectedInternal(
    'internal:upsert-dev-project-by-config-path',
    async (_event, pluginJsonPath: string) => {
      return await pluginsAPI.devProjects.upsertDevProjectByConfigPath(pluginJsonPath)
    }
  )

  handleProtectedInternal('internal:get-dev-projects', async (_event) => {
    return await pluginsAPI.devProjects.getDevProjects()
  })

  handleProtectedInternal(
    'internal:update-dev-projects-order',
    async (_event, pluginNames: string[]) => {
      return await pluginsAPI.devProjects.updateDevProjectsOrder(pluginNames)
    }
  )

  handleProtectedInternal('internal:remove-dev-project', async (_event, pluginName: string) => {
    return await pluginsAPI.devProjects.removeDevProject(pluginName)
  })

  handleProtectedInternal('internal:install-dev-plugin', async (_event, pluginName: string) => {
    return await pluginsAPI.devProjects.installDevPlugin(pluginName)
  })

  handleProtectedInternal('internal:uninstall-dev-plugin', async (_event, pluginName: string) => {
    return await pluginsAPI.devProjects.uninstallDevPlugin(pluginName)
  })

  handleProtectedInternal('internal:validate-dev-project', async (_event, pluginName: string) => {
    return await pluginsAPI.devProjects.validateDevProject(pluginName)
  })

  handleProtectedInternal(
    'internal:select-dev-project-config',
    async (_event, pluginName: string, configPath?: string) => {
      return await pluginsAPI.devProjects.selectDevProjectConfig(pluginName, configPath)
    }
  )

  handleProtectedInternal(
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

  handleProtectedInternal(
    'internal:delete-plugin',
    async (_event, pluginPath: string, options?: DeletePluginOptions) => {
      return await pluginsAPI.deletePlugin(pluginPath, options)
    }
  )

  handleProtectedInternal('internal:get-running-plugins', async (_event) => {
    return pluginsAPI.getRunningPlugins()
  })

  handleProtectedInternal('internal:kill-plugin', async (_event, pluginPath: string) => {
    return pluginsAPI.killPlugin(pluginPath)
  })

  handleProtectedInternal(
    'internal:get-plugin-readme',
    async (_event, pluginPathOrName: string, pluginName?: string) => {
      return await pluginsAPI.getPluginReadme(pluginPathOrName, pluginName)
    }
  )

  handleProtectedInternal(
    'internal:get-plugin-release-history',
    async (_event, pluginName: string, offset?: number) => {
      return await pluginsAPI.market.fetchReleaseHistory(pluginName, offset)
    }
  )

  handleProtectedInternal('internal:get-plugin-doc-keys', async (_event, pluginName: string) => {
    return await databaseAPI.getPluginDocKeys(pluginName)
  })

  handleProtectedInternal(
    'internal:get-plugin-doc',
    async (_event, pluginName: string, docKey: string) => {
      return await databaseAPI.getPluginDoc(pluginName, docKey)
    }
  )

  handleProtectedInternal(
    'internal:delete-plugin-doc',
    async (_event, pluginName: string, docKey: string) => {
      return await databaseAPI.deletePluginDoc(pluginName, docKey)
    }
  )

  handleProtectedInternal(
    'internal:export-plugin-doc',
    async (event, pluginName: string, docKey: string) => {
      const result = await databaseAPI.getPluginDoc(pluginName, docKey)
      if (!result.success) return result

      const targetWindow =
        detachedWindowManager.getWindowByPluginWebContents(event.sender.id) ||
        context.getMainWindow()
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

  handleProtectedInternal('internal:get-plugin-data-stats', async (_event) => {
    return await databaseAPI.getPluginDataStats()
  })

  handleProtectedInternal('internal:clear-plugin-data', async (_event, pluginName: string) => {
    return await databaseAPI.clearPluginData(pluginName)
  })

  handleProtectedInternal('internal:export-all-plugins', async (_event) => {
    return await pluginsAPI.installer.exportAllPlugins()
  })

  handleProtectedInternal('internal:get-plugin-memory-info', async (_event, pluginPath: string) => {
    try {
      const memoryInfo = await context.getPluginManager()?.getPluginMemoryInfo(pluginPath)
      return { success: true, data: memoryInfo }
    } catch (error: unknown) {
      console.error('[Internal API] 获取内存信息失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '获取失败' }
    }
  })

  // 通知主渲染进程插件列表已更改：失效指令缓存并刷新已安装列表与搜索索引
  handleProtectedInternal('internal:notify-plugins-changed', async (_event) => {
    pluginsAPI.notifyPluginsChanged()
    return { success: true }
  })

  // 采纳已存在于插件目录的实体并登记到注册表（同名已注册时为 no-op）
  handleProtectedInternal('internal:adopt-plugin-entity', async (_event, entityPath: string) => {
    return await pluginsAPI.installer.adoptExistingEntity(entityPath)
  })
}
