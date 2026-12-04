import { Notification, powerMonitor } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import databaseAPI from '../../api/shared/database'
import pluginsAPI from '../../api/renderer/plugins'
import { pluginFeatureAPI } from '../../api/plugin/feature'
import lmdbInstance, { storageManager } from '../lmdb/lmdbInstance'
import { getCommandService } from '../commands/runtime'
import { isPowerCommand } from '../../../shared/scheduledTasks'
import { HOST_STORAGE_KEYS, toHostDocId } from '../../../shared/storageKeys'
import { ScheduledTaskService } from './service'

let service: ScheduledTaskService | undefined
let onResume: (() => void) | undefined
let stopWatchingPlugins: (() => void) | undefined

/**
 * 从当前安装记录解析定时功能，升级后自动使用新路径。
 * @param pluginName 调用方已认证的插件名
 * @param featureCode 持久化的功能标识
 * @returns 功能信息或不可用原因
 */
export function resolveScheduledPluginFeature(
  pluginName: string,
  featureCode: string
): { path: string; pluginTitle: string; featureTitle: string } | { error: string } {
  const installed = databaseAPI.dbGet(HOST_STORAGE_KEYS.plugins)
  const plugin = Array.isArray(installed) && installed.find((item) => item?.name === pluginName)
  if (!plugin?.path) return { error: '插件已卸载' }
  if (pluginsAPI.isPluginDisabled(plugin.path)) return { error: '插件已禁用' }
  const feature = [
    ...(Array.isArray(plugin.features) ? plugin.features : []),
    ...pluginFeatureAPI.loadDynamicFeatures(pluginName)
  ].find((item) => item?.code === featureCode)
  if (!feature) return { error: '插件功能已不存在' }
  return {
    path: plugin.path,
    pluginTitle: plugin.title || pluginName,
    featureTitle: feature.explain || featureCode
  }
}

/**
 * 获取已初始化的定时任务服务。
 * @returns 共享服务
 * @throws 初始化前访问时抛错
 */
export function getScheduledTaskService(): ScheduledTaskService {
  if (!service) throw new Error('定时任务服务尚未初始化')
  return service
}

/**
 * 连接存储、指令服务和系统事件，并开始调度。
 * @param pluginManager 用于向设置页推送变更的插件管理器
 * @returns 已启动的服务
 */
export function startScheduledTasks(pluginManager: PluginManager | null): ScheduledTaskService {
  const started = new ScheduledTaskService({
    read: () => databaseAPI.dbGet(HOST_STORAGE_KEYS.scheduledTasks),
    write: (tasks) => {
      const result = databaseAPI.dbPut(HOST_STORAGE_KEYS.scheduledTasks, tasks)
      if (!result?.ok) throw new Error(result?.message || '保存定时任务失败')
    },
    execute: (target) =>
      getCommandService().execute('scheduled-task', { target, source: 'scheduled-task' }),
    executePlugin: async (task, scheduledAt) => {
      const plugin = task.plugin!
      const feature = resolveScheduledPluginFeature(plugin.pluginName, plugin.featureCode)
      if ('error' in feature) return { success: false, error: feature.error }
      if (!pluginManager) return { success: false, error: '插件运行时尚未就绪' }
      const complete = await pluginManager.runScheduledFeature(
        feature.path,
        {
          code: plugin.featureCode,
          type: 'text',
          payload: '',
          source: 'scheduled-task',
          taskId: task.id,
          taskKey: plugin.key,
          scheduledAt
        },
        () => {
          const current = resolveScheduledPluginFeature(plugin.pluginName, plugin.featureCode)
          return !('error' in current) && current.path === feature.path
        }
      )
      return complete ? { success: true } : 'busy'
    },
    pluginUnavailable: (target) => {
      const feature = resolveScheduledPluginFeature(target.pluginName, target.featureCode)
      return 'error' in feature ? feature.error : undefined
    },
    isPowerTarget: async (target) =>
      (await getCommandService().getTargetCandidates(target)).some(isPowerCommand),
    notifyFailure: (task, error) => {
      if (!Notification.isSupported()) return
      new Notification({
        title: `定时任务运行失败：${task.name || task.target}`,
        body: error
      }).show()
    },
    changed: () =>
      pluginManager?.getPluginWebContentsByName('setting')?.send('scheduled-tasks-changed')
  })
  service = started
  started.start()
  // 休眠期间定时器不走，唤醒后立即检查，避免最多再等一个定时器周期。
  onResume = () => started.check()
  powerMonitor.on('resume', onResume)
  const deviceDb = storageManager.getDeviceDb()
  const pluginKeys = new Set([
    toHostDocId(HOST_STORAGE_KEYS.plugins),
    toHostDocId(HOST_STORAGE_KEYS.disabledPlugins)
  ])
  // 插件卸载、禁用或动态功能移除后立刻刷新设置列表。
  const onDeviceChange = ({ docId }: { docId: string }): void => {
    if (pluginKeys.has(docId)) started.refreshPluginTasks()
  }
  const onPluginChange = ({ docId }: { docId: string }): void => {
    if (docId.startsWith('PLUGIN/') && docId.endsWith('/dynamic-features'))
      started.refreshPluginTasks()
  }
  deviceDb.on('local-change', onDeviceChange)
  lmdbInstance.on('change', onPluginChange)
  stopWatchingPlugins = () => {
    deviceDb.removeListener('local-change', onDeviceChange)
    lmdbInstance.removeListener('change', onPluginChange)
  }
  return started
}

/**
 * 停止调度并释放系统事件监听。
 * @returns 无返回值
 */
export function stopScheduledTasks(): void {
  service?.stop()
  if (onResume) powerMonitor.removeListener('resume', onResume)
  onResume = undefined
  stopWatchingPlugins?.()
  stopWatchingPlugins = undefined
}
