import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginScreenAPI } from '../../src/main/api/plugin/screen'
import * as screenCaptureModule from '../../src/main/core/screenCapture'
import {
  primeScreenCaptureFrame,
  recordWindowHide,
  recordWindowShow,
  screenCapture
} from '../../src/main/core/screenCapture'

const mocks = vi.hoisted(() => ({
  handle: vi.fn<(channel: string, listener: (event: IpcMainInvokeEvent) => unknown) => void>(),
  fromWebContents: vi.fn<(sender: Electron.WebContents) => BrowserWindow | null>(),
  getDetachedWindow: vi.fn<(webContentsId: number) => BrowserWindow | null>(),
  hideForCapture: vi.fn<(handle: Buffer, hide: () => void) => boolean>(),
  prime: vi.fn<() => boolean>(),
  start: vi.fn<(_options: unknown, callback: (result: { success: boolean }) => void) => void>(),
  wait: vi.fn<(ms: number) => Promise<void>>(),
  showWindow: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: mocks.fromWebContents },
  clipboard: {},
  ipcMain: { handle: mocks.handle, on: vi.fn() }
}))
vi.mock('node:timers/promises', () => ({ setTimeout: mocks.wait }))
vi.mock('../../src/main/core/native', () => ({
  ScreenCapture: { start: mocks.start, prime: mocks.prime },
  WindowManager: { hideNativeWindowForScreenshot: mocks.hideForCapture }
}))
vi.mock('../../src/main/managers/windowManager', () => ({
  default: { showWindow: mocks.showWindow }
}))
vi.mock('../../src/main/core/detachedWindowManager', () => ({
  default: { getWindowByPluginWebContents: mocks.getDetachedWindow }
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
    vi.restoreAllMocks()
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

    it('宿主刚隐藏时等待合成后取新帧，稳定隐藏后保留预抓帧优化', async () => {
      vi.useFakeTimers()
      const window = createWindow(false) as BrowserWindow
      recordWindowHide(window)
      mocks.wait.mockImplementation(async (ms) => {
        vi.advanceTimersByTime(ms)
      })
      expect(primeScreenCaptureFrame(window)).toBe(false)
      await screenCapture(window)
      expect(window.hide).not.toHaveBeenCalled()
      expect(mocks.wait).toHaveBeenCalledExactlyOnceWith(250)
      expect(mocks.wait).toHaveBeenCalledBefore(mocks.start)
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

  it('Windows 主窗口刚被插件隐藏时等待关闭动画和 DWM 同步，再抓取新帧', async () => {
    vi.useFakeTimers()
    const main = createWindow(false) as BrowserWindow
    recordWindowHide(main)
    vi.advanceTimersByTime(40)
    mocks.wait.mockImplementation(async (ms) => {
      vi.advanceTimersByTime(ms)
    })
    mocks.hideForCapture.mockImplementation((_handle, hide) => {
      hide()
      return true
    })

    await screenCapture(main, { usePrimedFrame: true })

    expect(mocks.wait).toHaveBeenCalledExactlyOnceWith(210)
    expect(mocks.wait).toHaveBeenCalledBefore(mocks.hideForCapture)
    expect(mocks.hideForCapture).toHaveBeenCalledBefore(mocks.start)
    expect(main.hide).not.toHaveBeenCalled()
    expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
  })

  it.each(['win32', 'darwin'] as const)(
    '%s 主窗口有干净预抓帧但仍需取新帧时，先等待隐藏稳定',
    async (targetPlatform) => {
      vi.useFakeTimers()
      Object.defineProperty(process, 'platform', { ...platform, value: targetPlatform })
      const main = createWindow(false) as BrowserWindow
      const panel = createWindow(false) as BrowserWindow
      mocks.prime.mockReturnValue(true)
      expect(primeScreenCaptureFrame(main, [panel])).toBe(true)
      vi.advanceTimersByTime(30)
      recordWindowShow(main)
      recordWindowShow(panel)
      vi.advanceTimersByTime(70)
      recordWindowHide(main)
      recordWindowHide(panel)
      vi.advanceTimersByTime(40)
      mocks.wait.mockImplementation(async (ms) => {
        vi.advanceTimersByTime(ms)
      })
      mocks.hideForCapture.mockReturnValue(true)

      await screenCapture(main, { hostWindows: [panel] })

      expect(mocks.wait).toHaveBeenCalledExactlyOnceWith(210)
      expect(mocks.wait).toHaveBeenCalledBefore(mocks.start)
      if (targetPlatform === 'win32') {
        expect(mocks.hideForCapture).toHaveBeenCalledTimes(2)
        expect(mocks.wait).toHaveBeenCalledBefore(mocks.hideForCapture)
        expect(mocks.hideForCapture).toHaveBeenCalledBefore(mocks.start)
      }
      expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
    }
  )

  it('合成等待中重新显示并隐藏的主窗口按最后一次隐藏时间等待', async () => {
    vi.useFakeTimers()
    const main = createWindow(false) as BrowserWindow
    recordWindowHide(main)
    mocks.hideForCapture.mockReturnValue(true)
    mocks.wait
      .mockImplementationOnce(async (ms) => {
        vi.advanceTimersByTime(100)
        recordWindowShow(main)
        recordWindowHide(main)
        vi.advanceTimersByTime(ms - 100)
      })
      .mockImplementation(async (ms) => {
        vi.advanceTimersByTime(ms)
      })

    await screenCapture(main)

    expect(mocks.wait.mock.calls).toEqual([[250], [100]])
    expect(mocks.hideForCapture).toHaveBeenCalledOnce()
    expect(mocks.wait).toHaveBeenCalledBefore(mocks.hideForCapture)
    expect(mocks.hideForCapture).toHaveBeenCalledBefore(mocks.start)
    expect(performance.now()).toBe(350)
  })

  it('DWM 同步失败后，回退等待仍覆盖主窗口最新的隐藏过渡', async () => {
    vi.useFakeTimers()
    const main = createWindow(false) as BrowserWindow
    recordWindowHide(main)
    mocks.hideForCapture.mockReturnValue(false)
    mocks.wait.mockImplementation(async (ms) => {
      if (ms === 225) {
        vi.advanceTimersByTime(100)
        recordWindowShow(main)
        recordWindowHide(main)
        vi.advanceTimersByTime(ms - 100)
      } else {
        vi.advanceTimersByTime(ms)
      }
    })
    mocks.start.mockImplementation((_options, callback) => {
      expect(performance.now()).toBe(600)
      callback({ success: false })
    })

    await screenCapture(main)

    expect(mocks.wait.mock.calls).toEqual([[250], [225], [125]])
    expect(mocks.start).toHaveBeenCalledOnce()
  })

  it('Windows 主窗口稳定隐藏后仍可复用干净的预抓帧', async () => {
    vi.useFakeTimers()
    const main = createWindow(false) as BrowserWindow
    recordWindowShow(main)
    recordWindowHide(main)
    vi.advanceTimersByTime(300)
    mocks.prime.mockReturnValue(true)
    expect(primeScreenCaptureFrame(main)).toBe(true)

    await screenCapture(main)

    expect(mocks.wait).not.toHaveBeenCalled()
    expect(mocks.hideForCapture).not.toHaveBeenCalled()
    expect(mocks.start).toHaveBeenCalledWith({}, expect.any(Function))
  })

  it('Windows 主窗口在等待期间被重新唤起时，抓帧前再次隐藏主窗口', async () => {
    vi.useFakeTimers()
    const main = createWindow(false) as BrowserWindow
    const panel = createWindow(false) as BrowserWindow
    recordWindowHide(panel)
    mocks.wait.mockImplementationOnce(async (ms) => {
      vi.advanceTimersByTime(ms)
      vi.mocked(main.isVisible).mockReturnValueOnce(true).mockReturnValueOnce(true)
    })
    mocks.hideForCapture.mockImplementation((_handle, hide) => {
      hide()
      return true
    })

    await screenCapture(main, { hostWindows: [panel] })

    expect(main.hide).toHaveBeenCalledExactlyOnceWith()
    expect(main.hide).toHaveBeenCalledBefore(mocks.start)
    expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
  })

  describe('PluginScreenAPI 截图 IPC', () => {
    it.each(['分离插件窗口', '插件子窗口'])('隐藏并同步主窗口和调用方%s', async (kind) => {
      const main = createWindow(true) as BrowserWindow
      const caller = createWindow(true) as BrowserWindow
      const event = { sender: { id: 42 } } as IpcMainInvokeEvent
      const capture = vi.spyOn(screenCaptureModule, 'screenCapture')
      // 分离映射应优先于 Electron 报告的旧宿主。
      const isDetached = kind === '分离插件窗口'
      mocks.getDetachedWindow.mockReturnValue(isDetached ? caller : null)
      mocks.fromWebContents.mockReturnValue(isDetached ? main : caller)
      mocks.hideForCapture.mockImplementation((_handle, hide) => {
        hide()
        expect(mocks.start).not.toHaveBeenCalled()
        return true
      })
      new PluginScreenAPI().init(main)
      const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'screen-capture')![1]

      await expect(handler(event)).resolves.toEqual({ image: '', bounds: undefined })

      expect(mocks.getDetachedWindow).toHaveBeenCalledExactlyOnceWith(event.sender.id)
      if (isDetached) expect(mocks.fromWebContents).not.toHaveBeenCalled()
      else expect(mocks.fromWebContents).toHaveBeenCalledExactlyOnceWith(event.sender)
      expect(capture).toHaveBeenCalledExactlyOnceWith(main, { hostWindows: [caller] })
      expect(main.hide).toHaveBeenCalledOnce()
      expect(caller.hide).toHaveBeenCalledOnce()
      expect(mocks.hideForCapture).toHaveBeenCalledTimes(2)
      expect(main.isVisible()).toBe(false)
      expect(caller.isVisible()).toBe(false)
      expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
    })

    it('主窗口调用截图时不重复传入主窗口', async () => {
      const main = createWindow(true) as BrowserWindow
      const event = { sender: {} } as IpcMainInvokeEvent
      const capture = vi.spyOn(screenCaptureModule, 'screenCapture')
      mocks.fromWebContents.mockReturnValue(main)
      mocks.hideForCapture.mockImplementation((_handle, hide) => {
        hide()
        return true
      })
      new PluginScreenAPI().init(main)
      const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'screen-capture')![1]

      await handler(event)

      expect(capture).toHaveBeenCalledExactlyOnceWith(main, { hostWindows: [] })
      expect(main.hide).toHaveBeenCalledOnce()
      expect(mocks.hideForCapture).toHaveBeenCalledOnce()
    })
  })

  it('额外宿主窗口（超级面板）可见时与主窗口一并隐藏并强制取新帧', async () => {
    const main = createWindow(true)
    const panel = createWindow(true)
    mocks.hideForCapture.mockImplementation((_handle, hide) => {
      hide()
      return true
    })

    await screenCapture(main as BrowserWindow, {
      autoConfirm: false,
      hostWindows: [panel as BrowserWindow]
    })

    expect(main.hide).toHaveBeenCalledOnce()
    expect(panel.hide).toHaveBeenCalledOnce()
    expect(panel.isVisible()).toBe(false)
    expect(mocks.start).toHaveBeenCalledWith(
      { autoConfirm: false, usePrimedFrame: false },
      expect.any(Function)
    )
    expect(mocks.wait).not.toHaveBeenCalled()
  })

  it('仅额外宿主窗口可见时也强制取新帧，并跳过不可见或重复的窗口', async () => {
    const hidden = createWindow(false)
    const panel = createWindow(true)
    mocks.hideForCapture.mockImplementation((_handle, hide) => {
      hide()
      return true
    })

    await screenCapture(hidden as BrowserWindow, {
      hostWindows: [panel as BrowserWindow, hidden as BrowserWindow, null, undefined]
    })

    expect(hidden.hide).not.toHaveBeenCalled()
    expect(panel.hide).toHaveBeenCalledOnce()
    expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
  })

  it('额外宿主窗口近期隐藏过时等待关闭动画稳定并完成 DWM 同步后再抓帧', async () => {
    vi.useFakeTimers()
    const main = createWindow(false)
    const panel = createWindow(false)
    const hiddenAt = performance.now()
    recordWindowHide(panel as BrowserWindow)
    mocks.hideForCapture.mockImplementation((_handle, hide) => {
      expect(mocks.wait).toHaveBeenCalledTimes(1)
      expect(performance.now() - hiddenAt).toBeGreaterThanOrEqual(250)
      hide()
      return true
    })
    mocks.wait.mockImplementation(async (ms) => {
      vi.advanceTimersByTime(ms)
      expect(mocks.start).not.toHaveBeenCalled()
    })

    await screenCapture(main as BrowserWindow, {
      usePrimedFrame: true,
      hostWindows: [panel as BrowserWindow]
    })

    expect(panel.hide).not.toHaveBeenCalled()
    expect(mocks.hideForCapture).toHaveBeenCalledOnce()
    expect(mocks.hideForCapture).toHaveBeenCalledWith(
      panel.getNativeWindowHandle(),
      expect.any(Function)
    )
    expect(mocks.wait).toHaveBeenCalledTimes(1)
    expect(mocks.wait).toHaveBeenCalledWith(250)
    expect(mocks.wait).toHaveBeenCalledBefore(mocks.hideForCapture)
    expect(mocks.hideForCapture).toHaveBeenCalledBefore(mocks.start)
    expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
  })

  it('未开启预截图优化时，超级面板前置隐藏后等满剩余隐藏稳定期再抓新帧', async () => {
    vi.useFakeTimers()
    const main = createWindow(false)
    const panel = createWindow(false)
    const hiddenAt = performance.now()
    recordWindowHide(panel as BrowserWindow)
    // 模拟启动链路（目录解析、读取 plugin.json 等）已耗时 40ms。
    vi.advanceTimersByTime(40)
    mocks.wait.mockImplementation(async (ms) => {
      vi.advanceTimersByTime(ms)
      expect(mocks.start).not.toHaveBeenCalled()
    })
    // 面板已由 launch 流程 hide()，注册的隐藏回调不应再次触发 hide，但必须晚于隐藏稳定等待执行。
    mocks.hideForCapture.mockImplementation((_handle, hide) => {
      expect(mocks.wait).toHaveBeenCalledTimes(1)
      expect(performance.now() - hiddenAt).toBeGreaterThanOrEqual(250)
      hide()
      expect(mocks.start).not.toHaveBeenCalled()
      return true
    })

    await screenCapture(main as BrowserWindow, {
      autoConfirm: false,
      usePrimedFrame: false,
      hostWindows: [panel as BrowserWindow]
    })

    expect(panel.hide).not.toHaveBeenCalled()
    expect(mocks.wait).toHaveBeenCalledTimes(1)
    expect(mocks.wait).toHaveBeenCalledWith(210)
    expect(mocks.hideForCapture).toHaveBeenCalledOnce()
    expect(mocks.wait).toHaveBeenCalledBefore(mocks.hideForCapture)
    expect(mocks.hideForCapture).toHaveBeenCalledBefore(mocks.start)
    expect(mocks.start).toHaveBeenCalledWith(
      { autoConfirm: false, usePrimedFrame: false },
      expect.any(Function)
    )
  })

  it('前置隐藏的宿主 DWM 同步失败时额外等待关闭动画结束再抓帧', async () => {
    vi.useFakeTimers()
    const main = createWindow(false)
    const panel = createWindow(false)
    recordWindowHide(panel as BrowserWindow)
    mocks.hideForCapture.mockReturnValue(false)
    mocks.wait.mockImplementation(async (ms) => {
      vi.advanceTimersByTime(ms)
      expect(mocks.start).not.toHaveBeenCalled()
    })

    await screenCapture(main as BrowserWindow, {
      usePrimedFrame: false,
      hostWindows: [panel as BrowserWindow]
    })

    expect(mocks.wait).toHaveBeenCalledTimes(2)
    expect(mocks.wait).toHaveBeenNthCalledWith(1, 250)
    expect(mocks.wait).toHaveBeenNthCalledWith(2, 225)
    expect(mocks.start).toHaveBeenCalledTimes(1)
    expect(mocks.wait).toHaveBeenCalledBefore(mocks.start)
    expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
  })

  it('未开启预截图优化时即使存在干净预抓帧也禁用预抓帧，已超稳定期则不再重复等待', async () => {
    vi.useFakeTimers()
    const main = createWindow(false)
    const panel = createWindow(false)
    mocks.prime.mockReturnValue(true)
    expect(primeScreenCaptureFrame(main as BrowserWindow)).toBe(true)
    recordWindowShow(panel as BrowserWindow)
    recordWindowHide(panel as BrowserWindow)
    // 面板隐藏已过去 300ms（超过 250ms 稳定窗口期），无需再补延时但仍需强制取新帧。
    vi.advanceTimersByTime(300)
    mocks.hideForCapture.mockReturnValue(true)

    await screenCapture(main as BrowserWindow, {
      autoConfirm: false,
      usePrimedFrame: false,
      hostWindows: [panel as BrowserWindow]
    })

    expect(mocks.wait).not.toHaveBeenCalled()
    expect(mocks.hideForCapture).toHaveBeenCalledOnce()
    expect(mocks.hideForCapture).toHaveBeenCalledBefore(mocks.start)
    expect(mocks.start).toHaveBeenCalledWith(
      { autoConfirm: false, usePrimedFrame: false },
      expect.any(Function)
    )
  })

  it('开启预截图优化后，面板出现前抓取的干净预帧可在隐藏后直接复用', async () => {
    const main = createWindow(false)
    const panel = createWindow(false)
    mocks.prime.mockReturnValue(true)
    // 触发时面板尚未创建，预抓帧在面板显示之前完成。
    expect(primeScreenCaptureFrame(main as BrowserWindow)).toBe(true)
    recordWindowShow(panel as BrowserWindow)
    recordWindowHide(panel as BrowserWindow)

    await screenCapture(main as BrowserWindow, {
      autoConfirm: false,
      hostWindows: [panel as BrowserWindow]
    })

    expect(mocks.hideForCapture).not.toHaveBeenCalled()
    expect(mocks.wait).not.toHaveBeenCalled()
    expect(mocks.start).toHaveBeenCalledWith({ autoConfirm: false }, expect.any(Function))
  })

  it('任一宿主窗口可见时拒绝预抓帧', () => {
    const hidden = createWindow(false)
    const panel = createWindow(true)
    mocks.prime.mockReturnValue(true)

    expect(primeScreenCaptureFrame(hidden as BrowserWindow, [panel as BrowserWindow])).toBe(false)
    expect(mocks.prime).not.toHaveBeenCalled()

    const visibleMain = createWindow(true)
    expect(primeScreenCaptureFrame(visibleMain as BrowserWindow, [hidden as BrowserWindow])).toBe(
      false
    )
    expect(mocks.prime).not.toHaveBeenCalled()
  })

  describe('macOS 超级面板未开启预截图优化', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
      vi.useFakeTimers()
    })

    it('前置隐藏的面板等满剩余合成缓冲并禁用预抓帧', async () => {
      const main = createWindow(false) as BrowserWindow
      const panel = createWindow(false)
      const hiddenAt = performance.now()
      recordWindowHide(panel as BrowserWindow)
      vi.advanceTimersByTime(50)
      mocks.wait.mockImplementation(async (ms) => {
        vi.advanceTimersByTime(ms)
        expect(mocks.start).not.toHaveBeenCalled()
      })

      await screenCapture(main, {
        autoConfirm: false,
        usePrimedFrame: false,
        hostWindows: [panel as BrowserWindow]
      })

      expect(mocks.wait).toHaveBeenCalledTimes(1)
      expect(mocks.wait).toHaveBeenCalledWith(200)
      expect(performance.now() - hiddenAt).toBeGreaterThanOrEqual(250)
      expect(mocks.start).toHaveBeenCalledWith(
        { autoConfirm: false, usePrimedFrame: false },
        expect.any(Function)
      )
    })

    it('等待期间面板被重新显示时抓帧前重新隐藏面板', async () => {
      const main = createWindow(false) as BrowserWindow
      const panel = createWindow(false)
      recordWindowHide(panel as BrowserWindow)
      mocks.wait.mockImplementation(async (ms) => {
        vi.advanceTimersByTime(ms)
        // 模拟等待合成期间用户再次唤起面板。
        vi.mocked(panel.isVisible).mockReturnValue(true)
        vi.mocked(panel.hide).mockImplementation(() => {
          vi.mocked(panel.isVisible).mockReturnValue(false)
        })
      })

      await screenCapture(main, {
        usePrimedFrame: false,
        hostWindows: [panel as BrowserWindow]
      })

      expect(panel.setOpacity).toHaveBeenCalledWith(0)
      expect(panel.hide).toHaveBeenCalled()
      expect(panel.isVisible()).toBe(false)
      expect(panel.hide).toHaveBeenCalledBefore(mocks.start)
      expect(mocks.start).toHaveBeenCalledWith({ usePrimedFrame: false }, expect.any(Function))
    })
  })
})
