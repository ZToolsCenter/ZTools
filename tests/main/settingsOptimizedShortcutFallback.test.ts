import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMain, type WebContents } from 'electron'

const mocks = vi.hoisted(() => ({
  electronRegister: vi.fn(),
  electronUnregister: vi.fn(),
  ensureListener: vi.fn(),
  registerShortcut: vi.fn(),
  unregisterShortcut: vi.fn(),
  stopListener: vi.fn(),
  dbGet: vi.fn(),
  getReservedQuickLaunchDigits: vi.fn(),
  registerAppShortcut: vi.fn(),
  unregisterAppShortcut: vi.fn(),
  updateAutoBackToSearch: vi.fn(),
  prepareGlobalShortcut: vi.fn(),
  captureCurrentActiveWindow: vi.fn(),
  areModifierKeysPressed: vi.fn(),
  captureSelectedContent: vi.fn(),
  waitForModifierKeysReleased: vi.fn()
}))

vi.mock('electron', () => ({
  app: { once: vi.fn() },
  globalShortcut: {
    register: mocks.electronRegister,
    unregister: mocks.electronUnregister
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  nativeTheme: {}
}))

vi.mock('../../src/main/core/native/index.js', () => ({
  OptimizedShortcutManager: {
    ensureListener: mocks.ensureListener,
    registerShortcut: mocks.registerShortcut,
    unregisterShortcut: mocks.unregisterShortcut,
    stopListener: mocks.stopListener
  },
  WindowManager: {
    areModifierKeysPressed: mocks.areModifierKeysPressed,
    captureSelectedContent: mocks.captureSelectedContent
  }
}))

vi.mock('../../src/main/core/dndManager.js', () => ({
  default: { shouldIgnoreHotkeys: vi.fn(() => false), loadConfig: vi.fn() }
}))

vi.mock('../../src/main/core/doubleTapManager.js', () => ({
  default: {
    acquireKeyboardState: vi.fn(() => vi.fn()),
    register: vi.fn(),
    unregister: vi.fn(),
    waitForModifierKeysReleased: mocks.waitForModifierKeysReleased
  }
}))

vi.mock('../../src/main/managers/proxyManager.js', () => ({ default: {} }))
vi.mock('../../src/main/managers/windowManager.js', () => ({
  default: {
    captureCurrentActiveWindow: mocks.captureCurrentActiveWindow,
    getReservedQuickLaunchDigits: mocks.getReservedQuickLaunchDigits,
    registerAppShortcut: mocks.registerAppShortcut,
    unregisterAppShortcut: mocks.unregisterAppShortcut,
    updateAutoBackToSearch: mocks.updateAutoBackToSearch,
    setTrayIconVisible: vi.fn(),
    setCompactMainWindowHeader: vi.fn()
  }
}))
vi.mock('../../src/main/core/detachedWindowManager', () => ({
  default: { setCompactWindowHeader: vi.fn() }
}))
vi.mock('../../src/main/core/screenCapture.js', () => ({ primeScreenCaptureFrame: vi.fn() }))
vi.mock('../../src/main/api/shared/database.js', () => ({
  default: { dbGet: mocks.dbGet, dbPut: vi.fn() }
}))
vi.mock('../../src/main/core/commands/searchWorker?nodeWorker', () => ({ default: vi.fn() }))
vi.mock('../../src/main/core/iconProtocol', () => ({ warmupIcons: vi.fn() }))
vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({
  default: { on: vi.fn() },
  storageManager: { getDeviceDb: () => ({ on: vi.fn() }), on: vi.fn() }
}))
const { SettingsAPI } = await import('../../src/main/api/renderer/settings')

