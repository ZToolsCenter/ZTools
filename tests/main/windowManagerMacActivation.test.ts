import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { platform } from '@electron-toolkit/utils'
import { globalShortcut, screen } from 'electron'

type MockHandler = (...args: any[]) => void

const mocks = vi.hoisted(() => {
  const appFocus = vi.fn()
  const appHide = vi.fn()
  const appShow = vi.fn()
  const appIsHidden = vi.fn(() => false)
  const dbGet = vi.fn()
  const clipboardGetCurrentWindow = vi.fn()
  const clipboardActivateApp = vi.fn()
  const globalInputOn = vi.fn()
  const globalInputAcquire = vi.fn()
  const globalInputRelease = vi.fn()
  const nativeGetActiveWindow = vi.fn()
  const pluginViewIsFocused = vi.fn(() => false)
  const latestWindow = { current: null as any }

  const createMockWindow = (): any => {
    const handlers: Record<string, MockHandler[]> = {}
    const webContentsHandlers: Record<string, MockHandler[]> = {}

    const emit = (event: string, ...args: any[]): void => {
      for (const handler of handlers[event] || []) {
        handler(...args)
      }
    }

    const nativeHide = vi.fn()
    const win = {
      webContents: {
        mainFrame: {},
        ipc: { on: vi.fn() },
        once: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        isCrashed: vi.fn(() => false),
        setZoomFactor: vi.fn(),
        setVisualZoomLevelLimits: vi.fn(),
        on: vi.fn((event: string, handler: MockHandler) => {
          ;(webContentsHandlers[event] ||= []).push(handler)
        }),
        /**
         * 按注册顺序通知同一事件的全部订阅者。
         * @param event 页面事件名。
         * @param args 事件及其附加参数。
         * @returns 无返回值。
         */
        emit(event: string, ...args: unknown[]): void {
          // 快照保留当前轮次的监听器，避免宿主与弹窗的导航处理相互覆盖。
          for (const handler of [...(webContentsHandlers[event] ?? [])]) handler(...args)
        },
        focus: vi.fn(),
        send: vi.fn(),
        sendInputEvent: vi.fn(),
        isDestroyed: vi.fn(() => false),
        getURL: vi.fn(() => 'app://ztools')
      },
      contentView: { children: [] },
      setVisibleOnAllWorkspaces: vi.fn(),
      setParentWindow: vi.fn(),
      getParentWindow: vi.fn(() => null),
      getOpacity: vi.fn(() => 1),
      setOpacity: vi.fn(),
      hasShadow: vi.fn(() => true),
      setHasShadow: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setIgnoreMouseEvents: vi.fn(),
      setBounds: vi.fn(),
      setPosition: vi.fn(),
      getPosition: vi.fn(() => [100, 100]),
      // 激活用例的宿主只展示默认顶部栏，落点测试固定使用此屏幕坐标。
      getBounds: vi.fn(() => ({ x: 100, y: 100, width: 800, height: 58 })),
      isFocused: vi.fn(() => false),
      isVisible: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      isDestroyed: vi.fn(() => false),
      show: vi.fn(() => emit('show')),
      showInactive: vi.fn(() => emit('show')),
      emit,
      hide: nativeHide,
      nativeHide,
      destroy: vi.fn(),
      minimize: vi.fn(),
      blur: vi.fn(),
      focus: vi.fn(),
      loadFile: vi.fn(),
      loadURL: vi.fn(),
      on: vi.fn((event: string, handler: MockHandler) => {
        ;(handlers[event] ||= []).push(handler)
      }),
      once: vi.fn((event: string, handler: MockHandler) => {
        ;(handlers[event] ||= []).push(handler)
      })
    }

    latestWindow.current = win
    return win
  }

  return {
    appFocus,
    appHide,
    appShow,
    appIsHidden,
    dbGet,
    clipboardGetCurrentWindow,
    clipboardActivateApp,
    globalInputOn,
    globalInputAcquire,
    globalInputRelease,
    nativeGetActiveWindow,
    pluginViewIsFocused,
    latestWindow,
    createMockWindow
  }
})

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false },
  platform: { isMacOS: true, isWindows: false, isLinux: false }
}))

