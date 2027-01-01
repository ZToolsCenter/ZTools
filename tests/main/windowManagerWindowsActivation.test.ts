import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  dbGet: vi.fn(),
  getHostWindowMaterial: vi.fn((): 'none' | 'acrylic' => 'none'),
  setNativeWindowRevealMask: vi.fn<(hwnd: Buffer, masked: boolean) => boolean>(),
  bindRecreatedMainWindow: vi.fn(),
  raiseFloatingBallAboveMainWindow: vi.fn(),
  invalidateLaunchPrechecks: vi.fn(),
  getCurrentPluginPath: vi.fn<() => string | null>(() => null),
  getCurrentPluginView: vi.fn<() => object | null>(() => null),
  forceRepaintCurrentView: vi.fn(),
  syncWindowsHostWindowMaterial: vi.fn(),
  hidePluginView: vi.fn(),
  showInNativeActivation: vi.fn<(hwnd: Buffer, show: () => void) => void>(),
  activateOwnWindow: vi.fn<(hwnd: Buffer) => boolean>(),
  restoreForegroundWindow: vi.fn<(hwnd: number, pid: number) => boolean>(),
  getActiveWindow: vi.fn<() => { pid: number; hwnd: number; app?: string } | null>(),
  getCurrentWindow: vi.fn<() => { pid: number; hwnd: number; app: string } | null>(),
  activateApp: vi.fn(),
  registerDoubleTap: vi.fn<(modifier: string, callback: () => void) => void>(),
  registerAccelerator: vi.fn((_accelerator: string, _callback: () => void) => true),
  getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
  updatePluginViewBounds: vi.fn(),
  globalInputOn:
    vi.fn<
      (consumer: string, event: string, callback: (event: { button: number }) => void) => void
    >()
}))

const MAIN_HWND = 0x12345678
const OTHER_HWND = 0x23456789
const RETRY_MS = 80
let nextHwnd = MAIN_HWND

class MockBrowserWindow extends EventEmitter {
  private readonly hwnd = nextHwnd++
  private visible = false
  private focused = false
  private destroyed = false

  readonly webContents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(),
    getURL: vi.fn(() => ''),
    focus: vi.fn(),
    isFocused: vi.fn(() => false),
    send: vi.fn(),
    sendInputEvent: vi.fn(),
    isDestroyed: vi.fn(() => false),
    setZoomFactor: vi.fn(),
    setVisualZoomLevelLimits: vi.fn()
  })

  readonly setAlwaysOnTop = vi.fn()
  readonly setVisibleOnAllWorkspaces = vi.fn()
  readonly setBounds = vi.fn()
  readonly getBounds = vi.fn(() => ({ x: 100, y: 100, width: 800, height: 600 }))
  readonly contentView = { children: [] }
  readonly moveTop = vi.fn()
  readonly loadFile = vi.fn()
  readonly getChildWindows = vi.fn(() => [])

  /**
   * 返回 Electron 使用的小端 HWND 缓冲区，而不是原生 API 返回的数值。
   * @returns 高位补零的 64 位窗口句柄。
   */
  getNativeWindowHandle(): Buffer {
    const handle = Buffer.alloc(8)
    handle.writeUInt32LE(this.hwnd)
    return handle
  }

  /**
   * 查询模拟窗口的当前可见性。
   * @returns 窗口可见时为 true。
   */
  isVisible(): boolean {
    return this.visible
  }

  /**
   * 查询 Electron 的焦点状态，该状态独立于模拟的 Win32 前台 HWND。
   * @returns Electron 认为窗口有焦点时为 true。
   */
  isFocused(): boolean {
    return this.focused
  }

  /**
   * 查询窗口是否已被休眠流程销毁。
   * @returns 窗口已销毁时为 true。
   */
  isDestroyed(): boolean {
    return this.destroyed
  }

  /**
   * 显示模拟窗口，仅在可见性变化时发出 show。
   * @returns 无返回值。
   */
  show(): void {
    if (this.visible) return
    this.visible = true
    this.emit('show')
  }

  /**
   * 隐藏模拟窗口，通知实际的休眠监听器。
   * @returns 无返回值。
   */
  hide(): void {
    if (!this.visible) return
    this.visible = false
    this.focused = false
    this.emit('hide')
  }

  /**
   * 设置 Electron 焦点，不替原生激活修改前台 HWND。
   * @returns 无返回值。
   */
  focus(): void {
    this.focused = true
  }

  /**
   * 模拟 Electron 失焦通知，前台 HWND 由用例单独控制。
   * @returns 无返回值。
   */
  blur(): void {
    this.focused = false
    this.emit('blur')
  }

  /**
   * 模拟休眠时销毁并关闭原生宿主。
   * @returns 无返回值。
   */
  destroy(): void {
    this.destroyed = true
    this.emit('closed')
  }
}

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false },
  platform: { isMacOS: false, isWindows: true, isLinux: false }
}))

