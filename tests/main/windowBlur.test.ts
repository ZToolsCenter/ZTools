import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  desktopCapturer: { getSources: vi.fn() },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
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
  Object.defineProperty(process, 'platform', originalPlatform)
  delete process.env.XDG_SESSION_TYPE
  delete process.env.ZTOOLS_NATIVE_WAYLAND
  vi.clearAllMocks()
})

describe('computeBlurPosition', () => {
  it('按窗口相对显示器原点偏移，并叠加出血补偿', async () => {
    setPlatform('linux')
    const { computeBlurPosition } = await import('../../src/main/utils/windowBlur')
    // 窗口在显示器内 (200,100)，出血 56：background-position = 56 - 偏移
    expect(computeBlurPosition({ x: 200, y: 100 }, { x: 0, y: 0 }, 56)).toEqual({
      positionX: -144,
      positionY: -44
    })
  })

  it('多显示器时以显示器原点为基准计算', async () => {
    setPlatform('linux')
    const { computeBlurPosition } = await import('../../src/main/utils/windowBlur')
    // 显示器从 x=2560 开始，窗口在其内偏移 100：56 - 100 = -44
    expect(computeBlurPosition({ x: 2660, y: 60 }, { x: 2560, y: 0 }, 56)).toEqual({
      positionX: -44,
      positionY: -4
    })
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
