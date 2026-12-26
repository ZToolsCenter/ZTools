import { promises as fs } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClipboardThumbnailCache } from '../../src/main/managers/clipboard/thumbnailCache'

const { createFromPath, resize, getSize } = vi.hoisted(() => ({
  createFromPath: vi.fn(),
  resize: vi.fn(),
  getSize: vi.fn()
}))
vi.mock('electron', () => ({ nativeImage: { createFromPath } }))

describe('clipboard thumbnails', () => {
  let root: string
  let images: string
  let thumbnails: string
  let source: string
  let cache: ClipboardThumbnailCache

  beforeEach(async () => {
    vi.clearAllMocks()
    root = await mkdtemp(path.join(os.tmpdir(), 'ztools-thumbnail-test-'))
    images = path.join(root, 'images')
    thumbnails = path.join(root, 'thumbnails')
    source = path.join(images, 'copy.png')
    await mkdir(images)
    await writeFile(source, 'original image')
    getSize.mockReturnValue({ width: 600, height: 400 })
    resize.mockReturnValue({ toPNG: () => Buffer.from('thumbnail') })
    createFromPath.mockReturnValue({ isEmpty: () => false, getSize, resize })
    cache = new ClipboardThumbnailCache(images, thumbnails)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('generates lazily, shares concurrent work and reuses the published file', async () => {
    expect(createFromPath).not.toHaveBeenCalled()
    const [thumbnail, concurrent] = await Promise.all([
      cache.getImageThumbnail(source),
      cache.getImageThumbnail(source)
    ])

    expect(thumbnail).toBeTruthy()
    expect(concurrent).toBe(thumbnail)
    expect(await readFile(thumbnail!, 'utf8')).toBe('thumbnail')
    expect(await readdir(path.dirname(thumbnail!))).toEqual([path.basename(thumbnail!)])
    expect(await cache.getImageThumbnail(source)).toBe(thumbnail)
    expect(createFromPath).toHaveBeenCalledExactlyOnceWith(await realpath(source))
    expect(resize).toHaveBeenCalledExactlyOnceWith({ width: 240 })
  })

  it('invalidates the cache independently for mtime and size changes', async () => {
    const originalTime = new Date('2025-01-01T00:00:00.000Z')
    const newTime = new Date('2025-01-02T00:00:00.000Z')
    await utimes(source, originalTime, originalTime)
    const first = await cache.getImageThumbnail(source)

    await utimes(source, newTime, newTime)
    const second = await cache.getImageThumbnail(source)
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
    await expect(readFile(first!)).rejects.toMatchObject({ code: 'ENOENT' })

    await writeFile(source, 'larger replacement image')
    await utimes(source, newTime, newTime)
    const third = await cache.getImageThumbnail(source)
    expect(third).toBeTruthy()
    expect(third).not.toBe(second)
    expect(resize).toHaveBeenCalledTimes(3)
  })

  it('uses the original for small images and rejects paths outside the image directory', async () => {
    getSize.mockReturnValue({ width: 240, height: 400 })
    const outside = path.join(root, 'outside.png')
    await writeFile(outside, 'outside image')

    await expect(cache.getImageThumbnail(outside)).resolves.toBeNull()
    await expect(
      cache.getImageThumbnail(`${images}${path.sep}..${path.sep}outside.png`)
    ).resolves.toBeNull()
    expect(createFromPath).not.toHaveBeenCalled()

    await expect(cache.getImageThumbnail(source)).resolves.toBe(source)
    expect(resize).not.toHaveBeenCalled()
    const entries = await readdir(thumbnails)
    expect(entries).toHaveLength(1)
    expect(await readdir(path.join(thumbnails, entries[0]))).toEqual([])
  })

  it.each(['root', 'entry'])('rejects a linked cache %s at every step', async (level) => {
    const thumbnail = (await cache.getImageThumbnail(source))!
    const directory = level === 'root' ? thumbnails : path.dirname(thumbnail)
    const external = path.join(root, 'external')
    const externalThumbnail = path.join(external, path.relative(directory, thumbnail))
    await rename(directory, external)
    // Windows junctions exercise directory redirection without requiring symlink privileges.
    await symlink(external, directory, process.platform === 'win32' ? 'junction' : 'dir')
    createFromPath.mockClear()

    // The existing thumbnail and a new source version must both be rejected.
    await expect(cache.getImageThumbnail(source)).resolves.toBeNull()
    await writeFile(source, 'larger replacement image')
    await expect(cache.getImageThumbnail(source)).resolves.toBeNull()
    expect(createFromPath).not.toHaveBeenCalled()

    const remove = vi.spyOn(fs, 'rm')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await cache.removeThumbnail(source)
    expect(remove).not.toHaveBeenCalled()
    await cache.clearThumbnails()
    if (level === 'root') expect(remove).not.toHaveBeenCalled()
    expect(await readFile(externalThumbnail, 'utf8')).toBe('thumbnail')
    expect(await readdir(path.dirname(externalThumbnail))).toEqual([path.basename(thumbnail)])
  })

  it('holds at most two distinct generations in progress across five concurrent requests', async () => {
    const sources = Array.from({ length: 5 }, (_, index) => path.join(images, `copy-${index}.png`))
    await Promise.all(sources.map((file) => writeFile(file, 'original image')))

    let blockWrites = true
    const pendingWrites: Array<() => void> = []
    const performWrite = fs.writeFile
    const write = vi.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      if (blockWrites) await new Promise<void>((resolve) => pendingWrites.push(resolve))
      return performWrite(...args)
    })

    // Block publication after decoding so occupied generation slots remain observable.
    const generation = Promise.all(sources.map((file) => cache.getImageThumbnail(file)))
    try {
      for (let started = 2; started <= sources.length; started++) {
        await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(started))
        expect(createFromPath).toHaveBeenCalledTimes(started)
        expect(pendingWrites).toHaveLength(2)
        pendingWrites.shift()!()
      }
    } finally {
      blockWrites = false
      for (const release of pendingWrites) release()
      await generation
    }
    expect((await generation).filter(Boolean)).toHaveLength(5)
  })

  it('removes an individual thumbnail after image deletion and clears all cached thumbnails', async () => {
    const deletedThumbnail = await cache.getImageThumbnail(source)
    await rm(source)
    await cache.removeThumbnail(source)
    await expect(readFile(deletedThumbnail!)).rejects.toMatchObject({ code: 'ENOENT' })

    const second = path.join(images, 'second.png')
    await writeFile(second, 'second image')
    const thumbnail = await cache.getImageThumbnail(second)
    expect(thumbnail).toBeTruthy()

    await cache.clearThumbnails()
    await expect(readdir(thumbnails)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(second, 'utf8')).toBe('second image')
  })
})
