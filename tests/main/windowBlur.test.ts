import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  desktopCapturer: { getSources: vi.fn() },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  nativeTheme: { shouldUseDarkColors: true },
  screen: { getDisplayMatching: vi.fn() }
}))

// @electron-toolkit/utils 会从 electron 解构命名导出，测试环境下需替换为基于 process.platform 的实现。
vi.mock('@electron-toolkit/utils', () => ({
  platform: {
    get isLinux() {
      return process.platform === 'linux'
    },
    get isWindows() {
      return process.platform === 'win32'
    },
    get isMacOS() {
      return process.platform === 'darwin'
    }
  }
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

/**
 * 强制当前进程平台，便于在 Linux 分支上断言。
 * @param value 目标平台
 * @returns 无返回值
 */
function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value })
}

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', originalPlatform)
  delete process.env.XDG_SESSION_TYPE
  delete process.env.ZTOOLS_NATIVE_WAYLAND
  vi.clearAllMocks()
})

describe('normalizeWindowBlurSettings', () => {
  it('缺省开启并使用默认半径，非法值回落到默认', async () => {
    const { normalizeWindowBlurSettings, DEFAULT_WINDOW_BLUR_RADIUS } =
      await import('@shared/windowBlur')
    expect(normalizeWindowBlurSettings(undefined)).toEqual({
      enabled: true,
      radius: DEFAULT_WINDOW_BLUR_RADIUS
    })
    expect(normalizeWindowBlurSettings({ radius: Number.NaN }).radius).toBe(
      DEFAULT_WINDOW_BLUR_RADIUS
    )
  })

  it('半径裁剪到可调范围，显式关闭时保持关闭', async () => {
    const { normalizeWindowBlurSettings, MAX_WINDOW_BLUR_RADIUS, MIN_WINDOW_BLUR_RADIUS } =
      await import('@shared/windowBlur')
    expect(normalizeWindowBlurSettings({ radius: 1000 }).radius).toBe(MAX_WINDOW_BLUR_RADIUS)
    expect(normalizeWindowBlurSettings({ radius: 1 }).radius).toBe(MIN_WINDOW_BLUR_RADIUS)
    expect(normalizeWindowBlurSettings({ enabled: false }).enabled).toBe(false)
  })
})

describe('shouldRefreshWindowBlur', () => {
  it('尺寸、可见性或主题变化都需要重新截屏', async () => {
    const { shouldRefreshWindowBlur } = await import('@shared/windowBlur')
    const base = { visible: true, width: 800, height: 61, dark: true }
    expect(shouldRefreshWindowBlur(base, { ...base })).toBe(false)
    expect(shouldRefreshWindowBlur(base, { ...base, width: 900 })).toBe(true)
    expect(shouldRefreshWindowBlur(base, { ...base, height: 400 })).toBe(true)
    expect(shouldRefreshWindowBlur(base, { ...base, dark: false })).toBe(true)
    expect(shouldRefreshWindowBlur(base, { ...base, visible: false })).toBe(true)
  })
})

describe('computeCaptureThumbSize', () => {
  it('物理宽度超过上限时按比例降采样', async () => {
    setPlatform('linux')
    const { computeCaptureThumbSize } = await import('../../src/main/utils/windowBlur')
    // 1464 DIP @2x = 2928 物理像素，超过 1280 上限 → 1280 宽
    const result = computeCaptureThumbSize({ width: 1464, height: 915 }, 2, 1280)
    expect(result.width).toBe(1280)
    expect(result.downscale).toBeCloseTo(1280 / 2928, 4)
    expect(result.height).toBe(Math.round(1830 * (1280 / 2928)))
  })

  it('小屏不放大，保持原始物理分辨率', async () => {
    setPlatform('linux')
    const { computeCaptureThumbSize } = await import('../../src/main/utils/windowBlur')
    expect(computeCaptureThumbSize({ width: 800, height: 600 }, 1, 1280)).toEqual({
      width: 800,
      height: 600,
      downscale: 1
    })
  })
})