vi.mock('electron', () => ({
  app: { getAppPath: vi.fn(() => '/tmp/ztools'), focus: vi.fn() },
  BrowserWindow: MockBrowserWindow,
  globalShortcut: { register: mocks.registerAccelerator, unregister: vi.fn() },
  screen: Object.assign(new EventEmitter(), {
    getCursorScreenPoint: mocks.getCursorScreenPoint,
    getDisplayMatching: vi.fn(),
    getDisplayNearestPoint: vi.fn(() => ({
      id: 1,
      workArea: { x: 0, y: 0, width: 1920, height: 1080 }
    }))
  })
}))

vi.mock('../../src/main/api/shared/database', () => ({ default: { dbGet: mocks.dbGet } }))
vi.mock('../../src/main/core/dndManager.js', () => ({
  default: { shouldIgnoreHotkeys: vi.fn(() => false) }
}))
vi.mock('../../src/main/core/doubleTapManager.js', () => ({
  default: { register: mocks.registerDoubleTap }
}))
vi.mock('../../src/main/core/detachedWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { closeForHiddenHost: vi.fn() }
}))
vi.mock('../../src/main/core/globalInputManager.js', () => ({
  default: { on: mocks.globalInputOn, acquire: vi.fn() }
}))

vi.mock('../../src/main/core/native/index.js', () => ({
  WindowManager: {
    /**
     * 模拟附加输入队列期间先执行显示回调，再激活指定 HWND。
     * @param hwnd 目标窗口句柄。
     * @param show 首次显示的同步回调。
     * @returns 模拟原生激活结果。
     */
    activateOwnWindow: (hwnd: Buffer, show?: () => void) => {
      if (show) mocks.showInNativeActivation(hwnd, show)
      return mocks.activateOwnWindow(hwnd)
    },
    getActiveWindow: mocks.getActiveWindow,
    restoreForegroundWindow: mocks.restoreForegroundWindow,
    setNativeWindowRevealMask: mocks.setNativeWindowRevealMask
  }
}))

vi.mock('../../src/main/managers/clipboardManager', () => ({
  default: { getCurrentWindow: mocks.getCurrentWindow, activateApp: mocks.activateApp }
}))

vi.mock('../../src/main/managers/pluginManager', () => ({
  default: {
    hidePluginView: mocks.hidePluginView,
    updatePluginViewBounds: mocks.updatePluginViewBounds,
    invalidateLaunchPrechecks: mocks.invalidateLaunchPrechecks,
    onMainWindowVisibilityChanged: vi.fn(),
    getCurrentPluginPath: mocks.getCurrentPluginPath,
    getCurrentPluginView: mocks.getCurrentPluginView,
    focusPluginView: vi.fn(),
    forceRepaintCurrentView: mocks.forceRepaintCurrentView,
    isPluginViewFocused: vi.fn(() => false),
    isCurrentPluginSubInputVisible: vi.fn(() => false),
    restoreCurrentPluginViewHeightOnWindowShow: vi.fn()
  }
}))

vi.mock('../../src/main/utils/macPanelSpace', () => ({ prepareMacPanelForShow: vi.fn() }))
vi.mock('../../src/main/utils/windowUtils', () => ({ isWindows11: vi.fn(() => false) }))
vi.mock('../../src/main/utils/windowMaterial', () => ({
  getWindowsHostWindowOptions: vi.fn(() => ({})),
  getHostWindowMaterial: mocks.getHostWindowMaterial,
  /**
   * 模拟原生亚克力在宿主显示时刷新边框。
   * @param window 要监听的宿主窗口。
   * @returns 无返回值。
   */
  initializeWindowsHostWindowMaterial: (window: MockBrowserWindow): void => {
    window.on('show', mocks.syncWindowsHostWindowMaterial)
  },
  applyHostWindowOpacity: vi.fn()
}))

type TestWindowManager = Omit<
  typeof import('../../src/main/managers/windowManager').default,
  'createWindow' | 'getMainWindow'
> & {
  createWindow(): MockBrowserWindow
  getMainWindow(): MockBrowserWindow | null
  toggleWindow(): void
  toggleWindowFromDoubleTap(): void
}

/**
 * 重新加载单例并绑定测试使用的窗口宿主接口。
 * @returns 当前用例独享的窗口管理器。
 */
