import floatingBallManager from '../../../core/floatingBallManager.js'
import superPanelManager from '../../../core/superPanelManager.js'
import settingsAPI from '../../renderer/settings.js'
import systemAPI from '../../renderer/system.js'
import windowAPI from '../../renderer/window.js'
import databaseAPI from '../../shared/database'
import { normalizeSearchWallpaperConfig, type SearchWallpaperConfig } from '@shared/searchWallpaper'
import type { InternalRegistrarContext } from './types'

/**
 * 注册通用设置、设置页资源选择和快捷键相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerSettingsAndShortcuts(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  // ==================== 数据库 API (ZTOOLS/ 命名空间) ====================
  handleProtectedInternal('internal:db-put', (_event, key: string, value: any) => {
    return databaseAPI.dbPut(key, value)
  })

  handleProtectedInternal('internal:db-get', (_event, key: string) => {
    return databaseAPI.dbGet(key)
  })

  handleProtectedInternal(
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

  // ==================== 全局快捷键 API ====================
  handleProtectedInternal(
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

  handleProtectedInternal(
    'internal:unregister-global-shortcut',
    async (_event, shortcut: string) => {
      return settingsAPI.unregisterGlobalShortcut(shortcut)
    }
  )

  handleProtectedInternal('internal:start-hotkey-recording', async (_event) => {
    return await settingsAPI.startHotkeyRecording()
  })

  handleProtectedInternal('internal:get-current-shortcut', async (_event) => {
    return settingsAPI.getCurrentShortcutValue()
  })

  handleProtectedInternal('internal:update-shortcut', async (_event, shortcut: string) => {
    return await settingsAPI.updateShortcut(shortcut)
  })

  handleProtectedInternal(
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
  handleProtectedInternal(
    'internal:register-app-shortcut',
    async (_event, shortcut: string, target: string) => {
      return settingsAPI.registerAppShortcut(shortcut, target)
    }
  )

  handleProtectedInternal('internal:unregister-app-shortcut', async (_event, shortcut: string) => {
    return settingsAPI.unregisterAppShortcut(shortcut)
  })

  handleProtectedInternal('internal:select-avatar', async (_event) => {
    return await systemAPI.selectAvatar()
  })

  handleProtectedInternal('internal:select-image-file', async (_event) => {
    return await systemAPI.selectImageFile()
  })

  handleProtectedInternal('internal:select-search-wallpaper', async (_event) => {
    return await systemAPI.selectSearchWallpaper()
  })

  handleProtectedInternal('internal:set-tray-icon-visible', async (_event, visible: boolean) => {
    return await windowAPI.setTrayIconVisible(visible)
  })

  handleProtectedInternal('internal:set-launch-at-login', async (_event, enabled: boolean) => {
    return await settingsAPI.setLaunchAtLogin(enabled)
  })

  handleProtectedInternal('internal:get-launch-at-login', async (_event) => {
    return await settingsAPI.getLaunchAtLogin()
  })

  // 设置代理配置
  handleProtectedInternal(
    'internal:set-proxy-config',
    async (_event, config: { enabled: boolean; url: string }) => {
      return await settingsAPI.setProxyConfig(config)
    }
  )

  // 通知主渲染进程更新搜索框提示文字
  handleProtectedInternal('internal:update-placeholder', async (_event, placeholder: string) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-placeholder', placeholder)
    return { success: true }
  })

  // 通知主渲染进程更新头像
  handleProtectedInternal('internal:update-avatar', async (_event, avatar: string) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-avatar', avatar)

    // 广播到超级面板窗口
    superPanelManager.broadcastToSuperPanel('update-avatar', avatar)

    return { success: true }
  })

  // 主搜索壁纸只属于宿主搜索视图，不向超级面板或分离窗口广播。
  handleProtectedInternal(
    'internal:update-search-wallpaper',
    async (_event, wallpaper: SearchWallpaperConfig | null) => {
      // 在跨进程边界再次规范化，避免无效路径配置进入主渲染进程。
      const normalizedWallpaper = normalizeSearchWallpaperConfig(wallpaper)
      context.getMainWindow()?.webContents.send('update-search-wallpaper', normalizedWallpaper)
      return { success: true }
    }
  )

  // 通知主渲染进程更新自动粘贴配置
  handleProtectedInternal('internal:update-auto-paste', async (_event, autoPaste: string) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-auto-paste', autoPaste)
    return { success: true }
  })

  // 通知主渲染进程更新自动清空配置
  handleProtectedInternal('internal:update-auto-clear', async (_event, autoClear: string) => {
    // 广播到主渲染进程
    context.getMainWindow()?.webContents.send('update-auto-clear', autoClear)
    return { success: true }
  })

  // 更新自动返回搜索配置（直接通知主进程）
  handleProtectedInternal(
    'internal:update-auto-back-to-search',
    async (_event, autoBackToSearch: string) => {
      // 直接通知 windowManager 更新配置
      await windowAPI.updateAutoBackToSearch(autoBackToSearch)
      return { success: true }
    }
  )

  handleProtectedInternal(
    'internal:update-hide-main-window-on-plugin-esc',
    async (_event, enabled: boolean) => {
      const hideMainWindowOnPluginEsc = enabled === true
      // 主渲染层处理顶部栏获得焦点时的 ESC，插件 WebContents 路径由主进程读取持久化配置。
      context
        .getMainWindow()
        ?.webContents.send('update-hide-main-window-on-plugin-esc', hideMainWindowOnPluginEsc)
      if (hideMainWindowOnPluginEsc) {
        // 直接隐藏后必须立即退出插件，保证下次呼出显示搜索页。
        await windowAPI.updateAutoBackToSearch('immediately')
      }
      return { success: true }
    }
  )

  // 通知主渲染进程更新悬浮球双击目标指令
  handleProtectedInternal(
    'internal:update-floating-ball-double-click-command',
    async (_event, command: string) => {
      // 广播到主渲染进程
      context
        .getMainWindow()
        ?.webContents.send('update-floating-ball-double-click-command', command)
      // 同步更新 floatingBallManager 的双击命令，使其立即生效
      floatingBallManager.setDoubleClickCommand(command)
      return { success: true }
    }
  )
}
