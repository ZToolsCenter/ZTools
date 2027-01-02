import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { getPath, fromPartition, pluginSession } = vi.hoisted(() => {
  const pluginSession = {
    clearStorageData: vi.fn(),
    clearCache: vi.fn(),
    clearCodeCaches: vi.fn(),
    clearAuthCache: vi.fn(),
    flushStorageData: vi.fn()
  }
  return { getPath: vi.fn(), fromPartition: vi.fn(() => pluginSession), pluginSession }
})

const mockAttachmentDb = vi.hoisted(() => ({
  getRange: vi.fn(),
  get: vi.fn(),
  removeSync: vi.fn()
}))

const mockMetaDb = vi.hoisted(() => ({
  getRange: vi.fn(),
  removeSync: vi.fn()
}))

const mockLmdb = vi.hoisted(() => ({
  allDocs: vi.fn(),
  get: vi.fn(),
  remove: vi.fn(),
  removeAndResolve: vi.fn(),
  removeAttachmentSilent: vi.fn(),
  getAttachmentDb: vi.fn(() => mockAttachmentDb),
  getMetaDb: vi.fn(() => mockMetaDb)
}))

vi.mock('electron', () => ({
  app: { getPath },
  session: { fromPartition },
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn()
  }
}))

vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({
  default: { ...mockLmdb, getStrict: mockLmdb.get }
}))

import { DatabaseAPI } from '../../src/main/api/shared/database'
import { getPluginDataPath } from '../../src/main/core/appData/appDataPaths'
import { physicalFs } from '../../src/main/utils/physicalFs'
import {
  cancelPendingPluginPartitionCleanup,
  cleanupPendingPluginPartitions,
  makePartitionDirName,
  openPluginSession
} from '../../src/main/utils/pluginSessionStorage'

