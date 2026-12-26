import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const mocks = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
    scanApplications: vi.fn(),
    getMacApplicationPaths: vi.fn(() => ['/Applications']),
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
vi.mock('../../src/main/utils/systemPaths', () => ({
  getMacApplicationPaths: mocks.getMacApplicationPaths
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

  it('macOS 单个子目录失败时更新成功目录的运行时列表，并保留完整数据库缓存', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const root = await fs.mkdtemp(path.join(tmpdir(), 'ztools-apps-cache-'))
    const failedDir = path.join(root, 'Restricted')
    const addedApp = path.join(root, 'Added.app')
    const retainedApp = { name: 'Retained', path: path.join(failedDir, 'Retained.app') }
    const oldApps = [
      { name: 'Removed', path: path.join(root, 'Removed.app') },
      { name: 'Sibling', path: path.join(root, 'Restricted-other', 'Removed.app') },
      { name: 'Stale label', path: addedApp },
      retainedApp,
      retainedApp
    ]
    mocks.store.set('cached-commands', oldApps)
    mocks.getMacApplicationPaths.mockReturnValueOnce([root])
    const read = fs.readdir
    const readdir = vi.spyOn(fs, 'readdir').mockImplementation(async (dir, options) => {
      if (dir === failedDir) throw Object.assign(new Error('目录访问受限'), { code: 'EACCES' })
      return read(dir, options)
    })
    const api = new AppsAPI()
    const invalidate = vi.fn()
    api.setCatalogProvider(vi.fn(), invalidate)
    try {
      await fs.mkdir(failedDir)
      await fs.mkdir(addedApp)
      const scanResult = await scanMacApplications()
      expect(scanResult).toMatchObject({
        complete: false,
        failedDirs: [failedDir],
        apps: [{ name: 'Added', path: addedApp }]
      })
      mocks.scanApplications.mockResolvedValueOnce(scanResult)

      await api.refreshAppsCache()
      await expect(api.getApps()).resolves.toEqual([...scanResult.apps, retainedApp])
      expect(invalidate).toHaveBeenCalledOnce()
      expect(mocks.dbPut).not.toHaveBeenCalled()
      expect(mocks.store.get('cached-commands')).toEqual(oldApps)

      // 目录恢复可读后的完整扫描替换临时索引，并恢复落盘。
      mocks.scanApplications.mockResolvedValueOnce({
        apps: scanResult.apps,
        complete: true,
        errors: []
      })
      await api.refreshAppsCache()
      await expect(api.getApps()).resolves.toEqual(scanResult.apps)
      expect(mocks.store.get('cached-commands')).toEqual(scanResult.apps)
    } finally {
      readdir.mockRestore()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('macOS 连续交替目录失败、成功目录清空与部分扫描新增应用记录历史均保持一致', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const dirA = '/Applications/DirA'
    const dirB = '/Applications/DirB'
    const appA1 = { name: 'A1', path: path.join(dirA, 'A1.app') }
    const appA2 = { name: 'A2', path: path.join(dirA, 'A2.app'), icon: 'ztools-icon://A2' }
    const appB1 = { name: 'B1', path: path.join(dirB, 'B1.app') }
    const appB2 = { name: 'B2', path: path.join(dirB, 'B2.app') }
    const initialDbApps = [appA1, appB1]
    mocks.store.set('cached-commands', initialDbApps)

    const api = new AppsAPI()
    api.setCatalogProvider(vi.fn(), vi.fn())

    // 第一次：DirA 成功（A1 删除、A2 新增），DirB 失败（保留 B1）。
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [appA2],
      complete: false,
      errors: [`${dirB}: EACCES`],
      failedDirs: [dirB],
      readableDirs: 1
    })
    await api.refreshAppsCache()
    await expect(api.getApps()).resolves.toEqual([appA2, appB1])

    // 部分扫描新发现的 A2 应能正常写入使用历史。
    await api.addToHistory({ path: appA2.path, type: 'app', name: appA2.name })
    const history = mocks.store.get('command-history') as Array<{ path: string; name: string }>
    expect(history).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: appA2.path, name: appA2.name })])
    )

    // 第二次：DirA 失败（应沿用运行时 A2 而非回退到数据库旧 A1），DirB 成功（B1 删除、B2 新增）。
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [appB2],
      complete: false,
      errors: [`${dirA}: EACCES`],
      failedDirs: [dirA],
      readableDirs: 1
    })
    await api.refreshAppsCache()
    await expect(api.getApps()).resolves.toEqual([appB2, appA2])

    // 第三次：DirB 成功但所有应用已删除（apps 为空且 readableDirs > 0），DirA 仍失败，应移除 B2 仅保留 A2。
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [],
      complete: false,
      errors: [`${dirA}: EACCES`],
      failedDirs: [dirA],
      readableDirs: 1
    })
    await api.refreshAppsCache()
    await expect(api.getApps()).resolves.toEqual([appA2])

    // 整个部分扫描期间不覆写数据库持久化缓存。
    expect(mocks.store.get('cached-commands')).toEqual(initialDbApps)
  })

  it('getApps 触发修复性部分扫描时发布运行时列表并支持新应用记录历史', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const dirA = '/Applications/DirA'
    const dirB = '/Applications/DirB'
    const oldAppA = { name: 'OldA', path: path.join(dirA, 'OldA.app') }
    const newAppA = { name: 'NewA', path: path.join(dirA, 'NewA.app'), icon: 'ztools-icon://NewA' }
    const retainedAppB = { name: 'RetainedB', path: path.join(dirB, 'RetainedB.app') }
    const initialDbApps = [oldAppA, retainedAppB]
    // 故意留旧版本缓存，触发 getApps() 执行修复性扫描。
    mocks.store.set('cached-commands', initialDbApps)
    mocks.store.set('cached-commands-version', 1)
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [newAppA],
      complete: false,
      errors: [`${dirB}: EACCES`],
      failedDirs: [dirB],
      readableDirs: 1
    })

    const api = new AppsAPI()
    const apps = await api.getApps()
    expect(apps).toEqual([newAppA, retainedAppB])

    // 后续再次读取与记录历史均命中新发现的运行时应用，且不覆写完整数据库缓存。
    await expect(api.getApps()).resolves.toEqual([newAppA, retainedAppB])
    expect(mocks.scanApplications).toHaveBeenCalledTimes(1)

    await api.addToHistory({ path: newAppA.path, type: 'app', name: newAppA.name })
    const history = mocks.store.get('command-history') as Array<{ path: string; name: string }>
    expect(history).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: newAppA.path, name: newAppA.name })])
    )
    expect(mocks.store.get('cached-commands')).toEqual(initialDbApps)
  })

  it('并发扫描逆序完成时，较早启动的部分扫描不会覆盖较新完整刷新的运行时列表', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const dirA = '/Applications/DirA'
    const dirB = '/Applications/DirB'
    const staleApp = { name: 'StaleA', path: path.join(dirA, 'StaleA.app') }
    const freshApp = { name: 'FreshB', path: path.join(dirB, 'FreshB.app') }
    const oldDbApps = [staleApp]
    mocks.store.set('cached-commands', oldDbApps)
    mocks.store.set('cached-commands-version', 1)

    let resolveEarlyScan!: (value: unknown) => void
    const earlyScanPromise = new Promise((resolve) => {
      resolveEarlyScan = resolve
    })

    // 扫描 A（由 getApps 触发）先启动但较晚返回部分结果；扫描 B（由 refreshAppsCache 触发）后启动且先返回完整结果。
    mocks.scanApplications
      .mockReturnValueOnce(earlyScanPromise as never)
      .mockResolvedValueOnce({ apps: [freshApp], complete: true, errors: [] })

    const api = new AppsAPI()
    api.setCatalogProvider(vi.fn(), vi.fn())

    const earlyGetApps = api.getApps()
    await api.refreshAppsCache()

    resolveEarlyScan({
      apps: [],
      complete: false,
      errors: [`${dirA}: EACCES`],
      failedDirs: [dirA],
      readableDirs: 1
    })
    await earlyGetApps

    // 较晚完成的旧部分扫描不得重新发布过期列表，后续读取应命中新完整缓存。
    await expect(api.getApps()).resolves.toEqual([freshApp])
    expect(mocks.store.get('cached-commands')).toEqual([freshApp])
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
