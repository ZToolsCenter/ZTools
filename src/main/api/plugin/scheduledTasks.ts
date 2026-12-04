import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import windowManager from '../../managers/windowManager'
import {
  getScheduledTaskService,
  resolveScheduledPluginFeature
} from '../../core/scheduledTasks/runtime'
import type {
  CreatePluginScheduledTask,
  CreatePluginScheduledTaskResult
} from '../../../shared/scheduledTasks'
import { getPluginHostWindow } from './pluginHostWindow'
import { showScheduledTaskRequest } from './scheduledTaskRequestDialog'

/**
 * 开放按插件隔离的定时任务 API。
 * @param getMainWindow 获取当前主窗口
 * @param manager 插件管理器
 * @returns 无返回值
 */
export function registerPluginScheduledTasks(
  getMainWindow: () => BrowserWindow | null,
  manager: PluginManager
): void {
  /**
   * 只识别插件的主框架，使用宿主记录的运行时标识。
   * @param event 插件发起的请求
   * @returns 已识别的插件信息或 null
   */
  function caller(
    event: IpcMainInvokeEvent
  ): ReturnType<PluginManager['getPluginInfoByWebContents']> {
    if (
      event.sender.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      return null
    }
    return manager.getPluginInfoByWebContents(event.sender)
  }

  ipcMain.handle(
    'plugin:scheduled-tasks:create',
    async (event, options: CreatePluginScheduledTask): Promise<CreatePluginScheduledTaskResult> => {
      const plugin = caller(event)
      if (!plugin) return { success: false, reason: 'unavailable', error: '无法识别调用插件' }
      const key = typeof options?.key === 'string' ? options.key.trim() : ''
      const featureCode = typeof options?.featureCode === 'string' ? options.featureCode.trim() : ''
      if (!key || !featureCode)
        return { success: false, reason: 'invalid', error: '缺少任务标识或功能代码' }
      const feature = resolveScheduledPluginFeature(plugin.name, featureCode)
      if ('error' in feature || feature.path !== plugin.path) {
        return { success: false, reason: 'unavailable', error: '该插件功能不可用' }
      }
      return getScheduledTaskService().createPluginTask(
        {
          pluginName: plugin.name,
          pluginTitle: feature.pluginTitle,
          featureTitle: feature.featureTitle,
          key,
          featureCode
        },
        options,
        async (task, nextRunAt) => {
          // 在弹窗前确认功能已注册，防止把普通界面或失效调用写入调度器。
          if (!(await manager.hasScheduledFeature(event.sender, featureCode))) {
            throw new Error('定时任务需要注册无界面功能（mode: none）')
          }
          if (!caller(event)) return false
          const timezone = task.schedule.kind === 'cron' ? task.schedule.timezone : undefined
          const time = new Date(nextRunAt).toLocaleString('zh-CN', { timeZone: timezone })
          const anchor = getPluginHostWindow(event.sender, getMainWindow())
          const confirmed = await windowManager.withBlurHideSuppressed(() =>
            showScheduledTaskRequest(anchor, event.sender, {
              pluginTitle: feature.pluginTitle,
              taskName: task.name,
              featureTitle: feature.featureTitle,
              rule: describeRequestedSchedule(task.schedule),
              nextRun: `${time}（${timezone || '设备时区'}）`,
              catchUp: task.catchUp
            })
          )
          // 页面在等待用户确认期间关闭或更换时，废弃旧请求。
          const current = caller(event)
          return confirmed && current?.name === plugin.name && current.path === plugin.path
        }
      )
    }
  )
  ipcMain.handle('plugin:scheduled-tasks:list', (event) => {
    const plugin = caller(event)
    return plugin ? getScheduledTaskService().listPluginTasks(plugin.name) : []
  })
  ipcMain.handle('plugin:scheduled-tasks:remove', (event, taskId: string) => {
    const plugin = caller(event)
    return plugin
      ? getScheduledTaskService().removePluginTask(plugin.name, taskId)
      : { success: false, error: '任务不存在' }
  })
}

/**
 * 生成创建确认窗中的触发说明。
 * @param schedule 待保存的规则
 * @returns 规则说明
 */
function describeRequestedSchedule(schedule: CreatePluginScheduledTask['schedule']): string {
  switch (schedule.kind) {
    case 'once':
      return '仅运行一次'
    case 'daily':
      return `每天 ${schedule.time}`
    case 'weekly':
      return `每周${schedule.days.map((day) => '日一二三四五六'[day]).join('、')} ${schedule.time}`
    case 'interval':
      return `每 ${schedule.minutes} 分钟`
    case 'cron': {
      const { expression, timezone, startAt, endAt } = schedule
      const start =
        startAt === undefined
          ? ''
          : `，开始 ${new Date(startAt).toLocaleString('zh-CN', { timeZone: timezone })}`
      const end =
        endAt === undefined
          ? ''
          : `，结束 ${new Date(endAt).toLocaleString('zh-CN', { timeZone: timezone })}`
      return `Cron ${expression}${start}${end}`
    }
  }
}
