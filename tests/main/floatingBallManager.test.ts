import { EventEmitter } from 'node:events'
import { ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => {
  const createdWindows: Array<{
    webContents: EventEmitter & { send: ReturnType<typeof vi.fn> }
    isDestroyed: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
    show: ReturnType<typeof vi.fn>
    loadFile: ReturnType<typeof vi.fn>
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
    show = vi.fn()
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    getPosition = vi.fn(() => [100, 100])
    setBounds = vi.fn()
    loadFile = vi.fn(async () => {})
    destroy = vi.fn(() => {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
    })

    /**
     * 记录新建的悬浮球测试窗口，供断言读取其 webContents 消息。
     * @returns 无返回值。
     */
    constructor() {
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
    screen: {
      getPrimaryDisplay: vi.fn(() => ({
        workArea: { x: 0, y: 0, width: 1440, height: 900 }
      })),
      getDisplayNearestPoint: vi.fn(() => ({
        workArea: { x: 0, y: 0, width: 1440, height: 900 }
      })),
      getCursorScreenPoint: vi.fn(() => ({ x: 100, y: 100 }))
    }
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

describe('FloatingBallManager 头像同步与配置清理', () => {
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
