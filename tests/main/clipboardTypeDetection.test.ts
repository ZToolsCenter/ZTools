import { clipboard } from 'electron'
import { promises as fs } from 'fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const inputListeners = new Map<string, (event: { returnValue?: boolean }, data: any) => void>()

const clipboardState = {
  imageEmpty: true,
  text: '',
  pngBuffer: Buffer.from('fake-png')
}
const existingFilePaths = new Set<string>()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn((channel: string, listener) => inputListeners.set(channel, listener))
  },
  clipboard: {
    readImage: vi.fn(() => ({
      isEmpty: () => clipboardState.imageEmpty,
      toPNG: () => clipboardState.pngBuffer,
      getSize: () => ({ width: 10, height: 20 })
    })),
    readText: vi.fn(() => clipboardState.text),
    writeText: vi.fn(),
    writeImage: vi.fn(),
    has: vi.fn(() => false),
    read: vi.fn(() => ''),
    writeBuffer: vi.fn()
  },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true })),
    createFromDataURL: vi.fn(() => ({ isEmpty: () => true })),
    createFromBuffer: vi.fn((buffer: Buffer) => ({
      isEmpty: () => false,
      toPNG: () => buffer
    }))
  }
}))

vi.mock('../../src/main/utils/clipboardFiles', () => ({
  hasClipboardFiles: vi.fn(() => false),
  readClipboardFilePaths: vi.fn(() => []),
  readClipboardFiles: vi.fn(() => []),
  writeClipboardFiles: vi.fn(() => true)
}))

vi.mock('../../src/main/core/native', () => {
  class ClipboardMonitor {
    start = vi.fn()
    stop = vi.fn()
    static setClipboardFiles = vi.fn(() => true)
  }
  class WindowMonitor {
    start = vi.fn()
    stop = vi.fn()
  }
  return {
    default: ClipboardMonitor,
    ClipboardMonitor,
    WindowMonitor,
    WindowManager: {
      activateWindow: vi.fn(() => true),
      simulatePaste: vi.fn(),
      getActiveWindow: vi.fn(() => null)
    }
  }
})

vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({
  storageManager: { getAccountDb: vi.fn() }
}))

vi.mock('../../src/main/core/appData/appDataPaths', () => ({
  getClipboardPath: vi.fn(() => '/tmp/ztools-test-clipboard')
}))

vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: vi.fn(() => null) }
}))

vi.mock('../../src/main/managers/pluginManager', () => ({
  default: { sendPluginMessage: vi.fn() }
}))

vi.mock('fs', () => {
  const existsSync = vi.fn((filePath: string) => existingFilePaths.has(filePath))
  return {
    default: { existsSync },
    existsSync,
    promises: {
      mkdir: vi.fn(async () => undefined),
      readFile: vi.fn(async () => Buffer.alloc(0)),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 0 })),
      unlink: vi.fn(async () => undefined),
      readdir: vi.fn(async () => [])
    }
  }
})

import {
  hasClipboardFiles,
  readClipboardFilePaths,
  readClipboardFiles,
  writeClipboardFiles
} from '../../src/main/utils/clipboardFiles'
import { PluginInputAPI } from '../../src/main/api/plugin/input'
import { storageManager } from '../../src/main/core/lmdb/lmdbInstance'
import type { DbDoc } from '../../src/main/core/lmdb/types'
import { ClipboardThumbnailCache } from '../../src/main/managers/clipboard/thumbnailCache'
import { computeTextHash } from '../../src/main/managers/clipboard/writebackGuard'
import clipboardManager from '../../src/main/managers/clipboardManager'

/**
 * Simulates delivery of a native clipboard notification.
 * @returns The most recent accepted clipboard content type.
 */
async function triggerClipboardChange(): Promise<string | undefined> {
  await (clipboardManager as any).handleClipboardChange()
  return (clipboardManager as any).lastCopiedContent?.type
}

