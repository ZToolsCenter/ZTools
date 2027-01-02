import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { PluginManager } from '../../src/main/managers/pluginManager'

vi.mock('../../src/main/api/shared/database', () => ({ default: {} }))
vi.mock('../../src/main/core/detachedWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/pluginWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/aiRequestStatusTracker', () => ({ default: {} }))
vi.mock('../../src/main/core/pluginLifecycle', () => ({}))
vi.mock('../../src/main/utils/devToolsShortcut', () => ({}))
vi.mock('../../src/main/managers/plugin/pluginViewFactory', () => ({}))
vi.mock('../../src/main/managers/plugin/pluginConfigAndPermissions', () => ({}))

describe('主窗口嵌入插件布局', () => {
  it('扣除顶部栏后限制视图，切换密度及移回大屏不覆盖插件请求，mainHide 保持零高', () => {
    const manager = new PluginManager()
    const getContentBounds = vi.fn(() => ({ x: 0, y: 0, width: 800, height: 800 }))
    const getMainWindowHeaderHeight = vi.fn(() => 58)
    const resizeWindow = vi.fn()
    manager.init({ getContentBounds, isDestroyed: () => false } as unknown as BrowserWindow)
    manager.setHost({
      mainWindow: {
        acquireBlurHideSuppression: vi.fn(),
        getMainWindowHeaderHeight,
        notifyBackToSearch: vi.fn(),
        updateFocusTarget: vi.fn(),
        hideWindow: vi.fn()
      },
      getLaunchParam: vi.fn(),
      launchPlugin: vi.fn(),
      resizeWindow
    })
    // 直接挂载测试视图，隔离插件启动与外部页面加载。
    const view = { webContents: { isDestroyed: () => false }, setBounds: vi.fn() }
    const cached = { view, height: 500 }
    Object.assign(manager, { pluginView: view, pluginViews: [cached] })

    manager.setExpendHeight(840)
    expect(resizeWindow).toHaveBeenLastCalledWith(898)
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 58, width: 800, height: 742 })
    getMainWindowHeaderHeight.mockReturnValue(44)
    manager.refreshMainWindowHeaderLayout()
    expect(resizeWindow).toHaveBeenLastCalledWith(884)
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 44, width: 800, height: 756 })

    // 仅改变宿主工作区，不再次发送插件高度请求。
    getContentBounds.mockReturnValue({ x: 0, y: -900, width: 720, height: 884 })
    manager.updatePluginViewBounds()
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 44, width: 720, height: 840 })
    manager.setExpendHeight(0, false)
    manager.updatePluginViewBounds()
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 44, width: 720, height: 0 })
    expect(cached.height).toBe(840)
  })
})
