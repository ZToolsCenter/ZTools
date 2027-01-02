import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { physicalFs } from '../../src/main/utils/physicalFs'
import {
  createAsarArtifactPath,
  removePluginArtifact,
  resolvePluginStorageKind
} from '../../src/main/utils/pluginStorage'

const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('plugin storage', () => {
  it('creates a versioned ASAR path and rejects unsafe path segments', () => {
    expect(createAsarArtifactPath('/plugins', 'demo', '1.2.3', 'abcd1234')).toBe(
      path.join('/plugins', 'demo-1.2.3-abcd1234.asar')
    )
    expect(() => createAsarArtifactPath('/plugins', '../demo', '1.2.3')).toThrow()
    expect(() => createAsarArtifactPath('/plugins', 'demo', '../1.2.3')).toThrow()
  })

  it('removes an ASAR together with its unpacked directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-storage-test-'))
    tempDirs.push(root)
    const asarPath = path.join(root, 'demo-1.0.0-test.asar')
    await fs.writeFile(asarPath, 'asar')
    await fs.mkdir(`${asarPath}.unpacked`)
    await fs.writeFile(path.join(`${asarPath}.unpacked`, 'addon.node'), 'native')

    await removePluginArtifact({ path: asarPath, storageKind: 'asar' })

    await expect(fs.access(asarPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.access(`${asarPath}.unpacked`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('recognizes legacy directory and ASAR records', () => {
    expect(resolvePluginStorageKind({ path: '/plugins/demo' })).toBe('directory')
    expect(resolvePluginStorageKind({ path: '/plugins/demo.asar' })).toBe('asar')
  })

  it('retries ASAR file locks and enables native retries for its unpacked directory', async () => {
    const rm = vi
      .spyOn(physicalFs.promises, 'rm')
      .mockResolvedValue(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
      .mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EPERM' }))
    const archive = '/plugins/demo.asar'

    await removePluginArtifact({ path: archive, storageKind: 'asar' })

    expect(rm).toHaveBeenNthCalledWith(4, `${archive}.unpacked`, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100
    })
    expect(rm.mock.calls.slice(0, 3)).toEqual(Array(3).fill([archive, { force: true }]))
  })

  it('reports unpacked cleanup as best effort when the archive has already been deleted', async () => {
    const rm = vi.spyOn(physicalFs.promises, 'rm').mockResolvedValueOnce(undefined)
    const error = Object.assign(new Error('locked sidecar'), { code: 'EBUSY' })
    rm.mockRejectedValueOnce(error)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const archive = '/plugins/demo.asar'

    await expect(removePluginArtifact({ path: archive })).resolves.toBeUndefined()
    expect(rm).toHaveBeenNthCalledWith(1, archive, { force: true })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unpacked'), archive, error)
  })
})
