import { app, type IpcMainInvokeEvent } from 'electron'
import windowManager from '../../../managers/windowManager.js'
import commandsAPI from '../../renderer/commands.js'
import databaseAPI from '../../shared/database'
import {
  COMMAND_ALIASES_KEY,
  normalizeCommandAliases,
  type CommandAliasStore
} from '@shared/commandShared'
import { normalizeSearchPreferences } from '@shared/searchPreferences'
import type { InternalRegistrarContext } from './types'

/**
 * 注册应用启动、指令目录、搜索与固定项相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerCommandsAndApps(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  // ==================== 应用启动 API ====================
  handleProtectedInternal('internal:launch', async (_event, options: any) => {
    console.log('[Internal] 启动应用', options)
    return await commandsAPI.launch(options)
  })

  handleProtectedInternal('internal:quit-app', async (_event) => {
    // 与托盘「退出」一致：设置退出标志后再 quit，否则 before-quit 会阻止并只隐藏窗口
    windowManager.setQuitting(true)
    app.quit()
    return { success: true }
  })

  // ==================== 指令管理 API ====================
  handleProtectedInternal('internal:get-commands', (_event) => {
    // 读取设置页目标所用的原始指令目录，由数据变更通知触发目录更新。
    return commandsAPI.getCommands()
  })

  handleProtectedInternal(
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
        context.getMainWindow()?.webContents.send('command-aliases-changed')
        console.log('[Internal] 已通知主窗口按当前缓存刷新 alias 搜索索引')

        return { success: true }
      } catch (error) {
        console.error('[Internal] 更新指令别名失败:', error)
        throw error
      }
    }
  )

  // 通知主渲染进程更新显示最近使用配置
  handleProtectedInternal(
    'internal:update-show-recent-in-search',
    async (_event, showRecentInSearch: boolean) => {
      // 广播到主渲染进程
      context.getMainWindow()?.webContents.send('update-show-recent-in-search', showRecentInSearch)
      return { success: true }
    }
  )

  // 通知主渲染进程更新匹配推荐配置
  handleProtectedInternal(
    'internal:update-match-recommendation',
    async (_event, showMatchRecommendation: boolean) => {
      context
        .getMainWindow()
        ?.webContents.send('update-match-recommendation', showMatchRecommendation)
      return { success: true }
    }
  )

  // 通知主渲染进程更新最近使用行数
  handleProtectedInternal('internal:update-recent-rows', async (_event, rows: number) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-recent-rows', rows)
    return { success: true }
  })

  // 通知主渲染进程更新固定栏行数
  handleProtectedInternal('internal:update-pinned-rows', async (_event, rows: number) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-pinned-rows', rows)
    return { success: true }
  })

  // 通知主渲染进程更新搜索框模式
  handleProtectedInternal('internal:update-search-mode', async (_event, mode: string) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-search-mode', mode)
    return { success: true }
  })

  /**
   * 将设置页已保存的偏好同步到当前宿主搜索页。
   * @param _event 已通过内部 API 鉴权的调用事件。
   * @param preferences 设置页发来的搜索偏好。
   * @returns 完成通知后的成功状态。
   */
  function updateSearchPreferences(
    _event: IpcMainInvokeEvent,
    preferences: unknown
  ): { success: true } {
    // 在进程边界补齐默认值，向宿主发送完整的搜索偏好快照。
    context
      .getMainWindow()
      ?.webContents.send('update-search-preferences', normalizeSearchPreferences(preferences))
    return { success: true }
  }

  handleProtectedInternal('internal:update-search-preferences', updateSearchPreferences)

  // 通知主渲染进程更新 Tab 键目标指令
  handleProtectedInternal('internal:update-tab-target', async (_event, target: string) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-tab-target', target)
    return { success: true }
  })

  // 通知主渲染进程更新 Tab 键功能配置
  handleProtectedInternal(
    'internal:update-tab-key-function',
    async (_event, mode: 'navigate' | 'target-command') => {
      // 广播到主渲染进程
      context.getMainWindow()?.webContents.send('update-tab-key-function', mode)
      return { success: true }
    }
  )

  // 通知主渲染进程更新空格打开指令配置
  handleProtectedInternal(
    'internal:update-space-open-command',
    async (_event, enabled: boolean) => {
      // 广播到主渲染进程
      context.getMainWindow()?.webContents.send('update-space-open-command', enabled)
      return { success: true }
    }
  )

  // 通知主渲染进程更新本地应用搜索配置
  handleProtectedInternal('internal:update-local-app-search', async (_event, enabled: boolean) => {
    // 更新 commandsAPI 中的配置
    commandsAPI.setLocalAppSearch(enabled)
    return { success: true }
  })

  // 通知主渲染进程禁用指令列表已更改
  handleProtectedInternal('internal:notify-disabled-commands-changed', async (_event) => {
    context.getMainWindow()?.webContents.send('disabled-commands-changed')
    return { success: true }
  })

  // 固定指令到搜索窗口
  handleProtectedInternal('internal:pin-app', async (_event, app: any) => {
    return commandsAPI.pinApp(app)
  })

  // 取消固定指令
  handleProtectedInternal(
    'internal:unpin-app',
    async (_event, appPath: string, featureCode?: string, name?: string) => {
      return commandsAPI.unpinApp(appPath, featureCode, name)
    }
  )
}
