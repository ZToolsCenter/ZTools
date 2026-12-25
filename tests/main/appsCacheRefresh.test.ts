import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'

const mocks = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
    scanApplications: vi.fn(),
    getUwpApps: vi.fn(),
    getPackageSnapshot: vi.fn(),
    dbGet: vi.fn((key: string) => store.get(key)),
    dbPut: vi.fn((key: string, value: unknown): { ok: boolean; message?: string } => {
      store.set(key, value)
      return { ok: true }
    })
  }
})

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: {}
}))

vi.mock('../../src/main/core/commandLauncher', () => ({ launchApp: vi.fn() }))
vi.mock('../../src/main/core/commandScanner', () => ({
  scanApplications: mocks.scanApplications
}))
vi.mock('../../src/main/core/native', () => ({
  UwpManager: {
    getUwpApps: mocks.getUwpApps,
    getPackageSnapshot: mocks.getPackageSnapshot
  }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: mocks.dbGet, dbPut: mocks.dbPut }
}))
vi.mock('../../src/main/api/plugin/feature', () => ({ pluginFeatureAPI: {} }))
vi.mock('../../src/main/core/systemSettings/windowsSettings.js', () => ({ WINDOWS_SETTINGS: [] }))
vi.mock('../../src/main/api/renderer/plugins', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/systemCommands', () => ({ executeSystemCommand: vi.fn() }))
vi.mock('../../src/main/api/renderer/systemSettings', () => ({ systemSettingsAPI: {} }))

import { AppsAPI } from '../../src/main/api/renderer/commands'
import { scanApplications as scanMacApplications } from '../../src/main/core/commandScanner/macScanner'

describe('AppsAPI 应用缓存刷新', () => {
  const realPlatform = process.platform

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mocks.store.clear()
    vi.clearAllMocks()
    mocks.getUwpApps.mockReturnValue([])
    mocks.getPackageSnapshot.mockReturnValue([])
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform })
  })

  it('Windows 来源扫描不完整时保留旧缓存且不写数据库', async () => {
    const oldApps = [{ name: 'Old App', path: 'C:\\OldApp.lnk' }]
    mocks.store.set('cached-commands', oldApps)
    mocks.store.set('cached-commands-version', 5)
    mocks.scanApplications.mockResolvedValue({
      apps: [{ name: 'Partial App', path: 'C:\\PartialApp.lnk' }],
      complete: false,
      errors: ['flat:C:\\Desktop: scan timed out']
    })
    const api = new AppsAPI() as unknown as {
      scanAndCacheApps: () => Promise<{ apps: unknown[]; cacheUpdated: boolean }>
    }

    const result = await api.scanAndCacheApps()

    expect(result).toEqual({ apps: oldApps, cacheUpdated: false })
    expect(mocks.dbPut).not.toHaveBeenCalled()
    expect(mocks.getUwpApps).not.toHaveBeenCalled()
  })

  it('首次扫描不完整时临时返回部分结果但不持久化', async () => {
    mocks.scanApplications.mockResolvedValue({
      apps: [{ name: 'Partial App', path: 'C:\\PartialApp.lnk' }],
      complete: false,
      errors: ['recursive:C:\\Start Menu: runner exited']
    })
    mocks.getUwpApps.mockReturnValue([
      { name: 'Store App', appId: 'Publisher.StoreApp', icon: 'C:\\StoreApp.png' }
    ])
    const api = new AppsAPI() as unknown as {
      scanAndCacheApps: () => Promise<{ apps: Array<{ path: string }>; cacheUpdated: boolean }>
    }

    const result = await api.scanAndCacheApps()

    expect(result.cacheUpdated).toBe(false)
    expect(result.apps.map((app) => app.path)).toEqual([
      'C:\\PartialApp.lnk',
      'uwp:Publisher.StoreApp'
    ])
    expect(mocks.dbPut).not.toHaveBeenCalled()
  })

  it('macOS 应用目录读取失败时报告扫描不完整并保留旧缓存', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const oldApps = [{ name: 'Old App', path: '/Applications/Old App.app' }]
    mocks.store.set('cached-commands', oldApps)
    const readError = Object.assign(new Error('应用目录访问受限'), { code: 'EACCES' })
    const readdir = vi.spyOn(fs, 'readdir').mockRejectedValue(readError)
    const api = new AppsAPI() as unknown as {
      scanAndCacheApps: () => Promise<{ apps: unknown[]; cacheUpdated: boolean }>
    }

    try {
      const scanResult = await scanMacApplications()
      expect(scanResult).toMatchObject({ apps: [], complete: false })
      expect(scanResult.errors).toEqual(
        expect.arrayContaining([expect.stringContaining(readError.message)])
      )
      mocks.scanApplications.mockResolvedValueOnce(scanResult)

      await expect(api.scanAndCacheApps()).resolves.toEqual({ apps: oldApps, cacheUpdated: false })
      expect(mocks.dbPut).not.toHaveBeenCalled()
    } finally {
      readdir.mockRestore()
    }
  })

  it('应用列表写入失败时保留旧缓存并停止更新缓存标记', async () => {
    const oldApps = [{ name: 'Old App', path: 'C:\\OldApp.lnk' }]
    mocks.store.set('cached-commands', oldApps)
    mocks.scanApplications.mockResolvedValueOnce({ apps: [], complete: true, errors: [] })
    mocks.dbPut.mockReturnValueOnce({ ok: false, message: '写入失败' })
    const api = new AppsAPI() as unknown as {
      scanAndCacheApps: () => Promise<{ cacheUpdated: boolean }>
    }

    await expect(api.scanAndCacheApps()).resolves.toMatchObject({ cacheUpdated: false })
    expect(mocks.dbPut).toHaveBeenCalledTimes(1)
    expect(mocks.store.get('cached-commands')).toEqual(oldApps)
  })

  it('独立 UWP 刷新保留 Win32 条目且不调用快捷方式扫描器', async () => {
    mocks.store.set('cached-commands-version', 6)
    mocks.store.set('cached-commands', [
      { name: 'Win32 App', path: 'C:\\Win32App.lnk' },
      { name: 'Old Store App', path: 'uwp:Publisher.OldStoreApp' }
    ])
    mocks.getUwpApps.mockReturnValue([
      { name: 'New Store App', appId: 'Publisher.NewStoreApp', icon: 'C:\\NewStoreApp.png' }
    ])
    mocks.getPackageSnapshot.mockReturnValue(['Publisher.NewStoreApp_2.0.0.0_x64'])
    const api = new AppsAPI()

    await api.refreshUwpAppsCache()

    expect(mocks.scanApplications).not.toHaveBeenCalled()
    expect(mocks.store.get('cached-commands')).toEqual([
      { name: 'Win32 App', path: 'C:\\Win32App.lnk' },
      {
        name: 'New Store App',
        path: 'uwp:Publisher.NewStoreApp',
        icon: expect.stringContaining('ztools-icon://')
      }
    ])
    expect(mocks.store.get('cached-uwp-package-snapshot')).toEqual([
      'Publisher.NewStoreApp_2.0.0.0_x64'
    ])
  })
})
