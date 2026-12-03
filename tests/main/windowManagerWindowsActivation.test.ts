import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  dbGet: vi.fn(),
  bindRecreatedMainWindow: vi.fn(),
  activateWindow: vi.fn<(pid: number) => boolean>(),
  getActiveWindow: vi.fn<() => { pid: number; hwnd: number } | null>()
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
    focus: vi.fn(),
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
  screen: {
    getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
    getDisplayNearestPoint: vi.fn(() => ({
      id: 1,
      workArea: { x: 0, y: 0, width: 1920, height: 1080 }
    }))
  }
}))

vi.mock('../../src/main/api', () => ({
  default: { bindRecreatedMainWindow: mocks.bindRecreatedMainWindow }
}))

vi.mock('../../src/main/api/shared/database', () => ({ default: { dbGet: mocks.dbGet } }))
vi.mock('../../src/main/core/dndManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/doubleTapManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/detachedWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/globalInputManager.js', () => ({
  default: { on: vi.fn(), acquire: vi.fn() }
}))

vi.mock('../../src/main/core/native/index.js', () => ({
  WindowManager: { activateWindow: mocks.activateWindow, getActiveWindow: mocks.getActiveWindow }
}))

vi.mock('../../src/main/managers/clipboardManager', () => ({
  default: { getCurrentWindow: vi.fn(() => null) }
}))

vi.mock('../../src/main/managers/pluginManager', () => ({
  default: {
    getCurrentPluginPath: vi.fn(() => null),
    getCurrentPluginView: vi.fn(() => null),
    isCurrentPluginSubInputVisible: vi.fn(() => false),
    restoreCurrentPluginViewHeightOnWindowShow: vi.fn()
  }
}))

vi.mock('../../src/main/utils/macPanelSpace', () => ({ prepareMacPanelForShow: vi.fn() }))
vi.mock('../../src/main/utils/windowUtils', () => ({ isWindows11: vi.fn(() => false) }))
vi.mock('../../src/main/utils/windowMaterial', () => ({
  getWindowsHostWindowOptions: vi.fn(() => ({})),
  initializeWindowsHostWindowMaterial: vi.fn(),
  applyHostWindowOpacity: vi.fn()
}))

/**
 * 重新加载单例并暴露两个快捷键入口，不绑定显示选项或内部计时器。
 * @returns 当前用例独享的窗口管理器。
 */
async function loadWindowManager() {
  const { default: manager } = await import('../../src/main/managers/windowManager')
  return manager as unknown as Omit<typeof manager, 'createWindow' | 'getMainWindow'> & {
    createWindow(): MockBrowserWindow
    getMainWindow(): MockBrowserWindow | null
    toggleWindow(): void
    toggleWindowFromDoubleTap(): void
  }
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
    mocks.activateWindow.mockReturnValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('retries a warm double tap once when another HWND of the same process is foreground', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    setForeground(OTHER_HWND)
    mocks.activateWindow.mockImplementationOnce(() => {
      // 只有实际调用原生激活时才切换前台；Electron 已认为窗口聚焦也不能跳过重试。
      expect(win.isVisible()).toBe(true)
      setForeground(MAIN_HWND)
      return true
    })

    manager.toggleWindowFromDoubleTap()
    expect(win.isFocused()).toBe(true)
    expect(countSearchFocus(win)).toBe(1)
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    expect(mocks.activateWindow).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.activateWindow).toHaveBeenCalledExactlyOnceWith(process.pid)
    // 原生返回成功不等同于切到目标 HWND，必须在调用后再次读取前台。
    expect(mocks.getActiveWindow.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      mocks.activateWindow.mock.invocationCallOrder[0]
    )
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.activateWindow).toHaveBeenCalledTimes(1)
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

    expect(mocks.activateWindow).toHaveBeenCalledExactlyOnceWith(process.pid)
    expect(mocks.getActiveWindow.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      mocks.activateWindow.mock.invocationCallOrder[0]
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
    expect(mocks.activateWindow).not.toHaveBeenCalled()
    expect(win.isVisible()).toBe(true)
    expect(countSearchFocus(win)).toBe(1)
  })

  it.each(['toggleWindow', 'toggleWindowFromDoubleTap'] as const)(
    'starts the %s retry only after a sleeping host finishes loading',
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
      expect(mocks.activateWindow).not.toHaveBeenCalled()
      expect(countSearchFocus(recreated)).toBe(0)

      recreated.webContents.ipc.emit('main-search-ready')
      await vi.advanceTimersByTimeAsync(0)
      expect(recreated.isVisible()).toBe(true)
      await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
      expect(mocks.activateWindow).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(mocks.activateWindow).toHaveBeenCalledExactlyOnceWith(process.pid)
      expect(countSearchFocus(recreated)).toBe(1)
    }
  )

  it('invalidates a retry across a hide even if the same HWND is visible again', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()

    manager.toggleWindowFromDoubleTap()
    manager.hideWindow(false)
    expect(win.isVisible()).toBe(false)
    // 直接显示宿主，以免另一个管理器请求掩盖 hide 的失效逻辑。
    win.show()
    await vi.advanceTimersByTimeAsync(RETRY_MS)

    expect(win.isVisible()).toBe(true)
    expect(mocks.activateWindow).not.toHaveBeenCalled()
  })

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
    expect(mocks.activateWindow).not.toHaveBeenCalled()
  })

  it('invalidates a pending hotkey retry when superseded by a regular show', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    manager.toggleWindowFromDoubleTap()

    manager.showWindow()
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2)

    expect(win.isVisible()).toBe(true)
    expect(mocks.activateWindow).not.toHaveBeenCalled()
  })

  it('ignores a transient blur during native activation but hides on a real external blur', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()
    mocks.activateWindow.mockImplementationOnce(() => {
      setForeground(MAIN_HWND)
      win.blur()
      expect(win.isVisible()).toBe(true)
      return true
    })

    manager.toggleWindowFromDoubleTap()
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(mocks.activateWindow).toHaveBeenCalledTimes(1)
    expect(win.isVisible()).toBe(true)

    // 仍在保护期内，但前台 HWND 已切到外部窗口。
    setForeground(OTHER_HWND, process.pid + 1)
    win.blur()
    expect(win.isVisible()).toBe(false)
  })

  it('hides on an external blur before the retry without reclaiming foreground', async () => {
    const manager = await loadWindowManager()
    const win = manager.createWindow()

    manager.toggleWindowFromDoubleTap()
    setForeground(MAIN_HWND)
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    setForeground(OTHER_HWND, process.pid + 1)
    win.blur()
    expect(win.isVisible()).toBe(false)

    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(mocks.activateWindow).not.toHaveBeenCalled()
  })
})
