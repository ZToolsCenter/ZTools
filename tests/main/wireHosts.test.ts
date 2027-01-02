import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import api from '../../src/main/api'
import internalPluginAPI from '../../src/main/api/plugin/internal'
import pluginUIAPI from '../../src/main/api/plugin/ui'
import settingsAPI from '../../src/main/api/renderer/settings'
import databaseAPI from '../../src/main/api/shared/database'
import updaterAPI from '../../src/main/api/updater'
import { wireHosts } from '../../src/main/bootstrap/wireHosts'
import {
  getCurrentWindowBackground,
  registerWindowBackgroundIpc,
  updateWindowBackground
} from '../../src/main/bootstrap/windowBackground'
import { setApplicationMessageBoxHost } from '../../src/main/core/applicationMessageBox'
import floatingBallManager from '../../src/main/core/floatingBallManager'
import floatingOverlayWindowManager from '../../src/main/core/floatingOverlayWindowManager'
import pluginWindowManager from '../../src/main/core/pluginWindowManager'
import superPanelManager from '../../src/main/core/superPanelManager'
import pluginManager from '../../src/main/managers/pluginManager'
import windowManager from '../../src/main/managers/windowManager'
import { registerWindowBlurIpc } from '../../src/main/utils/windowBlur'

vi.mock('../../src/main/api', () => ({
  default: {
    bindRecreatedMainWindow: vi.fn(),
    getLaunchParam: vi.fn(),
    handleGlobalShortcutTrigger: vi.fn(),
    launchPlugin: vi.fn(),
    prepareGlobalShortcut: vi.fn(),
    resizeWindow: vi.fn()
  }
}))
vi.mock('../../src/main/api/plugin/internal', () => ({
  default: { setWindowBackgroundHost: vi.fn() }
}))
vi.mock('../../src/main/api/plugin/ui', () => ({
  default: { broadcastThemeInfoToAllPlugins: vi.fn() }
}))
vi.mock('../../src/main/api/renderer/settings', () => ({
  default: { setGlobalShortcutPreparer: vi.fn(), setGlobalShortcutHandler: vi.fn() }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: vi.fn(), setPluginDataHost: vi.fn() }
}))
vi.mock('../../src/main/api/updater', () => ({
  default: { checkUpdate: vi.fn(), setBeforeQuitForInstall: vi.fn() }
}))
vi.mock('../../src/main/bootstrap/windowBackground', () => ({
  getCurrentWindowBackground: vi.fn(),
  registerWindowBackgroundIpc: vi.fn(),
  updateWindowBackground: vi.fn()
}))
vi.mock('../../src/main/core/floatingBallManager', () => ({
  default: {
    isEnabled: vi.fn(),
    raiseAboveMainWindow: vi.fn(),
    setEnabled: vi.fn(),
    updateThemeAppearance: vi.fn()
  }
}))
vi.mock('../../src/main/core/applicationMessageBox', () => ({
  setApplicationMessageBoxHost: vi.fn()
}))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { setHost: vi.fn(), getWindowAppearance: vi.fn() }
}))
vi.mock('../../src/main/core/pluginWindowManager', () => ({
  default: { getPluginNameByWebContentsId: vi.fn() }
}))
vi.mock('../../src/main/core/superPanelManager', () => ({
  default: { openAtCursor: vi.fn() }
}))
vi.mock('../../src/main/managers/pluginManager', () => ({
  default: { getPluginInfoByWebContents: vi.fn(), setHost: vi.fn() }
}))
vi.mock('../../src/main/managers/windowManager', () => ({
  default: {
    setHost: vi.fn(),
    setOnThemeInfoChanged: vi.fn(),
    setQuitting: vi.fn(),
    getMainWindow: vi.fn(),
    acquireBlurHideSuppression: vi.fn()
  }
}))
vi.mock('../../src/main/utils/windowBlur', () => ({ registerWindowBlurIpc: vi.fn() }))

