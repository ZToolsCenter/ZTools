import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import nodeFs, { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { packZpx } from '../../src/main/utils/zpxArchive'

const state = vi.hoisted(() => ({
  pluginDir: `/tmp/ztools-plugin-installer-${process.pid}`,
  userData: ''
}))

vi.mock('electron', () => ({
  app: { getPath: () => state.userData },
  ipcMain: { handle: vi.fn() },
  shell: { showItemInFolder: vi.fn() }
}))

vi.mock('../../src/main/core/appData/appDataPaths', () => ({
  getPluginsPath: () => state.pluginDir
}))

vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: vi.fn(), dbPut: vi.fn(), readPluginRegistryStrict: vi.fn() }
}))

vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({ default: {} }))
vi.mock('../../src/main/core/provider/providerManager', () => ({ default: {} }))
vi.mock('../../src/main/managers/windowManager', () => ({ default: {} }))
vi.mock('../../src/main/api/plugin/feature', () => ({
  pluginFeatureAPI: { loadDynamicFeatures: vi.fn(() => []) }
}))
vi.mock('../../src/main/api/renderer/pluginDevProjects', () => ({
  PluginDevProjectsAPI: class {}
}))
vi.mock('../../src/main/api/renderer/pluginMarket', () => ({
  PluginMarketAPI: class {}
}))

vi.mock('../../src/main/utils/windowUtils', () => ({
  openDialog: vi.fn()
}))

vi.mock('../../src/main/utils/common.js', () => ({
  sleep: vi.fn()
}))

vi.mock('../../src/main/utils/httpRequest.js', () => ({
  httpGet: vi.fn()
}))

vi.mock('../../src/main/api/renderer/pluginMarketConfig', () => ({
  PluginMarketAuthMode: { OPTIONAL: 'optional' },
  getPluginMarketApiBase: () => 'https://example.test',
  requestPluginMarket: vi.fn()
}))

import {
  PluginInstallerAPI,
  type PluginInstallerDeps
} from '../../src/main/api/renderer/pluginInstaller'
import { requestPluginMarket } from '../../src/main/api/renderer/pluginMarketConfig'
import { PluginsAPI } from '../../src/main/api/renderer/plugins'
import databaseAPI from '../../src/main/api/shared/database'
import { pluginOperations } from '../../src/main/utils/pluginOperations'

const tempDirs: string[] = []

/**
 * 创建供安装测试使用的临时插件包。
 * @param version 插件版本。
 * @param options 归档格式及测试需要的清单和额外文件。
 * @returns 临时安装包的路径。
 */
async function createPackage(
  version: string,
  options?: {
    zip?: boolean
    files?: Record<string, string>
    unpack?: string
    platform?: string | string[]
  }
): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-installer-package-'))
  tempDirs.push(root)
  const sourceDir = path.join(root, 'source')
  await fs.mkdir(sourceDir)
  await fs.writeFile(
    path.join(sourceDir, 'plugin.json'),
    JSON.stringify({
      name: 'demo',
      title: 'Demo',
      version,
      main: 'index.html',
      features: [{ code: 'demo', cmds: ['demo'] }],
      platform: options?.platform,
      ...(options?.unpack ? { unpack: options.unpack } : {})
    })
  )
  await fs.writeFile(path.join(sourceDir, 'index.html'), version)
  for (const [relativePath, content] of Object.entries(options?.files || {})) {
    const filePath = path.join(sourceDir, relativePath)
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, content)
  }

  if (options?.zip) {
    const zipPath = path.join(root, 'demo.zip')
    const zip = new AdmZip()
    zip.addLocalFolder(sourceDir)
    zip.writeZip(zipPath)
    return zipPath
  }
  const zpxPath = path.join(root, 'demo.zpx')
  await packZpx(sourceDir, zpxPath)
  return zpxPath
}

