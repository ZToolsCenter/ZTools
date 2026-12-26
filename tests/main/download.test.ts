import { createWriteStream } from 'fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchDownload = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ session: { defaultSession: { fetch: fetchDownload } } }))
vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>()
  return { ...fs, createWriteStream: vi.fn(fs.createWriteStream) }
})

import { DownloadCancelledError, downloadFile } from '../../src/main/utils/download'

describe('downloadFile', () => {
  let directory: string
  let dest: string

  beforeEach(async () => {
    fetchDownload.mockReset()
    directory = await mkdtemp(path.join(tmpdir(), 'ztools-download-'))
    dest = path.join(directory, 'package.zip')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('streams chunks to the target and reports progress and redirect handling', async () => {
    const chunks = [Buffer.alloc(128 * 1024, 42), Buffer.alloc(64 * 1024, 16)]
    const totalBytes = chunks[0].length + chunks[1].length
    const body = new ReadableStream<Uint8Array>({
      /**
       * 为测试提供大于文件可写流缓冲区的两个数据块。
       * @param controller 测试流的控制器。
       * @returns 无返回值。
       */
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      }
    })
    fetchDownload.mockResolvedValue(
      new Response(body, { headers: { 'content-length': `${totalBytes}` } })
    )
    const onProgress = vi.fn()

    await downloadFile('https://example.test/package', dest, { onProgress })

    expect(fetchDownload).toHaveBeenCalledWith(
      'https://example.test/package',
      expect.objectContaining({ redirect: 'follow' })
    )
    expect(await readFile(dest)).toEqual(Buffer.concat(chunks))
    expect(await readdir(directory)).toEqual(['package.zip'])
    expect(onProgress.mock.calls.map(([progress]) => progress)).toEqual([
      { receivedBytes: 0, totalBytes, percent: 0 },
      { receivedBytes: chunks[0].length, totalBytes, percent: (2 / 3) * 100 },
      { receivedBytes: totalBytes, totalBytes, percent: 100 },
      { receivedBytes: totalBytes, totalBytes, percent: 100 }
    ])
  })

  it('cancels an active transfer, releases the body and removes the partial file', async () => {
    const abort = new AbortController()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      /**
       * 提供一块数据后保持响应打开，以便观察上游取消。
       * @param controller 测试流的控制器。
       * @returns 无返回值。
       */
      start(controller) {
        controller.enqueue(Uint8Array.of(1, 2, 3))
      },
      cancel
    })
    fetchDownload.mockResolvedValue(new Response(body))
    const onProgress = vi.fn(({ receivedBytes }: { receivedBytes: number }) => {
      if (receivedBytes) abort.abort()
    })

    await expect(
      downloadFile('https://example.test/package', dest, { signal: abort.signal, onProgress })
    ).rejects.toBeInstanceOf(DownloadCancelledError)

    expect(cancel).toHaveBeenCalledOnce()
    expect(onProgress).toHaveBeenLastCalledWith({
      receivedBytes: 3,
      percent: null,
      totalBytes: undefined
    })
    expect(await readdir(directory)).toEqual([])
  })

  it('removes the partial file after a stream error and leaves existing content intact', async () => {
    await writeFile(dest, 'existing file')
    const failure = new Error('network stream interrupted')
    const body = new ReadableStream<Uint8Array>({
      /**
       * 送出第一块数据，再模拟网络在响应未结束时断开。
       * @param controller 测试流的控制器。
       * @returns 无返回值。
       */
      start(controller) {
        controller.enqueue(Uint8Array.of(1, 2, 3))
        setImmediate(() => controller.error(failure))
      }
    })
    fetchDownload.mockResolvedValue(new Response(body))

    await expect(downloadFile('https://example.test/package', dest)).rejects.toBe(failure)
    expect(await readdir(directory)).toEqual(['package.zip'])
    expect(await readFile(dest, 'utf8')).toBe('existing file')
  })

  it('cancels a stalled web stream and removes its partial file on asynchronous ENOSPC', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      /**
       * 送出首块数据后保持响应打开，等待下载方取消。
       * @param controller 测试流的控制器。
       * @returns 无返回值。
       */
      start(controller) {
        controller.enqueue(Uint8Array.of(1, 2, 3))
      },
      cancel
    })
    fetchDownload.mockResolvedValue(new Response(body))
    const failure = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const realFs = await vi.importActual<typeof import('fs')>('fs')
    vi.mocked(createWriteStream).mockImplementationOnce((file) => {
      const output = realFs.createWriteStream(file)
      const write = output._write.bind(output)
      // 先让真实流写入临时文件，再异步将磁盘写入失败传给 pipeline。
      vi.spyOn(output, '_write').mockImplementation((chunk, encoding, callback) => {
        write(chunk, encoding, (error) => setImmediate(() => callback(error ?? failure)))
      })
      return output
    })

    await expect(downloadFile('https://example.test/package', dest)).rejects.toBe(failure)
    expect(cancel).toHaveBeenCalledWith(failure)
    expect(await readdir(directory)).toEqual([])
  })

  it('reports HTTP errors without saving an error body and skips an already aborted request', async () => {
    fetchDownload.mockResolvedValue(new Response('unavailable', { status: 503 }))
    await expect(downloadFile('https://example.test/package', dest)).rejects.toThrow('HTTP 503')
    await expect(
      downloadFile('https://example.test/package', dest, { signal: AbortSignal.abort() })
    ).rejects.toBeInstanceOf(DownloadCancelledError)
    expect(fetchDownload).toHaveBeenCalledOnce()
    expect(await readdir(directory)).toEqual([])
  })
})
