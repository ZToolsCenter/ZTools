import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getFFmpegPackage, unpackFFmpegPackage } from '../../src/main/core/ffmpegPackage'

describe('FFmpeg 二进制镜像', () => {
  let root: string

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-ffmpeg-package-'))
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it.each([
    ['win32', 'x64', '/ffmpeg-8.1.4-win32-x64-gpl.tar.xz'],
    ['win32', 'arm64', '/ffmpeg-8.1.4-win32-arm64-gpl.tar.xz'],
    ['darwin', 'x64', '/ffmpeg-darwin-x64.gz'],
    ['darwin', 'arm64', '/ffmpeg-darwin-arm64.gz']
  ] as const)('从 npmmirror 选择 %s %s 的固定版本', (platform, arch, suffix) => {
    const { url, sha256 } = getFFmpegPackage(platform, arch)
    expect(new URL(url).origin).toBe('https://registry.npmmirror.com')
    expect(url.endsWith(suffix)).toBe(true)
    expect(sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it('解开 macOS 的 gzip 文件，校验不通过时拒绝安装', async () => {
    const archivePath = path.join(root, 'download')
    const content = Buffer.from('ffmpeg fixture')
    const compressed = gzipSync(content)
    const sha256 = createHash('sha256').update(compressed).digest('hex')
    await fs.writeFile(archivePath, compressed)
    const config = getFFmpegPackage('darwin', 'arm64')
    await expect(unpackFFmpegPackage(config, archivePath, root)).rejects.toThrow('SHA-256')
    expect(await fs.readdir(root)).toEqual(['download'])
    const executable = await unpackFFmpegPackage({ ...config, sha256 }, archivePath, root)
    expect(await fs.readFile(executable)).toEqual(content)
  })

  it('从 Windows tar.xz 只提取 bin/ffmpeg.exe', async () => {
    const source = path.join(root, 'source')
    const staging = path.join(root, 'staging')
    const archivePath = path.join(root, 'download')
    const config = getFFmpegPackage('win32', 'x64')
    const entry = config.entry!
    await fs.mkdir(path.dirname(path.join(source, entry)), { recursive: true })
    await fs.mkdir(staging)
    await fs.writeFile(path.join(source, entry), 'ffmpeg fixture')
    await fs.writeFile(path.join(source, 'unrelated.txt'), 'saved in archive')
    execFileSync('tar', ['-cJf', archivePath, '-C', source, entry, 'unrelated.txt'])
    const sha256 = createHash('sha256')
      .update(await fs.readFile(archivePath))
      .digest('hex')
    const executable = await unpackFFmpegPackage({ ...config, sha256 }, archivePath, staging)
    expect(await fs.readFile(executable, 'utf8')).toBe('ffmpeg fixture')
    await expect(fs.stat(path.join(staging, 'unrelated.txt'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })
})