function createInstaller(): {
  installer: PluginInstallerAPI
  getPlugins: () => any[]
  killPluginByName: ReturnType<typeof vi.fn>
  replacePluginPathReferences: ReturnType<typeof vi.fn>
  failNextRegistryWrite: () => void
} {
  let plugins: any[] = []
  let registryWriteShouldFail = false
  const killPluginByName = vi.fn()
  const replacePluginPathReferences = vi.fn()
  const deps: PluginInstallerDeps = {
    mainWindow: null,
    pluginManager: { killPluginByName } as any,
    devProjects: {} as any,
    getPlugins: async () => plugins,
    readInstalledPlugins: () => plugins,
    writeInstalledPlugins: (next) => {
      if (registryWriteShouldFail) {
        registryWriteShouldFail = false
        throw new Error('registry write failed')
      }
      plugins = next
    },
    notifyPluginsChanged: vi.fn(),
    replacePluginPathReferences,
    validatePluginConfig: vi.fn(() => ({ valid: true }))
  }
  return {
    installer: new PluginInstallerAPI(deps),
    getPlugins: () => plugins,
    killPluginByName,
    replacePluginPathReferences,
    failNextRegistryWrite: () => {
      registryWriteShouldFail = true
    }
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  await fs.rm(state.pluginDir, { recursive: true, force: true })
})