/** 每个用例独立的账号库，记录索引遍历和按页读取的调用。 */
class TestAccount {
  readonly docs = new Map<string, DbDoc>()
  readonly iterateDocs = vi.fn(() => this.docs.values())
  readonly put = vi.fn((doc: DbDoc) => {
    this.docs.set(doc._id, doc)
    return { ok: true }
  })
  readonly get = vi.fn((id: string) => this.docs.get(id))
  readonly remove = vi.fn((id: string) => ({ ok: this.docs.delete(id) }))
  readonly allDocs = vi.fn((keys: string[]) => keys.map((id) => this.docs.get(id)).filter(Boolean))
}

let account: TestAccount
beforeEach(() => {
  account = new TestAccount()
  vi.mocked(storageManager.getAccountDb).mockReturnValue(account as never)
})

describe('clipboard type detection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clipboardState.imageEmpty = true
    clipboardState.text = ''
    ;(clipboardManager as any).lastCopiedContent = null
    ;(clipboardManager as any).lastSavedHash = null
  })

  it('treats a real image copy as an image', async () => {
    clipboardState.imageEmpty = false
    clipboardState.text = ''

    expect(await triggerClipboardChange()).toBe('image')
  })

  it('treats Office text copies carrying a selection rendering as text', async () => {
    // Word/WPS on macOS put both public.utf8-plain-text and public.tiff on the pasteboard.
    clipboardState.imageEmpty = false
    clipboardState.text = 'hello from Word'

    expect(await triggerClipboardChange()).toBe('text')
    expect((clipboardManager as any).lastCopiedContent?.data).toBe('hello from Word')
  })

  it('ignores whitespace-only text alongside an image', async () => {
    clipboardState.imageEmpty = false
    clipboardState.text = '   \n\t '

    expect(await triggerClipboardChange()).toBe('image')
  })

  it('treats a plain text copy as text', async () => {
    clipboardState.imageEmpty = true
    clipboardState.text = 'plain text'

    expect(await triggerClipboardChange()).toBe('text')
  })
})

describe('clipboard content writing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    existingFilePaths.clear()
    vi.mocked(writeClipboardFiles).mockReturnValue(true)
  })

  it('writes a single existing file path', () => {
    existingFilePaths.add('/tmp/file-a.txt')

    expect(clipboardManager.writeContent({ type: 'file', content: '/tmp/file-a.txt' })).toBe(true)
    expect(writeClipboardFiles).toHaveBeenCalledWith(['/tmp/file-a.txt'])
  })

  it('writes multiple files while filtering invalid paths', () => {
    existingFilePaths.add('/tmp/file-a.txt')
    existingFilePaths.add('/tmp/folder-b')

    expect(
      clipboardManager.writeContent({
        type: 'file',
        content: ['/tmp/file-a.txt', '', '/tmp/missing.txt', '/tmp/folder-b']
      })
    ).toBe(true)
    expect(writeClipboardFiles).toHaveBeenCalledWith(['/tmp/file-a.txt', '/tmp/folder-b'])
  })

  it('rejects a file list without any valid paths', () => {
    expect(clipboardManager.writeContent({ type: 'file', content: ['', '/tmp/missing.txt'] })).toBe(
      false
    )
    expect(writeClipboardFiles).not.toHaveBeenCalled()
  })

  it('returns false when the platform file writer is unsupported', () => {
    existingFilePaths.add('/tmp/file-a.txt')
    vi.mocked(writeClipboardFiles).mockReturnValue(false)

    expect(clipboardManager.writeContent({ type: 'file', content: '/tmp/file-a.txt' })).toBe(false)
  })

  it('rejects array content for text and image types at runtime', () => {
    expect(clipboardManager.writeContent({ type: 'text', content: ['invalid'] } as never)).toBe(
      false
    )
    expect(clipboardManager.writeContent({ type: 'image', content: ['invalid'] } as never)).toBe(
      false
    )
  })
})

