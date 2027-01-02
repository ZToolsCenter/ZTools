import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { InternalPluginAPI, PermissionDeniedError } from '../../src/main/api/plugin/internal'
import { getRegisteredInternalApiChannels } from '../../src/main/core/internalPlugins'
import type { PluginManager } from '../../src/main/managers/pluginManager'

const {
  invokeHandlers,
  syncHandlers,
  getCaller,
  deleteMarketHistory,
  mergeMarketHistory,
  getPlugins,
  getAllPlugins
} = vi.hoisted(() => ({
  invokeHandlers: new Map<string, (event: IpcMainInvokeEvent, ...args: any[]) => unknown>(),
  syncHandlers: new Map<string, (event: IpcMainEvent) => void>(),
  getCaller: vi.fn(),
  deleteMarketHistory: vi.fn(),
  mergeMarketHistory: vi.fn(),
  getPlugins: vi.fn(),
  getAllPlugins: vi.fn()
}))

vi.mock('electron', () => ({
  app: {},
  dialog: {},
  ipcMain: {
    handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => {
      if (invokeHandlers.has(channel) || syncHandlers.has(channel)) {
        throw new Error(`Duplicate invoke handler registered: ${channel}`)
      }
      invokeHandlers.set(channel, handler)
    },
    on: (channel: string, handler: (event: IpcMainEvent) => void) => {
      if (syncHandlers.has(channel) || invokeHandlers.has(channel)) {
        throw new Error(`Duplicate sync handler registered: ${channel}`)
      }
      syncHandlers.set(channel, handler)
    }
  }
}))
vi.mock('../../src/main/api/renderer/plugins.js', () => ({
  default: {
    getPlugins,
    getAllPlugins,
    deleteMarketInstallHistory: deleteMarketHistory,
    mergeLocalMarketInstallHistory: mergeMarketHistory
  }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: (key: string) => ({ key }) }
}))
vi.mock('../../src/main/managers/windowManager.js', () => ({ default: {} }))
vi.mock('../../src/main/managers/clipboardManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/managers/plugin/pluginViewFactory', () => ({ getSettingDialogs: vi.fn() }))
vi.mock('../../src/main/core/detachedWindowManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/dndManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/logCollector.js', () => ({ default: {} }))
vi.mock('../../src/main/core/native/index.js', () => ({ NativeLogger: {} }))
vi.mock('../../src/main/core/floatingBallManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/httpServer.js', () => ({ default: {} }))
vi.mock('../../src/main/core/mcpServer.js', () => ({ default: {} }))
vi.mock('../../src/main/core/superPanelManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/translationManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/provider/providerManager.js', () => ({ default: {} }))
vi.mock('../../src/main/core/scheduledTasks/runtime', () => ({ getScheduledTaskService: vi.fn() }))
vi.mock('../../src/main/core/storage/marketInstallHistory', () => ({
  getMarketInstallHistory: vi.fn()
}))
vi.mock('../../src/main/api/renderer/aiModels.js', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/commands.js', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/settings.js', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/system.js', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/window.js', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/notifications.js', () => ({ default: {} }))
vi.mock('../../src/main/api/plugin/pluginHostWindow', () => ({ getPluginHostWindow: vi.fn() }))
vi.mock('../../src/main/api/plugin/tools', () => ({ default: {} }))
vi.mock('../../src/main/api/shared/imageAnalysis', () => ({ analyzeImage: vi.fn() }))
vi.mock('../../src/main/api/updater.js', () => ({ default: {} }))
vi.mock('../../src/main/utils/windowMaterial', () => ({ getHostWindowMaterial: vi.fn() }))

const api = new InternalPluginAPI()
const event = { sender: {} } as IpcMainInvokeEvent
let mainWindow: BrowserWindow | null

beforeEach(() => {
  vi.resetAllMocks()
  invokeHandlers.clear()
  syncHandlers.clear()
  mainWindow = null
  api.init(() => mainWindow, { getInternalApiCallerInfo: getCaller } as unknown as PluginManager)
})

describe('internal plugin API facade', () => {
  it('registers every IPC channel in the API registry without duplicates, spanning all domains', () => {
    // 通过注册表逐项核对通道，避免并行新增 IPC 时固定总数过期。
    expect(syncHandlers.size).toBe(1)
    expect(getRegisteredInternalApiChannels()).toEqual(
      [...invokeHandlers.keys(), ...syncHandlers.keys()].sort()
    )
    for (const channel of [
      'internal:get-commands',
      'internal:update-search-preferences',
      'internal:get-plugins',
      'internal:fetch-plugin-market',
      'internal:fetch-plugin-market-platforms',
      'internal:providers-get-all',
      'internal:register-global-shortcut',
      'internal:get-window-background',
      'internal:floating-popover-open',
      'internal:floating-popover-sync',
      'internal:floating-popover-close',
      'internal:get-scheduled-tasks',
      'internal:http-server-status',
      'internal:get-super-panel-state'
    ]) {
      expect(invokeHandlers.has(channel), channel).toBe(true)
    }
    expect(syncHandlers.has('internal:get-platform')).toBe(true)
  })

  it('normalizes search preferences and forwards them only to the current host', () => {
    const update = invokeHandlers.get('internal:update-search-preferences')!
    const send = vi.fn()
    mainWindow = { webContents: { send } } as unknown as BrowserWindow
    expect(() => update(event, {})).toThrow(PermissionDeniedError)

    getCaller.mockReturnValue({ canUseInternalApi: true })
    expect(update(event, { listQuickLaunchModifier: 'ctrl', showSearchLogo: false })).toEqual({
      success: true
    })
    expect(send).toHaveBeenCalledExactlyOnceWith('update-search-preferences', {
      listQuickLaunchModifier: 'ctrl',
      gridRowWrap: false,
      showSearchLogo: false,
      showSearchPlaceholder: true
    })
  })

  it('denies unrecognized callers and grants only explicitly allowed channels', () => {
    const get = invokeHandlers.get('internal:db-get')!
    expect(() => get(event, 'settings-general')).toThrow(PermissionDeniedError)
    expect(() => get(event, 'settings-general')).toThrow('API "internal:db-get" 仅限内置插件调用')

    getCaller.mockReturnValue({
      name: 'external',
      canUseInternalApi: false,
      internalApiPermissions: ['internal:db-get', 'internal:get-platform']
    })
    expect(get(event, 'settings-general')).toEqual({ key: 'settings-general' })
    expect(() => invokeHandlers.get('internal:db-put')!(event, 'other', {})).toThrow(
      PermissionDeniedError
    )

    const syncEvent = { sender: event.sender } as IpcMainEvent
    syncHandlers.get('internal:get-platform')!(syncEvent)
    expect(syncEvent.returnValue).toBe(process.platform)
    getCaller.mockReturnValue(undefined)
    syncHandlers.get('internal:get-platform')!(syncEvent)
    expect(syncEvent.returnValue).toBeNull()
  })

  it('opts into manifest platform reads only for the bundled setting plugin', async () => {
    const list = invokeHandlers.get('internal:get-plugins')!
    const listAll = invokeHandlers.get('internal:get-all-plugins')!

    getCaller.mockReturnValue({
      name: 'setting',
      isBundledInternal: true,
      canUseInternalApi: true
    })
    await list(event)
    await listAll(event)
    expect(getPlugins).toHaveBeenLastCalledWith(true)
    expect(getAllPlugins).toHaveBeenLastCalledWith(true)

    getCaller.mockReturnValue({
      name: 'system',
      isBundledInternal: true,
      canUseInternalApi: true
    })
    await list(event)
    await listAll(event)
    expect(getPlugins).toHaveBeenLastCalledWith(false)
    expect(getAllPlugins).toHaveBeenLastCalledWith(false)
  })

  it('requires bundled setting identity for platform checks and market history writes', () => {
    const platforms = invokeHandlers.get('internal:fetch-plugin-market-platforms')!
    const remove = invokeHandlers.get('internal:delete-market-install-history')!
    const merge = invokeHandlers.get('internal:merge-local-market-install-history')!
    for (const [name, isBundledInternal] of [
      ['setting', false],
      ['system', true]
    ]) {
      getCaller.mockReturnValue({ name, isBundledInternal, canUseInternalApi: true })
      expect(() => platforms(event, 'demo')).toThrow(PermissionDeniedError)
      expect(() => remove(event, 'user', ['one'])).toThrow(PermissionDeniedError)
      expect(() => merge(event, 'user')).toThrow(PermissionDeniedError)
    }
    expect(deleteMarketHistory).not.toHaveBeenCalled()
    expect(mergeMarketHistory).not.toHaveBeenCalled()

    getCaller.mockReturnValue({ name: 'setting', isBundledInternal: true })
    deleteMarketHistory.mockReturnValue({ success: true })
    mergeMarketHistory.mockReturnValue({ merged: 1 })
    expect(remove(event, 'user', ['one'])).toEqual({ success: true })
    expect(merge(event, 'user')).toEqual({ merged: 1 })
  })

  it('reads the current host after registration and after replacing it', async () => {
    getCaller.mockReturnValue({ canUseInternalApi: true })
    const command = invokeHandlers.get('internal:notify-disabled-commands-changed')!
    const send = vi.fn()
    await expect(command(event)).resolves.toEqual({ success: true })
    mainWindow = { webContents: { send } } as unknown as BrowserWindow
    await command(event)
    expect(send).toHaveBeenCalledWith('disabled-commands-changed')

    const background = invokeHandlers.get('internal:get-window-background')!
    api.setWindowBackgroundHost({
      getCurrentWindowBackground: () => ({ light: 'red' }),
      updateWindowBackground: vi.fn()
    })
    expect(background(event)).toEqual({ light: 'red' })
    api.setWindowBackgroundHost({
      getCurrentWindowBackground: () => ({ light: 'blue' }),
      updateWindowBackground: vi.fn()
    })
    expect(background(event)).toEqual({ light: 'blue' })
  })
})
