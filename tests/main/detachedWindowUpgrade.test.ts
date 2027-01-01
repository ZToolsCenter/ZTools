import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import databaseAPI from '../../src/main/api/shared/database'
import floatingOverlayWindowManager from '../../src/main/core/floatingOverlayWindowManager'
import { sendPluginLifecycle } from '../../src/main/core/pluginLifecycle'
import pluginWindowManager from '../../src/main/core/pluginWindowManager'
import { getDetachedWindowSizeKey } from '../../src/shared/pluginRuntimeNamespace'

const { loadTitlebar } = vi.hoisted(() => ({ loadTitlebar: vi.fn() }))

class MockDetachedWindow extends EventEmitter {
  private visible = false
  private destroyed = false
  readonly webContents = Object.assign(new EventEmitter(), {
    id: 1,
    send: vi.fn(),
    insertCSS: vi.fn(),
    isDestroyed: () => false
  })
  readonly contentView = {
    children: [] as Electron.View[],
    addChildView: vi.fn((view: Electron.View) => this.contentView.children.push(view)),
    removeChildView: vi.fn((view: Electron.View) => {
      this.contentView.children = this.contentView.children.filter((child) => child !== view)
    })
  }
  readonly loadURL = loadTitlebar
  readonly getContentBounds = vi.fn(() => ({ x: 0, y: 0, width: 820, height: 10 }))
  readonly getNativeWindowHandle = vi.fn(() => Buffer.alloc(0))
  readonly setAppDetails = vi.fn()
  readonly isDestroyed = vi.fn(() => this.destroyed)
  readonly isMaximized = vi.fn(() => false)
  readonly isMinimized = vi.fn(() => false)
  readonly isFullScreen = vi.fn(() => false)
  readonly isVisible = vi.fn(() => this.visible)
  readonly hide = vi.fn(() => {
    this.visible = false
  })

  /**
   * 模拟分离窗口首次映射，子视图几何尺寸可晚于 show 事件更新。
   * @returns 无返回值。
   */
  show(): void {
    this.visible = true
    this.emit('show')
  }

  /**
   * 模拟销毁半建窗口时派发 closed，触发管理器的清理。
   * @returns 无返回值。
   */
  destroy(): void {
    this.destroyed = true
    this.emit('closed')
  }
}

vi.mock('electron', () => ({
  app: { dock: { hide: vi.fn(), show: vi.fn() } },
  BrowserWindow: MockDetachedWindow,
  ipcMain: { off: vi.fn(), on: vi.fn() },
  nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: true }),
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 900 } })
  },
  Menu: { buildFromTemplate: vi.fn() },
  WebContentsView: class {}
}))

vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: vi.fn(() => ({})), dbPut: vi.fn() }
}))

vi.mock('../../src/main/core/native/index.js', () => ({
  WindowManager: { setNativeWindowRoundedCorners: vi.fn() }
}))

vi.mock('../../src/main/utils/windowMaterial', () => ({
  MACOS_HOST_WINDOW_OPTIONS: {},
  getHostWindowMaterial: vi.fn(() => 'none'),
  getWindowsHostWindowOptions: vi.fn(() => ({})),
  initializeWindowsHostWindowMaterial: vi.fn()
}))

vi.mock('../../src/main/core/globalStyles.js', () => ({
  GLOBAL_SCROLLBAR_CSS: ''
}))

vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({
  default: { promises: { get: vi.fn() } }
}))

vi.mock('../../src/main/utils/devToolsShortcut', () => ({
  default: { register: vi.fn() },
  getDevToolsMode: vi.fn(() => 'detach')
}))

vi.mock('../../src/main/core/pluginExternalLinks', () => ({
  registerExternalLinkInterceptor: vi.fn()
}))

vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { showMenu: vi.fn(), closeForWebContents: vi.fn() }
}))

vi.mock('../../src/main/core/pluginWindowManager', () => ({
  default: { closeByPlugin: vi.fn() }
}))

vi.mock('../../src/main/core/pluginLifecycle', () => ({ sendPluginLifecycle: vi.fn() }))
vi.mock('../../src/main/core/aiRequestStatusTracker', () => ({ default: { get: vi.fn() } }))
vi.mock('../../src/main/managers/plugin/pluginViewFactory', () => ({}))
vi.mock('../../src/main/managers/plugin/pluginConfigAndPermissions', () => ({
  readPluginConfig: () => ({ name: 'demo' })
}))