describe('SettingsAPI optimized shortcut fallback', () => {
  let settings: InstanceType<typeof SettingsAPI>

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.ensureListener.mockImplementation(() => {
      throw new Error('listener startup timed out')
    })
    mocks.unregisterShortcut.mockReturnValue({ success: true })
    mocks.electronRegister.mockReturnValue(true)
    mocks.prepareGlobalShortcut.mockResolvedValue({
      target: 'demo/action',
      shouldCaptureSelectedText: false
    })
    settings = new SettingsAPI()
    settings.setGlobalShortcutPreparer(mocks.prepareGlobalShortcut)
  })

  it.each([undefined, {}])(
    '通用设置无需等待时，在指令服务初始化后恢复快捷键 (%j)',
    async (general) => {
      vi.resetModules()
      const { getCommandService, initializeCommandService } =
        await import('../../src/main/core/commands/runtime')
      const documents = new Map<string, unknown>([
        ['settings-general', general],
        ['global-shortcuts', [{ enabled: true, shortcut: 'Alt+F', target: 'demo/action' }]],
        ['app-shortcuts', [{ enabled: true, shortcut: 'Alt+G', target: 'demo/action' }]]
      ])
      mocks.dbGet.mockImplementation((key: string) => documents.get(key))
      mocks.registerAppShortcut.mockReturnValue(true)
      mocks.prepareGlobalShortcut.mockImplementation(async (target: string) => {
        const candidates = await getCommandService().getTargetCandidates(target)
        return { target, shouldCaptureSelectedText: candidates.length === 1 }
      })

      expect(getCommandService).toThrow('指令服务尚未初始化')
      settings.init(() => null, { refreshMainWindowHeaderLayout: vi.fn() } as Parameters<
        typeof settings.init
      >[1])
      expect(ipcMain.handle).toHaveBeenCalledWith('register-global-shortcut', expect.any(Function))
      expect(mocks.prepareGlobalShortcut).not.toHaveBeenCalled()

      // 初始化真实指令运行时，预解析复用该实例，Worker 和数据库均使用测试替身。
      const service = initializeCommandService(
        {
          sources: vi.fn(),
          read: mocks.dbGet,
          write: vi.fn(),
          launch: vi.fn(),
          queryMainPush: vi.fn(),
          selectMainPush: vi.fn()
        },
        { id: 1, on: vi.fn(), once: vi.fn() } as unknown as WebContents
      )
      const getCandidates = vi.spyOn(service, 'getTargetCandidates').mockResolvedValue([])
      await Promise.all([settings.restoreSavedShortcuts(), settings.restoreSavedShortcuts()])

      expect(getCandidates).toHaveBeenCalledExactlyOnceWith('demo/action')
      expect(mocks.electronRegister).toHaveBeenCalledExactlyOnceWith('Alt+F', expect.any(Function))
      expect(mocks.registerAppShortcut).toHaveBeenCalledExactlyOnceWith('Alt+G', 'demo/action')
      expect(mocks.electronRegister.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.registerAppShortcut.mock.invocationCallOrder[0]
      )
    }
  )

  it('仅向宿主发送数字键占用快照，跟随注册、注销和失败清理刷新', async () => {
    const contents = { send: vi.fn(), isDestroyed: () => false }
    mocks.getReservedQuickLaunchDigits.mockImplementation((shortcuts: Iterable<string>) => ({
      ctrl: Array.from(shortcuts).includes('Ctrl+1') ? [1] : [],
      alt: [],
      meta: []
    }))
    settings.init(
      { webContents: contents } as unknown as Electron.BrowserWindow,
      { refreshMainWindowHeaderLayout: vi.fn() } as Parameters<typeof settings.init>[1]
    )
    const request = vi
      .mocked(ipcMain.on)
      .mock.calls.find(([name]) => name === 'request-reserved-quick-launch-digits')![1]
    const channel = 'reserved-quick-launch-digits'
    const empty = { ctrl: [], alt: [], meta: [] }
    contents.send.mockClear()
    request({ sender: {} } as Electron.IpcMainEvent)
    expect(contents.send).not.toHaveBeenCalled()
    request({ sender: contents } as unknown as Electron.IpcMainEvent)
    expect(contents.send).toHaveBeenLastCalledWith(channel, empty)
    await settings.registerGlobalShortcut('Ctrl+1', 'demo/action')
    expect(contents.send).toHaveBeenLastCalledWith(channel, { ...empty, ctrl: [1] })
    settings.unregisterGlobalShortcut('Ctrl+1')
    expect(contents.send).toHaveBeenLastCalledWith(channel, empty)
    mocks.electronRegister.mockReturnValueOnce(false)
    await settings.registerGlobalShortcut('Ctrl+1', 'demo/action')
    expect(contents.send).toHaveBeenLastCalledWith(channel, empty)

    // 应用快捷键由窗口管理器持有，变更时也必须重新获取合并后的占用状态。
    contents.send.mockClear()
    mocks.registerAppShortcut.mockReturnValue(true)
    settings.registerAppShortcut('Alt+2', 'demo/action')
    settings.unregisterAppShortcut('Alt+2')
    expect(contents.send).toHaveBeenCalledTimes(2)
  })

  it('native listener startup failure falls back to Electron globalShortcut', async () => {
    // 优化注册后端只在 Windows 启用，模拟平台后可在 macOS 验证回退。
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      const result = await settings.registerGlobalShortcut('Alt+F', 'demo/action', false, true)

      expect(result).toMatchObject({ success: true, degraded: true })
      expect(mocks.ensureListener).toHaveBeenCalledOnce()
      expect(mocks.unregisterShortcut).toHaveBeenCalledWith('Alt+F')
      expect(mocks.stopListener).toHaveBeenCalledOnce()
      expect(mocks.electronRegister).toHaveBeenCalledWith('Alt+F', expect.any(Function))
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('captures the active window before handling a global shortcut', async () => {
    const handler = vi.fn()
    settings.setGlobalShortcutHandler(handler)

    await settings.registerGlobalShortcut('Alt+F', 'demo/action', false, false)
    const shortcutHandler = mocks.electronRegister.mock.calls.at(-1)?.[1]

    shortcutHandler()
    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith('demo/action', undefined))

    expect(mocks.captureCurrentActiveWindow).toHaveBeenCalledOnce()
    expect(mocks.captureCurrentActiveWindow.mock.invocationCallOrder[0]).toBeLessThan(
      handler.mock.invocationCallOrder[0]
    )
  })

  it('copies only after the system reports that the shortcut modifiers were released', async () => {
    const handler = vi.fn()
    settings.setGlobalShortcutHandler(handler)
    mocks.prepareGlobalShortcut.mockResolvedValue({
      target: 'demo/action',
      shouldCaptureSelectedText: true
    })
    mocks.areModifierKeysPressed.mockReturnValueOnce(true).mockReturnValue(false)
    mocks.captureSelectedContent.mockResolvedValue([{ type: 'text', data: 'selected text' }])

    await settings.registerGlobalShortcut('Alt+F', 'demo/action', true, false)
    mocks.electronRegister.mock.calls.at(-1)?.[1]()
    expect(mocks.captureSelectedContent).not.toHaveBeenCalled()

    await vi.waitFor(() =>
      expect(handler).toHaveBeenCalledWith(
        'demo/action',
        expect.objectContaining({ pastedText: 'selected text' })
      )
    )
    expect(mocks.areModifierKeysPressed).toHaveBeenCalledTimes(2)
    expect(mocks.captureSelectedContent).toHaveBeenCalledExactlyOnceWith(expect.any(Object))
    expect(mocks.waitForModifierKeysReleased).not.toHaveBeenCalled()
  })

  it('预解析挂起期间注销快捷键后，过时注册完成不会重新绑定到后端', async () => {
    let resolvePreparation!: (value: { target: string; shouldCaptureSelectedText: boolean }) => void
    mocks.prepareGlobalShortcut.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreparation = resolve
        })
    )

    const registerPromise = settings.registerGlobalShortcut('Alt+F', 'old/action', true, false)
    await vi.waitFor(() => expect(mocks.prepareGlobalShortcut).toHaveBeenCalledWith('old/action'))

    // 预解析尚未返回时用户删除快捷键，先推进代次并清理状态。
    const unregisterResult = settings.unregisterGlobalShortcut('Alt+F')
    expect(unregisterResult).toEqual({ success: true })

    resolvePreparation({ target: 'old/action', shouldCaptureSelectedText: true })
    const registerResult = await registerPromise

    expect(registerResult).toMatchObject({ success: false })
    expect(mocks.electronRegister).not.toHaveBeenCalled()
    expect(
      (settings as unknown as { globalShortcutConfigs: Map<string, unknown> }).globalShortcutConfigs
        .size
    ).toBe(0)
  })

  it('预解析挂起期间替换为新目标后，过时注册解析或失败均不会覆盖新快捷键', async () => {
    let resolveOld!: (value: { target: string; shouldCaptureSelectedText: boolean }) => void
    let rejectOld!: (error: Error) => void

    mocks.prepareGlobalShortcut
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve
          })
      )
      .mockResolvedValueOnce({ target: 'new/action', shouldCaptureSelectedText: false })

    const oldRegister = settings.registerGlobalShortcut('Alt+F', 'old/action', true, false)
    await vi.waitFor(() => expect(mocks.prepareGlobalShortcut).toHaveBeenCalledWith('old/action'))

    const newRegister = await settings.registerGlobalShortcut('Alt+F', 'new/action', false, false)
    expect(newRegister).toEqual({ success: true })
    expect(mocks.electronRegister).toHaveBeenCalledExactlyOnceWith('Alt+F', expect.any(Function))

    // 旧注册随后完成，不得覆盖新注册的后端绑定与配置。
    resolveOld({ target: 'old/action', shouldCaptureSelectedText: true })
    expect(await oldRegister).toMatchObject({ success: false })
    expect(mocks.electronRegister).toHaveBeenCalledOnce()

    const handler = vi.fn()
    settings.setGlobalShortcutHandler(handler)
    mocks.electronRegister.mock.calls[0][1]()
    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith('new/action', undefined))

    // 再次验证旧预解析最终抛错时，同样不会清空已生效的新快捷键配置。
    mocks.prepareGlobalShortcut
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectOld = reject
          })
      )
      .mockResolvedValueOnce({ target: 'final/action', shouldCaptureSelectedText: false })

    const failingOld = settings.registerGlobalShortcut('Alt+K', 'stale/action', true, false)
    await vi.waitFor(() => expect(mocks.prepareGlobalShortcut).toHaveBeenCalledWith('stale/action'))
    const latest = await settings.registerGlobalShortcut('Alt+K', 'final/action', false, false)
    expect(latest).toEqual({ success: true })

    rejectOld(new Error('stale preparation failed'))
    expect(await failingOld).toMatchObject({ success: false })
    expect(
      (
        settings as unknown as { globalShortcutTargets: Map<string, string> }
      ).globalShortcutTargets.get('Alt+K')
    ).toBe('final/action')
  })

  it('恢复多条快捷键时若后续项在等待前序预解析期间被注销，则跳过该已删除项', async () => {
    let resolveFirst!: (value: { target: string; shouldCaptureSelectedText: boolean }) => void
    mocks.dbGet.mockImplementation((key: string) => {
      if (key === 'settings-general') return {}
      if (key === 'global-shortcuts') {
        return [
          { enabled: true, shortcut: 'Alt+1', target: 'demo/one' },
          { enabled: true, shortcut: 'Alt+2', target: 'demo/two' }
        ]
      }
      return []
    })
    mocks.prepareGlobalShortcut.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )

    settings.init(() => null, { refreshMainWindowHeaderLayout: vi.fn() } as Parameters<
      typeof settings.init
    >[1])
    const restorePromise = settings.restoreSavedShortcuts()
    await vi.waitFor(() => expect(mocks.prepareGlobalShortcut).toHaveBeenCalledWith('demo/one'))

    // 第一条恢复尚未完成时用户删除第二条，恢复循环推进到第二条时应直接跳过。
    settings.unregisterGlobalShortcut('Alt+2')
    resolveFirst({ target: 'demo/one', shouldCaptureSelectedText: false })
    await restorePromise

    expect(mocks.electronRegister).toHaveBeenCalledExactlyOnceWith('Alt+1', expect.any(Function))
    expect(mocks.prepareGlobalShortcut).toHaveBeenCalledExactlyOnceWith('demo/one')
  })

  it('更新快捷键配置切换后端期间若被注销，不会回滚并重新注册已删除快捷键', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      await settings.registerGlobalShortcut('Alt+F', 'demo/action', false, false)
      expect(mocks.electronRegister).toHaveBeenCalledTimes(1)

      let resolveRebind!: (value: { target: string; shouldCaptureSelectedText: boolean }) => void
      mocks.prepareGlobalShortcut.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRebind = resolve
          })
      )

      const updatePromise = settings.updateGlobalShortcutConfig('Alt+F', {
        autoCopy: false,
        preScreenshotOptimization: true
      })
      await vi.waitFor(() => expect(mocks.prepareGlobalShortcut).toHaveBeenCalledTimes(2))

      settings.unregisterGlobalShortcut('Alt+F')
      resolveRebind({ target: 'demo/action', shouldCaptureSelectedText: false })
      const updateResult = await updatePromise

      expect(updateResult).toMatchObject({ success: false })
      expect(mocks.electronRegister).toHaveBeenCalledTimes(1)
      expect(
        (settings as unknown as { globalShortcutConfigs: Map<string, unknown> })
          .globalShortcutConfigs.size
      ).toBe(0)
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('调用 restoreSavedShortcuts 后、读库前注销或替换快捷键，不会重新注册旧快照', async () => {
    let releaseGeneralSettings!: () => void
    mocks.updateAutoBackToSearch.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseGeneralSettings = resolve
        })
    )
    mocks.dbGet.mockImplementation((key: string) => {
      if (key === 'settings-general') return { autoBackToSearch: '5m' }
      if (key === 'global-shortcuts') {
        return [
          { enabled: true, shortcut: 'Alt+1', target: 'stale/deleted' },
          { enabled: true, shortcut: 'Alt+2', target: 'stale/old' }
        ]
      }
      return []
    })

    settings.init(() => null, { refreshMainWindowHeaderLayout: vi.fn() } as Parameters<
      typeof settings.init
    >[1])
    const restorePromise = settings.restoreSavedShortcuts()
    await vi.waitFor(() => expect(mocks.updateAutoBackToSearch).toHaveBeenCalledOnce())

    // 通用设置尚未应用完且尚未读取 global-shortcuts 时，用户删除 Alt+1 并替换 Alt+2。
    settings.unregisterGlobalShortcut('Alt+1')
    await settings.registerGlobalShortcut('Alt+2', 'fresh/new', false, false)
    expect(mocks.electronRegister).toHaveBeenCalledExactlyOnceWith('Alt+2', expect.any(Function))

    releaseGeneralSettings()
    await restorePromise

    expect(mocks.prepareGlobalShortcut).toHaveBeenCalledExactlyOnceWith('fresh/new')
    expect(mocks.electronRegister).toHaveBeenCalledExactlyOnceWith('Alt+2', expect.any(Function))
    expect(
      (
        settings as unknown as { globalShortcutTargets: Map<string, string> }
      ).globalShortcutTargets.get('Alt+2')
    ).toBe('fresh/new')
    expect(
      (
        settings as unknown as { globalShortcutTargets: Map<string, string> }
      ).globalShortcutTargets.has('Alt+1')
    ).toBe(false)
  })

  it('Windows 切换后端时原生注销抛错，回滚原有配置且保留原监听状态', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      mocks.ensureListener.mockImplementation(() => {})
      mocks.registerShortcut.mockReturnValue({ success: true })

      const initialResult = await settings.registerGlobalShortcut(
        'Alt+F',
        'demo/action',
        false,
        true
      )
      expect(initialResult).toEqual({ success: true })

      // 切回 Electron 后端时原生注销持续失败，应恢复原配置且不重复卸载仍在运行的旧监听。
      mocks.unregisterShortcut.mockReturnValue({
        success: false,
        error: 'native unregister failed'
      })

      const updateResult = await settings.updateGlobalShortcutConfig('Alt+F', {
        autoCopy: true,
        preScreenshotOptimization: false
      })

      expect(updateResult).toMatchObject({ success: false })
      expect(mocks.unregisterShortcut).toHaveBeenCalledTimes(1)
      expect(
        (
          settings as unknown as {
            globalShortcutConfigs: Map<
              string,
              { autoCopy: boolean; preScreenshotOptimization: boolean }
            >
          }
        ).globalShortcutConfigs.get('Alt+F')
      ).toEqual({ autoCopy: false, preScreenshotOptimization: true })
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('Windows 原生注销成功但 stopListener 抛错时，回滚元数据并重新绑定原后端', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      mocks.ensureListener.mockImplementation(() => {})
      mocks.registerShortcut.mockReturnValue({ success: true })

      const initialResult = await settings.registerGlobalShortcut(
        'Alt+F',
        'demo/action',
        false,
        true
      )
      expect(initialResult).toEqual({ success: true })
      expect(mocks.registerShortcut).toHaveBeenCalledTimes(1)

      mocks.unregisterShortcut.mockReturnValue({ success: true })
      mocks.stopListener.mockImplementationOnce(() => {
        throw new Error('stopListener failed')
      })

      const updateResult = await settings.updateGlobalShortcutConfig('Alt+F', {
        autoCopy: true,
        preScreenshotOptimization: false
      })

      expect(updateResult).toMatchObject({ success: false })
      expect(mocks.registerShortcut).toHaveBeenCalledTimes(2)
      expect(
        (
          settings as unknown as {
            globalShortcutConfigs: Map<
              string,
              { autoCopy: boolean; preScreenshotOptimization: boolean }
            >
          }
        ).globalShortcutConfigs.get('Alt+F')
      ).toEqual({ autoCopy: false, preScreenshotOptimization: true })
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })
})
