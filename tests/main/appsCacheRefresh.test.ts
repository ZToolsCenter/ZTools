import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import plist from 'simple-plist'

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

vi.mock('../../src/main/core/applicationMessageBox', () => ({ showApplicationMessageBox: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPreferredSystemLanguages: () => ['en-US'] },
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
vi.mock('../../src/main/api/renderer/systemSettings', () => ({
  systemSettingsAPI: { getLaunchTarget: vi.fn() }
}))

import { AppsAPI } from '../../src/main/api/renderer/commands'
import { LaunchController } from '../../src/main/api/renderer/commands/launchController'
import { executeSystemCommand } from '../../src/main/api/renderer/systemCommands'
import { AppsCacheController } from '../../src/main/api/renderer/commands/appsCacheController'
import { scanApplications as scanMacApplications } from '../../src/main/core/commandScanner/macScanner'
import { launchApp } from '../../src/main/core/commandLauncher'

describe('AppsAPI 应用缓存刷新', () => {
  const realPlatform = process.platform
  const currentCacheVersion = 7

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

  it.each([
    ['darwin', 5, '/Applications/rednote.app'],
    ['darwin', 6, '/Applications/rednote.app'],
    ['win32', 6, 'C:\\Apps\\Rednote.lnk'],
    ['linux', 6, '/usr/share/applications/rednote.desktop']
  ] as const)('%s 重建 v%i 应用缓存并复用 v7 缓存', async (platform, oldVersion, appPath) => {
    Object.defineProperty(process, 'platform', { value: platform })
    const app = {
      name: 'rednote',
      path: appPath,
      icon:
        platform === 'linux'
          ? 'file:///usr/share/icons/rednote.svg'
          : `ztools-icon://${encodeURIComponent(appPath)}`
    }
    const updatedApps = [{ ...app, aliases: ['小红书'] }]
    mocks.store.set('cached-commands', [app])
    mocks.store.set('cached-commands-version', oldVersion)
    mocks.scanApplications.mockResolvedValueOnce({ apps: updatedApps, complete: true, errors: [] })
    const api = new AppsAPI()

    expect(api.readPersistedApps()).toBeNull()
    expect(await api.getApps()).toEqual(updatedApps)
    expect(mocks.store.get('cached-commands-version')).toBe(currentCacheVersion)
    expect(api.readPersistedApps()).toEqual(updatedApps)
    expect(await api.getApps()).toEqual(updatedApps)
    if (platform === 'win32') await nextTurn()
    expect(mocks.scanApplications).toHaveBeenCalledTimes(1)
  })

  it('Windows 升级扫描不完整时保留 v6 缓存且不写数据库', async () => {
    const oldApps = [{ name: 'Old App', path: 'C:\\OldApp.lnk' }]
    mocks.store.set('cached-commands', oldApps)
    mocks.store.set('cached-commands-version', 6)
    mocks.scanApplications.mockResolvedValue({
      apps: [{ name: 'Partial App', path: 'C:\\PartialApp.lnk' }],
      complete: false,
      errors: ['flat:C:\\Desktop: scan timed out']
    })
    const cache = new AppsCacheController({ notifyChanged: vi.fn(), invalidate: vi.fn() })

    const result = await cache['scanAndCacheApps']()

    expect(result).toEqual({ apps: oldApps, cacheUpdated: false })
    expect(mocks.store.get('cached-commands-version')).toBe(6)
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
    const cache = new AppsCacheController({ notifyChanged: vi.fn(), invalidate: vi.fn() })

    const result = await cache['scanAndCacheApps']()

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
    const cache = new AppsCacheController({ notifyChanged: vi.fn(), invalidate: vi.fn() })

    try {
      const scanResult = await scanMacApplications()
      expect(scanResult).toMatchObject({ apps: [], complete: false })
      expect(scanResult.errors).toEqual(
        expect.arrayContaining([expect.stringContaining(readError.message)])
      )
      mocks.scanApplications.mockResolvedValueOnce(scanResult)

      await expect(cache['scanAndCacheApps']()).resolves.toEqual({
        apps: oldApps,
        cacheUpdated: false
      })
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
    await api.launch({ path: appA2.path, type: 'direct', name: appA2.name })
    expect(launchApp).toHaveBeenCalledWith(appA2.path, undefined)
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

    await api.launch({ path: newAppA.path, type: 'direct', name: newAppA.name })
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
    const cache = new AppsCacheController({ notifyChanged: vi.fn(), invalidate: vi.fn() })

    await expect(cache['scanAndCacheApps']()).resolves.toMatchObject({ cacheUpdated: false })
    expect(mocks.dbPut).toHaveBeenCalledTimes(1)
    expect(mocks.store.get('cached-commands')).toEqual(oldApps)
  })

  it('较早启动的完整扫描晚返回时只保留较新扫描的落盘结果', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const early = Promise.withResolvers<{ apps: unknown[]; complete: boolean; errors: string[] }>()
    const stale = { name: 'Stale', path: '/Applications/Stale.app' }
    const fresh = { name: 'Fresh', path: '/Applications/Fresh.app' }
    mocks.scanApplications
      .mockReturnValueOnce(early.promise)
      .mockResolvedValueOnce({ apps: [fresh], complete: true, errors: [] })

    const api = new AppsAPI()
    const invalidate = vi.fn()
    api.setCatalogProvider(vi.fn(), invalidate)
    const first = api.getApps()
    await api.refreshAppsCache()
    early.resolve({ apps: [stale], complete: true, errors: [] })

    await expect(first).resolves.toEqual([fresh])
    expect(mocks.store.get('cached-commands')).toEqual([fresh])
    expect(mocks.dbPut.mock.calls.filter(([key]) => key === 'cached-commands')).toEqual([
      ['cached-commands', [fresh]]
    ])
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('Windows 缓存立即返回，后台仅在 UWP 内容变化时写入应用列表', async () => {
    const appId = 'Publisher.Example'
    const icon = path.join(tmpdir(), `ztools-missing-${randomUUID()}.png`)
    const cached = {
      name: 'Old title',
      path: `uwp:${appId}`,
      icon: `ztools-icon://${encodeURIComponent(icon)}`
    }
    mocks.store.set('cached-commands-version', currentCacheVersion)
    mocks.store.set('cached-commands', [cached])
    mocks.store.set('cached-uwp-package-snapshot', ['Example_1'])
    // 图标失效单独触发修复，即便包注册快照未变化。
    mocks.getPackageSnapshot.mockReturnValue(['Example_1'])
    mocks.getUwpApps.mockReturnValue([{ appId, name: 'New title', icon }])

    const api = new AppsAPI()
    await expect(Promise.all([api.getApps(), api.getApps()])).resolves.toEqual([[cached], [cached]])
    expect(mocks.getPackageSnapshot).not.toHaveBeenCalled()
    expect(mocks.getUwpApps).not.toHaveBeenCalled()
    await expect
      .poll(() => mocks.store.get('cached-commands'))
      .toEqual([{ ...cached, name: 'New title' }])
    expect(mocks.getUwpApps).toHaveBeenCalledOnce()

    // 持续缺失的图标不会因目录读取或监听补偿而再次枚举和写库。
    await api.getApps()
    await api.getApps()
    await api.refreshAppsCacheIfUwpPackagesChanged()
    await nextTurn()
    expect(mocks.getUwpApps).toHaveBeenCalledOnce()
    expect(mocks.dbPut.mock.calls.filter(([key]) => key === 'cached-commands')).toHaveLength(1)

    // 新包快照可以落盘，即使重新枚举得到的应用内容相同。
    mocks.getPackageSnapshot.mockReturnValue(['Example_3'])
    await api.refreshAppsCacheIfUwpPackagesChanged()
    expect(mocks.getUwpApps).toHaveBeenCalledTimes(2)
    expect(mocks.store.get('cached-uwp-package-snapshot')).toEqual(['Example_3'])
    expect(mocks.dbPut.mock.calls.filter(([key]) => key === 'cached-commands')).toHaveLength(1)
    expect(mocks.scanApplications).not.toHaveBeenCalled()
  })

  it('macOS 异步读取本地化名称，保持 strings 优先级及 loctable 回退', async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'ztools-app-language-'))
    const preferred = path.join(root, 'Preferred.app', 'Contents', 'Resources')
    const fallback = path.join(root, 'Fallback.app', 'Contents', 'Resources')
    const lproj = path.join(preferred, 'en.lproj')
    try {
      await fs.mkdir(lproj, { recursive: true })
      await fs.mkdir(fallback, { recursive: true })
      await fs.writeFile(
        path.join(lproj, 'InfoPlist.strings'),
        'CFBundleDisplayName = "Localized";\nAPP_NAME_SYNONYM_1 = "Another name";'
      )
      plist.writeFileSync(path.join(preferred, 'InfoPlist.loctable'), {
        en: { CFBundleName: 'Unused' }
      })
      plist.writeFileSync(path.join(fallback, 'InfoPlist.loctable'), {
        en: { CFBundleName: 'From table' }
      })
      mocks.getMacApplicationPaths.mockReturnValueOnce([root])

      const result = await scanMacApplications()
      expect(result.complete).toBe(true)
      expect(result.apps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Localized', aliases: ['Preferred', 'Another name'] }),
          expect.objectContaining({ name: 'From table', aliases: ['Fallback'] })
        ])
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('独立 UWP 刷新保留 Win32 条目且不调用快捷方式扫描器', async () => {
    mocks.store.set('cached-commands-version', currentCacheVersion)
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

  it.runIf(process.platform === 'win32')('重新固定回收站时替换隐藏的同功能记录并保留顺序', () => {
    const hidden = {
      type: 'plugin',
      pluginName: 'system',
      path: '/system',
      featureCode: 'empty-recycle-bin',
      name: '清理'
    }
    const other = { name: 'B', path: 'B.exe', type: 'direct', subType: 'app' }
    mocks.store.set('pinned-commands', [hidden, other])
    const english = { ...hidden, name: 'Empty Recycle Bin' }
    new AppsAPI().pinApp(english)
    expect(mocks.store.get('pinned-commands')).toMatchObject([english, other])
  })

  it('轻量首页期间拖动固定栏子集时，保留尚未加载的持久化固定项', () => {
    const pluginA = { name: 'A', path: '/plugins/a', type: 'plugin', featureCode: 'a' }
    const appB = { name: 'B', path: '/Applications/B.app', type: 'direct', subType: 'app' }
    const pluginC = { name: 'C', path: '/plugins/c', type: 'plugin', featureCode: 'c' }
    mocks.store.set('pinned-commands', [pluginA, appB, pluginC])

    const api = new AppsAPI()
    api.init(() => null, {} as Parameters<AppsAPI['init']>[1])
    const updatePinnedOrder = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([channel]) => channel === 'update-pinned-order')?.[1]
    // 轻量快照仅展示插件 A 和 C，用户将 C 拖到 A 前面，持久化列表不得丢失 B。
    expect(updatePinnedOrder).toBeTypeOf('function')
    updatePinnedOrder!({} as Electron.IpcMainInvokeEvent, [pluginC, pluginA])

    expect(mocks.store.get('pinned-commands')).toEqual([
      expect.objectContaining({ name: 'C', path: '/plugins/c', featureCode: 'c' }),
      expect.objectContaining({ name: 'B', path: '/Applications/B.app', subType: 'app' }),
      expect.objectContaining({ name: 'A', path: '/plugins/a', featureCode: 'a' })
    ])
  })

  it('插件预检期间返回搜索不会再显示旧占位或挂载插件', async () => {
    const api = new AppsAPI()
    const send = vi.fn()
    const win = {
      isDestroyed: () => false,
      webContents: { send }
    } as unknown as Electron.BrowserWindow
    let exitVersion = 0
    const createPluginView = vi.fn()
    api.init(win, {
      getMainWindowExitVersion: () => exitVersion,
      reuseDetachedSingletonIfExists: () => false,
      createPluginView
    } as unknown as Parameters<AppsAPI['init']>[1])
    // 在真实启动预检等待宿主时触发版本变化，模拟尚未登记 activeLaunch 的退出。
    api.setWindowCallbacks(vi.fn(), async () => {
      exitVersion++
      return win
    })
    const result = await api.launch({
      type: 'plugin',
      path: path.resolve('internal-plugins/setting/public'),
      featureCode: 'ui.router?router=GeneralSetting'
    })
    expect(result).toEqual({ success: false, error: '主窗口已返回搜索' })
    expect(send).not.toHaveBeenCalledWith('show-plugin-placeholder', expect.anything())
    expect(createPluginView).not.toHaveBeenCalled()
  })

  it('系统指令晚于新插件完成时不再卸载新视图或隐藏主窗口', async () => {
    const hide = vi.fn()
    const notify = vi.fn()
    const win = { hide, isVisible: () => true } as unknown as Electron.BrowserWindow
    const launcher = new LaunchController(() => win, notify, {
      addToHistory: vi.fn(),
      updateUsageStats: vi.fn(),
      recordSuccessfulPluginLaunch: vi.fn()
    })
    const createPluginView = vi.fn()
    const hidePluginView = vi.fn()
    launcher.setPluginManager({
      getMainWindowExitVersion: () => 0,
      reuseDetachedSingletonIfExists: () => false,
      getMainWindowLaunchState: () => ({ mode: 'enter', subInputValue: '' }),
      shouldKeepMainWindowHidden: () => false,
      createPluginView,
      hidePluginView
    } as unknown as Parameters<LaunchController['setPluginManager']>[0])

    // 保持退出版本不变，只有启动版本能识别系统操作期间打开的新插件。
    vi.mocked(executeSystemCommand).mockImplementationOnce(async (_command, ctx) => {
      await launcher.launch({
        type: 'plugin',
        path: path.resolve('internal-plugins/setting/public'),
        featureCode: 'ui.router?router=GeneralSetting'
      })
      ctx.finishLaunch()
      return { success: true }
    })
    await launcher.launch({
      type: 'plugin',
      path: path.resolve('internal-plugins/system/public'),
      featureCode: 'open-url'
    })
    expect(createPluginView).toHaveBeenCalledOnce()
    expect(hidePluginView).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalledWith('app-launched')
    expect(hide).not.toHaveBeenCalled()
  })

  it('自动分离失败时先唤出隐藏的宿主再挂载，复用独立窗口时不触碰宿主', async () => {
    const pluginPath = path.resolve('internal-plugins/setting/public')
    mocks.store.set('plugins', [{ name: 'setting', path: pluginPath }])
    mocks.store.set('auto-detach-plugin', ['setting'])
    const win = { isVisible: () => false } as unknown as Electron.BrowserWindow
    const show = vi.fn()
    const notify = vi.fn()
    const createPluginView = vi.fn()
    const reuseDetachedSingletonIfExists = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    const createPluginInDetachedWindow = vi.fn(async () => ({
      success: false,
      error: '模拟分离失败'
    }))
    const getMainWindowLaunchState = vi.fn(() => ({ mode: 'enter', subInputValue: '' }))
    const launcher = new LaunchController(() => win, notify, {
      addToHistory: vi.fn(),
      updateUsageStats: vi.fn(),
      recordSuccessfulPluginLaunch: vi.fn()
    })
    launcher.setWindowCallbacks(show, async () => win)
    launcher.setPluginManager({
      getMainWindowExitVersion: () => 0,
      reuseDetachedSingletonIfExists,
      createPluginInDetachedWindow,
      getMainWindowLaunchState,
      shouldKeepMainWindowHidden: () => false,
      createPluginView
    } as unknown as Parameters<LaunchController['setPluginManager']>[0])
    const options = {
      type: 'plugin' as const,
      path: pluginPath,
      featureCode: 'ui.router?router=GeneralSetting',
      launchSource: 'global-shortcut' as const
    }
    const snapshot = { code: options.featureCode }
    await launcher.launch(options)
    expect(reuseDetachedSingletonIfExists).toHaveBeenCalledExactlyOnceWith(
      pluginPath,
      options.featureCode,
      'launch-precheck',
      snapshot,
      options.launchSource
    )
    expect(show).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    expect(createPluginView).not.toHaveBeenCalled()

    // 第二次没有可复用窗口，自动分离失败后必须走完整的普通唤出路径。
    await launcher.launch(options)
    expect(show).toHaveBeenCalledOnce()
    expect(createPluginInDetachedWindow).toHaveBeenCalledExactlyOnceWith(
      pluginPath,
      options.featureCode,
      snapshot,
      options.launchSource
    )
    expect(getMainWindowLaunchState).toHaveBeenCalledExactlyOnceWith(
      pluginPath,
      options.featureCode,
      snapshot,
      options.launchSource
    )
    expect(createPluginView).toHaveBeenCalledExactlyOnceWith(
      pluginPath,
      options.featureCode,
      undefined,
      snapshot,
      'enter',
      options.launchSource
    )
    expect(show.mock.invocationCallOrder[0]).toBeLessThan(
      createPluginView.mock.invocationCallOrder[0]
    )
  })

  it('Linux .desktop 启动成功后才写入历史和使用次数', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    const app = { name: 'Desktop App', path: '/usr/share/applications/example.desktop' }
    mocks.store.set('cached-commands', [app])
    const api = new AppsAPI()
    const options = { ...app, type: 'direct' as const }
    vi.mocked(launchApp).mockRejectedValueOnce(new Error('desktop launch failed'))

    await expect(api.launch(options)).rejects.toThrow('desktop launch failed')
    expect(mocks.store.get('command-history')).toBeUndefined()
    expect(mocks.store.get('command-usage-stats')).toBeUndefined()

    await api.launch(options)
    expect(launchApp).toHaveBeenCalledTimes(2)
    expect(launchApp).toHaveBeenLastCalledWith(app.path, undefined)
    expect(mocks.store.get('command-history')).toEqual([
      expect.objectContaining({ ...app, type: 'direct', subType: 'app', useCount: 1 })
    ])
    expect(mocks.store.get('command-usage-stats')).toEqual([
      expect.objectContaining({ ...app, type: 'app', useCount: 1 })
    ])
  })

  it('Windows 完整扫描期间后台 UWP 刷新先落盘，完整扫描 UWP 枚举失败时不会用旧快照回滚 UWP 数据', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const oldWin32 = { name: 'OldWin32', path: 'C:\\OldWin32.lnk' }
    const newWin32 = { name: 'NewWin32', path: 'C:\\NewWin32.lnk' }
    const oldUwp = { name: 'OldUwp', path: 'uwp:Publisher.Old' }
    const freshUwp = {
      name: 'FreshUwp',
      path: 'uwp:Publisher.Fresh',
      icon: 'ztools-icon://Fresh.png'
    }
    mocks.store.set('cached-commands-version', currentCacheVersion)
    mocks.store.set('cached-commands', [oldWin32, oldUwp])

    let resolveWin32Scan!: (value: unknown) => void
    mocks.scanApplications.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveWin32Scan = resolve
      }) as never
    )
    mocks.getUwpApps.mockImplementationOnce(() => {
      throw new Error('UWP enumeration transient failure')
    })

    const api = new AppsAPI()
    const fullScanPromise = api.refreshAppsCache()
    // 模拟 Win32 扫描耗时期间，后台 UWP 复核写入了新版 UWP 应用和包快照。
    mocks.store.set('cached-commands', [oldWin32, freshUwp])
    mocks.store.set('cached-uwp-package-snapshot', ['Publisher.Fresh_2.0_x64'])

    resolveWin32Scan({ apps: [newWin32], complete: true, errors: [] })
    await fullScanPromise

    expect(mocks.store.get('cached-commands')).toEqual([newWin32, freshUwp])
  })

  it('Windows 关闭再开启本地应用搜索后重新复核 UWP 包变化，且空缓存仅触发一次后台修复扫描', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mocks.store.set('cached-commands-version', currentCacheVersion)
    mocks.store.set('cached-commands', [{ name: 'Win32 App', path: 'C:\\Win32App.lnk' }])
    mocks.store.set('cached-uwp-package-snapshot', ['Publisher.V1_1.0_x64'])
    mocks.getPackageSnapshot
      .mockReturnValueOnce(['Publisher.V1_1.0_x64'])
      .mockReturnValueOnce(['Publisher.V2_2.0_x64'])
    mocks.getUwpApps.mockReturnValue([
      { name: 'V2 App', appId: 'Publisher.V2', icon: 'C:\\V2.png' }
    ])

    const api = new AppsAPI()
    await api.getApps()
    await new Promise((resolve) => setImmediate(resolve))
    expect(mocks.getPackageSnapshot).toHaveBeenCalledTimes(1)

    // 关闭再开启本地应用搜索后，下一次 getApps() 应重新复核 UWP 包快照并补回关闭期间新装的包。
    api.setLocalAppSearch(false)
    api.setLocalAppSearch(true)
    await api.getApps()
    await vi.waitFor(() => {
      expect(mocks.store.get('cached-commands')).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'uwp:Publisher.V2' })])
      )
    })

    // 持续空缓存（Win32 与 UWP 均为空）时，本进程仅安排一次后台修复性扫描，不会反复循环。
    mocks.store.set('cached-commands', [])
    mocks.getUwpApps.mockReturnValue([])
    mocks.scanApplications.mockResolvedValue({ apps: [], complete: true, errors: [] })
    const apiEmpty = new AppsAPI()
    await apiEmpty.getApps()
    await vi.waitFor(() => expect(mocks.scanApplications).toHaveBeenCalledTimes(1))
    expect(mocks.store.get('cached-commands')).toEqual([])
    await apiEmpty.getApps()
    await new Promise((resolve) => setImmediate(resolve))
    expect(mocks.scanApplications).toHaveBeenCalledTimes(1)
  })

  it('跨平台空缓存后台修复遇到部分目录失败时，仍发布可用运行时列表且不覆盖持久化空缓存', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    const discoveredApp = { name: 'Firefox', path: '/usr/share/applications/firefox.desktop' }
    mocks.store.set('cached-commands-version', currentCacheVersion)
    mocks.store.set('cached-commands', [])
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [discoveredApp],
      complete: false,
      errors: ['/restricted: EACCES']
    })

    const api = new AppsAPI()
    const invalidate = vi.fn()
    api.setCatalogProvider(vi.fn(), invalidate)

    await expect(api.getApps()).resolves.toEqual([])
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledOnce())
    await expect(api.getApps()).resolves.toEqual([discoveredApp])
    expect(mocks.store.get('cached-commands')).toEqual([])
  })

  it('Windows 并发 UWP 复核期间重新开启或到达实时包事件时，所有等待者均等待补跑结束', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    mocks.store.set('cached-commands-version', currentCacheVersion)
    mocks.store.set('cached-commands', [{ name: 'Win32 App', path: 'C:\\Win32App.lnk' }])
    mocks.store.set('cached-uwp-package-snapshot', ['Publisher.V1_1.0_x64'])
    mocks.getPackageSnapshot
      .mockReturnValueOnce(['Publisher.V1_1.0_x64'])
      .mockReturnValueOnce(['Publisher.V2_2.0_x64'])
    mocks.getUwpApps.mockReturnValue([
      { name: 'V2 App', appId: 'Publisher.V2', icon: 'C:\\V2.png' }
    ])

    const api = new AppsAPI()
    // 先启动一轮启动复核，在它尚未执行完的同一事件循环内并发触发两个事件/监听等待者。
    await api.getApps()
    const [waiterA, waiterB] = await Promise.all([
      api.refreshUwpAppsCache().then(() => mocks.store.get('cached-commands')),
      api.refreshAppsCacheIfUwpPackagesChanged().then(() => mocks.store.get('cached-commands'))
    ])

    expect(waiterA).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'uwp:Publisher.V2' })])
    )
    expect(waiterB).toEqual(waiterA)
  })
})
