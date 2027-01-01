import { EventEmitter } from 'node:events'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow, HandlerDetails, WebContentsView } from 'electron'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { registerExternalLinkInterceptor } from '../../src/main/core/pluginExternalLinks'
import {
  attachHostWindowAppearance,
  getHostWindowMaterial
} from '../../src/main/utils/windowMaterial'
import {
  getSettingDialogEntry,
  SettingDialogWindow,
  type PluginViewHost
} from '../../src/main/core/settingDialogWindow'

vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { closeForHiddenHost: vi.fn() }
}))
vi.mock('../../src/main/utils/windowMaterial', () => ({
  getHostAppearanceWindowOptions: () => ({ transparent: true }),
  getHostWindowMaterial: vi.fn(() => 'none'),
  attachHostWindowAppearance: vi.fn()
}))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: false }),
    screen: Object.assign(new EventEmitter(), {
      getDisplayMatching: vi.fn(() => ({
        workArea: { x: -900, y: 50, width: 900, height: 600 }
      }))
    }),
    shell: { openExternal: vi.fn() },
    BrowserWindow: vi.fn(function () {
      return makeWindow()
    })
  }
})
import { app, BrowserWindow as WindowConstructor, screen, shell } from 'electron'
import { getInternalPluginPath } from '../../src/main/core/internalPlugins'

const name = 'ztools-setting-dialog-9debe1ac-cd7b-40ff-bf85-493ee830a776'
const childName = name.slice(0, -1) + '7'
const entry = 'http://127.0.0.1:15177/'
const request = { url: 'about:blank', frameName: name, features: 'width=420,height=300' }

type TestWindow = EventEmitter & {
  contentView: { children: unknown[] }
  webContents: EventEmitter & {
    ipc: EventEmitter & { handle: Mock }
    mainFrame: { frames: unknown[] }
    setWindowOpenHandler: Mock
    executeJavaScript: Mock
    send: Mock
    getURL: Mock<() => string>
    getZoomFactor: Mock<() => number>
    isCrashed: Mock<() => boolean>
    isDestroyed: Mock<() => boolean>
    focus: Mock
  }
  getBounds: () => Electron.Rectangle
  setBounds: Mock
  isDestroyed: Mock<() => boolean>
  isVisible: Mock<() => boolean>
  isMinimized: Mock<() => boolean>
  isVisibleOnAllWorkspaces: Mock<() => boolean>
  focus: Mock
  show: Mock<() => void>
  hide: Mock<() => void>
  destroy: Mock<() => void>
}

/**
 * 创建可同步派发 closed、检查显示与焦点状态的窗口替身。
 * @returns 模拟的 Electron 窗口。
 */
function makeWindow(): TestWindow {
  const window = Object.assign(new EventEmitter(), {
    contentView: { children: [] as unknown[] },
    webContents: Object.assign(new EventEmitter(), {
      ipc: Object.assign(new EventEmitter(), { handle: vi.fn() }),
      mainFrame: { frames: [] as unknown[] },
      setWindowOpenHandler: vi.fn(),
      executeJavaScript: vi.fn().mockResolvedValue(true),
      send: vi.fn(),
      getURL: vi.fn(() => entry + '#/settings'),
      getZoomFactor: vi.fn(() => 1),
      isCrashed: vi.fn(() => false),
      isDestroyed: vi.fn(() => false),
      focus: vi.fn()
    }),
    getBounds: () => ({ x: -670, y: 50, width: 500, height: 450 }),
    setBounds: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    isVisibleOnAllWorkspaces: vi.fn(() => true),
    focus: vi.fn(),
    show: vi.fn(() => {
      window.isVisible.mockReturnValue(true)
      window.emit('show')
    }),
    hide: vi.fn(() => {
      window.isVisible.mockReturnValue(false)
      window.emit('hide')
    }),
    destroy: vi.fn(() => {
      window.isDestroyed.mockReturnValue(true)
      window.emit('closed')
    })
  })
  return window
}

/**
 * 将可信设置文档挂载到可切换的宿主，并取得实际注册的开窗处理器。
 * @returns 测试可驱动的视图、宿主及消息接口。
 */
