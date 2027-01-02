import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WINDOW_DEFAULT_HEIGHT, WINDOW_WIDTH } from '../../src/main/common/constants'
import { BlurHidePolicy } from '../../src/main/managers/window/blurHidePolicy'
import { MainWindowSleepController } from '../../src/main/managers/window/mainWindowSleepController'
import { WindowPlacement } from '../../src/main/managers/window/windowPlacement'

const { screen } = vi.hoisted(() => ({
  screen: {
    getCursorScreenPoint: vi.fn(),
    getDisplayMatching: vi.fn(),
    getDisplayNearestPoint: vi.fn(),
    getPrimaryDisplay: vi.fn()
  }
}))

vi.mock('electron', () => ({ screen }))
vi.mock('@electron-toolkit/utils', () => ({ is: {}, platform: {} }))
vi.mock('../../src/main/utils/windowMaterial', () => ({}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: () => ({ mainWindowSleepEnabled: true, mainWindowSleepSeconds: 1 }) }
}))

/**
 * 创建可发出关闭和搜索就绪事件的最小窗口替身。
 * @returns 带有独立渲染进程事件和销毁观察器的窗口。
 */
function mockSleepingWindow(): {
  window: BrowserWindow
  destroy: ReturnType<typeof vi.fn>
  webContents: EventEmitter & { ipc: EventEmitter }
} {
  const callbacks = new EventEmitter()
  const webContents = Object.assign(new EventEmitter(), { ipc: new EventEmitter() })
  const destroy = vi.fn(() => callbacks.emit('closed'))
  const window = Object.assign(callbacks, {
    isVisible: vi.fn(() => false),
    isDestroyed: vi.fn(() => destroy.mock.calls.length > 0),
    getChildWindows: vi.fn((): BrowserWindow[] => []),
    destroy,
    webContents
  })
  return { window: window as unknown as BrowserWindow, destroy, webContents }
}

