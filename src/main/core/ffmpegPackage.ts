import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { createGunzip } from 'node:zlib'

export interface FFmpegPackage {
  url: string
  sha256: string
  // Windows tar.xz 包内的相对路径；macOS gzip 解开后就是二进制。
  entry?: string
}

const MIRROR = 'https://registry.npmmirror.com/-/binary'
const WINDOWS = 'ffmpeg-builds/v8.1.4/ffmpeg-8.1.4'
const MACOS = 'ffmpeg-static/b6.1.1/ffmpeg-darwin'
const PACKAGES: Record<string, FFmpegPackage> = {
  'win32-x64': {
    url: `${MIRROR}/${WINDOWS}-win32-x64-gpl.tar.xz`,
    sha256: '49f168d1eccbc27d46fb16190b6372b3e0087da4e76ff207088f77ed78a8fa06',
    entry: 'ffmpeg-8.1.4-win32-x64-gpl/bin/ffmpeg.exe'
  },
  'win32-arm64': {
    url: `${MIRROR}/${WINDOWS}-win32-arm64-gpl.tar.xz`,
    sha256: '9f00a5ffb5d6fa01339372b80614f9976f57bf9a8b6fb74c018038f4d2a1035d',
    entry: 'ffmpeg-8.1.4-win32-arm64-gpl/bin/ffmpeg.exe'
  },
  'darwin-x64': {
    url: `${MIRROR}/${MACOS}-x64.gz`,
    sha256: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106'
  },
  'darwin-arm64': {
    url: `${MIRROR}/${MACOS}-arm64.gz`,
    sha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa'
  }
}

const execFileAsync = promisify(execFile)

/**
 * 为当前平台选择预先核对过 SHA-256 的镜像文件。
 * @param platform 系统平台，默认取当前进程。
 * @param arch 系统架构，默认取当前进程。
 * @returns 此平台的镜像包。
 * @throws 当前平台尚无自动下载包时抛出错误。
 */
export function getFFmpegPackage(platform = process.platform, arch = process.arch): FFmpegPackage {
  const key = `${platform}-${arch}`
  const archive = PACKAGES[key]
  if (!archive) throw new Error(`不支持自动下载 FFmpeg 的平台：${key}`)
  return archive
}

/**
 * 核对并解开 FFmpeg 安装包，返回暂存目录内的二进制路径。
 * @param archive 下载文件对应的配置。
 * @param archivePath 已下载的压缩包路径。
 * @param stagingDir 本次安装专用的暂存目录。
 * @returns 待运行验证的 FFmpeg 二进制路径。
 * @throws 完整性检查或解包失败时抛出错误。
 */
export async function unpackFFmpegPackage(
  archive: FFmpegPackage,
  archivePath: string,
  stagingDir: string
): Promise<string> {
  // 对照上游发布摘要核验下载内容，再交给解包器。
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(archivePath)) hash.update(chunk)
  if (hash.digest('hex') !== archive.sha256) {
    throw new Error('FFmpeg 下载文件 SHA-256 校验失败')
  }

  if (archive.entry) {
    // Windows 10 自带的 tar 支持 xz，只提取固定包内的 FFmpeg 文件。
    const tar =
      process.platform === 'win32'
        ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar'
    await execFileAsync(tar, ['-xf', archivePath, '-C', stagingDir, archive.entry], {
      windowsHide: true
    })
    return path.join(stagingDir, archive.entry)
  }

  const executable = path.join(stagingDir, 'ffmpeg')
  await pipeline(createReadStream(archivePath), createGunzip(), createWriteStream(executable))
  return executable
}