vi.mock('electron', () => ({
  nativeTheme: { shouldUseDarkColors: false },
  app: {
    getAppPath: vi.fn(() => '/tmp/ztools'),
    focus: mocks.appFocus,
    hide: mocks.appHide,
    show: mocks.appShow,
    isHidden: mocks.appIsHidden,
    dock: {
      show: vi.fn(),
      hide: vi.fn(),
      isVisible: vi.fn(() => false)
    }
  },
  BrowserWindow: vi.fn(function BrowserWindowMock() {
    return mocks.createMockWindow()
  }),
  globalShortcut: {
    register: vi.fn(() => true),
    unregister: vi.fn(),
    unregisterAll: vi.fn(),
    isRegistered: vi.fn(() => false)
  },
  Menu: {
    buildFromTemplate: vi.fn(() => ({}))
  },
  nativeImage: {
    createFromPath: vi.fn(() => ({
      setTemplateImage: vi.fn()
    }))
  },
  screen: {
    on: vi.fn(),
    removeListener: vi.fn(),
    // 光标固定在“副屏”（x<0），用于验证窗口/锚点的跨显示器同步
    getCursorScreenPoint: vi.fn(() => ({ x: -600, y: 800 })),
    getDisplayNearestPoint: vi.fn((point: { x: number; y: number }) =>
      point.x < 0
        ? { id: 2, workArea: { x: -1728, y: 254, width: 1728, height: 1117 } }
        : { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }
    )
  },
  Tray: vi.fn(() => ({
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    on: vi.fn(),
    popUpContextMenu: vi.fn()
  }))
}))

vi.mock('../../src/main/api/shared/database', () => ({
  default: {
    dbGet: mocks.dbGet,
    dbPut: vi.fn()
  }
}))

vi.mock('../../src/main/core/doubleTapManager.js', () => ({
  default: {
    register: vi.fn(),
    unregister: vi.fn(),
    unregisterAll: vi.fn()
  }
}))

vi.mock('../../src/main/core/globalInputManager.js', () => ({
  default: {
    on: mocks.globalInputOn,
    acquire: mocks.globalInputAcquire,
    release: mocks.globalInputRelease
  }
}))

vi.mock('../../src/main/core/native/index.js', () => ({
  WindowManager: {
    activateWindow: vi.fn(),
    getActiveWindow: mocks.nativeGetActiveWindow
  }
}))

vi.mock('../../src/main/managers/clipboardManager', () => ({
  default: {
    getCurrentWindow: mocks.clipboardGetCurrentWindow,
    activateApp: mocks.clipboardActivateApp
  }
}))

vi.mock('../../src/main/core/detachedWindowManager', () => ({
  default: {
    hasDetachedWindows: vi.fn(() => false)
  }
}))

vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { closeForHiddenHost: vi.fn(), getWindowAppearance: vi.fn() }
}))

vi.mock('../../src/main/core/superPanelManager', () => ({
  default: {
    broadcastToSuperPanel: vi.fn()
  }
}))

vi.mock('../../src/main/utils/windowUtils', () => ({
  isWindows11: vi.fn(() => false)
}))

vi.mock('../../src/main/managers/pluginManager', () => ({
  default: {
    onMainWindowVisibilityChanged: vi.fn(),
    getCurrentPluginPath: vi.fn(() => null),
    restoreCurrentPluginViewHeightOnWindowShow: vi.fn(),
    isPluginViewFocused: mocks.pluginViewIsFocused,
    isCurrentPluginSubInputVisible: vi.fn(() => false),
    focusPluginView: vi.fn(),
    forceRepaintCurrentView: vi.fn(),
    hidePluginView: vi.fn(),
    handlePluginEsc: vi.fn(),
    shouldSuppressMainHide: vi.fn(() => false)
  }
}))

