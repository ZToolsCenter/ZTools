import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { EventEmitter } from 'node:events'

const mockDbGet = vi.hoisted(() => vi.fn())
const mockDbPut = vi.hoisted(() => vi.fn())
const mockReadPluginRegistry = vi.hoisted(() => vi.fn())
const mockClearPluginData = vi.hoisted(() => vi.fn())
const mockCleanupForPlugin = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn()
  },
  shell: {
    showItemInFolder: vi.fn()
  },
  ipcMain: {
    handle: vi.fn()
  }
}))

vi.mock('../../src/main/api/shared/database', () => ({
  default: {
    dbGet: mockDbGet,
    dbGetStrict: mockDbGet,
    readPluginRegistryStrict: mockReadPluginRegistry,
    dbPut: mockDbPut,
    clearPluginData: mockClearPluginData
  }
}))

vi.mock('../../src/main/utils/zpxArchive.js', () => ({
  packZpx: vi.fn()
}))

vi.mock('../../src/main/managers/windowManager', () => ({
  default: {
    notifyBackToSearch: vi.fn()
  }
}))

vi.mock('../../src/main/api/plugin/feature', () => ({
  pluginFeatureAPI: {
    loadDynamicFeatures: vi.fn(() => [])
  }
}))

vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({
  default: {
    allDocs: vi.fn(() => []),
    get: vi.fn(() => null)
  }
}))

vi.mock('../../src/main/utils/httpRequest.js', () => ({
  httpGet: vi.fn()
}))

vi.mock('../../src/main/api/renderer/pluginInstaller', () => ({
  PluginInstallerAPI: class {}
}))

vi.mock('../../src/main/api/renderer/pluginMarket', () => ({
  PluginMarketAPI: class {}
}))

vi.mock('../../src/main/api/plugin/internalApiRequestDialog', () => ({
  default: { init: vi.fn(), removePlugin: vi.fn(), sync: vi.fn() }
}))

vi.mock('../../src/main/api/plugin/internal', () => ({
  PermissionDeniedError: Error,
  requireInternalPlugin: vi.fn()
}))

vi.mock('../../src/main/core/provider/providerManager', () => ({
  default: {
    cleanupForPlugin: mockCleanupForPlugin
  }
}))

import {
  DEV_PROJECT_REGISTRY_DB_KEY,
  type DevProjectRegistry
} from '../../src/main/api/renderer/pluginDevelopmentRegistry'
import { PluginDevProjectsAPI } from '../../src/main/api/renderer/pluginDevProjects'
import { PluginsAPI } from '../../src/main/api/renderer/plugins'
import { physicalFs } from '../../src/main/utils/physicalFs'
import { ENABLED_MAIN_PUSH_PLUGINS_KEY } from '../../src/shared/pluginSettings'
import pluginInternalApiPermissions from '../../src/main/api/plugin/internalApiPermissions'
import internalApiRequestDialog from '../../src/main/api/plugin/internalApiRequestDialog'
import {
  pluginOperations,
  waitForPluginContentsDestroyed
} from '../../src/main/utils/pluginOperations'