describe('isWindowBlurSupported', () => {
  it('Linux X11 会话支持', async () => {
    setPlatform('linux')
    delete process.env.XDG_SESSION_TYPE
    const { isWindowBlurSupported } = await import('../../src/main/utils/windowBlur')
    expect(isWindowBlurSupported()).toBe(true)
  })

  it('Wayland 会话不启用', async () => {
    setPlatform('linux')
    process.env.XDG_SESSION_TYPE = 'wayland'
    const { isWindowBlurSupported } = await import('../../src/main/utils/windowBlur')
    expect(isWindowBlurSupported()).toBe(false)
  })

  it('强制原生 Wayland 时不启用', async () => {
    setPlatform('linux')
    process.env.ZTOOLS_NATIVE_WAYLAND = '1'
    const { isWindowBlurSupported } = await import('../../src/main/utils/windowBlur')
    expect(isWindowBlurSupported()).toBe(false)
  })

  it('非 Linux 平台不启用', async () => {
    setPlatform('win32')
    const { isWindowBlurSupported } = await import('../../src/main/utils/windowBlur')
    expect(isWindowBlurSupported()).toBe(false)
  })
})

describe('applyWindowBlurOnShow', () => {
  /**
   * 构造足够支撑截屏流程的窗口替身，并记录 hide 调用时刻的可见状态。
   * @param visible 初始是否可见
   * @returns 窗口替身与调用记录
   */
  function createWindow(visible: boolean): {
    window: Electron.BrowserWindow
    calls: string[]
  } {
    const calls: string[] = []
    const send = vi.fn()
    const window = {
      isDestroyed: () => false,
      isVisible: () => visible,
      isMinimized: () => false,
      hide: vi.fn(() => {
        calls.push('hide')
        visible = false
      }),
      show: vi.fn(() => {
        calls.push('show')
        visible = true
      }),
      getBounds: () => ({ x: 300, y: 200, width: 800, height: 61 }),
      getContentSize: () => [800, 61],
      webContents: { mainFrame: {}, isDestroyed: () => false, isLoading: () => false, send }
    } as unknown as Electron.BrowserWindow
    return { window, calls }
  }

  /**
   * 提供固定的虚拟显示器与缩略图，所有截屏请求都由测试替身完成。
   * @returns 配置好截屏替身的 Electron 模块
   */
  async function mockDesktop(): Promise<typeof import('electron')> {
    setPlatform('linux')
    const electron = await import('electron')
    // 使用与虚拟显示器相同比例的缩略图，避免依赖原生图片处理。
    const thumbnail = {
      isEmpty: () => false,
      getSize: () => ({ width: 1024, height: 576 }),
      toJPEG: () => Buffer.from('jpeg')
    }
    vi.mocked(electron.desktopCapturer.getSources).mockResolvedValue([
      { display_id: '1', id: 'screen:1:0', thumbnail }
    ] as never)
    vi.mocked(electron.screen.getDisplayMatching).mockReturnValue({
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      size: { width: 1920, height: 1080 },
      scaleFactor: 1
    } as never)
    return electron
  }

  it('窗口可见时先隐藏、等合成器撤销后才截屏，最后不自行显示', async () => {
    const { desktopCapturer } = await mockDesktop()
    const { applyWindowBlurOnShow } = await import('../../src/main/utils/windowBlur')
    const { window, calls } = createWindow(true)
    // 高不透明度（65%）也必须保留毛玻璃：只有完全不透明才该跳过截屏。
    const settings = (): {
      windowBlur: { enabled: boolean; radius: number }
      macWindowBackground: { dark: string }
    } => ({
      windowBlur: { enabled: true, radius: 18 },
      macWindowBackground: { dark: '#303133a6' }
    })

    await applyWindowBlurOnShow(window, settings)

    // 关键顺序：先隐藏才允许截屏，且截屏时窗口必须已经不可见。
    expect(calls).toEqual(['hide'])
    expect(window.show).not.toHaveBeenCalled()
    expect(desktopCapturer.getSources).toHaveBeenCalled()
    // 快照携带截屏那一刻的窗口屏幕坐标，渲染层据此对齐。
    expect(window.webContents.send).toHaveBeenCalledWith(
      'update-window-blur',
      expect.objectContaining({
        windowX: 300,
        windowY: 200,
        backgroundWidth: 1920,
        backgroundHeight: 1080,
        radius: 18
      }),
      expect.any(Number)
    )
  })

  it('独立浮层和嵌入视图不能申请刷新，宿主调整尺寸不重截', async () => {
    const { BrowserWindow, desktopCapturer, ipcMain } = await mockDesktop()
    const { applyWindowBlurOnShow, registerWindowBlurIpc } =
      await import('../../src/main/utils/windowBlur')
    const host = createWindow(false).window
    const overlay = createWindow(true).window
    await applyWindowBlurOnShow(host, () => ({}))
    host.show()
    vi.mocked(desktopCapturer.getSources).mockClear()
    vi.mocked(host.webContents.send).mockClear()
    vi.useFakeTimers()

    // 独立浮层拥有自己的窗口，嵌入页即便能解析到宿主也不能借用其快照。
    const settings = vi.fn(() => ({}))
    registerWindowBlurIpc(settings)
    const refresh = vi
      .mocked(ipcMain.on)
      .mock.calls.find(([name]) => name === 'window-blur:refresh')![1]
    const patch = { width: 800, height: 61, dark: true }
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValue(overlay)
    refresh({ sender: overlay.webContents } as Electron.IpcMainEvent, patch)
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValue(host)
    refresh({ sender: overlay.webContents } as Electron.IpcMainEvent, patch)
    refresh({ sender: host.webContents, senderFrame: {} } as Electron.IpcMainEvent, patch)
    await vi.advanceTimersByTimeAsync(300)
    expect(settings).not.toHaveBeenCalled()
    expect(overlay.webContents.send).not.toHaveBeenCalled()
    expect(host.webContents.send).not.toHaveBeenCalled()

    // 真正的宿主可以请求位置同步，但不能重截可见窗口。
    refresh(
      {
        sender: host.webContents,
        senderFrame: host.webContents.mainFrame
      } as Electron.IpcMainEvent,
      patch
    )
    await vi.advanceTimersByTimeAsync(300)
    expect(host.webContents.send).toHaveBeenCalledWith(
      'update-window-blur-position',
      expect.anything()
    )
    expect(desktopCapturer.getSources).not.toHaveBeenCalled()
  })

  const disabledSettings = [
    { windowBlur: { enabled: false } },
    { macWindowBackground: { dark: '#123456ff' } }
  ]
  it.each(disabledSettings)('关闭模糊或叠色不透明时清理，重新开启等待唤出 %#', async (disabled) => {
    const { desktopCapturer } = await mockDesktop()
    const { applyWindowBlurOnShow, handleWindowMoved, syncWindowBlurSettings } =
      await import('../../src/main/utils/windowBlur')
    const { window } = createWindow(false)
    await applyWindowBlurOnShow(window, () => ({}))
    window.show()
    vi.mocked(desktopCapturer.getSources).mockClear()
    vi.mocked(window.webContents.send).mockClear()

    // 保存悬浮球位置不会更新模糊，调整半径只下发新的 CSS 参数。
    syncWindowBlurSettings(window, () => ({ windowBlur: { radius: 18 }, floatingBallX: 42 }))
    expect(window.webContents.send).not.toHaveBeenCalled()
    syncWindowBlurSettings(window, () => ({ windowBlur: { radius: 24 } }))
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith('update-window-blur-radius', 24)

    // 清理后移动和再次开启均不能在可见状态下截取主窗口自身。
    vi.useFakeTimers()
    syncWindowBlurSettings(window, () => disabled)
    syncWindowBlurSettings(window, () => ({}))
    handleWindowMoved(window, () => ({}))
    await vi.advanceTimersByTimeAsync(300)
    expect(window.webContents.send).toHaveBeenCalledTimes(2)
    expect(window.webContents.send).toHaveBeenLastCalledWith(
      'update-window-blur',
      null,
      expect.any(Number)
    )
    expect(desktopCapturer.getSources).not.toHaveBeenCalled()
    window.hide()
    const showing = applyWindowBlurOnShow(window, () => ({}))
    await vi.advanceTimersByTimeAsync(300)
    await showing
    expect(desktopCapturer.getSources).toHaveBeenCalledOnce()
  })

  it('模糊关闭时不下发快照，只清除背景', async () => {
    setPlatform('linux')
    const { desktopCapturer } = await import('electron')
    vi.mocked(desktopCapturer.getSources).mockClear()

    const { applyWindowBlurOnShow } = await import('../../src/main/utils/windowBlur')
    const { window } = createWindow(false)
    await applyWindowBlurOnShow(window, () => ({
      windowBlur: { enabled: false, radius: 18 }
    }))

    expect(desktopCapturer.getSources).not.toHaveBeenCalled()
    expect(window.webContents.send).toHaveBeenCalledWith(
      'update-window-blur',
      null,
      expect.any(Number)
    )
  })
})