function setup(): {
  parent: TestWindow
  caller: TestWindow['webContents']
  view: WebContentsView
  host: PluginViewHost & { getParent: Mock<PluginViewHost['getParent']> }
  dialogs: SettingDialogWindow
  release: Mock
  handle: (details: Partial<HandlerDetails>) => Electron.WindowOpenHandlerResponse
  event: { senderFrame: TestWindow['webContents']['mainFrame'] }
  open: (frameName?: string) => TestWindow
} {
  const parent = makeWindow()
  parent.show()
  const caller = parent.webContents
  const view = { webContents: caller, getBounds: parent.getBounds } as unknown as WebContentsView
  parent.contentView.children.push(view)
  const release = vi.fn()
  const host = {
    name: 'setting',
    path: path.join(getInternalPluginPath('setting'), 'public'),
    getParent: vi.fn<PluginViewHost['getParent']>(() => parent as unknown as BrowserWindow),
    acquireBlurProtection: vi.fn(() => release)
  }
  const dialogs = new SettingDialogWindow(view, host, entry)
  registerExternalLinkInterceptor(view.webContents, dialogs)
  caller.emit('did-navigate', {}, entry)
  const handle = caller.setWindowOpenHandler.mock.calls[0][0] as (
    details: Partial<HandlerDetails>
  ) => Electron.WindowOpenHandlerResponse
  const event = { senderFrame: caller.mainFrame }
  /**
   * 模拟 Electron 使用原始开窗参数构造子窗。
   * @param frameName 页面生成的独立窗口名称。
   * @returns 对应的原生窗口替身。
   */
  const open = (frameName = name): TestWindow => {
    const result = handle({ ...request, frameName })
    expect(result.action).toBe('allow')
    result.createWindow!(result.overrideBrowserWindowOptions!)
    return vi.mocked(WindowConstructor).mock.results.at(-1)!.value as TestWindow
  }
  return { parent, caller, view, host, dialogs, release, handle, event, open }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.stubEnv('ZTOOLS_SETTING_DEV_SERVER_URL', entry)
})