describe('clipboard paste writeback', () => {
  let now = 0

  beforeEach(() => {
    vi.useFakeTimers()
    now += 4000
    vi.setSystemTime(now)
    vi.clearAllMocks()
    inputListeners.clear()
    clipboardState.imageEmpty = true
    clipboardState.text = ''
    clipboardState.pngBuffer = Buffer.from('fake-png')
    ;(clipboardManager as any).lastCopiedContent = null
    ;(clipboardManager as any).lastCopiedSequence = 0
    ;(clipboardManager as any).lastSavedHash = null
    const input = new PluginInputAPI()
    input.init({} as never, { hideWindow: vi.fn() } as never, clipboardManager)
  })

  afterEach(() => {
    vi.advanceTimersByTime(2000)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('records both user copies after an intervening copy supersedes a coalesced plugin write', async () => {
    const sequence = clipboardManager.getLastCopiedSequence()
    const pendingCopy = clipboardManager.waitForNextCopiedContent(sequence, 1000)
    vi.mocked(clipboard.writeText).mockImplementationOnce((text) => {
      clipboardState.text = text
    })
    const event = {}
    inputListeners.get('hide-main-window-paste-text')!(event, 'text from plugin')
    expect(event).toHaveProperty('returnValue', true)

    clipboardState.text = 'text copied by user'
    await triggerClipboardChange()
    await expect(pendingCopy).resolves.toMatchObject({ data: 'text copied by user' })
    expect(clipboardManager.getLastCopiedSequence()).toBe(sequence + 1)

    // 监听器刚观察到用户内容，接下来相同的插件文本来自另一次用户复制。
    vi.advanceTimersByTime(400)
    clipboardState.text = 'text from plugin'
    await triggerClipboardChange()
    expect(clipboardManager.getLastCopiedSequence()).toBe(sequence + 2)
    expect(account.put).toHaveBeenCalledTimes(2)
    expect(account.put).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ content: 'text copied by user' })
    )
    expect(account.put).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ content: 'text from plugin' })
    )
  })

  it('suppresses a pasted image re-encoded by the OS before publishing or writing it to disk', async () => {
    const original = Buffer.from('input png')
    const reencoded = Buffer.from('re-encoded png')
    vi.mocked(clipboard.writeImage).mockImplementationOnce(() => {
      clipboardState.imageEmpty = false
      clipboardState.pngBuffer = reencoded
    })
    const sequence = clipboardManager.getLastCopiedSequence()
    const event = {}
    inputListeners.get('hide-main-window-paste-image')!(event, original)
    expect(event).toHaveProperty('returnValue', true)

    vi.advanceTimersByTime(500)
    await triggerClipboardChange()
    expect(clipboardManager.getLastCopiedSequence()).toBe(sequence)
    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(account.put).not.toHaveBeenCalled()
  })

  it('suppresses pasted text truncated by the OS at an embedded NUL', async () => {
    vi.mocked(clipboard.writeText).mockImplementationOnce((text) => {
      clipboardState.text = text.split('\0')[0]
    })
    const sequence = clipboardManager.getLastCopiedSequence()
    const event = {}
    inputListeners.get('hide-main-window-paste-text')!(event, 'hello\0world')
    expect(event).toHaveProperty('returnValue', true)

    vi.advanceTimersByTime(420)
    await triggerClipboardChange()
    expect(clipboardManager.getLastCopiedSequence()).toBe(sequence)
    expect(account.put).not.toHaveBeenCalled()
  })

  it.each(['win32', 'darwin'] as const)(
    'matches OS-normalized file paths on %s',
    async (platform) => {
      vi.spyOn(os, 'platform').mockReturnValue(platform)
      const sequence = clipboardManager.getLastCopiedSequence()
      const file = path.resolve('plugin-source.txt')
      const observedFile = path.resolve('plugin-normalized.txt')
      existingFilePaths.add(file)
      vi.mocked(readClipboardFilePaths).mockReturnValueOnce([observedFile])
      const event = {}
      inputListeners.get('hide-main-window-paste-file')!(event, file)
      expect(event).toHaveProperty('returnValue', true)
      existingFilePaths.delete(file)

      vi.mocked(hasClipboardFiles).mockReturnValueOnce(true)
      vi.mocked(readClipboardFiles).mockReturnValueOnce([
        { path: observedFile, name: 'plugin-normalized.txt', isDirectory: false }
      ])
      await triggerClipboardChange()
      expect(clipboardManager.getLastCopiedSequence()).toBe(sequence)
      expect(account.put).not.toHaveBeenCalled()
    }
  )

  it('keeps the zero-argument pause fallback', async () => {
    const sequence = clipboardManager.getLastCopiedSequence()
    clipboardManager.temporaryCancelWatch()
    clipboardState.text = 'paused notification'
    vi.advanceTimersByTime(299)
    await triggerClipboardChange()
    expect(clipboardManager.getLastCopiedSequence()).toBe(sequence)

    clipboardState.text = 'user copy after pause'
    vi.advanceTimersByTime(1)
    await triggerClipboardChange()
    expect(clipboardManager.getLastCopiedSequence()).toBe(sequence + 1)
  })

  it('allows a history writeback to re-save an item previously pasted by a plugin', async () => {
    const text = 'existing text from history'
    const hash = computeTextHash(text)
    const doc = { _id: 'CLIPBOARD/existing', type: 'text', content: text, hash }
    account.docs.set(doc._id, doc)
    ;(clipboardManager as any).lastSavedHash = hash
    clipboardManager.suppressNextWriteback(hash, 'text')
    expect(await clipboardManager.writeToClipboard('existing')).toBe(true)

    clipboardState.text = text
    await triggerClipboardChange()
    expect(account.remove).toHaveBeenCalledWith(doc._id)
    expect(account.put).toHaveBeenCalledWith(expect.objectContaining({ content: text, hash }))
  })

  it('preserves pending plugin suppression when a history image write fails to read from disk', async () => {
    vi.mocked(clipboard.writeText).mockImplementationOnce((text) => {
      clipboardState.text = text
    })
    const sequence = clipboardManager.getLastCopiedSequence()
    const event = {}
    inputListeners.get('hide-main-window-paste-text')!(event, 'pending plugin text')
    expect(event).toHaveProperty('returnValue', true)

    // 历史图片文件已丢失导致写回失败，不应清除此前挂起的插件文本自写抑制。
    account.docs.set('CLIPBOARD/missing-image', {
      _id: 'CLIPBOARD/missing-image',
      type: 'image',
      imagePath: '/missing/deleted.png',
      hash: 'missing-image-hash'
    })
    vi.mocked(fs.readFile).mockRejectedValueOnce(new Error('ENOENT'))
    expect(await clipboardManager.writeToClipboard('missing-image')).toBe(false)
    expect(account.docs.has('CLIPBOARD/missing-image')).toBe(true)

    await triggerClipboardChange()
    expect(clipboardManager.getLastCopiedSequence()).toBe(sequence)
    expect(account.put).not.toHaveBeenCalled()
  })
})

