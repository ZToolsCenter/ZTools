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
  storageManager: { getAccountDb: vi.fn(() => ({ iterateDocs: () => [] })) }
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
import databaseAPI from '../../src/main/api/shared/database'
import { ClipboardHistoryIndex } from '../../src/main/managers/clipboard/historyIndex'
import {
  computeBufferHash,
  computeFilePathsHash,
  computeTextHash
} from '../../src/main/managers/clipboard/writebackGuard'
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

describe('Windows clipboard screenshots', () => {
  const picture = { path: path.resolve('QQ截图.PNG'), name: 'QQ截图.PNG', isDirectory: false }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(os, 'platform').mockReturnValue('win32')
    clipboardState.imageEmpty = false
    clipboardState.text = picture.path
    clipboardState.pngBuffer = Buffer.from('screenshot')
    vi.mocked(readClipboardFiles).mockReturnValue([picture])
  })

  afterEach(() => {
    vi.mocked(readClipboardFiles).mockReturnValue([])
    vi.restoreAllMocks()
  })

  it('uses the bitmap when a screenshot also advertises its temporary file', async () => {
    expect(await triggerClipboardChange()).toBe('image')
    expect(readClipboardFiles).toHaveBeenCalledOnce()
    expect(clipboard.readImage).toHaveBeenCalledOnce()
    expect(account.put).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'image', hash: computeBufferHash(clipboardState.pngBuffer) })
    )
    expect(fs.writeFile).toHaveBeenCalledWith(expect.any(String), clipboardState.pngBuffer)
  })

  it('keeps Explorer image files without a bitmap in file history', async () => {
    clipboardState.imageEmpty = true
    expect(await triggerClipboardChange()).toBe('file')
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it('keeps directories, non-images and multi-selection as files even with a bitmap', async () => {
    for (const files of [
      [{ ...picture, isDirectory: true }],
      [{ ...picture, name: 'a.txt', path: path.resolve('a.txt') }],
      [picture, { ...picture, path: path.resolve('second.jpg') }]
    ]) {
      vi.mocked(readClipboardFiles).mockReturnValueOnce(files)
      expect(await triggerClipboardChange()).toBe('file')
    }
    expect(clipboard.readImage).not.toHaveBeenCalled()
  })

  it.each(['image', 'file'] as const)(
    'consumes a dual-format %s writeback only once',
    async (type) => {
      const hash =
        type === 'image'
          ? computeBufferHash(clipboardState.pngBuffer)
          : computeFilePathsHash([picture.path])
      const sequence = clipboardManager.getLastCopiedSequence()
      clipboardManager.suppressNextWriteback(hash, type)
      await triggerClipboardChange()
      expect(clipboardManager.getLastCopiedSequence()).toBe(sequence)
      expect(fs.writeFile).not.toHaveBeenCalled()
      expect(account.put).not.toHaveBeenCalled()

      // 同一画面的下一次真实复制仍应正常记录。
      expect(await triggerClipboardChange()).toBe('image')
      expect(account.put).toHaveBeenCalledOnce()
    }
  )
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
    const doc = {
      _id: 'CLIPBOARD/existing',
      type: 'text',
      content: text,
      hash,
      timestamp: Date.now()
    }
    account.docs.set(doc._id, doc)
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

describe('clipboard history deduplication and retention', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clipboardState.imageEmpty = true
    clipboardState.text = ''
    clipboardState.pngBuffer = Buffer.from('same picture')
  })

  afterEach(() => {
    clipboardManager.updateConfig({ retentionDays: 180 })
    vi.restoreAllMocks()
  })

  it('restores the newest hash before monitoring and isolates it by account', async () => {
    const now = Date.now()
    const hash = computeTextHash('latest')
    account.docs.set('CLIPBOARD/older', {
      _id: 'CLIPBOARD/older',
      type: 'text',
      timestamp: now - 1,
      hash: computeTextHash('older')
    })
    account.docs.set('CLIPBOARD/latest', {
      _id: 'CLIPBOARD/latest',
      type: 'text',
      timestamp: now,
      hash
    })
    await (clipboardManager as any).init()
    expect((clipboardManager as any).lastSavedKey).toBe(`text:${hash}`)
    clipboardState.text = 'latest'
    await triggerClipboardChange()
    expect(account.put).not.toHaveBeenCalled()
    expect(account.remove).not.toHaveBeenCalled()

    // 新账号首次复制相同内容时不受旧账号的连续去重状态影响。
    const other = new TestAccount()
    vi.mocked(storageManager.getAccountDb).mockReturnValue(other as never)
    await triggerClipboardChange()
    expect(other.put).toHaveBeenCalledOnce()
  })

  it('moves a repeated text to the front and permits copying again after deletion', async () => {
    for (const text of ['A', 'B', 'A', 'A']) {
      clipboardState.text = text
      await triggerClipboardChange()
    }
    const { items } = await clipboardManager.getHistory()
    expect(items.map((item) => item.content)).toEqual(['A', 'B'])
    expect(account.put).toHaveBeenCalledTimes(3)
    expect(account.remove).toHaveBeenCalledExactlyOnceWith(account.put.mock.calls[0][0]._id)
    expect(account.iterateDocs).toHaveBeenCalledOnce()
    await clipboardManager.deleteItem(items[0].id)
    await triggerClipboardChange()
    expect(account.put).toHaveBeenCalledTimes(4)
  })

  it('writes once for overlapping image notifications and cleans all previous copies', async () => {
    const now = Date.now()
    const hash = computeBufferHash(clipboardState.pngBuffer)
    const cleanup = vi
      .spyOn(ClipboardThumbnailCache.prototype, 'removeThumbnail')
      .mockResolvedValue()
    for (const name of ['one', 'two']) {
      const _id = 'CLIPBOARD/' + name
      account.docs.set(_id, {
        _id,
        type: 'image',
        timestamp: now - 1,
        hash,
        imagePath: name + '.png'
      })
    }
    clipboardState.text = 'intervening text'
    await triggerClipboardChange()
    clipboardState.text = ''
    clipboardState.imageEmpty = false
    await Promise.all([triggerClipboardChange(), triggerClipboardChange()])
    expect(fs.writeFile).toHaveBeenCalledOnce()
    expect(fs.unlink).toHaveBeenCalledTimes(2)
    for (const file of ['one.png', 'two.png']) {
      expect(fs.unlink).toHaveBeenCalledWith(file)
      expect(cleanup).toHaveBeenCalledWith(file)
    }
    const { items } = await clipboardManager.getHistory()
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ type: 'image', hash, imagePath: expect.any(String) })
    expect(items[0]).not.toHaveProperty('imageBuffer')
  })

  it('keeps the old image and rolls back only the new file if the database rejects a replacement', async () => {
    clipboardState.imageEmpty = false
    await triggerClipboardChange()
    const original = account.put.mock.calls[0][0]
    clipboardState.imageEmpty = true
    clipboardState.text = 'B'
    await triggerClipboardChange()
    clipboardState.imageEmpty = false
    clipboardState.text = ''
    account.put.mockReturnValueOnce({ ok: false })
    await triggerClipboardChange()
    expect(account.docs.get(original._id)).toEqual(original)
    expect(fs.unlink).toHaveBeenCalledExactlyOnceWith(vi.mocked(fs.writeFile).mock.calls[1][0])
    expect(fs.unlink).not.toHaveBeenCalledWith(original.imagePath)
  })

  it('preserves the original if a history writeback has no monitor notification', async () => {
    clipboardState.text = 'keep me'
    await triggerClipboardChange()
    const [original] = (await clipboardManager.getHistory()).items
    clipboardState.text = 'different'
    expect(await clipboardManager.writeToClipboard(original.id)).toBe(true)
    expect((await clipboardManager.getHistory()).items).toEqual([original])
  })

  it('ignores invalid startup and runtime retention without dropping valid history', async () => {
    const now = Date.now()
    const day = 86_400_000
    clipboardManager.updateConfig({ retentionDays: 3 })
    vi.mocked(databaseAPI.dbGet).mockReturnValueOnce({ clipboardRetentionDays: 0 })
    for (const age of [2, 4]) {
      const _id = 'CLIPBOARD/day-' + age
      account.docs.set(_id, { _id, type: 'text', timestamp: now - age * day })
    }
    await (clipboardManager as any).init()
    for (const retentionDays of [0, -1, 0.5, NaN, Infinity]) {
      clipboardManager.updateConfig({ retentionDays })
      expect((clipboardManager as any).config.retentionDays).toBe(3)
    }
    clipboardState.text = 'new'
    await triggerClipboardChange()
    expect(account.remove).toHaveBeenCalledExactlyOnceWith('CLIPBOARD/day-4')
  })

  it('keeps the rest of the page searchable when older fields are malformed', async () => {
    account.docs.set('CLIPBOARD/broken', {
      _id: 'CLIPBOARD/broken',
      type: 'file',
      files: {},
      content: 42
    })
    account.docs.set('CLIPBOARD/valid', {
      _id: 'CLIPBOARD/valid',
      type: 'text',
      content: 'searchable'
    })
    expect((await clipboardManager.getHistory()).total).toBe(2)
    expect(await clipboardManager.search('searchable')).toMatchObject([{ id: 'valid' }])
  })

  it('preserves valid entries alongside malformed documents and guards the expiry boundary', () => {
    account.docs.set('bad', {} as DbDoc)
    for (const timestamp of [0, -1, NaN, 99, 100]) {
      const _id = 'CLIPBOARD/' + timestamp
      account.docs.set(_id, { _id, type: 'text', timestamp })
    }
    const index = new ClipboardHistoryIndex(account as never)
    expect(index.query()).toHaveLength(5)
    expect(index.expiredIds(NaN)).toEqual([])
    expect(index.expiredIds(Infinity)).toEqual([])
    expect(index.expiredIds(100)).toEqual(['99'])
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

describe('剪贴板历史类型隔离与写入顺序', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clipboardState.imageEmpty = true
    clipboardState.text = ''
    clipboardState.pngBuffer = Buffer.from('bitmap')
    vi.mocked(hasClipboardFiles).mockReturnValue(false)
    vi.mocked(readClipboardFiles).mockReturnValue([])
    clipboardManager.updateConfig({ maxImageSize: 1024 })
  })

  afterEach(() => {
    clipboardManager.updateConfig({ maxImageSize: 10 * 1024 * 1024 })
    vi.restoreAllMocks()
  })

  it.each([true, false])('文件和相同路径的文本应独立保存（连续复制 %s）', async (consecutive) => {
    const filePath = path.resolve('sample.txt')
    vi.mocked(hasClipboardFiles).mockReturnValueOnce(true)
    vi.mocked(readClipboardFiles).mockReturnValueOnce([
      { path: filePath, name: 'sample.txt', isDirectory: false }
    ])
    await triggerClipboardChange()
    if (!consecutive) {
      clipboardState.text = 'other'
      await triggerClipboardChange()
    }
    clipboardState.text = filePath
    await triggerClipboardChange()
    const { items } = await clipboardManager.getHistory()
    expect(items[0]).toMatchObject({ type: 'text', content: filePath })
    expect(items.at(-1)).toMatchObject({ type: 'file', hash: items[0].hash })
  })

  it('收紧图片大小限制后再复制同图，不应以占位记录替换已保存的原图', async () => {
    const cleanup = vi
      .spyOn(ClipboardThumbnailCache.prototype, 'removeThumbnail')
      .mockResolvedValue()
    clipboardState.imageEmpty = false
    await triggerClipboardChange()
    const [original] = (await clipboardManager.getHistory()).items
    expect(original.imagePath).toBeTruthy()
    clipboardState.imageEmpty = true
    clipboardState.text = 'other'
    await triggerClipboardChange()
    clipboardManager.updateConfig({ maxImageSize: 4 })
    clipboardState.imageEmpty = false
    clipboardState.text = ''
    await triggerClipboardChange()

    const { items } = await clipboardManager.getHistory()
    expect(items.filter((item) => item.type === 'image')).toEqual([original])
    expect(fs.unlink).not.toHaveBeenCalledWith(original.imagePath)
    expect(cleanup).not.toHaveBeenCalled()
  })

  it('放宽大小限制后连续复制同一张图，可以用原图替换占位记录', async () => {
    clipboardManager.updateConfig({ maxImageSize: 4 })
    clipboardState.imageEmpty = false
    await triggerClipboardChange()
    expect((await clipboardManager.getHistory()).items[0].imagePath).toBeUndefined()
    clipboardManager.updateConfig({ maxImageSize: 1024 })
    await triggerClipboardChange()
    expect((await clipboardManager.getHistory()).items).toMatchObject([
      { type: 'image', imagePath: expect.any(String) }
    ])
  })

  it('清空文本历史覆盖已入队的文本，并保留随后复制的文本和其他类型', async () => {
    // 模拟图片写入延迟，清空和后一次复制均发生在图片写入完成之前。
    const gate = Promise.withResolvers<void>()
    vi.mocked(fs.writeFile).mockReturnValueOnce(gate.promise)
    clipboardState.imageEmpty = false
    const image = triggerClipboardChange()
    await Promise.resolve()
    expect(fs.writeFile).toHaveBeenCalledOnce()
    clipboardState.imageEmpty = true
    clipboardState.text = 'before'
    const before = triggerClipboardChange()
    const cleared = clipboardManager.clear('text')
    clipboardState.text = 'after'
    const after = triggerClipboardChange()
    gate.resolve()
    await Promise.all([image, before, cleared, after])
    expect(await cleared).toBe(1)
    expect((await clipboardManager.getHistory()).items).toMatchObject([
      { type: 'text', content: 'after' },
      { type: 'image' }
    ])
  })
})