describe('主窗口控制器', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('ZTOOLS_E2E', '0')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('在最后一层模态操作结束并经过释放延时后恢复失焦隐藏', async () => {
    const policy = new BlurHidePolicy()
    const releaseOverlay = policy.acquireBlurHideSuppression()
    const inner = Promise.withResolvers<string>()

    const completed = policy.withBlurHideSuppressed(() => {
      expect(policy.isBlurHideSuppressed()).toBe(true)
      return policy.withBlurHideSuppressed(() => inner.promise, 20)
    }, 50)
    vi.advanceTimersByTime(100)
    expect(policy.isBlurHideSuppressed()).toBe(true)

    inner.resolve('done')
    await expect(completed).resolves.toBe('done')
    vi.advanceTimersByTime(49)
    releaseOverlay()
    expect(policy.isBlurHideSuppressed()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(policy.isBlurHideSuppressed()).toBe(false)
  })

  it('同步对话框失败时仍延迟释放保护，后续操作可以重排释放时间', () => {
    const policy = new BlurHidePolicy()
    expect(() => policy.withBlurHideSuppressedSync(() => Promise.resolve(), 50)).toThrow(TypeError)
    vi.advanceTimersByTime(25)
    expect(policy.withBlurHideSuppressedSync(() => 'closed', 50)).toBe('closed')
    vi.advanceTimersByTime(25)
    expect(policy.isBlurHideSuppressed()).toBe(true)
    vi.advanceTimersByTime(25)
    expect(policy.isBlurHideSuppressed()).toBe(false)
  })

  it('按显示器恢复负坐标，定位时保留 Windows 布局尺寸和工作区偏移', () => {
    const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
    const secondary = { id: 2, workArea: { x: -1600, y: -200, width: 1600, height: 900 } }
    screen.getCursorScreenPoint.mockReturnValue({ x: -850, y: 120 })
    screen.getDisplayMatching.mockReturnValue(secondary)
    screen.getDisplayNearestPoint.mockImplementation(({ x }) => (x < 0 ? secondary : primary))
    const setBounds = vi.fn()
    const setPosition = vi.fn()
    const getBounds = vi.fn(() => ({ x: -800, y: -20, width: 400, height: 100 }))
    const window = {
      getBounds,
      setBounds,
      setPosition,
      isDestroyed: () => false
    } as unknown as BrowserWindow
    const placement = new WindowPlacement(() => window)

    placement.saveWindowPosition(primary.id, 600, 150)
    placement.saveWindowPosition(secondary.id, -800, -20)
    placement.getInitialBounds(350)
    placement.moveWindowToCursor()
    expect(placement.getCurrentDisplayId()).toBe(secondary.id)
    expect(setBounds).toHaveBeenLastCalledWith({
      x: -800,
      y: -20,
      width: WINDOW_WIDTH,
      height: 350
    })
    expect(placement.isPointInsideMainWindow({ x: -800, y: -20 })).toBe(true)
    expect(placement.isPointInsideMainWindow({ x: -400, y: -20 })).toBe(false)
    expect(placement.isPointInsideMainWindow({ x: -800, y: 80 })).toBe(false)

    getBounds.mockReturnValue({ x: -800, y: -20, width: WINDOW_WIDTH, height: 350 })
    placement.updateWindowPositionStrategy('lastActive')
    placement.moveWindowToCursor({ x: -1100, y: -250, width: 801, height: 501 })
    expect(screen.getDisplayNearestPoint).toHaveBeenLastCalledWith({ x: -700, y: 0 })
    expect(setPosition).toHaveBeenCalledWith(
      -1600 + Math.floor((1600 - WINDOW_WIDTH) / 2),
      -200 + Math.floor((900 - WINDOW_DEFAULT_HEIGHT) / 2),
      false
    )
  })

  it('按窗口最大相交屏幕限制尺寸，跨屏拖动无舍入累积且松手恢复原请求高度', () => {
    const upper = {
      id: 1,
      scaleFactor: 1.5,
      workArea: { x: 0, y: -1392, width: 1600, height: 1392 }
    }
    const lower = { id: 2, scaleFactor: 2, workArea: { x: 0, y: 0, width: 1280, height: 800 } }
    screen.getDisplayNearestPoint.mockReturnValue(upper)
    screen.getDisplayMatching.mockReturnValue(lower)
    const getBounds = vi.fn(() => ({ x: 100, y: -10, width: 800, height: 58 }))
    const setBounds = vi.fn()
    const window = { getBounds, setBounds, isDestroyed: () => false } as unknown as BrowserWindow
    const placement = new WindowPlacement(() => window)

    // 左上角与鼠标均在上屏，多数面积在下屏。
    placement.resizeMainWindow(898)
    expect(screen.getDisplayMatching).toHaveBeenCalledWith(getBounds())
    expect(screen.getDisplayNearestPoint).not.toHaveBeenCalled()
    expect(placement.getCurrentDisplayId()).toBe(lower.id)
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: 0, width: 800, height: 800 })

    // 模拟非整数缩放下原生回读多出一个 DIP，拖动中始终使用上次应用的尺寸。
    placement.setSizeLock(true)
    getBounds.mockReturnValue({ x: 100, y: -810, width: 801, height: 801 })
    screen.getDisplayMatching.mockReturnValue(upper)
    placement.applyMainWindowPosition(100, -300)
    placement.fitCurrentDisplay()
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: -300, width: 800, height: 800 })
    placement.applyMainWindowPosition(100, -810)
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: -810, width: 800, height: 800 })
    placement.setSizeLock(false)
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: -898, width: 800, height: 898 })

    // 从上屏拖回下屏，压缩必须发生在松手时。
    placement.setSizeLock(true)
    screen.getDisplayMatching.mockReturnValue(lower)
    placement.applyMainWindowPosition(100, 10)
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: 10, width: 800, height: 898 })
    getBounds.mockReturnValue({ x: 100, y: 10, width: 800, height: 898 })
    placement.setSizeLock(false)
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: 0, width: 800, height: 800 })
  })

  it('显式定位会清除丢失松键的尺寸锁，允许从插件占位高度完整展开', () => {
    const display = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
    screen.getDisplayNearestPoint.mockReturnValue(display)
    screen.getDisplayMatching.mockReturnValue(display)
    const headerHeight = 58
    const bounds = { x: 100, y: 100, width: WINDOW_WIDTH, height: headerHeight + 1 }
    const setBounds = vi.fn()
    const window = {
      getBounds: () => bounds,
      setBounds,
      setPosition: vi.fn(),
      isDestroyed: () => false
    } as unknown as BrowserWindow
    const placement = new WindowPlacement(() => window)

    placement.getInitialBounds(bounds.height)
    placement.setSizeLock(true)
    placement.moveWindowToCursor()
    placement.resizeMainWindow(headerHeight + 541)

    expect(setBounds).toHaveBeenCalledExactlyOnceWith({ width: WINDOW_WIDTH, height: 599 })
  })

  it('约束重排后失效的记忆坐标与窄屏尺寸，并按主屏策略恢复布局', () => {
    const workArea = { x: -740, y: -510, width: 720, height: 480 }
    screen.getDisplayNearestPoint.mockReturnValue({ id: 2, workArea })
    screen.getPrimaryDisplay.mockReturnValue({
      id: 1,
      workArea: { x: 10, y: 20, width: 1600, height: 1000 }
    })
    const setBounds = vi.fn()
    const window = {
      getBounds: () => workArea,
      setBounds,
      setPosition: vi.fn(),
      isDestroyed: () => false
    }
    const placement = new WindowPlacement(() => window as unknown as BrowserWindow)
    expect(placement.getInitialBounds(760)).toEqual(workArea)
    placement.saveWindowPosition(2, -1800, 700)
    placement.moveWindowToCursor()
    expect(window.setPosition).toHaveBeenCalledWith(-740, -510, false)
    placement.updateWindowPositionStrategy('primary')
    placement.moveWindowToCursor()
    expect(setBounds).toHaveBeenLastCalledWith({ x: 410, y: 220, width: 800, height: 760 })
  })

  it('显示取消隐藏倒计时，休眠后并发唤醒等待同一个宿主的搜索就绪事件', async () => {
    const initial = mockSleepingWindow()
    const recreated = mockSleepingWindow()
    let current: BrowserWindow | null = initial.window
    const createWindow = vi.fn(() => (current = recreated.window))
    const bindRecreatedWindow = vi.fn()
    const search = {
      searchQuery: 'fixture',
      pastedText: null,
      pastedFiles: null,
      pastedImage: null
    }
    const controller = new MainWindowSleepController({
      getWindow: () => current,
      clearWindow: () => {
        current = null
      },
      createWindow,
      bindRecreatedWindow,
      isQuitting: () => false,
      hasAttachedPlugin: () => false,
      cancelAutoBackToSearch: vi.fn(),
      getSearchContext: () => search
    })

    controller.onHidden()
    vi.advanceTimersByTime(999)
    const shownAt = Date.now()
    controller.onShown()
    vi.advanceTimersByTime(1)
    expect(initial.destroy).not.toHaveBeenCalled()

    controller.onHidden()
    vi.advanceTimersByTime(1000)
    expect(initial.destroy).toHaveBeenCalledOnce()
    expect(controller.isMainWindowSleeping()).toBe(true)
    expect(controller.takeSleepingSearch()).toEqual({ ...search, lastShownAt: shownAt })

    const waking = controller.ensureMainWindowReady()
    expect(controller.ensureMainWindowReady()).toBe(waking)
    expect(createWindow).toHaveBeenCalledOnce()
    expect(bindRecreatedWindow).toHaveBeenCalledExactlyOnceWith(recreated.window)
    expect(controller.isRestoring()).toBe(true)
    recreated.webContents.ipc.emit('main-search-ready')
    await expect(waking).resolves.toBe(recreated.window)
    expect(controller.isMainWindowSleeping()).toBe(false)
    expect(controller.takeSleepingSearch()).toBeNull()
    vi.advanceTimersByTime(1000)
    expect(recreated.destroy).toHaveBeenCalledOnce()
  })
})

