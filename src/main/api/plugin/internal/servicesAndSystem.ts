import logCollector from '../../../core/logCollector.js'
import { NativeLogger } from '../../../core/native/index.js'
import httpServer from '../../../core/httpServer.js'
import mcpServer from '../../../core/mcpServer.js'
import systemAPI from '../../renderer/system.js'
import pluginToolsAPI from '../tools'
import updaterAPI from '../../updater.js'
import { getScheduledTaskService } from '../../../core/scheduledTasks/runtime'
import {
  previewScheduledTask,
  type ScheduledTaskDraft,
  type ScheduledTaskSchedule
} from '@shared/scheduledTasks'
import type { InternalRegistrarContext } from './types'

/**
 * 注册定时任务、更新、调试日志及 HTTP / MCP 服务相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerServicesAndSystem(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  // ==================== 定时任务 API ====================
  handleProtectedInternal('internal:get-scheduled-tasks', async (_event) => {
    return getScheduledTaskService().list()
  })

  handleProtectedInternal(
    'internal:preview-scheduled-task',
    (_event, schedule: ScheduledTaskSchedule) => {
      return previewScheduledTask(schedule)
    }
  )

  handleProtectedInternal(
    'internal:save-scheduled-task',
    async (_event, draft: ScheduledTaskDraft) => {
      return await getScheduledTaskService().save(draft)
    }
  )

  handleProtectedInternal('internal:delete-scheduled-task', async (_event, id: string) => {
    return getScheduledTaskService().remove(id)
  })

  handleProtectedInternal('internal:run-scheduled-task', async (_event, id: string) => {
    return await getScheduledTaskService().runNow(id)
  })

  // ==================== 应用更新 API ====================
  handleProtectedInternal('internal:updater-check-update', async (_event) => {
    return await updaterAPI.checkUpdate()
  })

  handleProtectedInternal('internal:updater-start-update', async (_event) => {
    return await updaterAPI.startUpdate()
  })

  handleProtectedInternal('internal:updater-set-auto-check', async (_event, enabled: boolean) => {
    updaterAPI.setAutoCheck(enabled)
    return { success: true }
  })

  handleProtectedInternal('internal:reveal-in-finder', async (_event, path: string) => {
    return await systemAPI.revealInFinder(path)
  })

  // ==================== 调试日志 API ====================
  handleProtectedInternal('internal:log-enable', async (event) => {
    logCollector.enable(event.sender)
    // 联动原生层日志：调试控制台开启后原生日志才写入临时目录
    NativeLogger.setEnabled(true)
    return { success: true }
  })

  handleProtectedInternal('internal:log-disable', async (event) => {
    logCollector.disable(event.sender)
    // 联动原生层日志：调试控制台关闭后停止向临时目录写入
    NativeLogger.setEnabled(false)
    return { success: true }
  })

  handleProtectedInternal('internal:log-get-buffer', async (_event) => {
    return logCollector.getBufferedLogs()
  })

  handleProtectedInternal('internal:log-is-enabled', async (_event) => {
    return logCollector.isEnabled()
  })

  handleProtectedInternal('internal:log-subscribe', async (event) => {
    logCollector.addSubscriber(event.sender)
    return { success: true }
  })

  // ==================== HTTP 服务 API ====================
  handleProtectedInternal('internal:http-server-get-config', async (_event) => {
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

  handleProtectedInternal(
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

  handleProtectedInternal('internal:http-server-regenerate-key', async (_event) => {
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

  handleProtectedInternal('internal:http-server-status', async (_event) => {
    return { success: true, running: httpServer.isRunning() }
  })

  // ==================== MCP 服务 API ====================
  handleProtectedInternal('internal:mcp-server-get-config', async (_event) => {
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

  handleProtectedInternal(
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

  handleProtectedInternal('internal:mcp-server-regenerate-key', async (_event) => {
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
  handleProtectedInternal('internal:mcp-server-status', async (_event) => {
    return { success: true, running: mcpServer.isRunning() }
  })

  // 获取所有已安装插件中声明的 MCP 工具列表
  handleProtectedInternal('internal:mcp-server-tools', async (_event) => {
    return {
      success: true,
      // 返回所有已安装插件声明的工具，供设置页展示与调试。
      data: pluginToolsAPI.getAllDeclaredToolEntries()
    }
  })
}
