import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { is } from '@electron-toolkit/utils'

const { createFromBuffer, readFile, stat, realpath } = vi.hoisted(() => ({
  createFromBuffer: vi.fn<
    () => { isEmpty: () => boolean; getSize?: () => object; toBitmap?: () => Buffer }
  >(() => ({ isEmpty: () => true })),
  readFile: vi.fn(),
  stat: vi.fn(),
  realpath: vi.fn(async (p: string) => p)
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => path.resolve('ZTools dev') },
  ipcMain: {},
  nativeImage: { createFromBuffer }
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('fs/promises', () => ({ default: { readFile, stat, realpath } }))

import { analyzeImage } from '../../src/main/api/shared/imageAnalysis'

/**
 * 生成具有不同字节内容的图片输入。
 * @param index 用于区分图片内容的数字。
 * @returns 图片分析入口支持的 Data URL。
 */
function image(index: number): string {
  return `data:image/png;base64,${Buffer.from(String(index)).toString('base64')}`
}

describe('Vite shared icons', () => {
  const icon = path.resolve('ZTools dev', 'src/shared/assets/icons/ztools-logo.png')
  const source = '/@fs/' + encodeURI(icon.replaceAll('\\', '/').replace(/^\//, ''))

  afterEach(() => {
    is.dev = false
    vi.clearAllMocks()
  })

  it('analyzes a development icon once across Vite URLs and the native path', async () => {
    is.dev = true
    stat.mockResolvedValueOnce({ mtimeMs: 1, size: 4 })
    stat.mockResolvedValueOnce({ mtimeMs: 1, size: 4 })
    stat.mockResolvedValueOnce({ mtimeMs: 1, size: 4 })
    readFile.mockResolvedValueOnce(Buffer.from('logo'))
    const result = await analyzeImage(source + '?t=42#logo')
    expect(await analyzeImage(source)).toBe(result)
    expect(await analyzeImage(icon)).toBe(result)
    expect(readFile).toHaveBeenCalledExactlyOnceWith(icon)
    expect(createFromBuffer).toHaveBeenCalledTimes(1)
  })

  it('never probes arbitrary Vite paths or resolves Vite URLs in production', async () => {
    await analyzeImage(source)
    is.dev = true
    await analyzeImage('/@fs/E:/other/src/shared/assets/icons/ztools-logo.png')
    await analyzeImage(source.replace('icons/', 'icons/%2e%2e/'))
    await analyzeImage(source.replace('logo.png', 'logo.txt'))
    expect(realpath).not.toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalled()
  })

  it('rejects a shared icon symlink whose target is outside the directory', async () => {
    is.dev = true
    realpath
      .mockResolvedValueOnce(path.dirname(icon))
      .mockResolvedValueOnce(path.resolve('out.png'))
    expect((await analyzeImage(source)).needsAdaptation).toBe(false)
    expect(readFile).not.toHaveBeenCalled()
  })
})

describe('image analysis cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('evicts the least recently used result when the cache reaches 512 entries', async () => {
    for (let index = 0; index < 512; index++) await analyzeImage(image(index))
    expect(createFromBuffer).toHaveBeenCalledTimes(512)

    await analyzeImage(image(0))
    await analyzeImage(image(512))
    await analyzeImage(image(0))
    expect(createFromBuffer).toHaveBeenCalledTimes(513)

    await analyzeImage(image(1))
    expect(createFromBuffer).toHaveBeenCalledTimes(514)
  })

  it('skips repeat reads across local path aliases and invalidates on mtime, size, or inode changes', async () => {
    const filePath = path.resolve('metadata-icon.png')
    stat.mockResolvedValueOnce({ mtimeMs: 20, ctimeMs: 20, size: 4, dev: 1, ino: 100 })
    stat.mockResolvedValueOnce({ mtimeMs: 20, ctimeMs: 20, size: 4, dev: 1, ino: 100 })
    stat.mockResolvedValueOnce({ mtimeMs: 21, ctimeMs: 21, size: 4, dev: 1, ino: 100 })
    stat.mockResolvedValueOnce({ mtimeMs: 21, ctimeMs: 21, size: 5, dev: 1, ino: 100 })
    // 同 mtime 与 size 但文件已被替换为新 inode 时，仍必须重新读取分析。
    stat.mockResolvedValueOnce({ mtimeMs: 21, ctimeMs: 21, size: 5, dev: 1, ino: 101 })
    readFile.mockResolvedValueOnce(Buffer.from('icon'))
    readFile.mockResolvedValueOnce(Buffer.from('next'))
    readFile.mockResolvedValueOnce(Buffer.from('extra'))
    readFile.mockResolvedValueOnce(Buffer.from('repla'))

    const initial = await analyzeImage(filePath)
    expect(await analyzeImage(pathToFileURL(filePath).href)).toBe(initial)
    expect(readFile).toHaveBeenCalledExactlyOnceWith(filePath)
    expect(createFromBuffer).toHaveBeenCalledTimes(1)

    // 分别改变时间、长度与 inode，验证任一文件身份属性变化都会触发重新读取。
    expect(await analyzeImage(filePath)).not.toBe(initial)
    expect(readFile).toHaveBeenCalledTimes(2)
    await analyzeImage(filePath)
    expect(readFile).toHaveBeenCalledTimes(3)
    await analyzeImage(filePath)
    expect(readFile).toHaveBeenCalledTimes(4)
    expect(createFromBuffer).toHaveBeenCalledTimes(4)
  })

  it('shares one file read and bitmap conversion across parallel requests for the same source', async () => {
    const filePath = path.resolve('concurrent-icon.png')
    const read = Promise.withResolvers<Buffer>()
    const toBitmap = vi.fn(() => Buffer.alloc(4))
    stat.mockResolvedValueOnce({ mtimeMs: 30, size: 8 })
    readFile.mockReturnValueOnce(read.promise)
    createFromBuffer.mockReturnValueOnce({
      isEmpty: () => false,
      getSize: () => ({ width: 1, height: 1 }),
      toBitmap
    })

    const results = Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        analyzeImage(index % 2 ? filePath : pathToFileURL(filePath).href)
      )
    )
    try {
      await vi.waitFor(() => expect(readFile).toHaveBeenCalledExactlyOnceWith(filePath))
      expect(stat).toHaveBeenCalledExactlyOnceWith(filePath)
    } finally {
      read.resolve(Buffer.from('parallel'))
      await results
    }
    expect(toBitmap).toHaveBeenCalledTimes(1)
  })

  it('preserves raw symlink traversal path for fs calls and shares cache across realpath aliases', async () => {
    const symlinkPath = path.join(path.resolve('root'), 'link', '..', 'icon.png')
    const rawSymlinkPath = `${path.resolve('root')}${path.sep}link${path.sep}..${path.sep}icon.png`
    const realTarget = path.resolve('real-target', 'icon.png')
    // 确认测试输入保留了未折叠的 link/.. 结构。
    expect(rawSymlinkPath).not.toBe(symlinkPath)
    realpath.mockResolvedValue(realTarget)
    stat.mockResolvedValue({ mtimeMs: 50, ctimeMs: 50, size: 6, dev: 2, ino: 202 })
    readFile.mockResolvedValueOnce(Buffer.from('target'))

    const first = await analyzeImage(rawSymlinkPath)
    // fs.readFile 与 fs.stat 必须收到原始未折叠路径，不破坏符号链接 + .. 的文件系统解析语义。
    expect(readFile).toHaveBeenCalledExactlyOnceWith(rawSymlinkPath)
    expect(stat).toHaveBeenCalledWith(rawSymlinkPath)

    // 通过真实路径再次访问时，命中同一 realpath 缓存且不再重复读盘。
    expect(await analyzeImage(realTarget)).toBe(first)
    expect(readFile).toHaveBeenCalledTimes(1)
  })
})
