import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screenCapture } from '../../src/main/core/screenCapture'

const mocks = vi.hoisted(() => ({
  hideForCapture: vi.fn<(handle: Buffer, hide: () => void) => boolean>(),
  start: vi.fn<(_options: unknown, callback: (result: { success: boolean }) => void) => void>(),
  wait: vi.fn<(ms: number) => Promise<void>>(),
  showWindow: vi.fn()
}))

vi.mock('electron', () => ({ clipboard: {} }))
vi.mock('node:timers/promises', () => ({ setTimeout: mocks.wait }))
vi.mock('../../src/main/core/native', () => ({
  ScreenCapture: { start: mocks.start },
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
): Pick<BrowserWindow, 'getNativeWindowHandle' | 'hide' | 'isDestroyed' | 'isVisible'> {
  return {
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
    Object.defineProperty(process, 'platform', platform)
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
