import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getFFmpegPackage, unpackFFmpegPackage } from '../../src/main/core/ffmpegPackage'

// 固定 CRC64 tar.xz：含目标程序、同名干扰文件和无关文本，不要求测试机安装 xz。
const windowsFixture = Buffer.from(
  '/Td6WFoAAATm1rRGBMCwAYAgIQEWAAAAAAAAAPFarqLgD/8AqF0AOpuKquf+iYZ5WS54cRl5A7yFUs9z87o2IAAaHHaTLmuRoScg7PKOJiARgQP+GCJzn25glJh1Jm+cncwGyKpoVzdB3gHTxvgPffF4oG/o1pia/Oj7hTXCCfsR/MDvbVOa99D7e0Qh68/L/NpUI2ezlWWsEOanyteXtmoZLGGgWnqEHxdvKVpPRAhHWBa3NWkF63pwJztxY1yfZhPmyN0MQToFWgCgtx8AAGpzmvFIl+MkAAHMAYAgAAB50wtNscRn+wIAAAAABFla',
  'base64'
)
const fixtureHash = createHash('sha256').update(windowsFixture).digest('hex')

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
    const staging = path.join(root, 'staging')
    const archivePath = path.join(root, 'download')
    const config = getFFmpegPackage('win32', 'x64')
    await fs.mkdir(staging)
    await fs.writeFile(archivePath, windowsFixture)
    const executable = await unpackFFmpegPackage(
      { ...config, sha256: fixtureHash },
      archivePath,
      staging
    )
    expect(executable).toBe(path.join(staging, config.entry!))
    expect(await fs.readFile(executable, 'utf8')).toBe('ffmpeg fixture')
    expect(await fs.readdir(staging)).toEqual(['ffmpeg-8.1.4-win32-x64-gpl'])
  })

  it('拒绝错误摘要和缺少当前架构目标的 Windows 包', async () => {
    const archivePath = path.join(root, 'download')
    const config = getFFmpegPackage('win32', 'arm64')
    await fs.writeFile(archivePath, windowsFixture)
    await expect(unpackFFmpegPackage(config, archivePath, root)).rejects.toThrow('SHA-256')
    await expect(
      unpackFFmpegPackage({ ...config, sha256: fixtureHash }, archivePath, root)
    ).rejects.toThrow('未找到目标可执行文件')
    expect(await fs.readdir(root)).toEqual(['download'])
  })
})