vi.mock('../../src/main/utils/appBundlePath', () => ({
  getPreloadPath: vi.fn(() => '/preload.js'),
  getRendererPath: vi.fn(() => '/renderer')
}))

const { default: detachedWindowManager, DETACHED_TITLEBAR_HEIGHT } =
  await import('../../src/main/core/detachedWindowManager')
const { PluginManager } = await import('../../src/main/managers/pluginManager')
const { ipcMain } = await import('electron')

describe('DetachedWindowManager plugin upgrade surface', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(detachedWindowManager as any).detachedWindowMap = new Map()
    ;(detachedWindowManager as any).suppressedSizePersistenceWindows = new Set()
  })

  it('collapses only the matching detached titlebar and restores its original size', () => {
    const setContentSize = vi.fn()
    const show = vi.fn()
    const focus = vi.fn()
    const setBounds = vi.fn()
    const info = {
      window: {
        isDestroyed: vi.fn(() => false),
        webContents: { id: 17 },
        getContentBounds: vi.fn(() => ({ x: 40, y: 80, width: 820, height: 472 })),
        setContentSize,
        show,
        focus
      },
      view: { setBounds },
      pluginName: 'demo',
      pluginPath: '/plugins/demo',
      isAlwaysOnTop: false,
      lastFocusTarget: 'plugin',
      savedFocusTarget: 'plugin'
    }
    ;(detachedWindowManager as any).detachedWindowMap.set('window-1', info)

    const snapshot = detachedWindowManager.collapsePluginForUpgrade('demo', '/plugins/demo', {
      id: 17
    } as Electron.WebContents)

    expect(snapshot).toEqual({
      windowId: 'window-1',
      pluginName: 'demo',
      pluginPath: '/plugins/demo',
      width: 820,
      viewHeight: 420
    })
    expect(setBounds).toHaveBeenNthCalledWith(1, {
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 0
    })
    expect(setContentSize).toHaveBeenNthCalledWith(1, 820, DETACHED_TITLEBAR_HEIGHT)

    expect(detachedWindowManager.restorePluginAfterFailedUpgrade(snapshot!)).toBe(true)
    expect(setContentSize).toHaveBeenNthCalledWith(2, 820, 472)
    expect(setBounds).toHaveBeenNthCalledWith(2, {
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 420
    })
    expect(show).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('does not collapse a detached window for a different titlebar sender', () => {
    const setContentSize = vi.fn()
    const setBounds = vi.fn()
    ;(detachedWindowManager as any).detachedWindowMap.set('window-1', {
      window: {
        isDestroyed: vi.fn(() => false),
        webContents: { id: 17 },
        getContentBounds: vi.fn(),
        setContentSize
      },
      view: { setBounds },
      pluginName: 'demo',
      pluginPath: '/plugins/demo'
    })

    const snapshot = detachedWindowManager.collapsePluginForUpgrade('demo', '/plugins/demo', {
      id: 99
    } as Electron.WebContents)

    expect(snapshot).toBeNull()
    expect(setContentSize).not.toHaveBeenCalled()
    expect(setBounds).not.toHaveBeenCalled()
  })
})

class MockPluginView {
  readonly webContents = Object.assign(new EventEmitter(), {
    id: 2,
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => true),
    focus: vi.fn(),
    close: vi.fn(),
    send: vi.fn(),
    sendInputEvent: vi.fn()
  })
  readonly getBounds = vi.fn(() => ({ x: 0, y: 50, width: 600, height: 380 }))
  readonly setBounds = vi.fn()
}

