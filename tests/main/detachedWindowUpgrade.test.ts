import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import databaseAPI from '../../src/main/api/shared/database'
import { getDetachedWindowSizeKey } from '../../src/shared/pluginRuntimeNamespace'

const { loadTitlebar } = vi.hoisted(() => ({ loadTitlebar: vi.fn() }))

class MockDetachedWindow extends EventEmitter {
  private visible = false
  readonly webContents = Object.assign(new EventEmitter(), {
    id: 1,
    send: vi.fn(),
    insertCSS: vi.fn(),
    isDestroyed: () => false
  })
  readonly contentView = {
    children: [] as Electron.View[],
    addChildView: vi.fn((view: Electron.View) => this.contentView.children.push(view))
  }
  readonly loadURL = loadTitlebar
  readonly destroy = vi.fn(() => this.emit('closed'))
  readonly getContentBounds = vi.fn(() => ({ x: 0, y: 0, width: 820, height: 10 }))
  readonly isDestroyed = vi.fn(() => false)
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
  default: { showMenu: vi.fn() }
}))

vi.mock('../../src/main/core/pluginWindowManager', () => ({
  default: { closeByParentWebContents: vi.fn() }
}))

vi.mock('../../src/main/utils/appBundlePath', () => ({
  getPreloadPath: vi.fn(() => '/preload.js'),
  getRendererPath: vi.fn(() => '/renderer')
}))

const { default: detachedWindowManager, DETACHED_TITLEBAR_HEIGHT } =
  await import('../../src/main/core/detachedWindowManager')

describe('DetachedWindowManager plugin upgrade surface', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(detachedWindowManager as any).detachedWindowMap = new Map()
    ;(detachedWindowManager as any).suppressedSizePersistenceWindows = new Set()
  })

  it.each(['win32', 'linux'] as const)('%s 重新进入时先显示截图后隐藏的分离窗口', (platform) => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
    try {
      const window = {
        isDestroyed: vi.fn(() => false),
        isMinimized: vi.fn(() => false),
        isVisible: vi.fn(() => false),
        show: vi.fn(),
        focus: vi.fn()
      }
      ;(detachedWindowManager as any).detachedWindowMap.set('window-1', {
        window,
        pluginPath: '/plugins/capture'
      })

      expect(detachedWindowManager.focusByPlugin('/plugins/capture')).toBe(true)
      expect(window.show).toHaveBeenCalledOnce()
      expect(window.focus).toHaveBeenCalledOnce()
      expect(window.show).toHaveBeenCalledBefore(window.focus)
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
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
    isDestroyed: () => false,
    focus: vi.fn(),
    close: vi.fn()
  })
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

  it('宿主初始化同步失败时销毁半成品窗口，释放监听并保留正文供主窗口回挂', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const view = new MockPluginView()
    // 注册窗口映射、IPC 和正文焦点监听后再模拟同步异常，区别于异步导航失败。
    loadTitlebar.mockImplementationOnce(() => {
      throw new Error('标题栏导航未能启动')
    })
    const result = detachedWindowManager.createDetachedWindow(
      '/plugins/demo',
      'demo',
      view as unknown as Electron.WebContentsView,
      { width: 820, height: 420, title: 'Demo' }
    )
    expect(result).toBeNull()
    expect((loadTitlebar.mock.contexts[0] as MockDetachedWindow).destroy).toHaveBeenCalledOnce()
    expect(detachedWindowManager.getAllWindows()).toHaveLength(0)
    expect(view.webContents.close).not.toHaveBeenCalled()
    expect(view.webContents.listenerCount('focus')).toBe(0)
    expect(view.webContents.listenerCount('blur')).toBe(0)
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