describe('plugin removal cleanup', () => {
  let mockFsRm: MockInstance<typeof physicalFs.promises.rm>

  beforeEach(() => {
    vi.clearAllMocks()
    mockDbGet.mockImplementation((key: string) => {
      if (key === DEV_PROJECT_REGISTRY_DB_KEY) {
        return null
      }
      return []
    })
    mockClearPluginData.mockResolvedValue({ success: true })
    mockReadPluginRegistry.mockImplementation(() => mockDbGet('plugins'))
    mockFsRm = vi.spyOn(physicalFs.promises, 'rm').mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })
  it('removes all matching development entries when deleting a dev project', async () => {
    const registry: DevProjectRegistry = {
      version: 3,
      projects: {
        demo: {
          name: 'demo',
          configSnapshot: { name: 'demo', title: 'Demo', version: '1.0.0' },
          addedAt: '2026-04-15T00:00:00.000Z',
          updatedAt: '2026-04-15T00:00:00.000Z',
          sortOrder: 0,
          projectPath: 'D:\\workspace\\demo',
          configPath: 'D:\\workspace\\demo\\plugin.json',
          status: 'ready',
          lastValidatedAt: '2026-04-15T00:00:00.000Z'
        }
      }
    }
    mockDbGet.mockImplementation((key: string) => {
      if (key === DEV_PROJECT_REGISTRY_DB_KEY) {
        return registry
      }
      return []
    })

    const killPlugin = vi.fn()
    const writeInstalledPlugins = vi.fn()
    const api = new PluginDevProjectsAPI({
      mainWindow: null,
      pluginManager: { killPlugin } as any,
      readInstalledPlugins: () => [
        { name: 'demo', path: 'D:\\plugins\\demo' },
        { name: 'demo__dev', isDevelopment: true, path: 'D:\\workspace\\demo' },
        { name: 'demo__dev', isDevelopment: true, path: 'D:\\workspace\\demo-copy' }
      ],
      writeInstalledPlugins,
      notifyPluginsChanged: vi.fn(),
      validatePluginConfig: vi.fn(() => ({ valid: true })),
      resolvePluginLogo: vi.fn(),
      getRunningPlugins: vi.fn(() => [])
    })

    const result = await api.removeDevProject('demo')

    expect(result).toEqual({ success: true, pluginName: 'demo' })
    expect(killPlugin).toHaveBeenCalledWith('D:\\workspace\\demo')
    expect(writeInstalledPlugins).toHaveBeenCalledWith([
      { name: 'demo', path: 'D:\\plugins\\demo' }
    ])
    expect(mockDbPut).toHaveBeenCalledWith(DEV_PROJECT_REGISTRY_DB_KEY, {
      version: 3,
      projects: {}
    })
  })

  it('falls back to the registry path when the installed dev plugin has no path', async () => {
    const registry: DevProjectRegistry = {
      version: 3,
      projects: {
        demo: {
          name: 'demo',
          configSnapshot: { name: 'demo', title: 'Demo', version: '1.0.0' },
          addedAt: '2026-04-15T00:00:00.000Z',
          updatedAt: '2026-04-15T00:00:00.000Z',
          sortOrder: 0,
          projectPath: 'D:\\workspace\\demo',
          configPath: 'D:\\workspace\\demo\\plugin.json',
          status: 'ready',
          lastValidatedAt: '2026-04-15T00:00:00.000Z'
        }
      }
    }
    mockDbGet.mockImplementation((key: string) => {
      if (key === DEV_PROJECT_REGISTRY_DB_KEY) {
        return registry
      }
      return []
    })

    const killPlugin = vi.fn()
    const api = new PluginDevProjectsAPI({
      mainWindow: null,
      pluginManager: { killPlugin } as any,
      readInstalledPlugins: () => [{ name: 'demo__dev', isDevelopment: true }],
      writeInstalledPlugins: vi.fn(),
      notifyPluginsChanged: vi.fn(),
      validatePluginConfig: vi.fn(() => ({ valid: true })),
      resolvePluginLogo: vi.fn(),
      getRunningPlugins: vi.fn(() => [])
    })

    await api.removeDevProject('demo')

    expect(killPlugin).toHaveBeenCalledWith('D:\\workspace\\demo')
  })

  it('waits for plugin teardown before clearing data and deleting files', async () => {
    mockDbGet.mockImplementation((key: string) => {
      if (key === 'plugins') {
        return [{ name: 'demo', path: 'D:\\plugins\\demo', isDevelopment: false }]
      }
      return []
    })

    const api = new PluginsAPI()
    const teardown = Promise.withResolvers<void>()
    const stopPluginForUninstall = vi.fn(() => teardown.promise)
    const removePluginUsageData = vi.fn()

    ;(api as any).pluginManager = { stopPluginForUninstall }
    ;(api as any).devProjects = { removePluginUsageData }
    ;(api as any).mainWindow = { webContents: { send: vi.fn() } }
    ;(api as any).disabledPluginPathSet = new Set<string>()

    const uninstall = api.deletePlugin('D:\\plugins\\demo')
    expect(stopPluginForUninstall).toHaveBeenCalledWith('D:\\plugins\\demo')
    expect(mockFsRm).not.toHaveBeenCalled()
    expect(mockClearPluginData).not.toHaveBeenCalled()
    teardown.resolve()
    const result = await uninstall

    expect(result).toEqual({ success: true })
    expect(removePluginUsageData).toHaveBeenCalledWith('demo', false)
    expect(mockClearPluginData).toHaveBeenCalledWith('demo', {
      allowDeferredDirectoryRemoval: true
    })
    expect(mockDbPut).toHaveBeenCalledWith('plugins', [])
    expect(mockFsRm).toHaveBeenCalledWith('D:\\plugins\\demo', {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100
    })
  })

  it('reports a persistent file lock and leaves the plugin registered for retry', async () => {
    mockDbGet.mockImplementation((key: string) =>
      key === 'plugins' ? [{ name: 'demo', path: '/plugins/demo' }] : []
    )
    const api = new PluginsAPI()
    api.init(null, { stopPluginForUninstall: vi.fn() } as any)
    mockFsRm.mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EBUSY' }))

    expect(await api.deletePlugin('/plugins/demo')).toEqual({ success: false, error: 'locked' })
    expect(mockDbPut).not.toHaveBeenCalled()
    expect(mockClearPluginData).not.toHaveBeenCalled()
    expect(await api.deletePlugin('/plugins/demo')).toEqual({ success: true })
  })

  it('rejects uninstall during install and aborts before deletion when the registry becomes unreadable', async () => {
    const record = { name: 'demo', path: '/plugins/demo' }
    const api = new PluginsAPI()
    const stopPluginForUninstall = vi.fn()
    api.init(null, { stopPluginForUninstall } as any)
    mockReadPluginRegistry.mockReturnValue([record])
    pluginOperations.add('demo')
    try {
      expect(await api.deletePlugin(record.path)).toMatchObject({ success: false })
      expect(stopPluginForUninstall).not.toHaveBeenCalled()
    } finally {
      pluginOperations.delete('demo')
    }
    mockReadPluginRegistry.mockReturnValueOnce([record]).mockImplementationOnce(() => {
      throw new Error('registry unavailable')
    })
    expect(await api.deletePlugin(record.path)).toEqual({
      success: false,
      error: 'registry unavailable'
    })
    expect(mockFsRm).not.toHaveBeenCalled()
    expect(mockDbPut).not.toHaveBeenCalled()
  })

  it('waits for destruction events and rejects when the window never closes', async () => {
    const beforeTimeout = new EventEmitter()
    Object.assign(beforeTimeout, { isDestroyed: () => false })
    const close = vi.fn()
    const closed = waitForPluginContentsDestroyed(new Set([beforeTimeout as any]), close, 100)
    expect(close).toHaveBeenCalledOnce()
    expect(beforeTimeout.listenerCount('destroyed')).toBe(1)
    beforeTimeout.emit('destroyed')
    await closed

    const stuck = new EventEmitter()
    Object.assign(stuck, { isDestroyed: () => false })
    await expect(waitForPluginContentsDestroyed(new Set([stuck as any]), close, 1)).rejects.toThrow(
      '插件窗口未能及时关闭'
    )
    expect(stuck.listenerCount('destroyed')).toBe(0)
  })

  it('can uninstall a plugin while preserving plugin data', async () => {
    const settings: Record<string, unknown> = {
      'auto-start-plugin': ['demo'],
      'auto-detach-plugin': ['demo'],
      'out-kill-plugin': ['demo'],
      'command-aliases': { 'demo:foo:bar:text': ['alias'] },
      'detached-window-sizes': { demo: { width: 400 } },
      'settings-general': { customInternalApiPermissions: { demo: ['internal:db-get'] } },
      'super-panel-pinned': [{ pluginName: 'demo' }],
      'market-install-history': { demo: {} }
    }
    mockDbGet.mockImplementation((key: string) => {
      if (key === 'plugins') {
        return [{ name: 'demo', path: 'D:\\plugins\\demo', isDevelopment: false }]
      }
      if (key === 'disabled-plugins') return ['demo']
      if (key === 'command-history' || key === 'pinned-commands') return [{ pluginName: 'demo' }]
      return settings[key] ?? []
    })

    const api = new PluginsAPI()
    api.init(null, { stopPluginForUninstall: vi.fn() } as any)

    const result = await api.deletePlugin('D:\\plugins\\demo', { deleteData: false })

    expect(result).toEqual({ success: true })
    expect(mockClearPluginData).not.toHaveBeenCalled()
    expect(mockDbPut).toHaveBeenCalledWith('plugins', [])
    expect(mockDbPut).toHaveBeenCalledWith('disabled-plugins', [])
    expect(mockDbPut).toHaveBeenCalledWith('command-history', [])
    expect(mockDbPut).toHaveBeenCalledWith('pinned-commands', [])
    expect(mockCleanupForPlugin).toHaveBeenCalledWith('demo')
    for (const key of Object.keys(settings)) {
      expect(mockDbPut).not.toHaveBeenCalledWith(key, expect.anything())
    }
  })

  it('cleans plugin settings when uninstalling and clearing plugin data', async () => {
    const devCommand = { type: 'plugin', pluginName: 'demo__dev' }
    const targetCommand = { type: 'plugin', pluginName: 'demo' }
    const devAlias = { 'demo__dev:foo:bar:text': ['dev-alias'] }
    const settings: Record<string, unknown> = {
      'detached-window-sizes': { demo: { width: 400 }, demo__dev: { width: 500 } },
      'super-panel-pinned': [
        targetCommand,
        { isFolder: true, items: [targetCommand, devCommand] },
        { isFolder: true, items: [targetCommand] }
      ],
      'command-aliases': { 'demo:foo:bar:text': ['alias'], ...devAlias },
      'settings-general': {
        customInternalApiPermissions: { demo: ['internal:db-get'], demo__dev: ['internal:db-get'] },
        customInternalApiPluginNames: ['demo', 'demo__dev'],
        customInternalApiDisabledPlugins: ['demo'],
        internalApiPendingRequests: { demo: { apis: ['internal:db-put'] } },
        theme: 'dark'
      },
      'market-install-history': { demo: {} }
    }
    mockDbGet.mockImplementation((key: string) => {
      if (key === 'plugins') {
        return [{ name: 'demo', path: 'D:\\plugins\\demo', isDevelopment: false }]
      }
      if (key === 'out-kill-plugin') {
        return ['demo', 'other']
      }
      if (key === 'auto-detach-plugin') {
        return ['demo']
      }
      if (key === 'auto-start-plugin') {
        return [{ pluginName: 'demo' }, { pluginName: 'other' }]
      }
      if (key === ENABLED_MAIN_PUSH_PLUGINS_KEY) {
        return ['demo', 'other']
      }
      return settings[key] ?? []
    })

    const api = new PluginsAPI()
    api.init(null, { stopPluginForUninstall: vi.fn() } as any, (name) =>
      pluginInternalApiPermissions.clearPluginPermissions(name)
    )
    const result = await api.deletePlugin('D:\\plugins\\demo', { deleteData: true })

    expect(result).toEqual({ success: true })
    expect(mockDbPut).toHaveBeenCalledWith('out-kill-plugin', ['other'])
    expect(mockDbPut).toHaveBeenCalledWith('auto-detach-plugin', [])
    expect(mockDbPut).toHaveBeenCalledWith('auto-start-plugin', ['other'])
    expect(mockDbPut).toHaveBeenCalledWith(ENABLED_MAIN_PUSH_PLUGINS_KEY, ['other'])
    expect(mockClearPluginData).toHaveBeenCalledWith('demo', {
      allowDeferredDirectoryRemoval: true
    })
    expect(mockDbPut).toHaveBeenCalledWith('detached-window-sizes', { demo__dev: { width: 500 } })
    expect(mockDbPut).toHaveBeenCalledWith('super-panel-pinned', [
      { isFolder: true, items: [devCommand] }
    ])
    expect(mockDbPut).toHaveBeenCalledWith('command-aliases', devAlias)
    expect(mockDbPut).toHaveBeenCalledWith('settings-general', {
      customInternalApiPermissions: { demo__dev: ['internal:db-get'] },
      customInternalApiPluginNames: ['demo__dev'],
      customInternalApiDisabledPlugins: [],
      internalApiPendingRequests: {},
      theme: 'dark'
    })
    expect(mockDbPut).not.toHaveBeenCalledWith('market-install-history', expect.anything())
    expect(internalApiRequestDialog.removePlugin).toHaveBeenCalledWith('demo')
  })

  it('preserves direct aliases and ambiguous command IDs while clearing a direct-named plugin', async () => {
    const unrelated = {
      'direct:app:C:/Example.exe': ['app'],
      'direct:system-setting:["display","title"]': ['setting'],
      'direct:local-shortcut:/shortcut': ['shortcut'],
      'direct:extra:feature:name:text': ['ambiguous']
    }
    mockDbGet.mockImplementation((key: string) => {
      if (key === 'plugins') return [{ name: 'direct', path: '/plugins/direct' }]
      if (key === 'command-aliases') return { ...unrelated, 'direct:feature:name:text': ['plugin'] }
      return []
    })
    const api = new PluginsAPI()
    api.init(null, { stopPluginForUninstall: vi.fn() } as any)
    expect(await api.deletePlugin('/plugins/direct')).toMatchObject({ success: true })
    expect(mockDbPut).toHaveBeenCalledWith('command-aliases', unrelated)
  })

  it('rejects a stale dialog approval after permission cleanup', () => {
    let settings = {
      internalApiPendingRequests: {
        demo: { apis: ['internal:db-get'], reason: '', requestedAt: Date.now() }
      }
    }
    mockDbGet.mockImplementation((key: string) => (key === 'settings-general' ? settings : []))
    mockDbPut.mockImplementation((key: string, value: typeof settings) => {
      if (key === 'settings-general') settings = value
    })
    pluginInternalApiPermissions.init(null, { broadcastToPluginWebContents: vi.fn() } as any)
    const handlers = vi.mocked(internalApiRequestDialog.init).mock.calls[0][0]
    pluginInternalApiPermissions.clearPluginPermissions('demo')
    expect(settings.internalApiPendingRequests).toEqual({})
    expect(handlers.isPending('demo')).toBe(false)
    expect(() => handlers.onApprove('demo', ['internal:db-get'])).toThrow('未找到该插件的授权申请')
    expect(mockDbPut).toHaveBeenCalledTimes(1)
  })

  it('updates mainPush availability by plugin name and notifies command reload', async () => {
    mockDbGet.mockImplementation((key: string) => {
      if (key === ENABLED_MAIN_PUSH_PLUGINS_KEY) {
        return ['other']
      }
      return []
    })

    const api = new PluginsAPI()
    const send = vi.fn()
    ;(api as any).mainWindow = { webContents: { send } }

    const result = await api.setPluginMainPushEnabled('demo', true)

    expect(result).toEqual({ success: true })
    expect(mockDbPut).toHaveBeenCalledWith(ENABLED_MAIN_PUSH_PLUGINS_KEY, ['other', 'demo'])
    expect(send).toHaveBeenCalledWith('plugins-changed')
  })

  it('persists disabled plugins by stable plugin name', async () => {
    mockDbGet.mockImplementation((key: string) => {
      if (key === 'plugins') return [{ name: 'demo', path: '/plugins/demo-1.0.0.asar' }]
      return []
    })
    const api = new PluginsAPI()
    ;(api as any).mainWindow = { webContents: { send: vi.fn() } }
    ;(api as any).pluginManager = { killPlugin: vi.fn() }
    ;(api as any).disabledPluginPathSet = new Set<string>()

    const result = await api.setPluginDisabled('/plugins/demo-1.0.0.asar', true)

    expect(result).toEqual({ success: true })
    expect(mockDbPut).toHaveBeenCalledWith('disabled-plugins', ['demo'])
    expect(api.getDisabledPlugins()).toEqual(['/plugins/demo-1.0.0.asar'])
  })

  it('cleans provider settings for the uninstalled plugin', async () => {
    mockDbGet.mockImplementation((key: string) => {
      if (key === 'plugins') {
        return [{ name: 'demo', path: 'D:\\plugins\\demo', isDevelopment: false }]
      }
      return []
    })

    const api = new PluginsAPI()
    const stopPluginForUninstall = vi.fn()
    const removePluginUsageData = vi.fn()

    ;(api as any).pluginManager = { stopPluginForUninstall }
    ;(api as any).devProjects = { removePluginUsageData }
    ;(api as any).mainWindow = { webContents: { send: vi.fn() } }
    ;(api as any).disabledPluginPathSet = new Set<string>()

    const result = await api.deletePlugin('D:\\plugins\\demo')

    expect(result).toEqual({ success: true })
    // 卸载时应清理该插件在 provider 配置中的启用/默认/参数
    expect(mockCleanupForPlugin).toHaveBeenCalledWith('demo')
  })
})