describe('clipboard history projection and thumbnail cleanup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('retains more than 1000 items and removes only expired history and its images', async () => {
    const now = Date.now()
    const day = 86_400_000
    for (let i = 0; i < 1010; i++) {
      const _id = 'CLIPBOARD/text-' + i
      account.docs.set(_id, { _id, type: 'text', timestamp: now - 4 * day - i, content: 'needle' })
    }
    for (const age of [1, 181]) {
      const _id = 'CLIPBOARD/image-' + age
      account.docs.set(_id, {
        _id,
        type: 'image',
        timestamp: now - age * day,
        imagePath: age + '.png'
      })
    }
    const cleanup = vi
      .spyOn(ClipboardThumbnailCache.prototype, 'removeThumbnail')
      .mockResolvedValue()
    vi.mocked(fs.stat).mockResolvedValue({ size: 600 * 1024 * 1024 } as never)
    vi.clearAllMocks()
    clipboardState.imageEmpty = false
    clipboardState.text = ''
    clipboardState.pngBuffer = Buffer.from('another image')
    await triggerClipboardChange()

    expect(account.remove).toHaveBeenCalledExactlyOnceWith('CLIPBOARD/image-181')
    expect(fs.stat).not.toHaveBeenCalled()
    expect(fs.unlink).toHaveBeenCalledExactlyOnceWith('181.png')
    expect(cleanup).toHaveBeenCalledExactlyOnceWith('181.png')
    expect(await clipboardManager.search('needle')).toHaveLength(1010)
    expect(
      (await clipboardManager.getHistory(51, 20, undefined, { type: 'text' })).items
    ).toHaveLength(10)
    expect((await clipboardManager.getHistory()).total).toBe(1012)
    expect(account.iterateDocs).toHaveBeenCalledTimes(1)
  })

  it('filters before pagination and invalidates matches on removal and account changes', async () => {
    for (const [id, type, timestamp] of [
      ['other', 'image', 5],
      ['miss', 'text', 4],
      ['new', 'text', 3],
      ['old', 'text', 1]
    ] as const) {
      const _id = 'CLIPBOARD/' + id
      account.docs.set(_id, { _id, type, timestamp, content: id === 'miss' ? 'skip' : 'NEEDLE' })
    }
    const options = { type: 'text' } as const
    const result = await clipboardManager.getHistory(2, 1, 'needle', options)
    expect(result).toMatchObject({ total: 2, type: 'text', items: [{ id: 'old' }] })
    expect(account.allDocs).toHaveBeenCalledExactlyOnceWith(['CLIPBOARD/old'])
    expect(account.get).toHaveBeenCalledTimes(3)
    await clipboardManager.getHistory(1, 1, 'needle', options)
    expect(account.get).toHaveBeenCalledTimes(3)

    await clipboardManager.deleteItem('old')
    expect((await clipboardManager.getHistory(1, 10, 'needle', options)).total).toBe(1)
    expect(await clipboardManager.clear('text')).toBe(2)
    expect((await clipboardManager.getHistory()).total).toBe(1)
    vi.mocked(storageManager.getAccountDb).mockReturnValue(new TestAccount() as never)
    expect((await clipboardManager.getHistory()).total).toBe(0)
  })

  it('preserves the three-argument response and filters full text before projecting summaries', async () => {
    const content = 'a'.repeat(512) + 'needle'
    const large = { _id: 'CLIPBOARD/large', type: 'text', timestamp: 2, content }
    const small = { _id: 'CLIPBOARD/small', type: 'text', timestamp: 1, content: 'needle' }
    account.docs.set(small._id, small)
    account.docs.set(large._id, large)

    const full = await clipboardManager.getHistory(1, 10, 'needle')
    const summary = await clipboardManager.getHistory(1, 10, 'needle', { projection: 'summary' })
    expect(full).toEqual({
      total: 2,
      page: 1,
      pageSize: 10,
      items: [
        { id: 'large', ...large },
        { id: 'small', ...small }
      ]
    })
    expect(summary).toEqual({
      ...full,
      items: [
        {
          id: 'large',
          _id: large._id,
          type: 'text',
          timestamp: 2,
          truncated: true,
          contentLength: content.length
        },
        full.items[1]
      ]
    })
  })

  it('looks up thumbnails lazily by image ID or summary and cleans them with history', async () => {
    const doc = { _id: 'CLIPBOARD/picture', type: 'image', imagePath: path.resolve('picture.png') }
    const imageLookup = vi
      .spyOn(ClipboardThumbnailCache.prototype, 'getImageThumbnail')
      .mockResolvedValue('cached.png')
    const removeThumbnail = vi
      .spyOn(ClipboardThumbnailCache.prototype, 'removeThumbnail')
      .mockResolvedValue(undefined)
    const clearThumbnails = vi
      .spyOn(ClipboardThumbnailCache.prototype, 'clearThumbnails')
      .mockResolvedValue(undefined)

    account.docs.set(doc._id, doc)
    expect((await clipboardManager.getHistory()).items[0]).toEqual({ id: 'picture', ...doc })
    expect(imageLookup).not.toHaveBeenCalled()

    const summary = await clipboardManager.getHistory(1, 10, undefined, { projection: 'summary' })
    expect(summary.items[0]).toHaveProperty('thumbnailPath', 'cached.png')
    await expect(clipboardManager.getImageThumbnail('picture')).resolves.toBe('cached.png')
    expect(imageLookup).toHaveBeenLastCalledWith(doc.imagePath)

    await expect(clipboardManager.deleteItem('picture')).resolves.toBe(true)
    expect(removeThumbnail).toHaveBeenCalledWith(doc.imagePath)

    await clipboardManager.clear('text')
    expect(clearThumbnails).not.toHaveBeenCalled()
    await clipboardManager.clear('image')
    expect(clearThumbnails).toHaveBeenCalledOnce()
  })
})