describe('isWindowInsideBlurCoverage', () => {
  it('窗口完整落在快照覆盖区域内时为 true', async () => {
    const { isWindowInsideBlurCoverage } = await import('@shared/windowBlur')
    const coverage = { left: -72, top: -72, right: 1992, bottom: 1152 }
    expect(isWindowInsideBlurCoverage({ x: 0, y: 0, width: 800, height: 61 }, coverage)).toBe(true)
    expect(isWindowInsideBlurCoverage({ x: 1100, y: 1000, width: 800, height: 61 }, coverage)).toBe(
      true
    )
  })

  it('拖到另一块显示器后不再覆盖，返回 false', async () => {
    const { isWindowInsideBlurCoverage } = await import('@shared/windowBlur')
    const coverage = { left: -72, top: -72, right: 1992, bottom: 1152 }
    // 第二块屏从 x=1920 开始：窗口右缘已超出快照覆盖范围
    expect(isWindowInsideBlurCoverage({ x: 2000, y: 300, width: 800, height: 61 }, coverage)).toBe(
      false
    )
  })
})

describe('handleWindowMoved', () => {
  /**
   * 构造可见窗口替身，可切换所在显示器。
   * @returns 窗口替身与显示器切换函数
   */
  function setup(): {
    window: Electron.BrowserWindow
    show: () => void
    moveTo: (displayId: number, x: number) => void
    displayId: () => number
  } {
    setPlatform('linux')
    let displayId = 1
    let x = 300
    const bounds = (): Electron.Rectangle => ({ x, y: 200, width: 800, height: 61 })
    let visible = false
    const window = {
      isDestroyed: () => false,
      isVisible: () => visible,
      isMinimized: () => false,
      hide: () => {
        visible = false
      },
      getBounds: bounds,
      getContentSize: () => [800, 61],
      webContents: { isDestroyed: () => false, isLoading: () => false, send: vi.fn() }
    } as unknown as Electron.BrowserWindow
    return {
      window,
      show: () => {
        visible = true
      },
      moveTo: (nextId, nextX) => {
        displayId = nextId
        x = nextX
      },
      displayId: () => displayId
    }
  }

  it('跨到另一块显示器后重新截屏', async () => {
    const { screen, desktopCapturer } = await import('electron')
    const ctx = setup()
    vi.mocked(screen.getDisplayMatching).mockImplementation(
      () =>
        ({
          id: ctx.displayId(),
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
          size: { width: 1920, height: 1080 },
          scaleFactor: 1
        }) as never
    )
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([
      {
        display_id: '1',
        id: 'screen:1:0',
        thumbnail: {
          isEmpty: () => false,
          getSize: () => ({ width: 1024, height: 576 }),
          toJPEG: () => Buffer.from('jpeg')
        }
      }
    ] as never)

    const { applyWindowBlurOnShow, handleWindowMoved } =
      await import('../../src/main/utils/windowBlur')
    const settings = (): { windowBlur: { enabled: boolean; radius: number } } => ({
      windowBlur: { enabled: true, radius: 18 }
    })
    await applyWindowBlurOnShow(ctx.window, settings)
    ctx.show()
    vi.mocked(desktopCapturer.getSources).mockClear()

    // 同一块显示器内移动：只需平移背景，不重新截屏。
    ctx.moveTo(1, 500)
    handleWindowMoved(ctx.window, settings)
    // 拖动期间每个 move 都推送真实位置，渲染层据此逐帧跟随，避免背景落后于窗口。
    expect(ctx.window.webContents.send).toHaveBeenCalledWith(
      'update-window-blur-position',
      expect.objectContaining({ x: 500, y: 200 })
    )
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(desktopCapturer.getSources).not.toHaveBeenCalled()

    // 快速拖回原屏时必须撤销排队的跨屏截屏任务。
    ctx.moveTo(2, 2200)
    handleWindowMoved(ctx.window, settings)
    ctx.moveTo(1, 500)
    handleWindowMoved(ctx.window, settings)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(desktopCapturer.getSources).not.toHaveBeenCalled()

    // 跨到另一块显示器：旧快照不再覆盖窗口，必须重新截屏。
    ctx.moveTo(2, 2200)
    handleWindowMoved(ctx.window, settings)
    await new Promise((resolve) => setTimeout(resolve, 260))
    expect(desktopCapturer.getSources).toHaveBeenCalled()
  })
})