describe('windowManager macOS activation', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.dbGet.mockReturnValue(null)
    mocks.clipboardGetCurrentWindow.mockReturnValue(null)
    mocks.clipboardActivateApp.mockReturnValue(true)
    mocks.appIsHidden.mockReturnValue(false)
    mocks.nativeGetActiveWindow.mockReturnValue(null)
    mocks.pluginViewIsFocused.mockReturnValue(false)
    mocks.latestWindow.current = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('按已注册的快捷键保留数字，注销应用绑定不释放同名全局键', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.registerShortcut('Command+3')
    windowManager.registerAppShortcut('Ctrl+1', '自定义')
    windowManager.registerAppShortcut('Option+2', '选项')
    windowManager.registerAppShortcut('Ctrl+Shift+4', '多个修饰键')
    expect(windowManager.getReservedQuickLaunchDigits(['Ctrl+1', 'Alt+5'])).toEqual({
      ctrl: [1],
      alt: [2, 5],
      meta: [3]
    })
    windowManager.unregisterAppShortcut('Ctrl+1')
    expect(windowManager.getReservedQuickLaunchDigits(['Ctrl+1']).ctrl).toEqual([1])
    expect(windowManager.getReservedQuickLaunchDigits([]).ctrl).toEqual([])
  })

  it('Linux 旧版 Option 与新版 Alt 应用快捷键都能触发并用对方的键名注销', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const originalFlags = { ...platform }
    try {
      // 注册使用 Node 平台名，按键分发使用 Electron Toolkit 的平台标志。
      Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'linux' })
      Object.assign(platform, { isMacOS: false, isLinux: true })
      const trigger = vi.fn().mockResolvedValue(undefined)
      windowManager.setHost({ handleGlobalShortcutTrigger: trigger } as unknown as Parameters<
        typeof windowManager.setHost
      >[0])
      windowManager.createWindow()
      const handlers = mocks.latestWindow.current.webContents.on.mock.calls as [
        string,
        MockHandler
      ][]
      const dispatch = handlers.find(([name]) => name === 'before-input-event')![1]
      const input = { type: 'keyDown', key: '1', code: 'Digit1', alt: true }

      // 两种键名都要优先分发给应用指令，注销后再交回搜索页。
      for (const [saved, removed] of [
        ['Option+1', 'Alt+1'],
        ['Alt+1', 'Option+1']
      ]) {
        const event = { preventDefault: vi.fn() }
        trigger.mockClear()
        windowManager.registerAppShortcut(saved, '应用指令')
        expect(windowManager.getReservedQuickLaunchDigits([]).alt).toEqual([1])
        dispatch(event, input)
        expect(trigger).toHaveBeenCalledExactlyOnceWith('应用指令', expect.any(Object))
        windowManager.unregisterAppShortcut(removed)
        expect(windowManager.getReservedQuickLaunchDigits([]).alt).toEqual([])
        dispatch(event, input)
        expect(trigger).toHaveBeenCalledOnce()
        expect(event.preventDefault).toHaveBeenCalledOnce()
      }
    } finally {
      // 恢复平台，避免影响后续 macOS 窗口用例。
      Object.assign(platform, originalFlags)
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it('搜索页物理数字键避开缩放拦截，优先触发应用快捷键，插件保留原分发', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    const { default: pluginManager } = await import('../../src/main/managers/pluginManager')
    const trigger = vi.fn().mockResolvedValue(undefined)
    windowManager.setHost({ handleGlobalShortcutTrigger: trigger } as unknown as Parameters<
      typeof windowManager.setHost
    >[0])
    windowManager.createWindow()
    const handlers = mocks.latestWindow.current.webContents.on.mock.calls as [string, MockHandler][]
    const dispatch = handlers.find(([name]) => name === 'before-input-event')![1]
    const event = { preventDefault: vi.fn() }
    const input = { type: 'keyDown', key: '-', code: 'Digit6', control: true }
    dispatch(event, input)
    dispatch(event, { ...input, type: 'keyUp' })
    expect(event.preventDefault).not.toHaveBeenCalled()

    // 即使键盘布局生成的字符不同，录制和匹配仍使用同一数字。
    windowManager.registerAppShortcut('Ctrl+6', '优先指令')
    dispatch(event, input)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(trigger).toHaveBeenCalledExactlyOnceWith('优先指令', expect.any(Object))

    // 原生缩放、插件和输入法均不应误走物理数字键分发。
    dispatch(event, { ...input, code: 'Minus' })
    dispatch(event, { ...input, code: 'Digit0', key: '0' })
    vi.mocked(pluginManager.getCurrentPluginPath).mockReturnValueOnce('plugin')
    dispatch(event, input)
    expect(event.preventDefault).toHaveBeenCalledTimes(4)
    dispatch(event, { ...input, key: '6', isComposing: true })
    dispatch(event, { ...input, key: 'AltGraph' })
    dispatch(event, { ...input, key: '&', alt: true })
    expect(event.preventDefault).toHaveBeenCalledTimes(4)
    expect(trigger).toHaveBeenCalledOnce()
  })

  it('shows the main panel without activating the app on macOS', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')

    windowManager.createWindow()
    windowManager.showWindow()

    const mainWindow = windowManager.getMainWindow()!
    expect((mainWindow as any).show).toHaveBeenCalled()
    expect((mainWindow as any).setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
    expect((mainWindow as any).setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
    expect((mainWindow as any).setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'modal-panel', 1)
    expect(mocks.appFocus).not.toHaveBeenCalled()
    expect((mainWindow as any).focus).not.toHaveBeenCalled()
  })

  it.each([
    { doubleTap: false, delay: 200 },
    { doubleTap: true, delay: 350 }
  ])(
    'hides after a single blur during the $delay ms summon guard',
    async ({ doubleTap, delay }) => {
      const { default: windowManager } = await import('../../src/main/managers/windowManager')
      windowManager.createWindow()
      const mainWindow = mocks.latestWindow.current
      windowManager.showWindow({ doubleTap })
      mainWindow.isVisible.mockReturnValue(true)
      mainWindow.nativeHide.mockClear()

      mainWindow.emit('blur')
      vi.advanceTimersByTime(delay - 1)
      expect(mainWindow.nativeHide).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(mainWindow.nativeHide).toHaveBeenCalledTimes(1)
      expect(mocks.clipboardActivateApp).not.toHaveBeenCalled()
    }
  )

  it.each(['main window', 'plugin'])(
    'keeps the panel open if the %s regains focus',
    async (target) => {
      const { default: windowManager } = await import('../../src/main/managers/windowManager')
      windowManager.createWindow()
      const mainWindow = mocks.latestWindow.current
      windowManager.showWindow()
      mainWindow.isVisible.mockReturnValue(true)
      mainWindow.nativeHide.mockClear()

      mainWindow.emit('blur')
      mainWindow.isFocused.mockReturnValue(target === 'main window')
      mocks.pluginViewIsFocused.mockReturnValue(target === 'plugin')
      vi.advanceTimersByTime(200)

      expect(mainWindow.nativeHide).not.toHaveBeenCalled()
    }
  )

  it.each(['close', 'reload', 'crash'])(
    'protects appearance editing from blur and shortcuts until %s',
    async (reason) => {
      const { default: windowManager } = await import('../../src/main/managers/windowManager')
      windowManager.createWindow()
      const win = mocks.latestWindow.current
      win.isVisible.mockReturnValue(true)
      const contents = win.webContents
      const ipc = Object.fromEntries(contents.ipc.on.mock.calls)
      const event = { senderFrame: contents.mainFrame, preventDefault: vi.fn() }
      const shortcut = { type: 'keyDown', meta: true, key: 'q' }

      // 重复开启和子框架伪造的关闭消息都不能改变保护的生命周期。
      const request = { id: 1, payload: { kind: 'command-appearance', name: '通用设置' } }
      ipc['floating-dialog:open'](event, request)
      const child = mocks.latestWindow.current
      expect(child).not.toBe(win)
      child.destroy.mockImplementation(() => child.emit('closed'))
      ipc['floating-dialog:open'](event, request)
      expect(mocks.latestWindow.current).toBe(child)
      ipc['floating-dialog:host-close']({ senderFrame: {} }, request.id)
      win.emit('blur')
      contents.emit('before-input-event', event, shortcut)
      expect(win.nativeHide).not.toHaveBeenCalled()
      expect(event.preventDefault).not.toHaveBeenCalled()

      if (reason === 'close') ipc['floating-dialog:host-close'](event, request.id)
      if (reason === 'reload')
        contents.emit('did-start-navigation', {}, 'app://ztools', false, true)
      if (reason === 'crash') contents.emit('render-process-gone')
      expect(child.destroy).toHaveBeenCalledOnce()
      win.emit('blur')
      expect(win.nativeHide).toHaveBeenCalledOnce()
      contents.emit('before-input-event', event, shortcut)
      expect(event.preventDefault).toHaveBeenCalledOnce()
    }
  )

  it('discards the previous pending blur when summoning again', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    windowManager.showWindow()
    mainWindow.isVisible.mockReturnValue(true)
    mainWindow.nativeHide.mockClear()

    mainWindow.emit('blur')
    vi.advanceTimersByTime(50)
    windowManager.showWindow()
    vi.advanceTimersByTime(200)

    expect(mainWindow.nativeHide).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'outside click without a blur', release: { x: 0, y: 0 }, delay: 50, hides: true },
    {
      name: 'outside click while a dialog is open',
      release: { x: 0, y: 0 },
      delay: 50,
      hides: false,
      dialog: true
    },
    {
      name: 'drop inside before the guard expires',
      release: { x: 150, y: 150 },
      delay: 50,
      hides: false
    },
    {
      name: 'drop inside after the guard expires',
      release: { x: 150, y: 150 },
      delay: 250,
      hides: false
    }
  ])('handles $name during a summon', async ({ release, delay, hides, dialog }) => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    const mouseDown = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mousedown')![2]
    const mouseUp = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mouseup')![2]
    windowManager.showWindow()
    mainWindow.isVisible.mockReturnValue(true)
    mainWindow.nativeHide.mockClear()

    vi.mocked(screen.getCursorScreenPoint).mockReturnValueOnce({ x: 0, y: 0 })
    mouseDown({ button: 1 })
    if (dialog) windowManager.withBlurHideSuppressedSync(() => mainWindow.emit('blur'))
    vi.advanceTimersByTime(delay)
    expect(mainWindow.nativeHide).not.toHaveBeenCalled()

    vi.mocked(screen.getCursorScreenPoint).mockReturnValueOnce(release)
    mouseUp({ button: 1 })
    expect(mainWindow.nativeHide).toHaveBeenCalledTimes(hides ? 1 : 0)
    vi.advanceTimersByTime(200)
    expect(mainWindow.nativeHide).toHaveBeenCalledTimes(hides ? 1 : 0)
    expect(mocks.clipboardActivateApp).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'drop inside', point: { x: 150, y: 150 }, hides: false },
    { name: 'release outside', point: { x: 0, y: 0 }, hides: true }
  ])('waits for mouseup after overlay dismissal before a $name', async ({ point, hides }) => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    const mouseDown = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mousedown')![2]
    const mouseUp = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mouseup')![2]
    mainWindow.isVisible.mockReturnValue(true)

    // Finder 中按下左键时浮层仍持有保护，复查时还不能确定拖拽落点。
    const release = windowManager.acquireBlurHideSuppression()
    mouseDown({ button: 1 })
    vi.advanceTimersByTime(50)
    release()
    windowManager.recheckBlurHideAfterFloatingOverlay()
    expect(mainWindow.nativeHide).not.toHaveBeenCalled()

    vi.mocked(screen.getCursorScreenPoint).mockReturnValueOnce(point)
    mouseUp({ button: 1 })
    expect(mainWindow.nativeHide).toHaveBeenCalledTimes(hides ? 1 : 0)
    expect(mainWindow.focus).toHaveBeenCalledTimes(hides ? 0 : 1)
  })

  it('rechecks a quick outside click after the double-tap summon guard expires', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    const mouseDown = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mousedown')![2]
    const mouseUp = mocks.globalInputOn.mock.calls.find(([, event]) => event === 'mouseup')![2]
    windowManager.showWindow({ doubleTap: true })
    mainWindow.isVisible.mockReturnValue(true)
    mainWindow.nativeHide.mockClear()

    // 短点击在浮层释放保护前已经结束，不会再收到鼠标松开事件。
    const release = windowManager.acquireBlurHideSuppression()
    mouseDown({ button: 1 })
    mouseUp({ button: 1 })
    vi.advanceTimersByTime(50)
    release()
    windowManager.recheckBlurHideAfterFloatingOverlay()
    vi.advanceTimersByTime(299)
    expect(mainWindow.nativeHide).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(mainWindow.nativeHide).toHaveBeenCalledOnce()
    expect(mocks.clipboardActivateApp).not.toHaveBeenCalled()
  })

  it('migrates into a fullscreen Space without activating the app', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    mocks.nativeGetActiveWindow.mockReturnValue({
      app: 'Keynote',
      pid: 4242,
      isFullscreen: true,
      x: 0,
      y: 0,
      width: 1440,
      height: 900
    })

    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    windowManager.showWindow()

    expect(mocks.appFocus).not.toHaveBeenCalled()
    expect(mainWindow.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
    expect(mainWindow.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
    expect(mainWindow.show).toHaveBeenCalled()
    expect(mainWindow.focus).not.toHaveBeenCalled()
    // 只在透明迁移期间挂到锚点，正式显示前恢复为独立窗口。
    expect(mainWindow.setParentWindow).toHaveBeenCalledTimes(2)
    expect(mainWindow.setParentWindow.mock.calls[0][0]).not.toBe(mainWindow)
    expect(mainWindow.setParentWindow).toHaveBeenLastCalledWith(null)
    expect(mainWindow.setOpacity.mock.calls).toEqual([[0], [1]])
    expect(mainWindow.showInactive).toHaveBeenCalledTimes(1)
    expect(mainWindow.nativeHide).toHaveBeenCalledTimes(1)
    expect(
      mainWindow.webContents.send.mock.calls.filter(
        ([channel]: [string]) => channel === 'focus-search'
      )
    ).toHaveLength(1)
    expect(mainWindow.setParentWindow.mock.invocationCallOrder[1]).toBeLessThan(
      mainWindow.show.mock.invocationCallOrder[0]
    )

    // 锚点只参与本次迁移；下次呼出仍按主窗口的目标显示器重新创建。
    const anchor = mainWindow.setParentWindow.mock.calls[0][0]
    anchor.setPosition.mockClear()
    mainWindow.setPosition.mockClear()
    windowManager.showWindow()
    vi.runOnlyPendingTimers()
    expect(anchor.destroy).toHaveBeenCalledTimes(1)
    expect(mainWindow.setPosition).toHaveBeenCalled()
  })

  it('keeps desktop summons independent after a fullscreen summon', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    windowManager.showWindow()
    expect(mainWindow.setParentWindow).toHaveBeenLastCalledWith(null)
    mainWindow.setParentWindow.mockClear()

    mocks.nativeGetActiveWindow.mockReturnValue({ pid: 4242, isFullscreen: true })
    windowManager.showWindow()
    expect(mainWindow.setParentWindow).toHaveBeenLastCalledWith(null)
    const firstAnchor = mainWindow.setParentWindow.mock.calls[0][0]

    // 普通桌面同样登记 Space，正式显示时仍保持独立窗口。
    mocks.nativeGetActiveWindow.mockReturnValue({ pid: 4242, isFullscreen: false })
    mainWindow.setParentWindow.mockClear()
    mainWindow.showInactive.mockClear()
    mainWindow.show.mockClear()
    windowManager.showWindow()
    expect(mainWindow.setParentWindow).toHaveBeenLastCalledWith(null)
    expect(mainWindow.showInactive).toHaveBeenCalledTimes(1)
    expect(mainWindow.show).toHaveBeenCalledTimes(1)
    vi.runOnlyPendingTimers()
    expect(firstAnchor.destroy).toHaveBeenCalledTimes(1)

    // 普通桌面和全屏都不会复用已销毁锚点。
    windowManager.showWindow()
    expect(firstAnchor.destroy).toHaveBeenCalledTimes(1)
    mocks.nativeGetActiveWindow.mockReturnValue({ pid: 4242, isFullscreen: true })
    windowManager.showWindow()
    const nextAnchor = mainWindow.setParentWindow.mock.calls.at(-2)[0]
    expect(nextAnchor).not.toBe(firstAnchor)
    expect(mainWindow.setParentWindow).toHaveBeenLastCalledWith(null)
    vi.runOnlyPendingTimers()
    expect(nextAnchor.destroy).toHaveBeenCalledTimes(1)
  })

  it('restores the window and shows it on the same summon if migration fails', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    mainWindow.getOpacity.mockReturnValue(0.8)
    mainWindow.showInactive.mockImplementationOnce(() => {
      throw new Error('Space migration failed')
    })
    mocks.nativeGetActiveWindow.mockReturnValue({ pid: 4242, isFullscreen: true })

    windowManager.showWindow()
    expect(mainWindow.setParentWindow).toHaveBeenLastCalledWith(null)
    expect(mainWindow.setOpacity).toHaveBeenLastCalledWith(0.8)
    expect(mainWindow.show).toHaveBeenCalledTimes(1)
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('focus-search', null)
  })

  it('keeps the non-activating panel when the foreground app is not fullscreen', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    mocks.nativeGetActiveWindow.mockReturnValue({
      app: 'Finder',
      pid: 4242,
      isFullscreen: false,
      x: 0,
      y: 0,
      width: 1440,
      height: 900
    })

    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    windowManager.showWindow()

    expect(mocks.appFocus).not.toHaveBeenCalled()
    expect(mainWindow.focus).not.toHaveBeenCalled()
    expect(mainWindow.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
    expect(mainWindow.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'modal-panel', 1)
    expect(mainWindow.show).toHaveBeenCalled()
  })

  it('hides a visible unfocused main window when explicitly toggled', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current
    mainWindow.isVisible.mockReturnValue(true)
    windowManager.setPreviousActiveWindow({ app: 'Previously Focused App' } as any)

    windowManager.toggleWindowVisibility()

    expect(mainWindow.nativeHide).toHaveBeenCalledTimes(1)
    expect(mainWindow.setOpacity).not.toHaveBeenCalled()
    expect(mainWindow.setHasShadow).not.toHaveBeenCalled()
    expect(mainWindow.webContents.sendInputEvent).toHaveBeenCalledExactlyOnceWith({
      type: 'mouseLeave',
      x: -1,
      y: -1
    })
    expect(mainWindow.webContents.sendInputEvent).toHaveBeenCalledBefore(mainWindow.nativeHide)
    expect(mainWindow.show).not.toHaveBeenCalled()
    expect(mocks.clipboardActivateApp).not.toHaveBeenCalled()
  })

  it('preserves the native hide transition for a normal dismissal', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const panel = mocks.latestWindow.current
    panel.isVisible.mockReturnValue(true)

    windowManager.hideWindow()

    expect(panel.nativeHide).toHaveBeenCalledOnce()
    expect(panel.setOpacity).not.toHaveBeenCalled()
    expect(panel.setHasShadow).not.toHaveBeenCalled()
  })

  it('does not restore focus when a hidden main window receives a hide request', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')

    windowManager.createWindow()
    mocks.latestWindow.current.isVisible.mockReturnValue(false)
    windowManager.setPreviousActiveWindow({
      app: 'Previously Focused App',
      bundleId: 'com.example.previous'
    } as any)

    windowManager.hideWindow(true)

    expect(mocks.appHide).not.toHaveBeenCalled()
    expect(mocks.clipboardActivateApp).not.toHaveBeenCalled()
  })

  it('migrates to the current Space even when native fullscreen information is missing', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    // AX 信息缺失时仍可能位于全屏 Space，不能将迁移绑定到 isFullscreen。
    mocks.nativeGetActiveWindow.mockReturnValue({ app: 'Warp.app', pid: 4242 })
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current

    windowManager.showWindow()

    expect(mainWindow.setParentWindow.mock.calls[0]?.[0]).toBeDefined()
    expect(mainWindow.setParentWindow).toHaveBeenLastCalledWith(null)
    expect(mainWindow.show).toHaveBeenCalledTimes(1)
    expect(mocks.appFocus).not.toHaveBeenCalled()
  })

  it('uses a fresh anchor on each desktop summon and releases it after migration', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.createWindow()
    const mainWindow = mocks.latestWindow.current

    windowManager.showWindow()
    const firstAnchor = mainWindow.setParentWindow.mock.calls[0]?.[0]
    expect(firstAnchor).toBeDefined()
    expect(firstAnchor.destroy).not.toHaveBeenCalled()

    // 连续呼出也不会复用仍等待原生动画结束的锚点。
    windowManager.showWindow()
    const nextAnchor = mainWindow.setParentWindow.mock.calls[2]?.[0]
    expect(nextAnchor).toBeDefined()
    expect(nextAnchor).not.toBe(firstAnchor)
    vi.runOnlyPendingTimers()
    expect(firstAnchor.destroy).toHaveBeenCalledTimes(1)
    expect(nextAnchor.destroy).toHaveBeenCalledTimes(1)
  })

  it('captures the current active window and clears stale state when capture fails', async () => {
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    const currentWindow = {
      app: 'Current App',
      bundleId: 'com.example.current'
    }

    mocks.clipboardGetCurrentWindow.mockReturnValueOnce(currentWindow).mockReturnValueOnce(null)

    expect(windowManager.captureCurrentActiveWindow()).toEqual(currentWindow)
    expect(windowManager.getPreviousActiveWindow()).toEqual(currentWindow)
    expect(windowManager.captureCurrentActiveWindow()).toBeNull()
    expect(windowManager.getPreviousActiveWindow()).toBeNull()
  })
})

