import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

vi.mock('electron', () => ({
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn(), removeListener: vi.fn() }
}))

vi.mock('../../src/main/core/native/index.js', () => ({
  WindowManager: { setNativeWindowAcrylic: vi.fn(), setNativeWindowFrameChanged: vi.fn() }
}))

/**
 * 构造只记录整窗透明度调用的窗口替身。
 * @returns 窗口替身及其 setOpacity mock。
 */
function createWindow(): { host: Electron.BrowserWindow; setOpacity: ReturnType<typeof vi.fn> } {
  const setOpacity = vi.fn()
  const host = {
    isDestroyed: vi.fn(() => false),
    setOpacity,
    on: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn()
  } as unknown as Electron.BrowserWindow
  return { host, setOpacity }
}

describe('Linux 窗口不透明度', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'linux' })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.restoreAllMocks()
  })

  it('不调用整窗 setOpacity，改用透明窗口的正文 alpha', async () => {
    const { applyHostWindowOpacity } = await import('../../src/main/utils/windowMaterial')
    const { host, setOpacity } = createWindow()

    expect(applyHostWindowOpacity(host, 0.6)).toBe(false)
    expect(applyHostWindowOpacity(host, 1)).toBe(false)
    expect(setOpacity).not.toHaveBeenCalled()
  })
})