async function loadWindowManager(): Promise<TestWindowManager> {
  const { default: manager } = await import('../../src/main/managers/windowManager')
  // 通过生产装配接口观察休眠后的重绑定。
  manager.setHost({
    bindRecreatedMainWindow: mocks.bindRecreatedMainWindow,
    launchPlugin: vi.fn(),
    handleGlobalShortcutTrigger: vi.fn(),
    openSuperPanelAtCursor: vi.fn(),
    isFloatingBallEnabled: vi.fn(() => false),
    raiseFloatingBallAboveMainWindow: mocks.raiseFloatingBallAboveMainWindow,
    toggleFloatingBall: vi.fn(),
    updateFloatingBallTheme: vi.fn(),
    checkUpdate: vi.fn()
  })
  return manager as unknown as TestWindowManager
}

/**
 * 只统计通知搜索页的焦点消息，排除其他 IPC。
 * @param win 受测主窗口。
 * @returns 搜索焦点通知的次数。
 */
function countSearchFocus(win: MockBrowserWindow): number {
  return win.webContents.send.mock.calls.filter(([channel]) => channel === 'focus-search').length
}

/**
 * 模拟 Win32 前台窗口切换。
 * @param hwnd 当前前台窗口的数值句柄。
 * @param pid 当前前台进程的 PID，默认为 ZTools。
 * @returns 无返回值。
 */
function setForeground(hwnd: number, pid: number = process.pid): void {
  mocks.getActiveWindow.mockReturnValue({ pid, hwnd })
}