afterEach(() => {
  app.emit('before-quit', {} as Electron.Event)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('只授权内置加载器登记的真实目录和本机开发入口，生产环境固定加载包内文件', () => {
  const { host } = setup()
  expect(getSettingDialogEntry(host)).toBe(entry)
  expect(getSettingDialogEntry({ ...host, name: 'other' })).toBeUndefined()
  expect(getSettingDialogEntry({ ...host, path: '/third-party/setting' })).toBeUndefined()
  vi.stubEnv('ZTOOLS_SETTING_DEV_SERVER_URL', 'https://example.com/')
  expect(getSettingDialogEntry(host)).toBeUndefined()
  Object.assign(app, { isPackaged: true })
  try {
    vi.stubGlobal(
      'process',
      Object.create(process, { resourcesPath: { value: path.resolve('resources') } })
    )
    const root = getInternalPluginPath('setting')
    expect(getSettingDialogEntry({ ...host, path: root })).toBe(
      pathToFileURL(path.join(root, 'index.html')).href
    )
  } finally {
    vi.unstubAllGlobals()
    Object.assign(app, { isPackaged: false })
  }
})

it('拒绝额外窗口选项、非空白地址、子框架、缓存视图和伪装文档，普通外链仍交给浏览器', () => {
  const { caller, parent, handle, host } = setup()
  for (const patch of [
    { features: request.features + ',nodeIntegration=yes' },
    { frameName: 'ztools-setting-dialog-fake' },
    { url: 'https://example.com/' },
    { url: 'about:blank#other' }
  ]) {
    expect(handle({ ...request, ...patch }).action).toBe('deny')
  }
  expect(shell.openExternal).not.toHaveBeenCalled()
  handle({ url: 'https://example.com/', frameName: '_blank' })
  expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/')
  parent.hide()
  expect(handle(request).action).toBe('deny')
  parent.show()
  host.getParent.mockReturnValueOnce(null)
  expect(handle(request).action).toBe('deny')
  caller.mainFrame.frames.push({})
  expect(handle(request).action).toBe('deny')
  caller.mainFrame.frames.pop()
  caller.emit('did-navigate', {}, entry + 'other.html')
  expect(handle(request).action).toBe('deny')
  expect(host.acquireBlurProtection).not.toHaveBeenCalled()
})

it('只接受原视图主框架就绪和关闭，限位后显示，调整尺寸不抢焦点，原生关闭由页面确认', () => {
  const { open, handle, caller, parent, event, release } = setup()
  const win = open()
  expect(WindowConstructor).toHaveBeenCalledWith(
    expect.objectContaining({ parent, modal: true, frame: false, show: false })
  )
  expect(handle(request).action).toBe('deny')
  const preventDefault = vi.fn()
  win.webContents.emit('will-frame-navigate', { preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(win.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
  caller.ipc.emit('setting-dialog:ready', {}, name, 420, 300)
  caller.ipc.emit('setting-dialog:ready', event, childName, 420, 300)
  caller.ipc.emit('setting-dialog:ready', event, name, NaN, 300)
  expect(win.show).not.toHaveBeenCalled()
  caller.ipc.emit('setting-dialog:ready', event, name, 1200, 700)
  expect(win.setBounds).toHaveBeenCalledWith({ x: -900, y: 50, width: 900, height: 600 })
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: -660, y: 200, width: 420, height: 300 })
  expect(win.focus).toHaveBeenCalledOnce()
  win.emit('close', { preventDefault })
  expect(win.webContents.executeJavaScript).toHaveBeenCalledWith(
    expect.stringContaining('ztools-dialog-close')
  )
  caller.ipc.emit('setting-dialog:close', {}, name)
  expect(win.destroy).not.toHaveBeenCalled()
  caller.ipc.emit('setting-dialog:close', event, name)
  expect(win.destroy).toHaveBeenCalledOnce()
  expect(caller.focus).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
})

it('嵌套确认框跟随宿主隐藏恢复，按栈交还焦点，重载释放保护和显示器监听', () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  const { open, caller, event, parent, release, dialogs } = setup()
  const form = open()
  expect(dialogs.resolveOverlayAnchor(name)).toBeNull()
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  expect(dialogs.resolveOverlayAnchor(name)).toBe(form.webContents)
  const child = open(childName)
  expect(dialogs.resolveOverlayAnchor(name)).toBeNull()
  expect(dialogs.resolveOverlayAnchor(childName)).toBeNull()
  expect(WindowConstructor).toHaveBeenLastCalledWith(expect.objectContaining({ parent: form }))
  caller.ipc.emit('setting-dialog:ready', event, childName, 300, 180)
  expect(dialogs.resolveOverlayAnchor(childName)).toBe(child.webContents)
  parent.hide()
  expect(dialogs.resolveOverlayAnchor(childName)).toBeNull()
  expect(form.isVisible()).toBe(false)
  expect(child.isVisible()).toBe(false)
  expect(dialogs.isOpen()).toBe(true)
  parent.show()
  expect(form.isVisible()).toBe(true)
  expect(child.isVisible()).toBe(true)
  caller.ipc.emit('setting-dialog:close', event, childName)
  expect(child.destroy).toHaveBeenCalledOnce()
  expect(dialogs.resolveOverlayAnchor(childName)).toBeNull()
  expect(dialogs.resolveOverlayAnchor(name)).toBe(form.webContents)
  expect(form.focus).toHaveBeenCalledTimes(2)
  expect(release).not.toHaveBeenCalled()
  caller.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(form.destroy).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
  expect(parent.listenerCount('hide')).toBe(0)
  expect(screen.listenerCount('display-added')).toBe(0)
  expect(caller.focus).not.toHaveBeenCalled()
})

it.each(['hide', 'minimize'])('Linux 宿主 %s 时销毁整个栈并按内到外通知取消', (action) => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }))
  const { open, caller, event, parent, release, dialogs } = setup()
  const form = open()
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  const child = open(childName)
  caller.ipc.emit('setting-dialog:ready', event, childName, 300, 180)
  parent.emit(action)
  parent.emit('restore')
  expect(child.hide).not.toHaveBeenCalled()
  expect(form.hide).not.toHaveBeenCalled()
  expect(child.destroy).toHaveBeenCalledOnce()
  expect(form.destroy).toHaveBeenCalledOnce()
  expect(caller.send).toHaveBeenCalledExactlyOnceWith('setting-dialog:closed', [childName, name])
  expect(dialogs.isOpen()).toBe(false)
  expect(caller.focus).not.toHaveBeenCalled()
  expect(release).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('Linux 子窗就绪时若宿主已经隐藏，即使未收到 hide 也立即取消', () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }))
  const { open, caller, event, parent, dialogs } = setup()
  const form = open()
  parent.isVisible.mockReturnValue(false)
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  expect(form.show).not.toHaveBeenCalled()
  expect(form.destroy).toHaveBeenCalledOnce()
  expect(caller.send).toHaveBeenCalledExactlyOnceWith('setting-dialog:closed', [name])
  expect(dialogs.isOpen()).toBe(false)
})

