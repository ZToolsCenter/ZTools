import { EventEmitter } from 'node:events'
import { ipcMain, screen } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const originalPlatform = process.platform

const mockState = vi.hoisted(() => {
  const createdWindows: Array<{
    webContents: EventEmitter & { send: ReturnType<typeof vi.fn> }
    isDestroyed: ReturnType<typeof vi.fn>
    isVisible: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
    focus: ReturnType<typeof vi.fn>
    moveAbove: ReturnType<typeof vi.fn>
    moveTop: ReturnType<typeof vi.fn>
    show: ReturnType<typeof vi.fn>
    setAlwaysOnTop: ReturnType<typeof vi.fn>
    loadFile: ReturnType<typeof vi.fn>
    bounds: Electron.Rectangle
    setBounds: ReturnType<typeof vi.fn>
  }> = []
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  const dbStore = new Map<string, Record<string, unknown>>()
  return {
    createdWindows,
    ipcHandlers,
    dbStore,
    currentUser: null as { avatar: string; nickname: string; uid: string } | null
  }
})

vi.mock('electron', async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events')

  class MockBrowserWindow extends NodeEventEmitter {
    readonly webContents = Object.assign(new NodeEventEmitter(), {
      send: vi.fn()
    })
    private destroyed = false
    isDestroyed = vi.fn(() => this.destroyed)
    isVisible = vi.fn(() => true)
    focus = vi.fn()
    moveAbove = vi.fn()
    moveTop = vi.fn()
    show = vi.fn()
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    getPosition = vi.fn(() => [this.bounds.x, this.bounds.y])
    getBounds = vi.fn(() => this.bounds)
    setBounds = vi.fn((bounds: Electron.Rectangle) => {
      this.bounds = bounds
    })
    loadFile = vi.fn(async () => {})
    destroy = vi.fn(() => {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    })

    /**
     * 记录新建的悬浮球测试窗口，供断言读取其 webContents 消息。
     * @param bounds 初始窗口边界。
     * @returns 测试窗口。
     */
    constructor(public bounds: Electron.Rectangle) {
      super()
      mockState.createdWindows.push(this)
    }
  }

  const ipcMainEmitter = Object.assign(new NodeEventEmitter(), {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      mockState.ipcHandlers.set(channel, handler)
    })
  })

  const nativeThemeEmitter = Object.assign(new NodeEventEmitter(), {
    shouldUseDarkColors: false
  })

  return {
    BrowserWindow: MockBrowserWindow,
    ipcMain: ipcMainEmitter,
    nativeTheme: nativeThemeEmitter,
    screen: Object.assign(new NodeEventEmitter(), {
      getPrimaryDisplay: vi.fn(() => ({
        workArea: { x: 0, y: 0, width: 1440, height: 900 }
      })),
      getDisplayNearestPoint: vi.fn(() => ({
        workArea: { x: 0, y: 0, width: 1440, height: 900 }
      })),
      getCursorScreenPoint: vi.fn(() => ({ x: 100, y: 100 }))
    })
  }
})

vi.mock('../../src/main/api/shared/database', () => ({
  default: {
    dbGet: vi.fn((key: string) => mockState.dbStore.get(key) ?? null),
    dbPut: vi.fn((key: string, value: Record<string, unknown>) => {
      mockState.dbStore.set(key, { ...value })
      return { ok: true }
    })
  }
}))

vi.mock('../../src/main/managers/pluginManager', () => ({
  default: {
    broadcastToPluginWebContents: vi.fn()
  }
}))

vi.mock('../../src/main/managers/windowManager', () => ({
  default: {
    refreshTrayMenu: vi.fn(),
    getMainWindow: vi.fn(() => null),
    isMainWindowSleeping: vi.fn(() => false),
    showWindow: vi.fn(),
    showSearch: vi.fn(async () => true),
    hideWindow: vi.fn(),
    ensureMainWindowReady: vi.fn(async () => null),
    showSettings: vi.fn(async () => {})
  }
}))

vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: {
    showMenu: vi.fn(async () => null)
  }
}))

vi.mock('../../src/main/core/account/userProfileStore', () => ({
  getCurrentUserInfo: vi.fn(() => mockState.currentUser)
}))

import floatingBallManager from '../../src/main/core/floatingBallManager'
import windowManager from '../../src/main/managers/windowManager'
import { getCurrentUserInfo } from '../../src/main/core/account/userProfileStore'

const mainWindow = {
  isDestroyed: vi.fn(() => false),
  isVisible: vi.fn(() => true),
  getMediaSourceId: vi.fn(() => 'window:123:0')
}
const main = mainWindow as unknown as Electron.BrowserWindow

describe('FloatingBallManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState.createdWindows.length = 0
    mockState.ipcHandlers.clear()
    mockState.dbStore.clear()
    mockState.currentUser = null
  })

  afterEach(() => {
    floatingBallManager.cleanup()
    ipcMain.removeAllListeners()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it.each([
    { platform: 'darwin', level: ['modal-panel', 2], moves: 1 },
    { platform: 'win32', level: ['floating'], moves: 0 },
    { platform: 'linux', level: ['floating'], moves: 1 }
  ])('在 $platform 保持悬浮球层级且不改变焦点或边界', async ({ platform, level, moves }) => {
    Object.defineProperty(process, 'platform', { value: platform })
    await floatingBallManager.setEnabled(true)
    const ball = mockState.createdWindows[0]
    expect(ball.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(true, ...level)

    floatingBallManager.raiseAboveMainWindow(main)
    expect(ball.moveTop).toHaveBeenCalledTimes(moves)
    if (platform === 'win32') {
      expect(ball.moveAbove).toHaveBeenCalledExactlyOnceWith('window:123:0')
    } else {
      expect(ball.moveAbove).not.toHaveBeenCalled()
    }
    expect(ball.show).not.toHaveBeenCalled()
    expect(ball.focus).not.toHaveBeenCalled()
    expect(ball.setBounds).not.toHaveBeenCalled()
  })

  it('跳过隐藏、已销毁或已禁用的悬浮球', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await floatingBallManager.setEnabled(true)
    const ball = mockState.createdWindows[0]

    ball.isVisible.mockReturnValueOnce(false)
    floatingBallManager.raiseAboveMainWindow(main)
    ball.isDestroyed.mockReturnValueOnce(true)
    floatingBallManager.raiseAboveMainWindow(main)
    await floatingBallManager.setEnabled(false)
    floatingBallManager.raiseAboveMainWindow(main)

    expect(ball.moveAbove).not.toHaveBeenCalled()
    expect(ball.moveTop).not.toHaveBeenCalled()
    expect(ball.show).not.toHaveBeenCalled()
    expect(ball.focus).not.toHaveBeenCalled()
    expect(ball.setBounds).not.toHaveBeenCalled()
  })

  it('Windows 跳过不可用的主窗口，调整失败后保留原层级', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await floatingBallManager.setEnabled(true)
    const ball = mockState.createdWindows[0]

    mainWindow.isDestroyed.mockReturnValueOnce(true)
    floatingBallManager.raiseAboveMainWindow(main)
    mainWindow.isVisible.mockReturnValueOnce(false)
    floatingBallManager.raiseAboveMainWindow(main)
    floatingBallManager.raiseAboveMainWindow({
      ...mainWindow,
      getMediaSourceId: undefined
    } as unknown as Electron.BrowserWindow)
    expect(ball.moveAbove).not.toHaveBeenCalled()

    ball.moveAbove.mockImplementationOnce(() => {
      throw new Error('窗口句柄已失效')
    })
    expect(() => floatingBallManager.raiseAboveMainWindow(main)).not.toThrow()
    expect(ball.moveAbove).toHaveBeenCalledTimes(1)
    expect(ball.moveTop).not.toHaveBeenCalled()
  })

  it('主窗口已可见时，新建悬浮球会立即调整到主窗口上方', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.mocked(windowManager.getMainWindow).mockReturnValueOnce(main)

    await floatingBallManager.setEnabled(true)
    const ball = mockState.createdWindows[0]

    expect(ball.moveAbove).toHaveBeenCalledExactlyOnceWith('window:123:0')
    expect(ball.show).not.toHaveBeenCalled()
    expect(ball.focus).not.toHaveBeenCalled()
  })

  it.each([
    [undefined, 84],
    [48, 84],
    [56, 88],
    [80, 100]
  ])('按历史尺寸 %s 保持球心，保存并重建后不再偏移', async (windowSize, expected) => {
    mockState.dbStore.set('settings-general', {
      floatingBallEnabled: true,
      floatingBallPosition: { x: 100, y: 100, windowSize }
    })
    await floatingBallManager.init()
    const ball = mockState.createdWindows[0]
    const position = { x: expected, y: expected }
    expect(ball.bounds).toMatchObject({ ...position, width: 80, height: 80 })
    ipcMain.emit('floating-ball-drag-end', { sender: ball.webContents })
    expect(mockState.dbStore.get('settings-general')?.floatingBallPosition).toEqual({
      ...position,
      windowSize: 80
    })
    await floatingBallManager.setEnabled(false)
    await floatingBallManager.setEnabled(true)
    expect(mockState.createdWindows[1].bounds).toMatchObject(position)
  })

  it('显示器移除时按当前坐标校正，拖动时允许跨屏且销毁后解除监听', async () => {
    mockState.dbStore.set('settings-general', {
      floatingBallEnabled: true,
      floatingBallPosition: { x: 100, y: 100, windowSize: 80 }
    })
    await floatingBallManager.init()
    await floatingBallManager.setEnabled(true)
    const ball = mockState.createdWindows[0]
    const event = { sender: ball.webContents }
    expect(screen.listenerCount('display-removed')).toBe(1)
    // 单击也会发送 drag-start，未越过拖动阈值时仍要响应重排。
    ipcMain.emit('floating-ball-drag-start', event)
    vi.mocked(screen.getDisplayNearestPoint).mockReturnValueOnce({
      scaleFactor: 1.5,
      workArea: { x: -1200, y: -800, width: 1200, height: 800 }
    } as Electron.Display)
    screen.emit('display-removed', {}, {})
    expect(ball.bounds).toEqual({ x: -80, y: -80, width: 80, height: 80 })
    ipcMain.emit('floating-ball-drag-start', event)
    vi.mocked(screen.getCursorScreenPoint).mockReturnValueOnce({ x: 160, y: 160 })
    ipcMain.emit('floating-ball-dragging', event)
    screen.emit('display-metrics-changed', {}, {}, ['workArea'])
    expect(ball.bounds).toEqual({ x: -20, y: -20, width: 80, height: 80 })
    ipcMain.emit('floating-ball-drag-end', event)
    expect(ball.bounds).toEqual({ x: 0, y: 0, width: 80, height: 80 })
    floatingBallManager.cleanup()
    expect(screen.listenerCount('display-removed')).toBe(0)
    expect(screen.listenerCount('display-metrics-changed')).toBe(0)
  })

  it('拖入文件使用显式搜索，未配置双击仍普通唤出，已配置时只投递指令', async () => {
    mockState.dbStore.set('settings-general', { floatingBallEnabled: true })
    await floatingBallManager.init()
    const sender = mockState.createdWindows[0].webContents
    const files = [{ name: 'test.txt', path: '/test.txt', isDirectory: false }]
    ipcMain.emit('floating-ball-file-drop', { sender }, files)
    expect(windowManager.showSearch).toHaveBeenCalledExactlyOnceWith({ type: 'files', files })
    expect(windowManager.showWindow).not.toHaveBeenCalled()

    ipcMain.emit('floating-ball-double-click', { sender })
    expect(windowManager.showWindow).toHaveBeenCalledOnce()
    const send = vi.fn()
    vi.mocked(windowManager.ensureMainWindowReady).mockResolvedValueOnce({
      isDestroyed: () => false,
      webContents: { send }
    } as unknown as Electron.BrowserWindow)
    floatingBallManager.setDoubleClickCommand('示例/启动')
    ipcMain.emit('floating-ball-double-click', { sender })
    await Promise.resolve()
    expect(send).toHaveBeenCalledExactlyOnceWith('floating-ball-double-click-command', '示例/启动')
    expect(windowManager.showWindow).toHaveBeenCalledOnce()
    expect(windowManager.showSearch).toHaveBeenCalledOnce()
  })

  it('初始化仅注册有效 IPC 且窗口加载完成后下发默认图标与主题', async () => {
    mockState.dbStore.set('settings-general', {
      floatingBallEnabled: true,
      floatingBallDoubleClickCommand: 'AI助手/对话'
    })

    await floatingBallManager.init()

    // 校验仅注册启用开关与双击指令四个 invoke 通道，不再保留已清理的文字配置通道。
    expect([...mockState.ipcHandlers.keys()].sort()).toEqual([
      'floating-ball:get-double-click-command',
      'floating-ball:get-enabled',
      'floating-ball:set-double-click-command',
      'floating-ball:set-enabled'
    ])

    const ballWin = mockState.createdWindows[0]
    expect(ballWin).toBeDefined()

    // 模拟渲染页面完成加载后触发初始化同步。
    ballWin.webContents.emit('did-finish-load')

    expect(ballWin.webContents.send).toHaveBeenCalledTimes(2)
    expect(ballWin.webContents.send).toHaveBeenNthCalledWith(1, 'floating-ball-set-avatar', {
      avatarUrl: '',
      defaultLogoUrl: expect.stringMatching(/^data:image\/png;base64,/)
    })
    expect(ballWin.webContents.send).toHaveBeenNthCalledWith(
      2,
      'floating-ball-set-theme',
      expect.objectContaining({
        isDark: false,
        accentColor: expect.stringMatching(/^#[0-9a-f]{6}$/i)
      })
    )
  })

  it('账号登录、资料变更、空头像与登出时同步最新头像负载', async () => {
    await floatingBallManager.setEnabled(true)
    const ballWin = mockState.createdWindows[0]
    expect(ballWin).toBeDefined()

    // 登录且配置头像：去除首尾空白并连同默认图标一并下发。
    mockState.currentUser = {
      uid: 'user-1',
      nickname: 'ZTools User',
      avatar: '  https://cdn.example.com/avatar.png  '
    }
    floatingBallManager.updateAccountAvatar()

    expect(ballWin.webContents.send).toHaveBeenLastCalledWith('floating-ball-set-avatar', {
      avatarUrl: 'https://cdn.example.com/avatar.png',
      defaultLogoUrl: expect.stringMatching(/^data:image\/png;base64,/)
    })

    // 已登录但未设置头像：下发空字符串由悬浮球回退默认品牌图标。
    mockState.currentUser = {
      uid: 'user-1',
      nickname: 'ZTools User',
      avatar: '   '
    }
    floatingBallManager.updateAccountAvatar()

    expect(ballWin.webContents.send).toHaveBeenLastCalledWith('floating-ball-set-avatar', {
      avatarUrl: '',
      defaultLogoUrl: expect.stringMatching(/^data:image\/png;base64,/)
    })

    // 登出后账号为空：恢复默认品牌图标。
    mockState.currentUser = null
    floatingBallManager.updateAccountAvatar()

    expect(ballWin.webContents.send).toHaveBeenLastCalledWith('floating-ball-set-avatar', {
      avatarUrl: '',
      defaultLogoUrl: expect.stringMatching(/^data:image\/png;base64,/)
    })
  })

  it('悬浮球关闭时跳过头像同步不读取用户信息', () => {
    floatingBallManager.cleanup()
    vi.mocked(getCurrentUserInfo).mockClear()

    floatingBallManager.updateAccountAvatar()

    expect(getCurrentUserInfo).not.toHaveBeenCalled()
  })
})
