import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  windows: [] as any[],
  prepare: vi.fn(),
  isSuppressingBlurForHost: vi.fn(() => false),
  platform: { isMacOS: true, isLinux: false, isWindows: false },
  applyBlur: vi.fn(),
  clearBlur: vi.fn(),
  recordShow: vi.fn(),
  recordHide: vi.fn()
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false },
  platform: mocks.platform
}))
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(function () {
    const handlers = new Map<string, (...args: any[]) => void>()
    let visible = false
    const win = {
      webContents: Object.assign(new EventEmitter(), {
        isLoading: vi.fn(() => false),
        send: vi.fn()
      }),
      on: vi.fn((event, handler) => handlers.set(event, handler)),
      once: vi.fn((event, handler) => handlers.set(event, handler)),
      emit: (event: string) => handlers.get(event)?.(),
      isVisible: vi.fn(() => visible),
      isFocused: vi.fn(() => false),
      show: vi.fn(() => {
        visible = true
      }),
      focus: vi.fn(),
      hide: vi.fn(() => {
        visible = false
      }),
      loadFile: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
      setPosition: vi.fn(),
      isDestroyed: vi.fn(() => false)
    }
    mocks.windows.push(win)
    return win
  }),
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn(), removeListener: vi.fn() },
  screen: {
    getDisplayNearestPoint: vi.fn(() => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 }
    }))
  }
}))
vi.mock('../../src/main/utils/macPanelSpace', () => ({ prepareMacPanelForShow: mocks.prepare }))
vi.mock('../../src/main/utils/windowBlur', () => ({
  applyWindowBlurOnShow: mocks.applyBlur,
  clearWindowBlur: mocks.clearBlur,
  handleWindowMoved: vi.fn()
}))
vi.mock('../../src/main/core/screenCapture', () => ({
  recordWindowShow: mocks.recordShow,
  recordWindowHide: mocks.recordHide
}))
vi.mock('../../src/main/utils/appBundlePath', () => ({
  getPreloadPath: () => '/tmp/preload.js',
  getRendererPath: () => '/tmp/super-panel.html'
}))
vi.mock('../../src/main/core/native/index.js', () => ({}))
vi.mock('../../src/main/api/shared/database.js', () => ({ default: { dbGet: vi.fn() } }))
vi.mock('../../src/main/core/dndManager.js', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/plugins.js', () => ({ default: {} }))
vi.mock('../../src/main/managers/windowManager.js', () => ({ default: {} }))
vi.mock('../../src/main/managers/clipboardManager.js', () => ({ default: {} }))
vi.mock('../../src/main/utils/windowUtils.js', () => ({ isWindows11: () => false }))
vi.mock('../../src/main/core/provider/providerManager.js', () => ({ default: {} }))
vi.mock('../../src/main/utils/common', () => ({}))
vi.mock('../../src/main/core/commands/runtime', () => ({ registerCommandHost: vi.fn() }))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { isSuppressingBlurForHost: mocks.isSuppressingBlurForHost }
}))

describe('super panel Space summons', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.prepare.mockReset()
    mocks.platform.isMacOS = true
    mocks.platform.isLinux = false
    mocks.windows = []
  })

  it('migrates both a newly loaded panel and its cached instance before showing', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    win.emit('ready-to-show')
    expect(mocks.prepare).toHaveBeenCalledWith(win)
    expect(win.show).toHaveBeenCalledTimes(1)
    ;(manager as any).showWindow(200, 200)
    expect(mocks.windows).toHaveLength(1)
    expect(mocks.prepare).toHaveBeenCalledTimes(2)
    expect(win.show).toHaveBeenCalledTimes(2)
  })

  it('shows the panel after failed migration and resumes normal blur handling', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    mocks.prepare.mockImplementationOnce(() => {
      win.emit('blur')
      throw new Error('migration failed')
    })

    win.emit('ready-to-show')
    expect(win.show).toHaveBeenCalledTimes(1)
    expect(win.hide).not.toHaveBeenCalled()
    win.emit('blur')
    expect(win.hide).toHaveBeenCalledTimes(1)
    expect(mocks.recordHide).toHaveBeenCalledWith(win)
  })

  it('本面板浮层尚未就绪时，切换应用会正常隐藏面板', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    win.emit('ready-to-show')

    // 浮层尚未获得保护，取消后也不会补发焦点复查。
    win.emit('blur')
    expect(mocks.isSuppressingBlurForHost).toHaveBeenCalledWith(win)
    expect(win.hide).toHaveBeenCalledOnce()
  })

  it('失焦和延迟复查都只接受当前面板已定位的浮层保护', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    win.emit('ready-to-show')

    // 菜单接管面板焦点时，原生失焦和旧会话的延迟复查均不能隐藏面板。
    mocks.isSuppressingBlurForHost.mockReturnValueOnce(true).mockReturnValueOnce(true)
    win.emit('blur')
    manager.recheckBlurHideAfterFloatingOverlay()
    expect(win.hide).not.toHaveBeenCalled()

    // 只有其他宿主持有浮层时，复查应隐藏已失焦的面板。
    manager.recheckBlurHideAfterFloatingOverlay()
    expect(mocks.isSuppressingBlurForHost.mock.calls).toEqual([[win], [win], [win]])
    expect(win.hide).toHaveBeenCalledOnce()
  })

  it('Linux 面板等毛玻璃快照就绪才记录显示时刻，隐藏时记录并释放快照', async () => {
    mocks.platform.isMacOS = false
    mocks.platform.isLinux = true
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    const capture = Promise.withResolvers<void>()
    mocks.applyBlur.mockReturnValueOnce(capture.promise)
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]

    // 复现 X11 下 ready-to-show 先于 did-stop-loading 的首次唤出。
    win.webContents.isLoading.mockReturnValueOnce(true)
    win.emit('ready-to-show')
    expect(mocks.applyBlur).not.toHaveBeenCalled()
    win.webContents.emit('did-stop-loading')
    await vi.waitFor(() => expect(mocks.applyBlur).toHaveBeenCalledOnce())

    // 快照尚未完成时，截图入口仍应把面板视为未显示。
    expect(mocks.applyBlur).toHaveBeenCalledWith(win, expect.any(Function))
    expect(mocks.recordShow).not.toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()

    // 记录应紧邻真正的显示，隐藏时同时更新截图状态和毛玻璃缓存。
    capture.resolve()
    await vi.waitFor(() => expect(win.show).toHaveBeenCalledOnce())
    expect(mocks.recordShow).toHaveBeenCalledWith(win)
    expect(mocks.recordShow).toHaveBeenCalledBefore(win.show)
    win.emit('hide')
    expect(mocks.recordHide).toHaveBeenCalledWith(win)
    expect(mocks.clearBlur).toHaveBeenCalledWith(win)
  })
})