it('macOS 忽略迁移 Space 时的临时显示，正式恢复和宿主回焦只激活栈顶', () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
  const { open, caller, event, parent, dialogs } = setup()
  const form = open()
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  const child = open(childName)
  expect(attachHostWindowAppearance).toHaveBeenLastCalledWith(child, {
    referenceWindow: form,
    visibleOnAllWorkspaces: true
  })
  caller.ipc.emit('setting-dialog:ready', event, childName, 300, 180)
  parent.hide()
  parent.show()
  parent.hide()
  vi.runAllTimers()
  expect(child.show).toHaveBeenCalledOnce()
  parent.show()
  parent.emit('focus')
  vi.runAllTimers()
  expect(child.show).toHaveBeenCalledTimes(2)
  expect(child.focus).toHaveBeenCalledTimes(2)
  expect(child.webContents.focus).toHaveBeenCalledTimes(2)
  expect(form.focus).toHaveBeenCalledOnce()
  parent.emit('focus')
  dialogs.closeAll()
  vi.runAllTimers()
  expect(child.focus).toHaveBeenCalledTimes(2)
  expect(parent.listenerCount('focus')).toBe(0)
})

it('按原设置页估算初始尺寸，按子窗实际缩放转换 CSS 像素并在工作区内限位', () => {
  const { open, caller, event, parent } = setup()
  caller.getZoomFactor.mockReturnValue(1.25)
  const form = open()
  expect(WindowConstructor).toHaveBeenCalledWith(
    expect.objectContaining({ width: 525, height: 375 })
  )
  form.webContents.getZoomFactor.mockReturnValue(1.5)
  caller.ipc.emit('setting-dialog:ready', event, name, 421, 301)
  expect(form.setBounds).toHaveBeenLastCalledWith({ x: -766, y: 124, width: 632, height: 452 })
  form.webContents.getZoomFactor.mockReturnValue(2.5)
  parent.emit('move')
  expect(form.setBounds).toHaveBeenLastCalledWith({ x: -900, y: 50, width: 900, height: 600 })
})

it('只向原设置主框架报告指定子窗的实际材质，拒绝旧窗口和未知窗口', () => {
  const { open, caller, event, dialogs } = setup()
  const form = open()
  const [channel, query] = caller.ipc.handle.mock.calls[0]
  expect(channel).toBe('setting-dialog:material')
  expect(query({}, name)).toBeUndefined()
  expect(query(event, childName)).toBeUndefined()
  expect(getHostWindowMaterial).not.toHaveBeenCalled()
  expect(query(event, name)).toBe('none')
  expect(getHostWindowMaterial).toHaveBeenCalledExactlyOnceWith(form)
  dialogs.closeAll()
  expect(query(event, name)).toBeUndefined()
})

