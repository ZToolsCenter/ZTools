import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadBootstrapWindow } from '../../src/main/core/accessibilityPermissionGate'

const { get, getHostWindowMaterial } = vi.hoisted(() => ({
  get: vi.fn(),
  getHostWindowMaterial: vi.fn()
}))

vi.mock('electron', () => ({}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }))
vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({ default: { get } }))
vi.mock('../../src/main/utils/windowMaterial', () => ({ getHostWindowMaterial }))
vi.mock('../../src/main/utils/appBundlePath', () => ({
  getRendererPath: vi.fn().mockReturnValue('legacy-import.html')
}))

describe('启动窗口只读外观', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('首次运行没有设置时仍保留 Win11 窗口实际启用的亚克力', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', undefined)
    const loadFile = vi.fn()
    const window = { loadFile } as unknown as BrowserWindow
    get.mockReturnValueOnce(undefined)
    getHostWindowMaterial.mockReturnValueOnce('acrylic')

    loadBootstrapWindow(window, 'legacy-import.html')

    expect(getHostWindowMaterial).toHaveBeenCalledWith(window)
    expect(get).toHaveBeenCalledWith('ZTOOLS/settings-general')
    expect(loadFile).toHaveBeenCalledWith('legacy-import.html', { query: { material: 'acrylic' } })
  })

  it('macOS 授权页完整接收自定义色，且不暴露其它设置', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
    const loadURL = vi.fn()
    getHostWindowMaterial.mockReturnValueOnce('none')
    get.mockReturnValueOnce({
      data: { primaryColor: 'custom', customColor: '#abcdef', unrelated: 'private' }
    })

    loadBootstrapWindow({ loadURL } as unknown as BrowserWindow, 'accessibility-permission.html')

    const url = new URL(loadURL.mock.calls[0][0])
    expect(url.pathname).toBe('/accessibility-permission.html')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      material: 'none',
      primaryColor: 'custom',
      customColor: '#abcdef'
    })
  })

  it.each([
    { primaryColor: 'custom', customColor: '#'.repeat(700000) },
    { primaryColor: 'custom', customColor: '#12gg45' },
    { primaryColor: 'x'.repeat(700000), customColor: '#abcdef' }
  ])('忽略损坏的主题参数，避免阻断引导页加载（%#）', (data) => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
    const loadURL = vi.fn()
    getHostWindowMaterial.mockReturnValueOnce('none')
    get.mockReturnValueOnce({ data })

    loadBootstrapWindow({ loadURL } as unknown as BrowserWindow, 'accessibility-permission.html')

    expect(loadURL).toHaveBeenCalledWith(
      'http://localhost:5173/accessibility-permission.html?material=none'
    )
  })

  it('存储读取失败时继续加载默认主题', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', undefined)
    const loadFile = vi.fn()
    getHostWindowMaterial.mockReturnValueOnce('none')
    get.mockImplementationOnce(() => {
      throw new Error('存储尚不可读')
    })

    loadBootstrapWindow({ loadFile } as unknown as BrowserWindow, 'legacy-import.html')

    expect(loadFile).toHaveBeenCalledWith('legacy-import.html', { query: { material: 'none' } })
  })
})
