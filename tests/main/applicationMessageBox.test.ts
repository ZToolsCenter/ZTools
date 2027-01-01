import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  setApplicationMessageBoxHost,
  showApplicationMessageBox
} from '../../src/main/core/applicationMessageBox'

const mocks = vi.hoisted(() => ({
  createWindow: vi.fn(),
  nativePrompt: vi.fn(),
  getFocusedContents: vi.fn(),
  load: vi.fn(async () => {}),
  stopWatching: vi.fn(),
  getDisplayMatching: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1024, height: 768 } })),
  getNearestDisplay: vi.fn(() => ({ workArea: { x: 1024, y: 0, width: 1024, height: 768 } }))
}))

vi.mock('electron', () => ({
  app: { isReady: () => true },
  dialog: { showMessageBox: mocks.nativePrompt },
  BrowserWindow: mocks.createWindow,
  webContents: { getFocusedWebContents: mocks.getFocusedContents },
  screen: {
    getDisplayMatching: mocks.getDisplayMatching,
    getDisplayNearestPoint: mocks.getNearestDisplay,
    getCursorScreenPoint: () => ({ x: 1200, y: 100 })
  }
}))
vi.mock('../../src/main/utils/appBundlePath', () => ({ getPreloadPath: (name: string) => name }))
vi.mock('../../src/main/utils/displayLayout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/utils/displayLayout')>()),
  watchDisplayLayout: () => mocks.stopWatching
}))
vi.mock('../../src/main/utils/floatingOverlay', () => ({ loadFloatingOverlayWindow: mocks.load }))
vi.mock('../../src/main/utils/windowMaterial', () => ({
  attachHostWindowAppearance: vi.fn(),
  getHostAppearanceWindowOptions: () => ({})
}))

class FakeWindow extends EventEmitter {
  destroyed = false
  visible = true
  minimized = false
  options?: Electron.BrowserWindowConstructorOptions
  webContents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(),
    mainFrame: { send: vi.fn() },
    focus: vi.fn(),
    isDestroyed: () => this.destroyed,
    isCrashed: () => false,
    setWindowOpenHandler: vi.fn()
  })
  focus = vi.fn()
  show = vi.fn(() => {
    this.visible = true
  })
  isFocused = vi.fn(() => this.visible)
  isDestroyed = vi.fn(() => this.destroyed)
  isVisible = vi.fn(() => this.visible)
  isMinimized = vi.fn(() => this.minimized)
  getBounds = vi.fn(() => ({ x: 0, y: 0, width: 600, height: 80 }))
  setBounds = vi.fn()

  /**
   * 记录销毁并模拟 Electron 的关闭事件。
   * @returns 无返回值。
   */
  destroy(): void {
    this.destroyed = true
    this.emit('closed')
  }

  /**
   * 模拟当前弹窗顶层页面发送的 IPC。
   * @param channel 测试的 IPC 通道。
   * @param value 页面传回的参数。
   * @returns 无返回值。
   */
  send(channel: string, value?: unknown): void {
    this.webContents.ipc.emit(
      channel,
      {
        sender: this.webContents,
        senderFrame: this.webContents.mainFrame
      },
      value
    )
  }
}

const ready = 'floating-dialog:message-box-ready'
const respond = 'floating-dialog:message-box-response'
const options = {
  type: 'warning',
  title: '操作确认',
  message: '是否继续？',
  detail: '第二段说明',
  buttons: ['继续', '稍后', '打开设置'],
  defaultId: 0,
  cancelId: 1
} as const

let parent: FakeWindow
let dialog: FakeWindow
const release = vi.fn()
const acquire = vi.fn(() => release)

beforeEach(() => {
  vi.clearAllMocks()
  parent = new FakeWindow()
  mocks.createWindow.mockImplementation(function (
    options: Electron.BrowserWindowConstructorOptions
  ) {
    dialog = new FakeWindow()
    dialog.visible = false
    dialog.options = options
    return dialog
  })
  mocks.getFocusedContents.mockReturnValue(parent.webContents)
  setApplicationMessageBoxHost({
    getMainWindow: () => parent as unknown as BrowserWindow,
    getAppearance: () => ({ isDark: false, material: 'none', windowBackground: {} }),
    acquireBlurProtection: acquire
  })
})

afterEach(() => vi.useRealTimers())

