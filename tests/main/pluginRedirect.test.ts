import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import type { PluginManager } from '../../src/main/managers/pluginManager'
import { PluginRedirectAPI } from '../../src/main/api/plugin/redirect'

const mocks = vi.hoisted(() => ({ on: vi.fn(), send: vi.fn() }))

vi.mock('electron', () => ({ ipcMain: { on: mocks.on }, Notification: {} }))
vi.mock('../../src/main/managers/windowManager', () => ({
  default: { isMainWindowSleeping: () => false }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: () => [{ name: 'setting', path: '/plugins/setting' }] }
}))
vi.mock('../../src/main/api/plugin/feature', () => ({ pluginFeatureAPI: {} }))

it('跳转全局快捷键时传递可预填的指令负载', () => {
  const window = { webContents: { send: mocks.send } } as unknown as BrowserWindow
  const pluginManager = { getCurrentPluginPath: () => null } as unknown as PluginManager
  new PluginRedirectAPI().init(window, pluginManager)
  const handler = mocks.on.mock.calls.find(
    ([channel]) => channel === 'ztools-redirect-hotkey-setting'
  )?.[1]
  const event = { returnValue: false }

  expect(handler).toBeTypeOf('function')
  handler(event, 'clipboard/剪贴板')

  expect(event.returnValue).toBe(true)
  expect(mocks.send).toHaveBeenCalledWith('ipc-launch', {
    path: '/plugins/setting',
    type: 'plugin',
    featureCode: 'ui.router?router=Shortcuts',
    name: '快捷键',
    cmdType: 'text',
    param: { payload: 'clipboard/剪贴板' }
  })
})
