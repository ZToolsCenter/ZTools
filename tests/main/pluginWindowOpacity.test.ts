import { EventEmitter } from 'node:events'
import { BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPluginBrowserWindow } from '../../src/main/core/pluginWindowOpacity'

const { hasSwitch, getGPUFeatureStatus } = vi.hoisted(() => ({
  hasSwitch: vi.fn(),
  getGPUFeatureStatus: vi.fn()
}))

vi.mock('electron', () => ({
  app: { commandLine: { hasSwitch }, getGPUFeatureStatus },
  BrowserWindow: vi.fn(function (options: BrowserWindowConstructorOptions) {
    return makeWindow(options)
  })
}))

const clippedShape = [{ x: -1, y: -1, width: 1, height: 1 }]

/**
 * 创建能同步修改窗口形状、异步反馈样式更新的 Electron 替身。
 * @param options 原生窗口收到的构造选项。
 * @returns 窗口替身及其原生方法记录。
 */
function makeWindow(options: BrowserWindowConstructorOptions) {
  let visible = options.show !== false
  let nextStyleKey = 0
  const native = {
    setOpacity: vi.fn(),
    setShape: vi.fn()
  }
  const win = {
    native,
    ...native,
    getOpacity: vi.fn(() => options.opacity ?? 1),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
    show: vi.fn(() => {
      visible = true
    }),
    showInactive: vi.fn(() => {
      visible = true
    }),
    webContents: Object.assign(new EventEmitter(), {
      insertCSS: vi.fn(async (_style: string) => String(++nextStyleKey)),
      removeInsertedCSS: vi.fn().mockResolvedValue(undefined),
      isDestroyed: vi.fn(() => false)
    })
  }
  return win
}

/**
 * 创建一个隐藏的 Windows 透明插件窗口。
 * @param options 要覆盖的窗口选项。
 * @returns 工厂实际创建的测试窗口。
 */
function createWindow(
  options: BrowserWindowConstructorOptions = {}
): ReturnType<typeof makeWindow> {
  return createPluginBrowserWindow({
    show: false,
    frame: false,
    transparent: true,
    ...options
  }) as unknown as ReturnType<typeof makeWindow>
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  hasSwitch.mockReturnValue(true)
  getGPUFeatureStatus.mockReturnValue({ gpu_compositing: 'enabled' })
})

afterEach(() => vi.unstubAllGlobals())