describe('main process host wiring', () => {
  it('binds all hosts before registering window IPC and forwards to the live services', async () => {
    wireHosts()

    // 首个窗口 IPC 通道在所有宿主接口接线完成之后才对渲染端开放。
    for (const bind of [
      databaseAPI.setPluginDataHost,
      settingsAPI.setGlobalShortcutPreparer,
      settingsAPI.setGlobalShortcutHandler,
      updaterAPI.setBeforeQuitForInstall,
      internalPluginAPI.setWindowBackgroundHost,
      windowManager.setHost,
      windowManager.setOnThemeInfoChanged,
      pluginManager.setHost,
      floatingOverlayWindowManager.setHost,
      setApplicationMessageBoxHost
    ]) {
      expect(bind).toHaveBeenCalledBefore(registerWindowBackgroundIpc)
      expect(bind).toHaveBeenCalledBefore(registerWindowBlurIpc)
    }

    // 用启动后创建的窗口与插件发送方验证回调没有捕获旧窗口。
    const window = {} as BrowserWindow
    const [messageBoxHost] = vi.mocked(setApplicationMessageBoxHost).mock.calls[0]
    vi.mocked(windowManager.getMainWindow).mockReturnValue(window)
    expect(messageBoxHost.getMainWindow()).toBe(window)
    messageBoxHost.getAppearance(window)
    expect(floatingOverlayWindowManager.getWindowAppearance).toHaveBeenCalledWith(window)
    const sender = { id: 42 } as WebContents
    const [windowHost] = vi.mocked(windowManager.setHost).mock.calls[0]
    windowHost.bindRecreatedMainWindow(window)
    expect(api.bindRecreatedMainWindow).toHaveBeenCalledWith(window)
    expect(vi.mocked(api.bindRecreatedMainWindow).mock.contexts[0]).toBe(api)

    const [dataHost] = vi.mocked(databaseAPI.setPluginDataHost).mock.calls[0]
    dataHost.getPluginInfoByWebContents(sender)
    dataHost.getChildWindowPluginName(sender.id)
    expect(pluginManager.getPluginInfoByWebContents).toHaveBeenCalledWith(sender)
    expect(pluginWindowManager.getPluginNameByWebContentsId).toHaveBeenCalledWith(sender.id)

    const [prepareShortcut] = vi.mocked(settingsAPI.setGlobalShortcutPreparer).mock.calls[0]
    await prepareShortcut('demo/action')
    expect(api.prepareGlobalShortcut).toHaveBeenCalledWith('demo/action')

    // 托盘与安装流程使用当前服务状态。
    windowHost.openSuperPanelAtCursor()
    expect(superPanelManager.openAtCursor).toHaveBeenCalledOnce()
    vi.mocked(floatingBallManager.isEnabled).mockReturnValue(true)
    expect(windowHost.isFloatingBallEnabled()).toBe(true)
    windowHost.raiseFloatingBallAboveMainWindow(window)
    expect(floatingBallManager.raiseAboveMainWindow).toHaveBeenCalledWith(window)
    expect(vi.mocked(floatingBallManager.raiseAboveMainWindow).mock.contexts[0]).toBe(
      floatingBallManager
    )
    await windowHost.toggleFloatingBall()
    expect(floatingBallManager.setEnabled).toHaveBeenCalledWith(false)
    const theme = { primaryColor: 'custom', customColor: '#112233' }
    windowHost.updateFloatingBallTheme(theme)
    expect(floatingBallManager.updateThemeAppearance).toHaveBeenCalledWith(theme)
    const [broadcastPluginTheme] = vi.mocked(windowManager.setOnThemeInfoChanged).mock.calls[0]
    broadcastPluginTheme?.()
    expect(pluginUIAPI.broadcastThemeInfoToAllPlugins).toHaveBeenCalledOnce()
    await windowHost.checkUpdate()
    expect(updaterAPI.checkUpdate).toHaveBeenCalledOnce()
    const [prepareQuit] = vi.mocked(updaterAPI.setBeforeQuitForInstall).mock.calls[0]
    expect(windowManager.setQuitting).not.toHaveBeenCalled()
    prepareQuit()
    expect(windowManager.setQuitting).toHaveBeenCalledWith(true)

    expect(internalPluginAPI.setWindowBackgroundHost).toHaveBeenCalledWith({
      getCurrentWindowBackground,
      updateWindowBackground
    })
    expect(floatingOverlayWindowManager.setHost).toHaveBeenCalledWith({
      mainWindow: windowManager,
      superPanel: superPanelManager,
      getWindowBackground: getCurrentWindowBackground
    })
  })
})