it('嵌套子窗显示失败仅取消本层并恢复表单输入', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { open, caller, event, release, dialogs } = setup()
  const form = open()
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  const child = open(childName)
  child.show.mockImplementationOnce(() => {
    throw new Error('show failed')
  })
  caller.ipc.emit('setting-dialog:ready', event, childName, 300, 180)
  expect(child.destroy).toHaveBeenCalledOnce()
  expect(caller.send).toHaveBeenCalledExactlyOnceWith('setting-dialog:closed', [childName])
  expect(dialogs.resolveOverlayAnchor(name)).toBe(form.webContents)
  expect(form.focus).toHaveBeenCalledTimes(2)
  expect(release).not.toHaveBeenCalled()
})

it('未就绪超时或视图被移除都能清理，不向已切换的宿主交还焦点', () => {
  const { open, parent, release, dialogs, caller } = setup()
  const timedOut = open()
  vi.advanceTimersByTime(10_000)
  expect(timedOut.destroy).toHaveBeenCalledOnce()
  expect(caller.send).toHaveBeenCalledExactlyOnceWith('setting-dialog:closed', [name])
  const next = open(childName)
  parent.contentView.children.length = 0
  dialogs.closeAll()
  expect(next.destroy).toHaveBeenCalledOnce()
  expect(caller.send).toHaveBeenLastCalledWith('setting-dialog:closed', [childName])
  expect(caller.focus).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('缓存设置页按栈顺序收到销毁通知，迟到的旧窗口事件不影响重开', () => {
  const { open, caller, event, parent, view, dialogs, release } = setup()
  const form = open()
  const child = open(childName)
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  caller.ipc.emit('setting-dialog:ready', event, childName, 300, 180)

  // 模拟插件切换期间原设置文档仍存活，但设置视图已卸载。
  parent.contentView.children.length = 0
  dialogs.closeAll()
  expect(form.destroy).toHaveBeenCalledOnce()
  expect(child.destroy).toHaveBeenCalledOnce()
  expect(caller.send).toHaveBeenCalledExactlyOnceWith('setting-dialog:closed', [childName, name])
  expect(caller.focus).not.toHaveBeenCalled()
  expect(release).toHaveBeenCalledOnce()

  // 在同一设置文档打开新会话，再重复投递旧子窗的关闭事件与请求。
  parent.contentView.children.push(view)
  const reopenedName = name.slice(0, -1) + '8'
  const reopened = open(reopenedName)
  caller.ipc.emit('setting-dialog:ready', event, reopenedName, 420, 300)
  child.emit('closed')
  caller.ipc.emit('setting-dialog:close', event, name)
  expect(reopened.isVisible()).toBe(true)
  expect(caller.send).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledOnce()
})

it.each(['crashed', 'destroyed', 'untrusted'] as const)(
  '关闭原生子窗时不通知失效的设置文档（%s）',
  (state) => {
    const { open, caller, dialogs, release } = setup()
    const form = open()

    // 在关闭前替换顶层文档或标记渲染进程已退出，覆盖发送前的身份检查。
    if (state === 'crashed') caller.isCrashed.mockReturnValue(true)
    if (state === 'destroyed') caller.isDestroyed.mockReturnValue(true)
    if (state === 'untrusted') caller.emit('did-navigate', {}, entry + 'other.html')
    dialogs.closeAll()

    expect(form.destroy).toHaveBeenCalledOnce()
    expect(caller.send).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  }
)

it('同一视图分离后绑定实际新宿主，旧主窗隐藏不影响分离窗口', () => {
  const { open, parent, host, view, caller, event, dialogs } = setup()
  const detached = makeWindow()
  detached.show()
  parent.contentView.children.length = 0
  detached.contentView.children.push(view)
  host.getParent.mockReturnValue(detached as unknown as BrowserWindow)
  const form = open()
  expect(WindowConstructor).toHaveBeenCalledWith(expect.objectContaining({ parent: detached }))
  caller.ipc.emit('setting-dialog:ready', event, name, 420, 300)
  parent.hide()
  expect(form.isVisible()).toBe(true)
  detached.destroy()
  expect(form.destroy).toHaveBeenCalledOnce()
  expect(dialogs.isOpen()).toBe(false)
})
