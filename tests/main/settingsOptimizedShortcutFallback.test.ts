import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  electronRegister: vi.fn(),
  electronUnregister: vi.fn(),
  ensureListener: vi.fn(),
  registerShortcut: vi.fn(),
  unregisterShortcut: vi.fn(),
  stopListener: vi.fn(),
  prepareGlobalShortcut: vi.fn(),
  captureCurrentActiveWindow: vi.fn(),
  areModifierKeysPressed: vi.fn(),
  captureSelectedContent: vi.fn(),
  waitForModifierKeysReleased: vi.fn()
}))

vi.mock('electron', () => ({
  app: {},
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

vi.mock('../../src/main/appMain.js', () => ({
  getCurrentShortcut: vi.fn(),
  updateShortcut: vi.fn()
}))

vi.mock('../../src/main/core/dndManager.js', () => ({
  default: { shouldIgnoreHotkeys: vi.fn(() => false) }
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
  default: { captureCurrentActiveWindow: mocks.captureCurrentActiveWindow }
}))
vi.mock('../../src/main/core/detachedWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/screenCapture.js', () => ({ primeScreenCaptureFrame: vi.fn() }))
vi.mock('../../src/main/api/shared/database.js', () => ({
  default: { dbGet: vi.fn(), dbPut: vi.fn() }
}))
vi.mock('../../src/main/api/index.js', () => ({
  default: { prepareGlobalShortcut: mocks.prepareGlobalShortcut }
}))

const { SettingsAPI } = await import('../../src/main/api/renderer/settings')

describe('SettingsAPI optimized shortcut fallback', () => {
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
  })

  it('native listener startup failure falls back to Electron globalShortcut', async () => {
    const settings = new SettingsAPI()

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
    const settings = new SettingsAPI()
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
    const settings = new SettingsAPI()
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
})