describe('database plugin isolation', () => {
  let testRoot: string

  beforeEach(async () => {
    vi.clearAllMocks()
    testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-data-'))
    vi.stubEnv('ZTOOLS_DATA_ROOT', path.join(testRoot, 'data'))
    getPath.mockReturnValue(path.join(testRoot, 'electron'))
    mockLmdb.allDocs.mockReturnValue([])
    mockLmdb.get.mockImplementation((key: string) =>
      key === 'ZTOOLS/plugins' ? { data: [] } : null
    )
    mockLmdb.remove.mockReturnValue({ ok: true })
    mockLmdb.removeAndResolve.mockReturnValue({ ok: true })
    mockAttachmentDb.getRange.mockReturnValue([])
    mockAttachmentDb.get.mockReturnValue(null)
    mockMetaDb.getRange.mockReturnValue([])
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await fs.rm(testRoot, { recursive: true, force: true })
  })

  it('resolves a child window namespace through the bound host before falling back to its session', () => {
    const database = new DatabaseAPI()
    expect(() => database.init()).toThrow('数据库插件身份查询尚未初始化')
    expect(ipcMain.on).not.toHaveBeenCalled()

    const getChildWindowPluginName = vi.fn(() => 'demo__dev')
    database.setPluginDataHost({
      getPluginInfoByWebContents: () => null,
      getChildWindowPluginName
    })
    database.init()

    const [, read] = vi.mocked(ipcMain.on).mock.calls.find(([channel]) => channel === 'db:get')!
    const event = { sender: { id: 42, session: { partition: 'persist:demo' } } }
    read(event, 'settings')

    expect(getChildWindowPluginName).toHaveBeenCalledWith(42)
    expect(mockLmdb.get).toHaveBeenCalledWith('PLUGIN/demo__dev/settings')
  })

  it('separates installed and development data stats for the same plugin name', async () => {
    // 新系统：dev 插件 name 已含 __dev 后缀，是独立条目
    mockLmdb.allDocs.mockImplementation((prefix: string) => {
      if (prefix === 'PLUGIN/') {
        return [{ _id: 'PLUGIN/demo/settings' }, { _id: 'PLUGIN/demo__dev/settings' }]
      }
      if (prefix === 'ZTOOLS/') {
        return []
      }
      return []
    })

    mockAttachmentDb.getRange.mockImplementation(({ start }: { start: string }) => {
      if (start === 'attachment-ext:PLUGIN/') {
        return [
          { key: 'attachment-ext:PLUGIN/demo/logo' },
          { key: 'attachment-ext:PLUGIN/demo__dev/logo' }
        ]
      }
      return []
    })

    mockLmdb.get.mockImplementation((key: string) => {
      if (key === 'ZTOOLS/plugins') {
        return {
          data: [
            {
              name: 'demo',
              title: 'Demo Installed',
              isDevelopment: false,
              logo: 'installed.png'
            },
            {
              name: 'demo__dev',
              title: 'Demo Dev',
              isDevelopment: true,
              logo: 'dev.png'
            }
          ]
        }
      }
      return null
    })

    const database = new DatabaseAPI()
    const result = await database.getPluginDataStats()

    expect(result.success).toBe(true)
    expect(result.data).toHaveLength(2)

    const installed = result.data!.find((d) => d.pluginName === 'demo')
    const dev = result.data!.find((d) => d.pluginName === 'demo__dev')

    expect(installed).toMatchObject({
      pluginName: 'demo',
      pluginTitle: 'Demo Installed',
      isDevelopment: false,
      docCount: 1,
      attachmentCount: 1,
      logo: 'installed.png'
    })

    expect(dev).toMatchObject({
      pluginName: 'demo__dev',
      pluginTitle: 'Demo Dev',
      isDevelopment: true,
      docCount: 1,
      attachmentCount: 1,
      logo: 'dev.png'
    })
  })

  it('reads development doc keys from the development runtime namespace', async () => {
    mockLmdb.allDocs.mockImplementation((prefix: string) => {
      if (prefix === 'PLUGIN/demo__dev/') {
        return [{ _id: 'PLUGIN/demo__dev/settings' }]
      }
      return []
    })

    mockAttachmentDb.getRange.mockImplementation(({ start }: { start: string }) => {
      if (start === 'attachment-ext:PLUGIN/demo__dev/') {
        return [{ key: 'attachment-ext:PLUGIN/demo__dev/logo' }]
      }
      return []
    })

    const database = new DatabaseAPI()
    // 新 API：直接传字符串 pluginName（含 __dev 后缀）
    const result = await database.getPluginDocKeys('demo__dev')

    expect(mockLmdb.allDocs).toHaveBeenCalledWith('PLUGIN/demo__dev/')
    expect(result).toEqual({
      success: true,
      data: [
        { key: 'settings', type: 'document' },
        { key: 'logo', type: 'attachment' }
      ]
    })
  })

  it('clears only the selected development namespace data', async () => {
    mockLmdb.allDocs.mockImplementation((prefix: string) => {
      if (prefix === 'PLUGIN/demo__dev/') {
        return [{ _id: 'PLUGIN/demo__dev/settings' }, { _id: 'PLUGIN/demo__dev/dynamic-features' }]
      }
      return []
    })

    mockMetaDb.getRange.mockImplementation(({ start }: { start: string }) => {
      if (start === 'PLUGIN/demo__dev/') {
        return [{ key: 'PLUGIN/demo__dev/settings' }]
      }
      return []
    })

    mockAttachmentDb.getRange.mockImplementation(({ start }: { start: string }) => {
      if (start === 'attachment:PLUGIN/demo__dev/') {
        return [{ key: 'attachment:PLUGIN/demo__dev/logo' }]
      }
      if (start === 'attachment-ext:PLUGIN/demo__dev/') {
        return [{ key: 'attachment-ext:PLUGIN/demo__dev/logo' }]
      }
      return []
    })

    const database = new DatabaseAPI()
    // 新 API：直接传字符串 pluginName（含 __dev 后缀）
    const result = await database.clearPluginData('demo__dev')

    expect(mockLmdb.allDocs).toHaveBeenCalledWith('PLUGIN/demo__dev/')
    expect(mockLmdb.removeAndResolve).toHaveBeenCalledWith('PLUGIN/demo__dev/settings')
    expect(mockLmdb.removeAndResolve).toHaveBeenCalledWith('PLUGIN/demo__dev/dynamic-features')
    expect(mockLmdb.removeAndResolve).not.toHaveBeenCalledWith('PLUGIN/demo/dynamic-features')
    expect(mockMetaDb.removeSync).not.toHaveBeenCalled()
    expect(mockLmdb.removeAttachmentSilent).toHaveBeenCalledWith('PLUGIN/demo__dev/logo')
    expect(result).toEqual({
      success: true,
      deletedCount: 3
    })
  })

  it('clears the plugin filesystem data directory alongside the database namespace', async () => {
    const fsRm = vi.spyOn(physicalFs.promises, 'rm').mockResolvedValue(undefined as any)
    mockLmdb.allDocs.mockReturnValue([])

    const database = new DatabaseAPI()
    const result = await database.clearPluginData('demo')

    expect(result).toEqual({ success: true, deletedCount: 0 })
    // 「清除数据」同时删除 ztools.getPath('pluginData') 指向的目录，与卸载清理语义一致
    expect(fsRm).toHaveBeenCalledWith(getPluginDataPath('demo'), {
      recursive: true,
      force: true
    })
    fsRm.mockRestore()
  })

  it('does not delete the filesystem data directory when clearing host data', async () => {
    const fsRm = vi.spyOn(physicalFs.promises, 'rm').mockResolvedValue(undefined as any)

    const database = new DatabaseAPI()
    const result = await database.clearPluginData('ZTOOLS')

    expect(result).toEqual({ success: false, error: '主程序数据不支持通过该接口清空' })
    expect(fsRm).not.toHaveBeenCalled()
    expect(fromPartition).not.toHaveBeenCalled()
    fsRm.mockRestore()
  })

  it('uses Chromium EscapePath with ASCII-only lowercase', () => {
    expect(makePartitionDirName('DEMO')).toBe('demo')
    expect(makePartitionDirName('Demo__Dev')).toBe('demo__dev')
    expect(makePartitionDirName('Ä中文 #[]%:<>?^`{|}&+!')).toBe(
      '%C3%84%E4%B8%AD%E6%96%87%20%23%5B%5D%25%3A%3C%3E%3F%5E%60%7B%7C%7D&+!'
    )
    expect(makePartitionDirName('demo%2f')).toBe('demo%252f')
    expect(() => makePartitionDirName('../demo')).toThrow()
    expect(() => makePartitionDirName('..\\demo')).toThrow()
    expect(() => makePartitionDirName('..')).toThrow()
    expect(() => makePartitionDirName('')).toThrow()
  })

  it('removes unopened persistent data without opening a session or touching a sibling', async () => {
    const root = path.join(testRoot, 'electron', 'Partitions')
    const installed = path.join(root, 'demo')
    const development = path.join(root, 'demo__dev')
    await fs.mkdir(installed, { recursive: true })
    await fs.writeFile(path.join(installed, 'Cookies'), 'test')
    await fs.mkdir(development)
    await fs.writeFile(path.join(development, 'Cookies'), 'dev')

    const result = await new DatabaseAPI().clearPluginData('Demo')

    expect(result.success).toBe(true)
    expect(fromPartition).not.toHaveBeenCalled()
    await expect(fs.access(installed)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.readFile(path.join(development, 'Cookies'), 'utf8')).resolves.toBe('dev')
  })

  it('clears an opened runtime session and cancels its queued removal on reinstall or reopening', async () => {
    const target = path.join(testRoot, 'electron', 'Partitions', 'live')
    const queued = path.join(testRoot, 'electron', 'pending-partition-cleanup.json')
    await fs.mkdir(target, { recursive: true })
    openPluginSession('live')
    const database = new DatabaseAPI()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    pluginSession.clearCache.mockRejectedValueOnce(new Error('cache busy'))

    await database.clearPluginData('live', { allowDeferredDirectoryRemoval: true })
    expect(fromPartition).toHaveBeenCalledExactlyOnceWith('persist:live')
    expect(pluginSession.clearStorageData).toHaveBeenCalledExactlyOnceWith()
    expect(pluginSession.clearCache).toHaveBeenCalledExactlyOnceWith()
    expect(pluginSession.clearCodeCaches).toHaveBeenCalledExactlyOnceWith({})
    expect(pluginSession.clearAuthCache).toHaveBeenCalledExactlyOnceWith()
    expect(pluginSession.flushStorageData).toHaveBeenCalledExactlyOnceWith()
    expect(pluginSession.flushStorageData).toHaveBeenCalledAfter(pluginSession.clearAuthCache)
    expect(warning).toHaveBeenCalledWith('[PluginSession] clearCache 失败:', expect.any(Error))
    await expect(fs.readFile(queued, 'utf8')).resolves.toBe('[["live","live"]]')
    await expect(fs.access(target)).resolves.toBeUndefined()
    cancelPendingPluginPartitionCleanup('LIVE')
    await expect(fs.readFile(queued, 'utf8')).resolves.toBe('[]')
    await database.clearPluginData('live', { allowDeferredDirectoryRemoval: true })
    openPluginSession('live')
    await expect(fs.readFile(queued, 'utf8')).resolves.toBe('[]')
  })

  it('clears a running installed session without queueing deletion on restart', async () => {
    const userData = path.join(testRoot, 'electron')
    const target = path.join(userData, 'Partitions', 'installed')
    const queue = path.join(userData, 'pending-partition-cleanup.json')
    await fs.mkdir(target, { recursive: true })
    mockLmdb.get.mockReturnValue({ data: [{ name: 'installed', path: '/plugins/installed' }] })
    openPluginSession('installed')

    await new DatabaseAPI().clearPluginData('installed')

    expect(pluginSession.clearStorageData).toHaveBeenCalledOnce()
    await expect(fs.access(target)).resolves.toBeUndefined()
    await expect(fs.access(queue)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('quarantines malformed cleanup queues without blocking launches or deleting their targets', async () => {
    const userData = path.join(testRoot, 'electron')
    const target = path.join(userData, 'Partitions', 'corrupt')
    const filename = 'pending-partition-cleanup.json'
    const queue = path.join(userData, filename)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await fs.mkdir(target, { recursive: true })
    await fs.writeFile(queue, '[["corrupt","corrupt"],')

    expect(openPluginSession('other')).toBe(pluginSession)
    await fs.writeFile(
      queue,
      JSON.stringify([
        ['corrupt', 'corrupt'],
        ['invalid', 42]
      ])
    )
    await cleanupPendingPluginPartitions([])

    expect(warning).toHaveBeenCalledWith(
      '[PluginSession] 忽略损坏的分区清理队列:',
      expect.any(Error)
    )
    await expect(fs.access(queue)).rejects.toMatchObject({ code: 'ENOENT' })
    const files = await fs.readdir(userData)
    expect(files.some((file) => file.startsWith(filename) && file.endsWith('.corrupt'))).toBe(true)
    await expect(fs.access(target)).resolves.toBeUndefined()
  })

  it('preserves a partition used by another registered plugin with different case', async () => {
    const target = path.join(testRoot, 'electron', 'Partitions', 'demo')
    await fs.mkdir(target, { recursive: true })
    mockLmdb.get.mockReturnValue({ data: [{ name: 'DEMO', path: '/plugins/demo' }] })

    expect(await new DatabaseAPI().clearPluginData('Demo')).toMatchObject({ success: true })
    expect(fromPartition).not.toHaveBeenCalled()
    await expect(fs.access(target)).resolves.toBeUndefined()
  })

  it('skips an aliased Partitions root and rejects path traversal before opening a session', async () => {
    const userData = path.join(testRoot, 'electron')
    const outside = path.join(testRoot, 'outside')
    await fs.mkdir(path.join(outside, 'demo'), { recursive: true })
    await fs.mkdir(userData)
    await fs.symlink(outside, path.join(userData, 'Partitions'), 'junction')
    const database = new DatabaseAPI()

    await database.clearPluginData('demo')
    expect(await database.clearPluginData('../outside')).toMatchObject({ success: false })

    expect(fromPartition).not.toHaveBeenCalled()
    expect(mockLmdb.allDocs).not.toHaveBeenCalledWith('PLUGIN/../outside/')
    await expect(fs.access(path.join(outside, 'demo'))).resolves.toBeUndefined()
  })

  it('queues an unopened locked partition and removes it at startup only with known ownership', async () => {
    const target = path.join(testRoot, 'electron', 'Partitions', 'locked')
    await fs.mkdir(target, { recursive: true })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const locked = Object.assign(new Error('locked'), { code: 'EPERM' })
    const rm = vi.spyOn(physicalFs.promises, 'rm').mockResolvedValueOnce(undefined)
    rm.mockRejectedValueOnce(locked)

    expect(
      await new DatabaseAPI().clearPluginData('locked', { allowDeferredDirectoryRemoval: true })
    ).toMatchObject({ success: true })
    expect(fromPartition).not.toHaveBeenCalled()
    expect(rm).toHaveBeenCalledWith(target, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100
    })
    expect(warning).not.toHaveBeenCalled()
    rm.mockRestore()
    await cleanupPendingPluginPartitions(null)
    await expect(fs.access(target)).resolves.toBeUndefined()
    const queue = path.join(testRoot, 'electron', 'pending-partition-cleanup.json')
    await cleanupPendingPluginPartitions(['locked'])
    await expect(fs.access(target)).resolves.toBeUndefined()
    await expect(fs.readFile(queue, 'utf8')).resolves.toBe('[]')
    await fs.writeFile(queue, '[["locked","locked"]]')
    await cleanupPendingPluginPartitions([])
    await expect(fs.access(target)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      fs.readFile(path.join(testRoot, 'electron', 'pending-partition-cleanup.json'), 'utf8')
    ).resolves.toBe('[]')
  })

  it('only allows a missing registry for a first installation, not storage failures', () => {
    const database = new DatabaseAPI()
    mockLmdb.get.mockReturnValueOnce(null)
    expect(database.readPluginRegistryStrict(true)).toEqual([])
    mockLmdb.get.mockImplementationOnce(() => {
      throw new Error('storage unavailable')
    })
    expect(() => database.readPluginRegistryStrict(true)).toThrow('storage unavailable')
    mockLmdb.get.mockReturnValueOnce({ data: null })
    expect(() => database.readPluginRegistryStrict(true)).toThrow('插件注册表不可用')
  })

  it('leaves partition files alone when the registry cannot be read', async () => {
    const target = path.join(testRoot, 'electron', 'Partitions', 'unknown')
    await fs.mkdir(target, { recursive: true })
    mockLmdb.get.mockImplementation(() => {
      throw new Error('unreadable registry')
    })
    expect(await new DatabaseAPI().clearPluginData('unknown')).toMatchObject({ success: true })
    await expect(fs.access(target)).resolves.toBeUndefined()
  })

  it('derives plugin prefix from child window session partition when webContents is not a main view', () => {
    const database = new DatabaseAPI()
    database.setPluginDataHost({
      getPluginInfoByWebContents: () => null,
      getChildWindowPluginName: () => null
    })

    const prefix = (database as any).getPluginPrefix({
      sender: {
        id: 99,
        session: {
          partition: 'persist:demo__dev'
        }
      }
    })

    expect(prefix).toBe('PLUGIN/demo__dev/')
  })
})
