import { randomUUID } from 'crypto'
import { session } from 'electron'
import { createWriteStream } from 'fs'
import { rename, rm } from 'fs/promises'
import path from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'

export interface DownloadProgress {
  receivedBytes: number
  totalBytes?: number
  percent: number | null
}

export interface DownloadFileOptions {
  signal?: AbortSignal
  onProgress?: (progress: DownloadProgress) => void
}

export class DownloadCancelledError extends Error {
  /**
   * 创建供调用方识别的下载取消错误。
   * @returns 下载取消错误实例。
   */
  constructor() {
    super('下载已取消')
    this.name = 'DownloadCancelledError'
  }
}

const DOWNLOAD_HEADERS = {
  'cache-control': 'no-cache, no-store, must-revalidate',
  pragma: 'no-cache',
  expires: '0',
  accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
  'accept-encoding': 'gzip, deflate, br, zstd',
  'accept-language': 'zh-CN,zh;q=0.9',
  priority: 'u=0, i',
  'sec-ch-ua': '"Chromium";v="142", "Microsoft Edge";v="142", "Not_A Brand";v="99"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"macOS"',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
  'sec-fetch-user': '?1',
  'upgrade-insecure-requests': '1',
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0'
}

/**
 * 使用默认会话流式下载文件，并在完整写入后发布到目标路径。
 * @param url 允许自动重定向的下载地址。
 * @param filePath 最终文件路径，父目录须已存在。
 * @param options 下载进度回调和可选的取消信号。
 * @returns 文件发布完成后结束的 Promise。
 * @throws 下载被取消、响应无效或文件写入失败时抛出错误。
 */
export async function downloadFile(
  url: string,
  filePath: string,
  options: DownloadFileOptions = {}
): Promise<void> {
  const { signal, onProgress } = options
  if (signal?.aborted) throw new DownloadCancelledError()

  const tempPath = path.join(path.dirname(filePath), `.download-${randomUUID()}.part`)
  let writing = false
  try {
    // 使用应用配置的代理，保留 Chromium 的自动重定向行为。
    const response = await session.defaultSession.fetch(url, {
      headers: DOWNLOAD_HEADERS,
      redirect: 'follow',
      signal
    })
    const body = response.body
    if (response.status !== 200 || !body) {
      await body?.cancel().catch(() => undefined)
      throw new Error(`下载失败: HTTP ${response.status}`)
    }

    const contentLength = response.headers.get('content-length')
    const parsedLength = contentLength ? Number(contentLength) : NaN
    const totalBytes = Number.isFinite(parsedLength) ? parsedLength : undefined
    const hasPercent = totalBytes !== undefined && totalBytes > 0
    let receivedBytes = 0

    const progress = new Transform({
      /**
       * 转发下载数据，并报告当前进度。
       * @param chunk 最新收到的数据。
       * @param _encoding 数据块编码，由流接口传入。
       * @param callback 释放当前块的回调。
       * @returns 无返回值。
       */
      transform(chunk: Buffer, _encoding, callback) {
        receivedBytes += chunk.length
        try {
          onProgress?.({
            receivedBytes,
            totalBytes,
            percent: hasPercent ? Math.min(100, (receivedBytes / totalBytes) * 100) : null
          })
        } catch (error) {
          // 把回调异常交给 pipeline，确保它清理上下游。
          callback(error instanceof Error ? error : new Error(String(error)))
          return
        }
        callback(null, chunk)
      }
    })

    // 启动 pipeline 前先报告初始进度，失败时释放尚未交给 pipeline 的响应体。
    try {
      onProgress?.({ receivedBytes, totalBytes, percent: hasPercent ? 0 : null })
    } catch (error) {
      await body.cancel().catch(() => undefined)
      throw error
    }

    // 通过 Node 流传递背压，写盘失败时也能取消等待下一块数据的响应体。
    writing = true
    const source = Readable.fromWeb(body as import('node:stream/web').ReadableStream)
    await pipeline(source, progress, createWriteStream(tempPath), { signal })

    // 完整写入并确认未取消后才发布目标文件。
    onProgress?.({ receivedBytes, totalBytes, percent: hasPercent ? 100 : null })
    signal?.throwIfAborted()
    await rename(tempPath, filePath)
  } catch (error) {
    // 等 pipeline 关闭文件后再移除本次下载的临时文件，保留已有目标文件。
    if (writing) {
      await rm(tempPath, { force: true }).catch((cleanupError) => {
        console.warn('[Download] 清理下载临时文件失败:', cleanupError)
      })
    }
    if (signal?.aborted) throw new DownloadCancelledError()
    throw error
  }
}