describe('WindowManager Windows hotkey activation (#488)', () => {
  beforeEach(() => {
    // 隔离管理器单例及其定时器，同时保持真实的 blur 隐藏流程开启。
    vi.resetModules()
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.stubEnv('ZTOOLS_E2E', undefined)
    nextHwnd = MAIN_HWND
    setForeground(OTHER_HWND, process.pid + 1)
    mocks.showInNativeActivation.mockImplementation((_hwnd, show) => show())
    mocks.activateOwnWindow.mockReturnValue(true)
    mocks.setNativeWindowRevealMask.mockReturnValue(true)
    mocks.getCurrentWindow.mockReturnValue(null)
  })

  afterEach(async () => {
    const { screen } = await import('electron')
    screen.removeAllListeners()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('在材质同步及插件重绘后合并显示和激活的悬浮球重排', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.getCurrentPluginPath.mockReturnValue('fixture-plugin')
    mocks.getCurrentPluginView.mockReturnValue({})
    manager.updateFocusTarget('plugin')

    manager.showWindow()
    expect(win.isFocused()).toBe(true)
    expect(mocks.raiseFloatingBallAboveMainWindow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.syncWindowsHostWindowMaterial).toHaveBeenCalledBefore(
      mocks.forceRepaintCurrentView
    )
    expect(mocks.raiseFloatingBallAboveMainWindow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.forceRepaintCurrentView).toHaveBeenCalledBefore(
      mocks.raiseFloatingBallAboveMainWindow
    )
    expect(mocks.raiseFloatingBallAboveMainWindow).toHaveBeenCalledTimes(1)

    // 可见窗口再次激活时不会发出 show，也要重新调整层级。
    manager.showWindow()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.forceRepaintCurrentView).toHaveBeenCalledTimes(1)
    expect(mocks.raiseFloatingBallAboveMainWindow).toHaveBeenCalledTimes(2)
  })

  it('窗口关闭时取消等待执行的悬浮球重排', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    const cancelImmediate = vi.spyOn(globalThis, 'clearImmediate')

    win.show()
    win.destroy()
    expect(cancelImmediate).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.raiseFloatingBallAboveMainWindow).not.toHaveBeenCalled()
    cancelImmediate.mockRestore()
  })

  it('可见主窗口单独收到 focus 时重排悬浮球', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    win.show()
    await vi.advanceTimersByTimeAsync(0)
    mocks.raiseFloatingBallAboveMainWindow.mockClear()

    win.emit('focus')
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.raiseFloatingBallAboveMainWindow).toHaveBeenCalledExactlyOnceWith(win)
  })

  it('仅校正可见窗口，屏幕变化与窗口重建都不会重复绑定监听', async () => {
    const manager = await loadWindowManager()
    const { screen } = await import('electron')
    vi.mocked(screen.getDisplayMatching).mockReturnValue({
      id: 2,
      workArea: { x: -1200, y: 0, width: 1200, height: 800 }
    } as Electron.Display)
    const win = manager.createWindow()
    screen.emit('display-removed', {}, {})
    expect(win.setBounds).not.toHaveBeenCalled()
    win.show()
    screen.emit('display-metrics-changed', {}, {}, ['colorSpace'])
    expect(win.setBounds).not.toHaveBeenCalled()

    // 工作区变化不应跟随另一块屏幕上的鼠标重新居中。
    for (const key of ['workArea', 'rotation', 'scaleFactor', 'bounds']) {
      screen.emit('display-metrics-changed', {}, {}, [key])
    }
    screen.emit('display-added', {}, {})
    screen.emit('display-removed', {}, {})
    expect(win.setBounds).toHaveBeenCalledTimes(6)
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: -800, y: 100, width: 800, height: 58 })
    win.emit('resize')
    expect(mocks.updatePluginViewBounds).toHaveBeenCalledOnce()
    win.destroy()
    expect(screen.listenerCount('display-metrics-changed')).toBe(0)
    const recreated = manager.createWindow()
    expect(screen.listenerCount('display-added')).toBe(1)
    recreated.destroy()
    expect(screen.listenerCount('display-removed')).toBe(0)
  })

  it.each(['宿主隐藏', '管理器隐藏'] as const)(
    '%s后不会在隐藏期间调整边界，并允许插件再次展开',
    async (hide) => {
      const manager = await loadWindowManager()
      const { screen } = await import('electron')
      vi.mocked(screen.getDisplayMatching).mockReturnValue({
        id: 1,
        workArea: { x: 0, y: 0, width: 1920, height: 1080 }
      } as Electron.Display)
      const win = manager.createWindow()
      win.getBounds.mockReturnValue({ x: 100, y: 100, width: 800, height: 59 })
      win.show()
      manager.setWindowSizeLock(true)
      manager.resizeMainWindow(600)
      expect(win.setBounds).not.toHaveBeenCalled()

      // 覆盖原生 hide() 和管理器入口，保留隐藏前尚未应用的请求高度。
      if (hide === '宿主隐藏') win.hide()
      else manager.hideWindow(false)
      expect(win.setBounds).not.toHaveBeenCalled()

      win.show()
      manager.resizeMainWindow(600)
      expect(win.setBounds).toHaveBeenCalledExactlyOnceWith({ width: 800, height: 600 })
    }
  )

  it('旧插件先等待休眠重建时，显式文件输入在同一就绪回执前作废旧预检', async () => {
    const manager = await loadWindowManager()
    mocks.dbGet.mockReturnValue({ mainWindowSleepEnabled: true, mainWindowSleepSeconds: 1 })
    const initial = manager.createWindow()
    initial.emit('ready-to-show')
    await vi.advanceTimersByTimeAsync(1000)
    expect(initial.isDestroyed()).toBe(true)

    // 旧启动先注册回调；若等到 show 时才作废它，旧回调会先占用唤醒序号。
    const oldLaunch = manager.ensureMainWindowReady().then(() => {
      if (!mocks.invalidateLaunchPrechecks.mock.calls.length) manager.showWindow()
    })
    const files = [{ name: 'new.txt', path: '/new.txt', isDirectory: false }]
    const search = manager.showSearch({ type: 'files', files })
    expect(mocks.invalidateLaunchPrechecks).toHaveBeenCalledOnce()
    expect(mocks.hidePluginView).not.toHaveBeenCalled()
    const win = manager.getMainWindow()!
    win.webContents.ipc.emit('main-search-ready')
    await oldLaunch
    await expect(search).resolves.toBe(true)
    expect(mocks.hidePluginView).toHaveBeenCalledOnce()
    expect(countSearchFocus(win)).toBe(1)
    expect(win.webContents.send).toHaveBeenCalledWith('focus-search', null, undefined, {
      type: 'files',
      files
    })
  })

  it('隐藏后的自动返回只清理插件占位，不重置普通搜索的文本和粘贴内容', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    await manager.updateAutoBackToSearch('30s')
    manager.showWindow()
    manager.hideWindow(false)
    await vi.advanceTimersByTimeAsync(30000)
    expect(mocks.hidePluginView).not.toHaveBeenCalled()
    expect(win.webContents.send).not.toHaveBeenCalledWith('back-to-search')

    // 尚未挂载原生视图时，当前路径来自 activeLaunch，也需要正常退出。
    manager.showWindow()
    mocks.getCurrentPluginPath.mockReturnValue('/loading')
    manager.hideWindow(false)
    await vi.advanceTimersByTimeAsync(30000)
    expect(mocks.hidePluginView).toHaveBeenCalledOnce()
    expect(win.webContents.send).toHaveBeenCalledWith('back-to-search')
  })

  it('首次显式唤出等待搜索页就绪，隐藏和可见时都只投递一次输入', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    const files = [{ name: 'example.txt', path: '/example.txt', isDirectory: false }]
    const pending = manager.showSearch({ type: 'files', files })
    win.emit('ready-to-show')
    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.hidePluginView).not.toHaveBeenCalled()
    expect(countSearchFocus(win)).toBe(0)

    // 原生插件释放后才允许渲染页接管本轮输入。
    win.webContents.ipc.emit('main-search-ready')
    await expect(pending).resolves.toBe(true)
    expect(mocks.hidePluginView).toHaveBeenCalledOnce()
    expect(mocks.hidePluginView.mock.invocationCallOrder[0]).toBeLessThan(
      win.webContents.focus.mock.invocationCallOrder[0]
    )
    expect(countSearchFocus(win)).toBe(1)
    expect(win.webContents.send).toHaveBeenLastCalledWith('focus-search', null, undefined, {
      type: 'files',
      files
    })

    // 可见窗口不会重复发出 show，空字符串也必须作为显式输入接收。
    await manager.showSearch({ type: 'text', text: '' })
    expect(mocks.hidePluginView).toHaveBeenCalledTimes(2)
    expect(win.webContents.focus).toHaveBeenCalledTimes(2)
    expect(countSearchFocus(win)).toBe(2)
    expect(win.webContents.send).toHaveBeenLastCalledWith('focus-search', null, undefined, {
      type: 'text',
      text: ''
    })
  })

  it('休眠重建期间只接收最新显式输入，隐藏会取消未就绪的唤出', async () => {
    const manager = await loadWindowManager()
    mocks.dbGet.mockReturnValue({ mainWindowSleepEnabled: true, mainWindowSleepSeconds: 1 })
    const initial = manager.createWindow()
    initial.emit('ready-to-show')
    await vi.advanceTimersByTimeAsync(1000)
    expect(initial.isDestroyed()).toBe(true)

    const obsolete = manager.showSearch({ type: 'text', text: '过期' })
    const latest = manager.showSearch({ type: 'text', text: '最新' })
    const recreated = manager.getMainWindow()!
    recreated.webContents.ipc.emit('main-search-ready')
    await expect(obsolete).resolves.toBe(false)
    await expect(latest).resolves.toBe(true)
    expect(countSearchFocus(recreated)).toBe(1)
    expect(recreated.webContents.send).toHaveBeenLastCalledWith('focus-search', null, undefined, {
      type: 'text',
      text: '最新'
    })

    // 主页面刷新也需要新的就绪回执，期间隐藏不能让过期投递重新弹出。
    recreated.webContents.emit('did-start-navigation', {}, '', false, true)
    const cancelled = manager.showSearch({ type: 'text', text: '取消' })
    manager.hideWindow(false)
    recreated.webContents.ipc.emit('main-search-ready')
    await expect(cancelled).resolves.toBe(false)
    expect(recreated.isVisible()).toBe(false)
    expect(countSearchFocus(recreated)).toBe(1)
  })

  it.each(['toggleWindow', 'toggleWindowFromDoubleTap'] as const)(
    'shows inside native activation with the exact launcher HWND on %s',
    async (toggle) => {
      const manager = await loadWindowManager()
      const win = manager.createWindow()
      setForeground(OTHER_HWND)
      mocks.showInNativeActivation.mockImplementationOnce((_hwnd, show) => {
        expect(win.isVisible()).toBe(false)
        show()
        win.blur()
        // 原生尚未切换前台，同步显示期间的 blur 不能把刚显示的窗口关掉。
        expect(win.isVisible()).toBe(true)
      })
      mocks.activateOwnWindow.mockImplementationOnce(() => {
        expect(win.isVisible()).toBe(true)
        setForeground(MAIN_HWND)
        return true
      })

      manager[toggle]()
      expect(win.isFocused()).toBe(true)
      expect(countSearchFocus(win)).toBe(1)
      expect(mocks.showInNativeActivation).toHaveBeenCalledExactlyOnceWith(
        win.getNativeWindowHandle(),
        expect.any(Function)
      )
      expect(mocks.activateOwnWindow).toHaveBeenCalledExactlyOnceWith(win.getNativeWindowHandle())
      expect(mocks.getActiveWindow.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
        mocks.activateOwnWindow.mock.invocationCallOrder[0]
      )
      await vi.advanceTimersByTimeAsync(500)
      expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
      expect(countSearchFocus(win)).toBe(1)
    }
  )

  it('activates the acrylic launcher immediately and ignores the previous summon frame', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.getHostWindowMaterial.mockReturnValue('acrylic')
    mocks.activateOwnWindow.mockImplementation(() => {
      setForeground(MAIN_HWND)
      return true
    })

    // 第一次唤出还没呈现就收起，再在同一 HWND 上重新打开。
    manager.toggleWindow()
    const firstRequest = win.webContents.send.mock.lastCall?.[2]
    expect(win.isFocused()).toBe(true)
    const hwnd = win.getNativeWindowHandle()
    expect(mocks.setNativeWindowRevealMask.mock.calls).toEqual([[hwnd, true]])
    expect(mocks.setNativeWindowRevealMask.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.showInNativeActivation.mock.invocationCallOrder[0]
    )
    manager.hideWindow(false)
    expect(mocks.setNativeWindowRevealMask).toHaveBeenLastCalledWith(hwnd, false)
    manager.toggleWindow()
    const nextRequest = win.webContents.send.mock.lastCall?.[2]
    expect(nextRequest).not.toBe(firstRequest)

    // 旧帧的回执不能提前揭开这次窗口。
    win.webContents.ipc.emit('main-search-frame-ready', {}, firstRequest)
    expect(mocks.setNativeWindowRevealMask).toHaveBeenLastCalledWith(hwnd, true)
    win.webContents.ipc.emit('main-search-frame-ready', {}, nextRequest)
    expect(mocks.setNativeWindowRevealMask.mock.calls).toEqual([
      [hwnd, true],
      [hwnd, false],
      [hwnd, true],
      [hwnd, false]
    ])
    expect(win.webContents.ipc.listenerCount('main-search-frame-ready')).toBe(0)
  })

  it('reveals the acrylic launcher even if the renderer never acknowledges a frame', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.getHostWindowMaterial.mockReturnValue('acrylic')
    const hwnd = win.getNativeWindowHandle()
    manager.toggleWindow()
    expect(mocks.setNativeWindowRevealMask.mock.calls).toEqual([[hwnd, true]])
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.setNativeWindowRevealMask.mock.calls).toEqual([
      [hwnd, true],
      [hwnd, false]
    ])
    expect(win.webContents.ipc.listenerCount('main-search-frame-ready')).toBe(0)
  })

  it('focuses normally when the native window cannot be masked', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.getHostWindowMaterial.mockReturnValue('acrylic')
    mocks.setNativeWindowRevealMask.mockReturnValue(false)
    manager.toggleWindow()
    expect(win.isVisible()).toBe(true)
    expect(win.webContents.send.mock.lastCall).toHaveLength(2)
    expect(win.webContents.send.mock.lastCall?.[0]).toBe('focus-search')
    expect(win.webContents.ipc.listenerCount('main-search-frame-ready')).toBe(0)
  })

  it('retries a double tap once if immediate activation leaves the wrong HWND foreground', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.activateOwnWindow.mockReturnValueOnce(true).mockImplementationOnce(() => {
      setForeground(MAIN_HWND)
      return true
    })

    manager.toggleWindowFromDoubleTap()
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
    expect(win.webContents.focus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.activateOwnWindow.mock.calls).toEqual([
      [win.getNativeWindowHandle()],
      [win.getNativeWindowHandle()]
    ])
    expect(mocks.showInNativeActivation).toHaveBeenCalledTimes(1)
    expect(win.webContents.focus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(2)
    expect(countSearchFocus(win)).toBe(1)
  })

  it('does not refocus the renderer when native activation leaves the wrong HWND foreground', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    setForeground(OTHER_HWND)
    manager.toggleWindow()
    const initialFocusCount = win.webContents.focus.mock.calls.length

    // 原生返回 true，但进程中的另一个窗口仍在前台。
    await vi.advanceTimersByTimeAsync(500)

    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(2)
    expect(mocks.getActiveWindow.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      mocks.activateOwnWindow.mock.invocationCallOrder.at(-1)!
    )
    expect(win.webContents.focus).toHaveBeenCalledTimes(initialFocusCount)
    expect(countSearchFocus(win)).toBe(1)
  })

  it('skips activation when the exact HWND becomes foreground before the retry', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()

    manager.toggleWindow()
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    setForeground(MAIN_HWND)
    await vi.advanceTimersByTimeAsync(500)

    expect(mocks.getActiveWindow).toHaveBeenCalled()
    expect(mocks.activateOwnWindow).toHaveBeenCalledExactlyOnceWith(win.getNativeWindowHandle())
    expect(win.isVisible()).toBe(true)
    expect(countSearchFocus(win)).toBe(1)
  })

  it.each(['toggleWindow', 'toggleWindowFromDoubleTap'] as const)(
    'shows and activates the new HWND only after the sleeping host finishes loading on %s',
    async (toggle) => {
      const manager = await loadWindowManager()
      mocks.dbGet.mockReturnValue({ mainWindowSleepEnabled: true, mainWindowSleepSeconds: 1 })
      const initial = manager.createWindow()
      initial.emit('ready-to-show')
      await vi.advanceTimersByTimeAsync(1000)
      expect(initial.isDestroyed()).toBe(true)
      expect(manager.isMainWindowSleeping()).toBe(true)

      manager[toggle]()
      const recreated = manager.getMainWindow()!
      expect(recreated).not.toBe(initial)
      expect(mocks.bindRecreatedMainWindow).toHaveBeenCalledWith(recreated)
      // 保持渲染页未就绪，跨过旧双击保护时间及重试间隔。
      await vi.advanceTimersByTimeAsync(400)
      expect(recreated.isVisible()).toBe(false)
      expect(mocks.activateOwnWindow).not.toHaveBeenCalled()
      expect(countSearchFocus(recreated)).toBe(0)

      mocks.activateOwnWindow.mockImplementationOnce(() => {
        setForeground(recreated.getNativeWindowHandle().readUInt32LE())
        return true
      })
      recreated.webContents.ipc.emit('main-search-ready')
      await vi.advanceTimersByTimeAsync(0)
      expect(recreated.isVisible()).toBe(true)
      expect(mocks.showInNativeActivation).toHaveBeenCalledExactlyOnceWith(
        recreated.getNativeWindowHandle(),
        expect.any(Function)
      )
      expect(mocks.activateOwnWindow).toHaveBeenCalledExactlyOnceWith(
        recreated.getNativeWindowHandle()
      )
      expect(countSearchFocus(recreated)).toBe(1)
    }
  )

  it('invalidates a retry across a hide even if the same HWND is visible again', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()

    mocks.activateOwnWindow.mockReturnValue(false)
    manager.toggleWindowFromDoubleTap()
    manager.hideWindow(false)
    expect(win.isVisible()).toBe(false)
    // 直接显示宿主，以免另一个管理器请求掩盖 hide 的失效逻辑。
    win.show()
    await vi.advanceTimersByTimeAsync(RETRY_MS)

    expect(win.isVisible()).toBe(true)
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
  })

  it.each(['toggleWindow', 'toggleWindowFromDoubleTap'] as const)(
    'restores the exact Explorer HWND on %s and accepts an immediate resummon',
    async (toggle) => {
      const manager = await loadWindowManager()
      const win = manager.createWindow()
      const explorer = { pid: process.pid + 1, hwnd: OTHER_HWND, app: 'explorer.exe' }
      // 缓存仍指向同一 Explorer 进程里的另一个窗口。
      mocks.getCurrentWindow.mockReturnValue({ ...explorer, hwnd: OTHER_HWND + 1 })
      mocks.getActiveWindow.mockReturnValue(explorer)
      manager[toggle]()
      expect(manager.getPreviousActiveWindow()).toEqual(explorer)
      setForeground(MAIN_HWND)

      // 模拟 Electron 先发 hide，再补发 blur，且应用内焦点报告已经过时。
      vi.spyOn(win, 'isFocused').mockReturnValue(false)
      const blur = vi.spyOn(win, 'blur')
      win.once('hide', () => win.emit('blur'))
      mocks.restoreForegroundWindow.mockImplementationOnce(() => {
        expect(win.isVisible()).toBe(false)
        mocks.getActiveWindow.mockReturnValue(explorer)
        return true
      })

      manager[toggle]()
      expect(win.isVisible()).toBe(false)
      expect(blur).not.toHaveBeenCalled()
      expect(mocks.restoreForegroundWindow).toHaveBeenCalledExactlyOnceWith(
        explorer.hwnd,
        explorer.pid
      )
      expect(mocks.activateApp).not.toHaveBeenCalled()

      manager[toggle]()
      expect(win.isVisible()).toBe(true)
      expect(countSearchFocus(win)).toBe(2)
      expect(win.webContents.send).toHaveBeenLastCalledWith('focus-search', explorer)
    }
  )

  it('does not let a pending retry activate a replacement host', async () => {
    const manager = await loadWindowManager()
    const initial = manager.createWindow()
    manager.toggleWindow()

    // 两个宿主都可见，单靠 isVisible 无法判定待执行请求是否仍属于当前实例。
    const replacement = manager.createWindow()
    replacement.show()
    await vi.advanceTimersByTimeAsync(RETRY_MS)

    expect(initial.isVisible()).toBe(true)
    expect(replacement.isVisible()).toBe(true)
    expect(mocks.activateOwnWindow).toHaveBeenCalledExactlyOnceWith(initial.getNativeWindowHandle())
  })

  it('invalidates a pending hotkey retry when superseded by a regular show', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.activateOwnWindow.mockReturnValue(false)
    manager.toggleWindowFromDoubleTap()

    manager.showWindow()
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2)

    expect(win.isVisible()).toBe(true)
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
  })

  it('repairs Electron focus once after a queued blur while the launcher remains foreground', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    const focus = vi.spyOn(win, 'focus')
    mocks.activateOwnWindow.mockImplementationOnce(() => {
      setForeground(MAIN_HWND)
      return true
    })
    manager.toggleWindowFromDoubleTap()
    focus.mockClear()

    // Win32 已激活，随后到达的 Electron blur 会使宿主无法接收键盘输入。
    win.blur()
    win.blur()
    expect(win.isVisible()).toBe(true)
    expect(win.isFocused()).toBe(false)
    expect(focus).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(win.isFocused()).toBe(true)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
    expect(countSearchFocus(win)).toBe(1)

    // 仍在保护期内，但前台 HWND 已切到外部窗口。
    setForeground(OTHER_HWND, process.pid + 1)
    win.blur()
    expect(win.isVisible()).toBe(false)
  })

  it('skips the queued Electron focus repair if an external window becomes foreground', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    const focus = vi.spyOn(win, 'focus')
    mocks.activateOwnWindow.mockImplementationOnce(() => {
      setForeground(MAIN_HWND)
      return true
    })
    manager.toggleWindowFromDoubleTap()
    focus.mockClear()

    // 前台在检查后切走，即使 Electron 还没有派发下一次 blur，也不能抢回焦点。
    win.blur()
    setForeground(OTHER_HWND, process.pid + 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(focus).not.toHaveBeenCalled()
  })

  it.each([
    { shortcut: 'Ctrl+Ctrl', delay: RETRY_MS - 1, dropInside: false, hidden: true },
    { shortcut: 'Ctrl+Space', delay: RETRY_MS - 1, dropInside: false, hidden: true },
    { shortcut: 'Ctrl+Ctrl', delay: RETRY_MS + 1, dropInside: false, hidden: true },
    { shortcut: 'Ctrl+Ctrl', delay: RETRY_MS - 1, dropInside: true, hidden: false }
  ])(
    'handles an outside press for $shortcut at $delay ms without blur (drop inside: $dropInside)',
    async ({ shortcut, delay, dropInside, hidden }) => {
      const manager = await loadWindowManager()
      const win = manager.createWindow()
      const mouseDown = mocks.globalInputOn.mock.calls.find(
        ([, event]) => event === 'mousedown'
      )![2]
      const mouseUp = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mouseup')![2]
      mocks.activateOwnWindow.mockReturnValue(false)
      expect(manager.registerShortcut(shortcut)).toBe(true)
      const register =
        shortcut === 'Ctrl+Ctrl' ? mocks.registerDoubleTap : mocks.registerAccelerator
      register.mock.calls[0][1]()

      await vi.advanceTimersByTimeAsync(delay)
      const attemptsBeforePress = mocks.activateOwnWindow.mock.calls.length
      mouseDown({ button: 1 })
      await vi.advanceTimersByTimeAsync(RETRY_MS)
      expect(win.isVisible()).toBe(true)
      expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(attemptsBeforePress)

      if (dropInside) mocks.getCursorScreenPoint.mockReturnValueOnce({ x: 150, y: 150 })
      mouseUp({ button: 1 })
      expect(win.isVisible()).toBe(!hidden)
    }
  )

  it.each([
    { name: 'foreground moved away', foreground: OTHER_HWND, x: 0, hidden: true },
    { name: 'foreground stayed on the launcher', foreground: MAIN_HWND, x: 0, hidden: false },
    { name: 'drag ended inside the launcher', foreground: OTHER_HWND, x: 150, hidden: false }
  ])('checks an outside release after successful activation without blur: $name', async (trial) => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    const mouseDown = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mousedown')![2]
    const mouseUp = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mouseup')![2]
    mocks.activateOwnWindow.mockImplementationOnce(() => {
      setForeground(MAIN_HWND)
      return true
    })

    manager.toggleWindowFromDoubleTap()
    // 保护期已过，Electron 的 BrowserWindow 焦点仍可能与 Win32 前台不同。
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
    mouseDown({ button: 1 })
    expect(win.isVisible()).toBe(true)
    setForeground(trial.foreground)
    expect(win.isFocused()).toBe(true)

    mocks.getCursorScreenPoint.mockReturnValueOnce({ x: trial.x, y: trial.x })
    mouseUp({ button: 1 })
    expect(win.isVisible()).toBe(!trial.hidden)
  })

  it('does not dismiss a new summon when an earlier outside press ends', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    const mouseDown = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mousedown')![2]
    const mouseUp = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mouseup')![2]
    manager.toggleWindowFromDoubleTap()

    mouseDown({ button: 1 })
    win.hide()
    manager.showWindow()
    mouseUp({ button: 1 })

    expect(win.isVisible()).toBe(true)
  })

  it('hides on an external blur before the retry without reclaiming foreground', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.activateOwnWindow.mockReturnValue(false)

    manager.toggleWindowFromDoubleTap()
    setForeground(MAIN_HWND)
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    setForeground(OTHER_HWND, process.pid + 1)
    win.blur()
    expect(win.isVisible()).toBe(false)

    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(mocks.activateOwnWindow).toHaveBeenCalledTimes(1)
  })
})