describe('Linux 分离窗口正文加载与布局', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
    ;(detachedWindowManager as any).detachedWindowMap = new Map()
    vi.clearAllMocks()
    vi.useFakeTimers()
  })

  afterEach(() => {
    for (const info of detachedWindowManager.getAllWindows()) {
      info.window.emit('closed')
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
    Object.defineProperty(process, 'platform', platform)
  })

  it('首次显示和挂载会同步正文，标题栏重载不会重复挂载或写入初始窗口尺寸', async () => {
    const titlebar = Promise.withResolvers<void>()
    loadTitlebar.mockReturnValue(titlebar.promise)
    const view = new MockPluginView()
    const win = detachedWindowManager.createDetachedWindow(
      '/plugins/demo',
      'demo',
      view as unknown as Electron.WebContentsView,
      { width: 820, height: 420, title: 'Demo' }
    ) as unknown as MockDetachedWindow

    // 标题栏一直未就绪时，Linux 的首次 show 仍会按落定后的几何尺寸同步正文。
    win.getContentBounds.mockReturnValue({ x: 0, y: 0, width: 820, height: 472 })
    await vi.advanceTimersByTimeAsync(120)
    expect(view.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 420
    })
    expect(win.contentView.addChildView).not.toHaveBeenCalled()

    detachedWindowManager.notifyPluginLoadError(view.webContents.id, '插件加载失败')
    expect(win.webContents.send).not.toHaveBeenCalled()
    win.getContentBounds.mockReturnValue({ x: 0, y: 0, width: 820, height: 10 })
    win.webContents.emit('did-finish-load')
    titlebar.resolve()
    expect(view.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 0
    })
    win.getContentBounds.mockReturnValue({ x: 0, y: 0, width: 820, height: 472 })
    await vi.advanceTimersByTimeAsync(120)
    expect(view.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 420
    })
    win.webContents.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(500)
    expect(win.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view)
    expect(
      win.webContents.send.mock.calls.filter(([event]) => event === 'show-plugin-error')
    ).toEqual([['show-plugin-error', '插件加载失败']])
    expect(databaseAPI.dbPut).not.toHaveBeenCalled()

    // 后续原生 resize 依然持久化落定后的尺寸。
    win.emit('resize')
    win.getContentBounds.mockReturnValue({ x: 0, y: 0, width: 860, height: 510 })
    await vi.advanceTimersByTimeAsync(420)
    expect(databaseAPI.dbPut).toHaveBeenCalledExactlyOnceWith('detached-window-sizes', {
      [getDetachedWindowSizeKey('demo')]: { width: 860, height: 458 }
    })
  })

  it('标题栏加载失败时仍挂载正文并同步落定后的尺寸', async () => {
    const titlebar = Promise.withResolvers<void>()
    loadTitlebar.mockReturnValue(titlebar.promise)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const view = new MockPluginView()
    const win = detachedWindowManager.createDetachedWindow(
      '/plugins/demo',
      'demo',
      view as unknown as Electron.WebContentsView,
      { width: 820, height: 420, title: 'Demo' }
    ) as unknown as MockDetachedWindow

    titlebar.reject(new Error('标题栏不可用'))
    await vi.advanceTimersByTimeAsync(0)
    expect(win.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view)
    win.getContentBounds.mockReturnValue({ x: 0, y: 0, width: 820, height: 472 })
    await vi.advanceTimersByTimeAsync(120)
    expect(view.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 420
    })
  })
})

