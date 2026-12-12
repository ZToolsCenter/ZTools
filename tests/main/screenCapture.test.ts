import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  primeScreenCaptureFrame,
  recordMacWindowHide,
  screenCapture
} from '../../src/main/core/screenCapture'

const mocks = vi.hoisted(() => ({
  hideForCapture: vi.fn<(handle: Buffer, hide: () => void) => boolean>(),
  prime: vi.fn<() => boolean>(),
  start: vi.fn<(_options: unknown, callback: (result: { success: boolean }) => void) => void>(),
  wait: vi.fn<(ms: number) => Promise<void>>(),
  showWindow: vi.fn()
}))

vi.mock('electron', () => ({ clipboard: {} }))
vi.mock('node:timers/promises', () => ({ setTimeout: mocks.wait }))
vi.mock('../../src/main/core/native', () => ({
  ScreenCapture: { start: mocks.start, prime: mocks.prime },
  WindowManager: { hideNativeWindowForScreenshot: mocks.hideForCapture }
}))
vi.mock('../../src/main/managers/windowManager', () => ({
  default: { showWindow: mocks.showWindow }
}))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

/**
 * 创建可切换可见状态的主窗口替身。
 * @param visible 窗口起始可见性。
 * @returns 截图入口所需的窗口方法及其调用记录。
 */
function createWindow(
  visible: boolean
): Pick<
  BrowserWindow,
  | 'getNativeWindowHandle'
  | 'getOpacity'
  | 'setOpacity'
  | 'hasShadow'
  | 'setHasShadow'
  | 'hide'
  | 'isDestroyed'
  | 'isVisible'
> {
  return {
    getOpacity: vi.fn(() => 0.8),
    setOpacity: vi.fn(),
    hasShadow: vi.fn(() => true),
    setHasShadow: vi.fn(),
    getNativeWindowHandle: vi.fn(() => Buffer.alloc(8)),
    hide: vi.fn(() => {
      visible = false
    }),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible)
  }
}

describe('截图前的主窗口隐藏', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    mocks.start.mockImplementation((_options, callback) => callback({ success: false }))
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', platform)
  })

  describe('macOS', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
      mocks.prime.mockReturnValue(true)
    })

    it('系统截图先清除面板和阴影，隐藏后立即抓取新帧', async () => {
      const window = createWindow(true) as BrowserWindow
      expect(primeScreenCaptureFrame(window)).toBe(false)
      expect(mocks.prime).not.toHaveBeenCalled()
      await screenCapture(window, { autoConfirm: false, usePrimedFrame: true })
      expect(window.setOpacity).toHaveBeenCalledBefore(vi.mocked(window.hide))
      expect(window.setHasShadow).toHaveBeenCalledBefore(vi.mocked(window.hide))
      expect(vi.mocked(window.setOpacity).mock.calls).toEqual([[0], [0.8]])
      expect(vi.mocked(window.setHasShadow).mock.calls).toEqual([[false], [true]])
      expect(window.hide).toHaveBeenCalledBefore(mocks.start)
      expect(mocks.wait).not.toHaveBeenCalled()
      expect(mocks.start).toHaveBeenCalledWith(
        { autoConfirm: false, usePrimedFrame: false },
        expect.any(Function)
      )
      expect(window.isVisible()).toBe(false)
    })

    it('隐藏失败也恢复透明度，原本没有阴影的窗口不新增阴影', async () => {
      const window = createWindow(true) as BrowserWindow
      vi.mocked(window.hasShadow).mockReturnValue(false)
      vi.mocked(window.hide).mockImplementation(() => {
        throw new Error('hide failed')
      })
      await expect(screenCapture(window)).rejects.toThrow('hide failed')
      expect(window.setOpacity).toHaveBeenLastCalledWith(0.8)
      expect(window.setHasShadow).not.toHaveBeenCalled()
      expect(mocks.start).not.toHaveBeenCalled()
    })

    it('宿主刚隐藏时立即取新帧，稳定隐藏后保留预抓帧优化', async () => {
      vi.useFakeTimers()
      const window = createWindow(false) as BrowserWindow
      recordMacWindowHide(window)
      expect(primeScreenCaptureFrame(window)).toBe(false)
      await screenCapture(window)
      expect(window.hide).not.toHaveBeenCalled()
      expect(mocks.wait).not.toHaveBeenCalled()
      expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))

      vi.advanceTimersByTime(300)
      expect(primeScreenCaptureFrame(window)).toBe(true)
      await screenCapture(window)
      expect(mocks.prime).toHaveBeenCalledOnce()
      expect(mocks.start).toHaveBeenLastCalledWith({}, expect.any(Function))
    })

    it('默认截图无需查询窗口号或等待合成', async () => {
      const window = createWindow(true) as BrowserWindow
      await screenCapture(window)
      expect(mocks.wait).not.toHaveBeenCalled()
      expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
    })
  })

  it('正常截图请求在合成同步完成后取新帧，取消后保持隐藏', async () => {
    const window = createWindow(true)
    mocks.hideForCapture.mockImplementation((_handle, hide) => {
      hide()
      expect(mocks.start).not.toHaveBeenCalled()
      return true
    })

    await expect(screenCapture(window as BrowserWindow, { autoConfirm: false })).resolves.toEqual({
      image: '',
      bounds: undefined
    })
    expect(window.hide).toHaveBeenCalledOnce()
    expect(mocks.start).toHaveBeenCalledWith(
      { autoConfirm: false, usePrimedFrame: false },
      expect.any(Function)
    )
    expect(mocks.wait).not.toHaveBeenCalled()
    expect(mocks.showWindow).not.toHaveBeenCalled()
  })

  it('合成同步失败后等待动画结束，再重新取帧', async () => {
    const window = createWindow(true)
    mocks.hideForCapture.mockReturnValue(false)
    mocks.wait.mockImplementation(async () => {
      expect(window.isVisible()).toBe(false)
      expect(mocks.start).not.toHaveBeenCalled()
    })

    await screenCapture(window as BrowserWindow)
    expect(window.hide).toHaveBeenCalledOnce()
    expect(mocks.wait).toHaveBeenCalledWith(225)
    expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
    expect(window.isVisible()).toBe(false)
    expect(mocks.showWindow).not.toHaveBeenCalled()
  })

  it('窗口原本隐藏时直接取帧，仍允许快捷取帧优化', async () => {
    const window = createWindow(false)
    await screenCapture(window as BrowserWindow)
    expect(window.hide).not.toHaveBeenCalled()
    expect(mocks.hideForCapture).not.toHaveBeenCalled()
    expect(mocks.wait).not.toHaveBeenCalled()
    expect(mocks.start).toHaveBeenCalledWith({}, expect.any(Function))
    expect(mocks.showWindow).not.toHaveBeenCalled()
  })
})
