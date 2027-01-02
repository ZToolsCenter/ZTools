import { expect, it, vi } from 'vitest'
import { PluginUIAPI } from '../../src/main/api/plugin/ui'
import detachedWindowManager, {
  type DetachedWindowInfo
} from '../../src/main/core/detachedWindowManager'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  nativeTheme: { on: vi.fn() }
}))
vi.mock('../../src/main/core/detachedWindowManager', () => ({
  default: { getInfoByPluginWebContents: vi.fn(() => null), requestFocus: vi.fn(() => true) }
}))
vi.mock('../../src/main/api/plugin/pluginApiDispatcher', () => ({
  registerPluginApiServices: vi.fn()
}))
vi.mock('../../src/main/api/shared/database', () => ({ default: { dbGet: () => ({}) } }))
vi.mock('../../src/main/core/pluginWindowManager', () => ({
  default: { getParentWebContents: () => null }
}))
vi.mock('../../src/main/core/pluginTheme', () => ({}))
vi.mock('../../src/main/utils/windowMaterial', () => ({}))

it('宿主仍存在但渲染帧已释放时不发送、不改缓存，替换帧后恢复', () => {
  const frame = { isDestroyed: () => false, detached: false, send: vi.fn() }
  const contents = {
    isDestroyed: () => false,
    isCrashed: () => false,
    mainFrame: { ...frame, isDestroyed: () => true }
  }
  const manager = {
    ownsMainSubInput: () => true,
    setSubInputVisible: vi.fn()
  }
  const api = new PluginUIAPI()
  api.init(
    { isDestroyed: () => false, webContents: contents } as unknown as Electron.BrowserWindow,
    manager as unknown as Parameters<PluginUIAPI['init']>[1]
  )
  const event = { sender: { id: 1 } } as Electron.IpcMainInvokeEvent
  expect(api['updateSubInput'](event, { subInputVisible: false })).toBe(false)
  contents.mainFrame = { ...frame, detached: true }
  expect(
    api['updateSubInput'](event, { subInputVisible: true, searchPlaceholder: '搜索' }, true)
  ).toBe(false)
  expect(api['updateSubInput'](event, { searchQuery: 'test' }, true)).toBe(false)
  expect(frame.send).not.toHaveBeenCalled()
  expect(manager.setSubInputVisible).not.toHaveBeenCalled()

  contents.mainFrame = frame
  expect(api['updateSubInput'](event, { subInputVisible: false })).toBe(true)
  expect(frame.send).toHaveBeenCalledWith('update-sub-input-visible', false)
  expect(manager.setSubInputVisible).toHaveBeenCalledWith(event.sender, false, undefined)
})

it('后台插件只能登记自身输入配置，只有前台插件的 ESC 由主窗口接管', () => {
  const api = new PluginUIAPI()
  const foreground = { id: 1 }
  const background = { id: 2 }
  const manager = {
    getCurrentPluginView: () => ({ webContents: foreground }),
    ownsMainSubInput: (sender: unknown) => sender === foreground,
    setSubInputVisible: vi.fn(() => true),
    handlePluginEsc: vi.fn()
  }
  const send = vi.fn()
  api.init(
    {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        isCrashed: () => false,
        mainFrame: { isDestroyed: () => false, send }
      }
    } as unknown as Electron.BrowserWindow,
    manager as unknown as Parameters<PluginUIAPI['init']>[1]
  )
  const event = { sender: background } as Electron.IpcMainInvokeEvent
  expect(api['updateSubInput'](event, { searchQuery: 'background' }, true)).toBe(false)
  expect(
    api['updateSubInput'](event, { subInputVisible: true, searchPlaceholder: '后台' }, true)
  ).toBe(true)
  expect(manager.setSubInputVisible).toHaveBeenCalledExactlyOnceWith(background, true, '后台')
  expect(send).not.toHaveBeenCalled()
  const other = { sender: background } as Electron.IpcMainEvent
  api['handlePluginEscPressed'](other)
  expect(other.returnValue).toBe(false)
  expect(manager.handlePluginEsc).not.toHaveBeenCalled()
  const current = { sender: foreground } as Electron.IpcMainEvent
  api['handlePluginEscPressed'](current)
  expect(current.returnValue).toBe(true)
  expect(manager.handlePluginEsc).toHaveBeenCalledOnce()
})

it('未就绪的独立标题栏只合并本实例状态，清空和隐藏也生效，关闭时不回退主窗', () => {
  const hostSend = vi.fn()
  const bodySend = vi.fn()
  const sender = {
    id: 22,
    isDestroyed: () => false,
    isCrashed: () => false,
    mainFrame: { isDestroyed: () => false, detached: false, send: bodySend }
  }
  const info = {
    titlebarReady: false,
    isClosing: false,
    window: {
      isDestroyed: () => false,
      webContents: { ...sender, mainFrame: { ...sender.mainFrame, send: hostSend } }
    },
    subInput: { searchQuery: 'initial', searchPlaceholder: '搜索', subInputVisible: true }
  }
  const api = new PluginUIAPI()
  const manager = {
    setSubInputValue: vi.fn(),
    setSubInputVisible: vi.fn(),
    sendPluginMessage: vi.fn()
  }
  api.init(
    info.window as unknown as Electron.BrowserWindow,
    manager as unknown as Parameters<PluginUIAPI['init']>[1]
  )
  const event = { sender } as unknown as Electron.IpcMainInvokeEvent
  const lookup = vi.mocked(detachedWindowManager.getInfoByPluginWebContents)
  lookup.mockReturnValue(info as unknown as DetachedWindowInfo)
  try {
    expect(
      api['updateSubInput'](event, { subInputVisible: true, searchPlaceholder: '自定义' })
    ).toBe(true)
    expect(api['updateSubInput'](event, { searchQuery: '' })).toBe(true)
    expect(api['updateSubInput'](event, { subInputVisible: false })).toBe(true)
    expect(info.subInput).toEqual({
      searchQuery: '',
      searchPlaceholder: '自定义',
      subInputVisible: false
    })
    expect(bodySend).toHaveBeenCalledExactlyOnceWith('sub-input-change', { text: '' })
    expect(hostSend).not.toHaveBeenCalled()

    // 文档就绪后恢复直接发送，关闭时拒绝新写入。
    info.titlebarReady = true
    expect(api['updateSubInput'](event, { searchQuery: 'live' })).toBe(true)
    expect(hostSend).toHaveBeenCalledExactlyOnceWith('set-sub-input-value', 'live')
    info.isClosing = true
    expect(api['updateSubInput'](event, { searchQuery: 'stale' })).toBe(false)
    expect(info.subInput.searchQuery).toBe('live')
    expect(manager.setSubInputValue).not.toHaveBeenCalled()
    expect(manager.setSubInputVisible).not.toHaveBeenCalled()
    expect(manager.sendPluginMessage).not.toHaveBeenCalled()
  } finally {
    lookup.mockReset()
  }
})