/**
 * 快捷键注册失败原因的平台差异。
 *
 * 只有在「Linux + 主动选择原生 Wayland」时才给出 Wayland 专属说明；
 * macOS/Windows 必须保持完全原有行为（getShortcutRegistrationError 为 null，
 * 设置页回落为「快捷键已被占用」），否则就是移植改动泄漏到了其它平台。
 */
describe('快捷键注册失败原因的平台隔离', () => {
  const realPlatform = process.platform
  const setPlatform = (value: string): void => {
    Object.defineProperty(process, 'platform', { value, configurable: true })
  }

  beforeEach(async () => {
    // windowManager 是单例，失败原因字段会跨用例残留：先做一次成功注册把它清成 null
    vi.mocked(globalShortcut.register).mockReturnValue(true)
    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.registerShortcut('Ctrl+Alt+P')
  })

  afterEach(() => {
    setPlatform(realPlatform)
    delete process.env.ZTOOLS_NATIVE_WAYLAND
    delete process.env.XDG_SESSION_TYPE
  })

  it.each(['darwin', 'win32'])(
    '%s 改绑与回滚均失败后保留显示值，但释放旧数字键',
    async (platformName) => {
      setPlatform(platformName)
      const { default: windowManager } = await import('../../src/main/managers/windowManager')
      expect(windowManager.registerShortcut('Ctrl+7')).toBe(true)
      expect(windowManager.getReservedQuickLaunchDigits([]).ctrl).toEqual([7])

      // 回滚成功仍占用旧键，连续失败时新旧键都不再占用。
      vi.mocked(globalShortcut.register).mockReturnValueOnce(false).mockReturnValueOnce(true)
      expect(windowManager.registerShortcut('Ctrl+8')).toBe(false)
      expect(windowManager.getReservedQuickLaunchDigits([]).ctrl).toEqual([7])
      vi.mocked(globalShortcut.register).mockReturnValue(false)
      expect(windowManager.registerShortcut('Ctrl+8')).toBe(false)
      expect(windowManager.getCurrentShortcut()).toBe('Ctrl+7')
      expect(windowManager.getReservedQuickLaunchDigits([]).ctrl).toEqual([])
    }
  )

  it.each(['darwin', 'win32'])('%s 下不设置失败原因（保持原有提示）', async (platformName) => {
    setPlatform(platformName)
    process.env.XDG_SESSION_TYPE = 'wayland'
    process.env.ZTOOLS_NATIVE_WAYLAND = '1'
    vi.mocked(globalShortcut.register).mockReturnValue(false)

    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.registerShortcut('Ctrl+Alt+Q')

    expect(windowManager.getShortcutRegistrationError()).toBeNull()
  })

  it('Linux + 原生 Wayland 下给出可操作的原因', async () => {
    setPlatform('linux')
    process.env.XDG_SESSION_TYPE = 'wayland'
    process.env.ZTOOLS_NATIVE_WAYLAND = '1'
    vi.mocked(globalShortcut.register).mockReturnValue(false)

    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.registerShortcut('Ctrl+Alt+Q')

    expect(windowManager.getShortcutRegistrationError()).toContain('Wayland')
  })

  it('Linux 但未选择原生 Wayland 时同样不设置（回落原有提示）', async () => {
    setPlatform('linux')
    process.env.XDG_SESSION_TYPE = 'wayland'
    vi.mocked(globalShortcut.register).mockReturnValue(false)

    const { default: windowManager } = await import('../../src/main/managers/windowManager')
    windowManager.registerShortcut('Ctrl+Alt+Q')

    expect(windowManager.getShortcutRegistrationError()).toBeNull()
  })
})
