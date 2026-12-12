import { Notification, powerMonitor } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import databaseAPI from '../../api/shared/database'
import pluginsAPI from '../../api/renderer/plugins'
import { storageManager } from '../lmdb/lmdbInstance'
import { getCommandService } from '../commands/runtime'
import { isPowerCommand } from '../../../shared/scheduledTasks'
import { HOST_STORAGE_KEYS, toHostDocId } from '../../../shared/storageKeys'
import { ScheduledTaskService } from './service'

let service: ScheduledTaskService | undefined
let onResume: (() => void) | undefined
let stopWatchingPlugins: (() => void) | undefined

/**
 * 从当前安装记录解析任务所属插件，升级后自动使用新路径。
 * @param pluginName 调用方已认证的插件名
 * @returns 插件信息或不可用原因
 */
export function resolveScheduledPlugin(
  pluginName: string
): { path: string; pluginTitle: string } | { error: string } {
  const installed = databaseAPI.dbGet(HOST_STORAGE_KEYS.plugins)
  const plugin = Array.isArray(installed) && installed.find((item) => item?.name === pluginName)
  if (!plugin?.path) return { error: '插件已卸载' }
  if (pluginsAPI.isPluginDisabled(plugin.path)) return { error: '插件已禁用' }
  return {
    path: plugin.path,
    pluginTitle: plugin.title || pluginName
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
      const installed = resolveScheduledPlugin(plugin.pluginName)
      if ('error' in installed) return { success: false, error: installed.error }
      if (!pluginManager) return { success: false, error: '插件运行时尚未就绪' }
      const complete = await pluginManager.runScheduledTask(
        installed.path,
        task.id,
        {
          code: plugin.key,
          title: task.name,
          scheduledAt
        },
        () => {
          const current = resolveScheduledPlugin(plugin.pluginName)
          return !('error' in current) && current.path === installed.path
        }
      )
      return complete ? { success: true } : 'busy'
    },
    pluginUnavailable: (target) => {
      const installed = resolveScheduledPlugin(target.pluginName)
      return 'error' in installed ? installed.error : undefined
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
  // 插件卸载或禁用后立即更新任务可用状态。
  const onDeviceChange = ({ docId }: { docId: string }): void => {
    if (pluginKeys.has(docId)) started.refreshPluginTasks()
  }
  deviceDb.on('local-change', onDeviceChange)
  stopWatchingPlugins = () => {
    deviceDb.removeListener('local-change', onDeviceChange)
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
