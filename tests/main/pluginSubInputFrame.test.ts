import { expect, it, vi } from 'vitest'
import { PluginUIAPI } from '../../src/main/api/plugin/ui'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  nativeTheme: { on: vi.fn() }
}))
vi.mock('../../src/main/core/detachedWindowManager', () => ({
  default: { getWindowByPluginWebContents: () => null }
}))
vi.mock('../../src/main/api/plugin/pluginApiDispatcher', () => ({
  registerPluginApiServices: vi.fn()
}))
vi.mock('../../src/main/api/shared/database', () => ({ default: {} }))
vi.mock('../../src/main/core/pluginWindowManager', () => ({ default: {} }))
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
    getPluginInfoByWebContents: () => ({ path: 'setting' }),
    setSubInputVisible: vi.fn()
  }
  const api = new PluginUIAPI()
  api.init(
    { isDestroyed: () => false, webContents: contents } as unknown as Electron.BrowserWindow,
    manager as unknown as Parameters<PluginUIAPI['init']>[1]
  )
  const event = { sender: { id: 1 } } as Electron.IpcMainInvokeEvent
  expect(api['removeSubInput'](event)).toBe(false)
  contents.mainFrame = { ...frame, detached: true }
  expect(api['setSubInput']('搜索', true, event)).toBe(false)
  expect(api['setSubInputValue']('test', event)).toBe(false)
  expect(frame.send).not.toHaveBeenCalled()
  expect(manager.setSubInputVisible).not.toHaveBeenCalled()

  contents.mainFrame = frame
  expect(api['removeSubInput'](event)).toBe(true)
  expect(frame.send).toHaveBeenCalledWith('update-sub-input-visible', false)
  expect(manager.setSubInputVisible).toHaveBeenCalledWith('setting', false)
})