it('跨屏首帧应按目标屏幕保留布局尺寸', async () => {
  const { platform } = await import('@electron-toolkit/utils')
  const original = platform.isWindows
  Object.assign(platform, { isWindows: true })
  try {
    const primary = { id: 1, scaleFactor: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
    const secondary = {
      id: 2,
      scaleFactor: 1.5,
      workArea: { x: 1920, y: 0, width: 1920, height: 1080 }
    }
    screen.getDisplayMatching.mockImplementation(({ x }) => (x >= 1920 ? secondary : primary))
    screen.getDisplayNearestPoint.mockReturnValue(primary)
    const setBounds = vi.fn()
    const setPosition = vi.fn()
    const win = {
      getBounds: () => ({ x: 100, y: 100, width: WINDOW_WIDTH, height: 500 }),
      setBounds,
      setPosition
    }
    const placement = new WindowPlacement(() => win as unknown as BrowserWindow)
    placement.getInitialBounds(500)
    placement.setSizeLock(true)
    // 同屏仍只平移，跨屏时不能等下一帧才补写尺寸。
    placement.applyMainWindowPosition(200, 50)
    placement.applyMainWindowPosition(200, 50)
    expect(setPosition).toHaveBeenCalledExactlyOnceWith(200, 50, false)
    placement.applyMainWindowPosition(2100, 50)
    expect(setPosition).toHaveBeenCalledOnce()
    expect(setBounds).toHaveBeenCalledWith({ x: 2100, y: 50, width: WINDOW_WIDTH, height: 500 })
  } finally {
    Object.assign(platform, { isWindows: original })
  }
})