afterEach(async () => {
  state.userData = ''
  await fs.rm(state.pluginDir, { recursive: true, force: true })
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('PluginInstallerAPI package installation', () => {
  it('blocks installation during uninstall and cancels queued partition removal on reinstall', async () => {
    const file = await createPackage('1.0.0', { zip: true })
    state.userData = path.dirname(file)
    const queue = path.join(state.userData, 'pending-partition-cleanup.json')
    await fs.writeFile(queue, '[["demo","demo"],["other","other"]]')
    const { installer, getPlugins } = createInstaller()
    pluginOperations.add('demo')
    try {
      expect(await installer.installPluginFromPath(file)).toMatchObject({
        success: false,
        error: '该插件正在安装或卸载'
      })
      expect(getPlugins()).toEqual([])
      await expect(fs.readFile(queue, 'utf8')).resolves.toBe('[["demo","demo"],["other","other"]]')
    } finally {
      pluginOperations.delete('demo')
    }
    expect(await installer.installPluginFromPath(file)).toMatchObject({ success: true })
    await expect(fs.readFile(queue, 'utf8')).resolves.toBe('[["other","other"]]')
    await fs.writeFile(queue, '{invalid')
    expect(await installer.installPluginFromPath(file)).toMatchObject({ success: true })
    await expect(fs.access(queue)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('installs ZPX as a versioned ASAR with automatic native unpacking', async () => {
    const packagePath = await createPackage('1.0.0', {
      files: { 'native/addon.node': 'native' }
    })
    const context = createInstaller()

    const result = await context.installer.installPluginFromPath(packagePath)

    expect(result.success).toBe(true)
    expect(result.plugin).not.toHaveProperty('platform')
    expect(result.plugin.storageKind).toBe('asar')
    expect(path.basename(result.plugin.path)).toMatch(/^demo-1\.0\.0-[a-f0-9]{8}\.asar$/)
    await expect(fs.access(result.plugin.path)).resolves.toBeUndefined()
    await expect(
      fs.readFile(path.join(`${result.plugin.path}.unpacked`, 'native/addon.node'), 'utf8')
    ).resolves.toBe('native')
  })

  it('switches to a new ZPX path before deleting the previous version', async () => {
    const firstPackage = await createPackage('1.0.0')
    const secondPackage = await createPackage('2.0.0')
    const context = createInstaller()
    const first = await context.installer.installPluginFromPath(firstPackage)

    const second = await context.installer.installPluginFromPath(secondPackage)

    expect(second.success).toBe(true)
    expect(second.plugin.path).not.toBe(first.plugin.path)
    expect(context.getPlugins()).toHaveLength(1)
    expect(context.getPlugins()[0].path).toBe(second.plugin.path)
    expect(context.replacePluginPathReferences).toHaveBeenCalledWith(
      'demo',
      first.plugin.path,
      second.plugin.path
    )
    await expect(fs.access(first.plugin.path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.access(second.plugin.path)).resolves.toBeUndefined()
  })

  it('keeps ZIP plugins as directories', async () => {
    const packagePath = await createPackage('1.0.0', { zip: true })
    const context = createInstaller()

    const result = await context.installer.installPluginFromPath(packagePath)

    expect(result.success).toBe(true)
    expect(result.plugin.storageKind).toBe('directory')
    expect(result.plugin.path).toBe(path.join(state.pluginDir, 'demo'))
    await expect(fs.readFile(path.join(result.plugin.path, 'index.html'), 'utf8')).resolves.toBe(
      '1.0.0'
    )
  })

  it('supports upgrading from ZIP to ZPX', async () => {
    const zipPackage = await createPackage('1.0.0', { zip: true, platform: 'win32' })
    const zpxPackage = await createPackage('2.0.0', { platform: ['win32', 'darwin'] })
    const context = createInstaller()
    const first = await context.installer.installPluginFromPath(zipPackage)

    const second = await context.installer.installPluginFromPath(zpxPackage)

    expect(first.plugin.storageKind).toBe('directory')
    expect(first.plugin.platform).toBe('win32')
    expect(second.plugin.storageKind).toBe('asar')
    expect(second.plugin.platform).toEqual(['win32', 'darwin'])
    expect(context.getPlugins()).toEqual([second.plugin])
    await expect(fs.access(first.plugin.path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.access(second.plugin.path)).resolves.toBeUndefined()
  })

  it('replaces a ZIP directory without changing its registered path', async () => {
    const firstPackage = await createPackage('1.0.0', { zip: true })
    const secondPackage = await createPackage('2.0.0', { zip: true })
    const context = createInstaller()
    const first = await context.installer.installPluginFromPath(firstPackage)

    const second = await context.installer.installPluginFromPath(secondPackage)

    expect(second.success).toBe(true)
    expect(second.plugin.path).toBe(first.plugin.path)
    await expect(fs.readFile(path.join(second.plugin.path, 'index.html'), 'utf8')).resolves.toBe(
      '2.0.0'
    )
  })

  it('preserves the installed ZIP plugin when the worker fails to decompress an entry', async () => {
    const goodPackage = await createPackage('1.0.0', { zip: true })
    const corruptPackage = await createPackage('2.0.0', { zip: true })
    const context = createInstaller()
    const first = await context.installer.installPluginFromPath(goodPackage)

    // 只破坏页面的压缩数据，清单预览仍能成功，失败发生在真实工作线程中。
    const archive = await fs.readFile(corruptPackage)
    const entry = new AdmZip(archive).getEntry('index.html')!
    const compressed = entry.getCompressedData()
    const offset = archive.indexOf(compressed)
    expect(offset).toBeGreaterThan(0)
    archive[offset] = 0xff
    await fs.writeFile(corruptPackage, archive)

    const result = await context.installer.installPluginFromPath(corruptPackage)

    expect(result.success).toBe(false)
    expect(context.killPluginByName).toHaveBeenCalledTimes(1)
    expect(context.getPlugins()).toEqual([first.plugin])
    await expect(fs.readFile(path.join(first.plugin.path, 'index.html'), 'utf8')).resolves.toBe(
      '1.0.0'
    )
    await expect(fs.readdir(path.join(state.pluginDir, '.installing'))).resolves.toEqual([])
  })

  it('restores the ZIP directory when switching the registry fails', async () => {
    const firstPackage = await createPackage('1.0.0', { zip: true })
    const secondPackage = await createPackage('2.0.0', { zip: true })
    const context = createInstaller()
    const first = await context.installer.installPluginFromPath(firstPackage)
    context.failNextRegistryWrite()

    const second = await context.installer.installPluginFromPath(secondPackage)

    expect(second).toMatchObject({ success: false, error: 'registry write failed' })
    expect(context.getPlugins()).toEqual([first.plugin])
    await expect(fs.readFile(path.join(first.plugin.path, 'index.html'), 'utf8')).resolves.toBe(
      '1.0.0'
    )
    await expect(fs.readdir(path.join(state.pluginDir, '.installing'))).resolves.toEqual([])
  })

  it('restores the ZIP directory when the real registry writer receives an LMDB failure result', async () => {
    const firstPackage = await createPackage('1.0.0', { zip: true })
    const secondPackage = await createPackage('2.0.0', { zip: true })
    let plugins: unknown[] = []
    const dbGet = vi.mocked(databaseAPI.dbGet)
    const dbPut = vi.mocked(databaseAPI.dbPut)
    dbGet.mockImplementation((key) => (key === 'plugins' ? plugins : null))
    vi.mocked(databaseAPI.readPluginRegistryStrict).mockImplementation(() => plugins as any)
    dbPut.mockImplementationOnce((_key, value) => {
      plugins = value
      return { ok: true }
    })
    dbPut.mockReturnValueOnce({ error: true, message: 'LMDB registry write failed' })
    const api = new PluginsAPI()
    api.init(() => null, { killPluginByName: vi.fn() } as any)
    try {
      const first = await api.installer.installPluginFromPath(firstPackage)
      expect(first.success).toBe(true)

      const second = await api.installer.installPluginFromPath(secondPackage)
      expect(second).toMatchObject({ success: false, error: 'LMDB registry write failed' })
      expect(dbPut).toHaveBeenCalledTimes(2)
      expect(plugins).toEqual([first.plugin])
      await expect(fs.readFile(path.join(first.plugin.path, 'index.html'), 'utf8')).resolves.toBe(
        '1.0.0'
      )
      await expect(fs.readdir(path.join(state.pluginDir, '.installing'))).resolves.toEqual([])
    } finally {
      dbGet.mockReset()
      dbPut.mockReset()
    }
  })

  it('rolls back published files if the final registry reread fails', async () => {
    const packagePath = await createPackage('1.0.0', { zip: true })
    const read = vi.mocked(databaseAPI.readPluginRegistryStrict)
    read.mockReturnValueOnce([]).mockImplementationOnce(() => {
      throw new Error('registry read failed')
    })
    const api = new PluginsAPI()
    api.init(null, { killPluginByName: vi.fn() } as any)

    expect(await api.installer.installPluginFromPath(packagePath)).toMatchObject({
      success: false,
      error: 'registry read failed'
    })
    expect(databaseAPI.dbPut).not.toHaveBeenCalled()
    await expect(fs.access(path.join(state.pluginDir, 'demo'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('supports upgrading from ZPX to ZIP', async () => {
    const zpxPackage = await createPackage('1.0.0')
    const zipPackage = await createPackage('2.0.0', { zip: true })
    const context = createInstaller()
    const first = await context.installer.installPluginFromPath(zpxPackage)

    const second = await context.installer.installPluginFromPath(zipPackage)

    expect(second.success).toBe(true)
    expect(second.plugin.storageKind).toBe('directory')
    await expect(fs.access(first.plugin.path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.readFile(path.join(second.plugin.path, 'index.html'), 'utf8')).resolves.toBe(
      '2.0.0'
    )
  })

  it('keeps the previous ASAR when switching the registry fails', async () => {
    const firstPackage = await createPackage('1.0.0')
    const secondPackage = await createPackage('2.0.0')
    const context = createInstaller()
    const first = await context.installer.installPluginFromPath(firstPackage)
    context.failNextRegistryWrite()

    const second = await context.installer.installPluginFromPath(secondPackage)

    expect(second).toMatchObject({ success: false, error: 'registry write failed' })
    expect(context.getPlugins()[0].path).toBe(first.plugin.path)
    await expect(fs.access(first.plugin.path)).resolves.toBeUndefined()
    const asarFiles = (await fs.readdir(state.pluginDir)).filter((name) => name.endsWith('.asar'))
    expect(asarFiles).toEqual([path.basename(first.plugin.path)])
  })
})

describe('PluginsAPI installed platform metadata', () => {
  it('backfills only opted-in reads and keeps the list intact when a manifest is invalid', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-platform-'))
    tempDirs.push(root)
    const entries = [
      { name: 'stored', path: path.join(root, 'stored'), platform: 'win32' },
      { name: 'broken', path: path.join(root, 'broken') },
      { name: 'single', path: path.join(root, 'single') },
      { name: 'multiple', path: path.join(root, 'multiple') },
      { name: 'unknown', path: path.join(root, 'unknown') }
    ]
    const manifests = [
      '{"platform":"linux"}',
      '{broken',
      '{"platform":"darwin"}',
      '{"platform":["win32","linux",17]}',
      '{"platform":["unsupported"]}'
    ]
    const manifestPaths = await Promise.all(
      entries.map(async (entry, index) => {
        await fs.mkdir(entry.path)
        const manifestPath = path.join(entry.path, 'plugin.json')
        await fs.writeFile(manifestPath, manifests[index])
        return manifestPath
      })
    )
    const dbGet = vi.mocked(databaseAPI.dbGet)
    dbGet.mockReturnValue(entries)
    const stat = vi.spyOn(nodeFs, 'statSync')
    const api = new PluginsAPI()

    try {
      const defaultList = await api.getAllPlugins()
      expect(defaultList.map((plugin) => plugin.platform)).toEqual([
        'win32',
        undefined,
        undefined,
        undefined,
        undefined
      ])
      for (const manifestPath of manifestPaths) {
        expect(stat).not.toHaveBeenCalledWith(manifestPath)
      }

      const settingsList = await api.getPlugins(true)
      expect(settingsList.map((plugin) => plugin.platform)).toEqual([
        'win32',
        undefined,
        'darwin',
        ['win32', 'linux'],
        undefined
      ])
      expect(stat).not.toHaveBeenCalledWith(manifestPaths[0])
      expect(entries[2]).not.toHaveProperty('platform')
      expect(databaseAPI.dbPut).not.toHaveBeenCalled()
    } finally {
      stat.mockRestore()
      dbGet.mockReset()
    }
  })
})

describe('PluginInstallerAPI market download URL resolution', () => {
  it('prefers the ZPX URL returned by the market', async () => {
    vi.mocked(requestPluginMarket).mockResolvedValue({
      status: 200,
      data: {
        downloadUrl: 'https://example.test/demo.zip',
        zpxDownloadUrl: 'https://example.test/demo.zpx'
      }
    } as any)
    const { installer } = createInstaller()

    const downloadUrl = await (installer as any).resolveMarketDownloadUrl({ name: 'demo' })

    expect(downloadUrl).toBe('https://example.test/demo.zpx')
  })

  it('falls back to the ZIP URL when the market has no ZPX asset', async () => {
    vi.mocked(requestPluginMarket).mockResolvedValue({
      status: 200,
      data: { downloadUrl: 'https://example.test/demo.zip' }
    } as any)
    const { installer } = createInstaller()

    const downloadUrl = await (installer as any).resolveMarketDownloadUrl({ name: 'demo' })

    expect(downloadUrl).toBe('https://example.test/demo.zip')
  })

  it('resolves relative market package URLs against the official market base', async () => {
    vi.mocked(requestPluginMarket).mockResolvedValue({
      status: 200,
      data: { zpxDownloadUrl: '/api/market/plugins/package?name=demo' }
    } as any)
    const { installer } = createInstaller()

    const downloadUrl = await (installer as any).resolveMarketDownloadUrl({ name: 'demo' })

    expect(downloadUrl).toBe('https://example.test/api/market/plugins/package?name=demo')
  })
})
