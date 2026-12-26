import windowManager from '../../../managers/windowManager.js'
import dndManager from '../../../core/dndManager.js'
import clipboardManager from '../../../managers/clipboardManager.js'
import superPanelManager from '../../../core/superPanelManager.js'
import translationManager from '../../../core/translationManager.js'
import databaseAPI from '../../shared/database'
import type { InternalRegistrarContext } from './types'

/**
 * 注册超级面板、免打扰和面板翻译相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerSuperPanel(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  // ==================== 超级面板 API ====================
  handleProtectedInternal(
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
      if (sanitized.mouseButton !== undefined) stored.superPanelMouseButton = sanitized.mouseButton
      if (sanitized.longPressMs !== undefined) stored.superPanelLongPressMs = sanitized.longPressMs
      if (Object.keys(stored).length > 0) {
        const settings = databaseAPI.dbGet('settings-general') || {}
        databaseAPI.dbPut('settings-general', { ...settings, ...stored })
      }
      return { success: true }
    }
  )

  handleProtectedInternal('internal:get-super-panel-state', async (_event) => {
    return superPanelManager.getPanelItems()
  })

  handleProtectedInternal('internal:mutate-super-panel-pinned', async (_event, operation) => {
    const result = superPanelManager.mutatePanel(operation)
    if (result.success) {
      // 设置页内的其他视图同步刷新；主渲染进程由管理器通知。
      context.getPluginManager()?.broadcastToPluginWebContents('super-panel-pinned-changed')
    }
    return result
  })

  handleProtectedInternal(
    'internal:update-super-panel-blocked-apps',
    async (_event, blockedApps: Array<{ app: string; bundleId?: string; label?: string }>) => {
      superPanelManager.updateBlockedApps(blockedApps)
      return { success: true }
    }
  )

  handleProtectedInternal(
    'internal:update-wakeup-blacklist',
    async (_event, blacklist: Array<{ app: string; bundleId?: string; label?: string }>) => {
      windowManager.updateWakeupBlacklist(blacklist)
      return { success: true }
    }
  )

  handleProtectedInternal('internal:set-game-mode', async (_event, v: boolean) => {
    dndManager.manualEnabled = v
    windowManager.refreshTrayMenu()
    return { success: true }
  })

  handleProtectedInternal(
    'internal:set-ignore-hotkeys-on-fullscreen',
    async (_event, v: boolean) => {
      dndManager.setIgnoreOnFullscreen(v)
      return { success: true }
    }
  )

  handleProtectedInternal('internal:get-current-window-info', async (_event) => {
    return clipboardManager.getCurrentWindow()
  })

  // ==================== 超级面板翻译 API ====================
  handleProtectedInternal(
    'internal:update-super-panel-translate',
    async (_event, enabled: boolean) => {
      translationManager.updateEnabled(enabled)
      return { success: true }
    }
  )

  handleProtectedInternal('internal:get-translation-status', async (_event) => {
    return translationManager.getStatus()
  })
}