describe('应用消息框', () => {
  it('仅接收本窗口顶层页面就绪后的有效索引，保留文案、原索引和宿主焦点', async () => {
    const buttons = [...options.buttons]
    const result = showApplicationMessageBox({ ...options, buttons })
    buttons[0] = '调用方变更后的文案'
    await Promise.resolve()

    expect(acquire).toHaveBeenCalledBefore(mocks.createWindow)
    expect(dialog.options).toMatchObject({
      parent,
      modal: true,
      show: false,
      frame: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    })
    expect(dialog.webContents.mainFrame.send).toHaveBeenCalledWith('floating-dialog:init', {
      payload: {
        kind: 'message-box',
        title: '操作确认',
        message: '是否继续？\n\n第二段说明',
        tone: 'warning',
        buttons: ['继续', '稍后', '打开设置'],
        defaultId: 0,
        cancelId: 1
      },
      appearance: { isDark: false, material: 'none', windowBackground: {} }
    })
    dialog.send(respond, 0)
    dialog.webContents.ipc.emit(ready, { sender: dialog.webContents, senderFrame: {} }, 200)
    expect(dialog.show).not.toHaveBeenCalled()
    expect(dialog.isDestroyed()).toBe(false)

    dialog.send(ready, 10_000)
    expect(dialog.setBounds).toHaveBeenLastCalledWith({ x: 302, y: 104, width: 420, height: 560 })
    expect(dialog.focus).toHaveBeenCalledOnce()
    dialog.webContents.ipc.emit(
      respond,
      {
        sender: parent.webContents,
        senderFrame: dialog.webContents.mainFrame
      },
      0
    )
    for (const invalid of ['0', 0.5, 3, -1]) dialog.send(respond, invalid)
    expect(dialog.isDestroyed()).toBe(false)

    dialog.send(respond, 2)
    await expect(result).resolves.toEqual({ response: 2 })
    expect(parent.focus).toHaveBeenCalledOnce()
    expect(parent.webContents.focus).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    expect(mocks.stopWatching).toHaveBeenCalledOnce()
    expect(parent.listenerCount('hide')).toBe(0)
  })

  it.each(['hidden', 'minimized', 'destroyed', 'missing'])(
    '宿主不可用时独立显示并安全取消（%s）',
    async (status) => {
      parent.visible = status !== 'hidden'
      parent.minimized = status === 'minimized'
      parent.destroyed = status === 'destroyed'
      const result =
        status === 'missing'
          ? showApplicationMessageBox(options, null)
          : showApplicationMessageBox(options)
      await Promise.resolve()
      dialog.send(ready, 200)

      expect(dialog.options).toMatchObject({ parent: undefined, modal: false, skipTaskbar: false })
      expect(dialog.setBounds).toHaveBeenLastCalledWith({
        x: 1326,
        y: 284,
        width: 420,
        height: 200
      })
      expect(acquire).not.toHaveBeenCalled()
      dialog.emit('close')
      dialog.destroy()
      await expect(result).resolves.toEqual({ response: 1 })
      expect(parent.focus).not.toHaveBeenCalled()
    }
  )

  it.each(['hide', 'minimize', 'closed'])('已绑定的宿主离开后取消确认（%s）', async (event) => {
    const result = showApplicationMessageBox(options)
    await Promise.resolve()
    dialog.send(ready, 200)
    parent.emit(event)
    await expect(result).resolves.toEqual({ response: 1 })
    expect(dialog.isDestroyed()).toBe(true)
    expect(parent.focus).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it('Escape 使用取消索引，启动弹窗时的重复 Enter 不会触发确认', async () => {
    const result = showApplicationMessageBox(options)
    await Promise.resolve()
    dialog.send(ready, 200)
    const event = { preventDefault: vi.fn() }
    dialog.webContents.emit('before-input-event', event, {
      key: 'Enter',
      type: 'keyDown',
      isAutoRepeat: true
    })
    expect(dialog.isDestroyed()).toBe(false)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    dialog.webContents.emit('before-input-event', event, { key: 'Escape', type: 'keyDown' })
    await expect(result).resolves.toEqual({ response: 1 })
    expect(event.preventDefault).toHaveBeenCalledTimes(2)
  })

  it('窗口关闭时无显式取消按钮则返回无选择，避免误选第一个按钮', async () => {
    const result = showApplicationMessageBox({ ...options, cancelId: undefined }, null)
    dialog.destroy()
    await expect(result).resolves.toEqual({ response: -1 })
  })

  it('迁移提示首次加载失败才使用系统兜底，正常取消不二次弹窗', async () => {
    const prompt = { ...options, fallbackToSystem: true }
    mocks.nativePrompt.mockResolvedValueOnce({ response: 0 })
    mocks.load.mockRejectedValueOnce(new Error('加载失败'))
    await expect(showApplicationMessageBox(prompt)).resolves.toEqual({ response: 0 })
    expect(dialog.isDestroyed()).toBe(true)
    expect(mocks.nativePrompt).toHaveBeenCalledWith(parent, options)
    const cancelled = showApplicationMessageBox(prompt)
    await Promise.resolve()
    dialog.send(ready, 200)
    dialog.send('floating-dialog:cancel')
    await expect(cancelled).resolves.toEqual({ response: 1 })
    expect(mocks.nativePrompt).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('迁移提示超时且系统窗口也失败时安全取消并释放失焦保护', async () => {
    vi.useFakeTimers()
    mocks.nativePrompt.mockRejectedValueOnce(new Error('系统窗口不可用'))
    const result = showApplicationMessageBox({ ...options, fallbackToSystem: true })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(result).resolves.toEqual({ response: 1 })
    expect(mocks.nativePrompt).toHaveBeenCalledOnce()
    expect(dialog.isDestroyed()).toBe(true)
    expect(release).toHaveBeenCalledOnce()
  })

  it('宿主隐藏时取消待显示的迁移提示，不启动系统窗口', async () => {
    const result = showApplicationMessageBox({ ...options, fallbackToSystem: true })
    parent.visible = false
    parent.emit('hide')
    await expect(result).resolves.toEqual({ response: 1 })
    expect(mocks.nativePrompt).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it('加载失败、渲染进程退出和就绪超时均释放模态并返回取消', async () => {
    vi.useFakeTimers()
    mocks.load.mockRejectedValueOnce(new Error('加载失败'))
    await expect(showApplicationMessageBox(options)).resolves.toEqual({ response: 1 })
    const crashed = showApplicationMessageBox(options)
    dialog.webContents.emit('render-process-gone')
    await expect(crashed).resolves.toEqual({ response: 1 })
    const timedOut = showApplicationMessageBox(options)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(timedOut).resolves.toEqual({ response: 1 })
    expect(release).toHaveBeenCalledTimes(3)
    expect(dialog.show).not.toHaveBeenCalled()
    expect(parent.listenerCount('hide')).toBe(0)
  })
})
