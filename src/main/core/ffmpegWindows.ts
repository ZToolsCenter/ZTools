import { createReadStream } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { extract } from 'tar'
import { XzReadableStream } from 'xz-decompress'

// Electron 使用 Node 的 Web Streams；库的声明引用了与之略有差异的 DOM 类型。
const XzStream = XzReadableStream as unknown as new (
  source: ReadableStream<Uint8Array>
) => ReadableStream<Uint8Array>

/**
 * 在不依赖 Windows 系统 tar 和 xz 的情况下流式提取指定的可执行文件。
 * @param archivePath 已通过 SHA-256 校验的 tar.xz 文件。
 * @param stagingDir 本次安装的独立暂存目录。
 * @param entryName 当前架构对应的包内路径。
 * @returns 解包完成后的可执行文件路径。
 * @throws 解码、写盘失败或没有找到目标文件时抛错。
 */
export async function extractWindowsFFmpeg(
  archivePath: string,
  stagingDir: string,
  entryName: string
): Promise<string> {
  // 只允许精确匹配的普通文件落盘，不处理链接和包内的其他程序。
  let found = false
  const unpack = extract({
    cwd: stagingDir,
    strict: true,
    filter: (name, entry) => {
      if (name !== entryName || !('type' in entry) || entry.type !== 'File') return false
      found = true
      return true
    }
  })

  // 限制排队的输入块数，避免 Web Stream 按块数套用文件流的字节水位。
  const source = createReadStream(archivePath)
  try {
    const input = Readable.toWeb(source, { strategy: { highWaterMark: 1 } })
    await pipeline(Readable.fromWeb(new XzStream(input)), unpack)
  } finally {
    // XZ 结束标记或解码异常可能先于源文件的 EOF。
    source.destroy()
  }
  if (!found) throw new Error('FFmpeg 安装包中未找到目标可执行文件')
  return path.join(stagingDir, entryName)
}