describe('手动分离插件的失败回滚', () => {
  const notifyBackToSearch = vi.fn()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

  /**
   * 挂载原插件并注入可独立模拟切换和销毁的主窗口。
   * @returns 手动分离入口和当前原宿主、视图的测试替身。
   */
  function mountPlugin() {
    const view = new MockPluginView()
    const topView = {}
    const children = [{}, view, topView]
    const host = {
      isDestroyed: vi.fn(() => false),
      webContents: {
        isDestroyed: vi.fn(() => false),
        isFocused: vi.fn(() => false),
        executeJavaScript: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
        send: vi.fn()
      },
      contentView: {
        children,
        removeChildView: vi.fn(() => {
          children.splice(children.indexOf(view), 1)
          view.webContents.isFocused.mockReturnValue(false)
        }),
        addChildView: vi.fn((child: MockPluginView, index: number) => {
          children.splice(index, 0, child)
        })
      }
    }
    const manager = new PluginManager()
    manager.init(host as unknown as Electron.BrowserWindow)
    manager.setHost({
      mainWindow: {
        getMainWindowHeaderHeight: vi.fn(() => 50),
        notifyBackToSearch,
        updateFocusTarget: vi.fn(),
        hideWindow: vi.fn()
      },
      getLaunchParam: vi.fn(),
      launchPlugin: vi.fn(),
      resizeWindow: vi.fn()
    })
    const cached = { path: '/plugins/demo', name: 'demo', view, subInputValue: 'query' }
    Object.assign(manager, {
      pluginView: view,
      currentPluginPath: cached.path,
      pluginViews: [cached]
    })
    return { manager, host, view, topView }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    loadTitlebar.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    for (const info of detachedWindowManager.getAllWindows()) {
      info.window.destroy()
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
    Object.defineProperty(process, 'platform', platform)
  })

  it.each(['darwin', 'win32'])('%s 标题栏同步加载失败后恢复原视图并可再次分离', async (value) => {
    Object.defineProperty(process, 'platform', { ...platform, value })
    const { manager, host, view, topView } = mountPlugin()
    const originalBounds = view.getBounds()
    loadTitlebar.mockImplementationOnce(() => {
      throw new Error('标题栏同步加载失败')
    })

    await expect(manager.detachCurrentPlugin()).resolves.toEqual({
      success: false,
      error: '创建独立窗口失败'
    })

    const failedWindow = loadTitlebar.mock.contexts[0] as MockDetachedWindow
    // macOS 在标题栏开始加载前已挂载正文，Windows 则还未接管正文。
    if (value === 'darwin') {
      expect(failedWindow.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view)
      expect(failedWindow.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(view)
    }
    expect(failedWindow.isDestroyed()).toBe(true)
    expect(detachedWindowManager.getAllWindows()).toEqual([])
    expect(vi.mocked(ipcMain.off).mock.calls).toEqual(
      expect.arrayContaining(vi.mocked(ipcMain.on).mock.calls)
    )
    expect(vi.getTimerCount()).toBe(0)
    expect(view.webContents.listenerCount('focus')).toBe(0)
    expect(view.webContents.listenerCount('blur')).toBe(0)
    expect(view.webContents.close).not.toHaveBeenCalled()
    expect(pluginWindowManager.closeByPlugin).not.toHaveBeenCalled()
    expect(host.contentView.children).toEqual([{}, view, topView])
    expect(view.setBounds).toHaveBeenLastCalledWith(originalBounds)
    expect(view.webContents.focus).toHaveBeenCalledOnce()
    expect(manager.getCurrentPluginPath()).toBe('/plugins/demo')
    expect(host.webContents.send).not.toHaveBeenCalled()
    expect(notifyBackToSearch).not.toHaveBeenCalled()
    expect(floatingOverlayWindowManager.closeForWebContents).not.toHaveBeenCalled()
    expect(sendPluginLifecycle).not.toHaveBeenCalled()

    await expect(manager.detachCurrentPlugin()).resolves.toEqual({ success: true })
    const [detached] = detachedWindowManager.getAllWindows()
    detached.window.webContents.emit('did-finish-load')
    expect(detached.view).toBe(view)
    expect(detached.window.contentView.children).toContain(view)
    expect(host.contentView.children).not.toContain(view)
    expect(manager.getCurrentPluginPath()).toBeNull()
    expect(floatingOverlayWindowManager.closeForWebContents).toHaveBeenCalledExactlyOnceWith(
      view.webContents
    )
    expect(sendPluginLifecycle).toHaveBeenCalledExactlyOnceWith(view, 'PluginDetach')
    expect(host.webContents.send).toHaveBeenCalledExactlyOnceWith('plugin-closed')
    expect(notifyBackToSearch).toHaveBeenCalledOnce()
  })

  it('创建方法抛错时回挂原视图', async () => {
    const { manager, host, view } = mountPlugin()
    vi.spyOn(detachedWindowManager, 'createDetachedWindow').mockImplementationOnce(() => {
      throw new Error('创建方法抛错')
    })

    await expect(manager.detachCurrentPlugin()).resolves.toEqual({
      success: false,
      error: '创建方法抛错'
    })
    expect(host.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view, 1)
    expect(sendPluginLifecycle).not.toHaveBeenCalled()
  })

  it.each(['主窗已切换', '主窗已销毁', '插件页面已销毁'])('%s时放弃回挂旧视图', async (reason) => {
    const { manager, host, view } = mountPlugin()
    const nextHost = { ...host, contentView: { ...host.contentView, addChildView: vi.fn() } }
    vi.spyOn(detachedWindowManager, 'createDetachedWindow').mockImplementationOnce(() => {
      if (reason === '主窗已切换') manager.init(nextHost as unknown as Electron.BrowserWindow)
      if (reason === '主窗已销毁') host.isDestroyed.mockReturnValue(true)
      if (reason === '插件页面已销毁') view.webContents.isDestroyed.mockReturnValue(true)
      return null
    })

    expect((await manager.detachCurrentPlugin()).success).toBe(false)
    expect(host.contentView.addChildView).not.toHaveBeenCalled()
    expect(nextHost.contentView.addChildView).not.toHaveBeenCalled()
    expect(view.setBounds).not.toHaveBeenCalled()
    expect(view.webContents.focus).not.toHaveBeenCalled()
    expect(sendPluginLifecycle).not.toHaveBeenCalled()
  })
})