describe('Windows 软件合成透明插件窗口', () => {
  it('先裁剪再免激活显示，从零恢复时仍保留原生可见状态', () => {
    const win = createWindow()
    win.setOpacity(-1)
    win.showInactive()

    expect(win.getOpacity()).toBe(0)
    expect(win.isVisible()).toBe(true)
    expect(win.native.setShape).toHaveBeenCalledExactlyOnceWith(clippedShape)
    expect(win.native.setShape).toHaveBeenCalledBefore(win.showInactive)

    win.setOpacity(2)

    expect(win.getOpacity()).toBe(1)
    expect(win.native.setShape).toHaveBeenLastCalledWith([])
    expect(win.native.setOpacity).not.toHaveBeenCalled()
    expect(win.webContents.insertCSS).not.toHaveBeenCalled()
  })

  it('完整禁用 GPU 时也在构造阶段拦截透明度，并先裁剪再显示', () => {
    hasSwitch.mockReturnValue(false)
    getGPUFeatureStatus.mockReturnValue({ gpu_compositing: 'disabled_software' })
    const win = createWindow({ opacity: 0, show: true })

    expect(vi.mocked(BrowserWindow).mock.calls[0][0]).not.toHaveProperty('opacity')
    expect(vi.mocked(BrowserWindow).mock.calls[0][0]).toHaveProperty('show', false)
    expect(win.native.setShape).toHaveBeenCalledExactlyOnceWith(clippedShape)
    expect(win.native.setShape).toHaveBeenCalledBefore(win.show)
    expect(win.getOpacity()).toBe(0)
  })

  it('已显示窗口置零时立即裁剪，恢复时使用裁剪期间更新的形状', () => {
    const win = createWindow({ show: true })
    const originalShape = [{ x: 0, y: 0, width: 100, height: 50 }]
    const latestShape = [{ x: 10, y: 20, width: 50, height: 20 }]
    win.setShape(originalShape)
    win.setOpacity(0)
    win.setShape(latestShape)

    expect(win.native.setShape.mock.calls).toEqual([[originalShape], [clippedShape]])

    win.setOpacity(1)
    expect(win.native.setShape.mock.calls).toEqual([[originalShape], [clippedShape], [latestShape]])
  })

  it('中间值使用页面样式，恢复到 1 时移除样式并清除裁剪', async () => {
    const win = createWindow()
    win.setOpacity(0.5)
    win.showInactive()
    expect(win.getOpacity()).toBe(0.5)
    expect(win.native.setShape).toHaveBeenCalledExactlyOnceWith(clippedShape)

    win.webContents.emit('dom-ready')
    await vi.waitFor(() => expect(win.native.setShape).toHaveBeenLastCalledWith([]))
    expect(win.webContents.insertCSS).toHaveBeenCalledExactlyOnceWith(
      ':root { contain: style !important; opacity: 0.5 !important; }'
    )

    win.setOpacity(1)
    await vi.waitFor(() => expect(win.webContents.removeInsertedCSS).toHaveBeenCalledWith('1'))
    expect(win.native.setOpacity).not.toHaveBeenCalled()
  })

  it('合并插入尚未完成时的连续请求，恢复后不遗留中间透明度', async () => {
    const win = createWindow({ show: true })
    const pendingStyle = Promise.withResolvers<string>()
    win.webContents.insertCSS.mockReturnValueOnce(pendingStyle.promise)
    win.webContents.emit('dom-ready')

    win.setOpacity(0.5)
    win.setOpacity(0)
    win.setOpacity(0.7)
    win.setOpacity(1)

    expect(win.getOpacity()).toBe(1)
    expect(win.native.setShape).toHaveBeenCalledExactlyOnceWith(clippedShape)
    pendingStyle.resolve('old')
    await vi.waitFor(() => expect(win.native.setShape).toHaveBeenLastCalledWith([]))
    expect(win.webContents.insertCSS).toHaveBeenCalledOnce()
    expect(win.webContents.removeInsertedCSS).toHaveBeenCalledExactlyOnceWith('old')
  })

  it('重载时等待新文档样式，旧文档回执不能提前解除裁剪', async () => {
    const win = createWindow({ show: true })
    const oldStyle = Promise.withResolvers<string>()
    const newStyle = Promise.withResolvers<string>()
    win.webContents.insertCSS
      .mockReturnValueOnce(oldStyle.promise)
      .mockReturnValueOnce(newStyle.promise)
    win.webContents.emit('dom-ready')
    win.setOpacity(0.4)
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    win.webContents.emit('dom-ready')

    oldStyle.resolve('old')
    await vi.waitFor(() => expect(win.webContents.removeInsertedCSS).toHaveBeenCalledWith('old'))
    expect(win.native.setShape).toHaveBeenCalledExactlyOnceWith(clippedShape)

    newStyle.resolve('new')
    await vi.waitFor(() => expect(win.native.setShape).toHaveBeenLastCalledWith([]))
    expect(win.webContents.insertCSS).toHaveBeenCalledTimes(2)
  })

  it('样式请求期间窗口销毁时，不再操作窗口形状或样式', async () => {
    const win = createWindow()
    const pendingStyle = Promise.withResolvers<string>()
    win.webContents.insertCSS.mockReturnValueOnce(pendingStyle.promise)
    win.webContents.emit('dom-ready')
    win.setOpacity(0.5)
    win.isDestroyed.mockReturnValue(true)
    win.webContents.isDestroyed.mockReturnValue(true)

    pendingStyle.resolve('old')
    await pendingStyle.promise

    expect(win.native.setShape).toHaveBeenCalledExactlyOnceWith(clippedShape)
    expect(win.webContents.removeInsertedCSS).not.toHaveBeenCalled()
  })

  it('导航中止后解除裁剪，继续使用当前文档的中间透明度', async () => {
    const win = createWindow({ show: true })
    win.webContents.emit('dom-ready')
    win.setOpacity(0.5)
    await win.webContents.insertCSS.mock.results[0].value
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(win.native.setShape).toHaveBeenCalledExactlyOnceWith(clippedShape)

    win.webContents.emit('did-stop-loading')

    expect(win.native.setShape).toHaveBeenLastCalledWith([])
    expect(win.webContents.insertCSS).toHaveBeenCalledOnce()
  })
})

it.each([
  { platform: 'win32', transparent: false, software: true },
  { platform: 'win32', transparent: true, software: false },
  { platform: 'darwin', transparent: true, software: true },
  { platform: 'linux', transparent: true, software: true }
])('其他窗口继续使用原生透明度（%j）', ({ platform, transparent, software }) => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }))
  hasSwitch.mockReturnValue(software)
  const win = createWindow({ transparent, opacity: 0.3 })
  win.setOpacity(0)

  expect(vi.mocked(BrowserWindow).mock.calls[0][0]).toHaveProperty('opacity', 0.3)
  expect(win.native.setOpacity).toHaveBeenCalledExactlyOnceWith(0)
  expect(win.native.setShape).not.toHaveBeenCalled()
})
