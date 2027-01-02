import api from '../api'
import internalPluginAPI from '../api/plugin/internal'
import pluginUIAPI from '../api/plugin/ui'
import settingsAPI from '../api/renderer/settings'
import databaseAPI from '../api/shared/database'
import updaterAPI from '../api/updater'
import { setApplicationMessageBoxHost } from '../core/applicationMessageBox'
import floatingBallManager from '../core/floatingBallManager'
import floatingOverlayWindowManager from '../core/floatingOverlayWindowManager'
import pluginWindowManager from '../core/pluginWindowManager'
import superPanelManager from '../core/superPanelManager'
import pluginManager from '../managers/pluginManager'
import windowManager from '../managers/windowManager'
import { registerWindowBlurIpc } from '../utils/windowBlur'
import {
  getCurrentWindowBackground,
  registerWindowBackgroundIpc,
  updateWindowBackground
} from './windowBackground'

/**
 * 在窗口创建及功能 API 初始化前装配主进程的宿主回调。
 * @returns 无返回值。
 */
export function wireHosts(): void {
  // 数据库 IPC 同时识别插件主视图和插件创建的子窗口。
  databaseAPI.setPluginDataHost({
    getPluginInfoByWebContents: pluginManager.getPluginInfoByWebContents.bind(pluginManager),
    getChildWindowPluginName:
      pluginWindowManager.getPluginNameByWebContentsId.bind(pluginWindowManager)
  })

  // 快捷键共用指令服务，安装更新前由窗口管理器开启退出流程。
  settingsAPI.setGlobalShortcutPreparer(api.prepareGlobalShortcut.bind(api))
  settingsAPI.setGlobalShortcutHandler(api.handleGlobalShortcutTrigger.bind(api))
  updaterAPI.setBeforeQuitForInstall(() => windowManager.setQuitting(true))
  internalPluginAPI.setWindowBackgroundHost({ getCurrentWindowBackground, updateWindowBackground })

  // 新建和重建的主窗口都通过同一组回调访问插件与托盘能力。
  windowManager.setHost({
    bindRecreatedMainWindow: api.bindRecreatedMainWindow.bind(api),
    launchPlugin: api.launchPlugin.bind(api),
    handleGlobalShortcutTrigger: api.handleGlobalShortcutTrigger.bind(api),
    openSuperPanelAtCursor: superPanelManager.openAtCursor.bind(superPanelManager),
    isFloatingBallEnabled: floatingBallManager.isEnabled.bind(floatingBallManager),
    raiseFloatingBallAboveMainWindow:
      floatingBallManager.raiseAboveMainWindow.bind(floatingBallManager),
    /**
     * 按悬浮球的实时状态切换启用开关。
     * @returns 设置更新后结束的 Promise。
     */
    toggleFloatingBall: async () => {
      await floatingBallManager.setEnabled(!floatingBallManager.isEnabled())
    },
    updateFloatingBallTheme: floatingBallManager.updateThemeAppearance.bind(floatingBallManager),
    checkUpdate: updaterAPI.checkUpdate.bind(updaterAPI)
  })
  windowManager.setOnThemeInfoChanged(pluginUIAPI.broadcastThemeInfoToAllPlugins.bind(pluginUIAPI))
  pluginManager.setHost({
    mainWindow: windowManager,
    getLaunchParam: api.getLaunchParam.bind(api),
    launchPlugin: api.launchPlugin.bind(api),
    resizeWindow: api.resizeWindow.bind(api)
  })
  floatingOverlayWindowManager.setHost({
    mainWindow: windowManager,
    superPanel: superPanelManager,
    getWindowBackground: getCurrentWindowBackground
  })
  // 消息框使用相同的实时外观，按需取得当前主窗的临时失焦保护。
  setApplicationMessageBoxHost({
    getMainWindow: windowManager.getMainWindow.bind(windowManager),
    getAppearance: floatingOverlayWindowManager.getWindowAppearance.bind(
      floatingOverlayWindowManager
    ),
    acquireBlurProtection: windowManager.acquireBlurHideSuppression.bind(windowManager)
  })

  // 宿主依赖就绪后，注册独立于功能 API 的窗口外观通道。
  registerWindowBackgroundIpc()
  registerWindowBlurIpc(() => databaseAPI.dbGet('settings-general'))
}
