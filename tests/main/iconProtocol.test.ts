import { promises as fs } from 'fs'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getPath, extractNative, extractSetting, readShortcutLink, isTrashQuerySupported } =
  vi.hoisted(() => ({
    getPath: vi.fn<() => string>(),
    extractNative: vi.fn<(source: string) => Promise<Buffer | null>>(),
    extractSetting: vi.fn<(source: string) => Promise<Buffer | null>>(),
    readShortcutLink:
      vi.fn<(shortcutPath: string) => { target: string; icon?: string; iconIndex?: number }>(),
    isTrashQuerySupported: vi.fn<() => boolean>(() => true)
  }))

const mockExecFile = vi.hoisted(() => vi.fn())
vi.mock('child_process', () => ({ execFile: mockExecFile }))
vi.mock('electron', () => ({
  app: { getPath },
  protocol: {},
  shell: { readShortcutLink }
}))
vi.mock('../../src/main/core/native/index', () => ({
  IconExtractor: { getFileIcon: extractNative },
  TrashManager: { isQuerySupported: isTrashQuerySupported },
  WindowsSettingsNative: { getIcon: extractSetting }
}))

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDX8AAAAASUVORK5CYII=',
  'base64'
)
const dataUrl = `data:image/png;base64,${png.toString('base64')}`
let dataRoot: string

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!

/**
 * 从全新的模块状态载入图标协议，并保持模拟平台至当前测试结束（由 afterEach 恢复）。
 * @param platform 队列初始化及后续请求期使用的平台。
 * @returns 图标协议模块。
 */
async function loadIconProtocol(
  platform = originalPlatformDescriptor.value as NodeJS.Platform
): Promise<typeof import('../../src/main/core/iconProtocol')> {
  vi.resetModules()
  Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: platform })
  return await import('../../src/main/core/iconProtocol')
}

/**
 * 读取磁盘缓存目录中已正式发布的 40 位十六进制 PNG 文件名。
 * @param directory 磁盘缓存目录。
 * @returns 已发布的 PNG 文件名列表。
 */
async function listPublishedPngs(directory: string): Promise<string[]> {
  const names = await readdir(directory).catch(() => [] as string[])
  return names.filter((name) => /^[0-9a-f]{40}\.png$/.test(name))
}

/**
 * 利用模拟会话获取真实的协议请求处理器。
 * @param register 图标协议注册入口。
 * @returns 将路径编码为协议地址并执行请求的函数。
 */
function createProtocolRequest(
  register: (session: Electron.Session) => void
): (source: string) => Promise<Response> {
  const handle = vi.fn<(scheme: string, handler: (request: Request) => Promise<Response>) => void>()
  register({ protocol: { isProtocolHandled: () => false, handle } } as unknown as Electron.Session)
  const handler = handle.mock.calls[0][1]
  return (source) => handler(new Request(`ztools-icon://${encodeURIComponent(source)}`))
}

describe('icon protocol', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    vi.stubEnv('ZTOOLS_WIN_ICON_CONCURRENCY', undefined)
    vi.stubEnv('ZTOOLS_E2E', undefined)
    dataRoot = await mkdtemp(path.join(tmpdir(), 'ztools-icon-protocol-'))
    getPath.mockImplementation(() => {
      throw new Error('Electron userData is unavailable')
    })
    isTrashQuerySupported.mockReturnValue(true)
    extractNative.mockResolvedValue(png)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    Object.defineProperty(process, 'platform', originalPlatformDescriptor)
    await rm(dataRoot, { recursive: true, force: true })
  })

  it('shares one extraction across ten concurrent protocol and base64 requests', async () => {
    const { getFileIconAsBase64, registerIconProtocolForSession, getIconCacheStats } =
      await loadIconProtocol()
    const request = createProtocolRequest(registerIconProtocolForSession)
    const source = path.join(dataRoot, 'sample.exe')
    const results = await Promise.all([
      ...Array.from({ length: 5 }, () => request(source)),
      ...Array.from({ length: 5 }, () => getFileIconAsBase64(source))
    ])

    for (const result of results) {
      if (typeof result === 'string') expect(result).toBe(dataUrl)
      else {
        expect(result.status).toBe(200)
        expect(Buffer.from(await result.arrayBuffer())).toEqual(png)
      }
    }
    expect(extractNative).toHaveBeenCalledExactlyOnceWith(source)
    expect(getIconCacheStats()).toMatchObject({ nativeExtractions: 1, coalescedRequests: 9 })
    await expect(getFileIconAsBase64(source)).resolves.toBe(dataUrl)
    expect(getIconCacheStats().memoryHits).toBe(1)
  })

  it('reads PNG independently of a blocked native queue and skips writing a duplicate', async () => {
    const { getFileIconAsBase64, registerIconProtocolForSession } = await loadIconProtocol('darwin')
    const request = createProtocolRequest(registerIconProtocolForSession)
    const source = path.join(dataRoot, 'direct.PNG')
    await writeFile(source, png)
    const native = Promise.withResolvers<Buffer>()
    extractNative.mockReturnValueOnce(native.promise)
    const blocked = getFileIconAsBase64('slow.exe')
    try {
      await vi.waitFor(() => expect(extractNative).toHaveBeenCalledExactlyOnceWith('slow.exe'))
      getPath.mockClear()
      getPath.mockReturnValue(dataRoot)
      const response = await request(source)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
      expect(response.headers.get('content-type')).toBe('image/png')
      expect(extractNative).toHaveBeenCalledTimes(1)
      expect(getPath).not.toHaveBeenCalled()
    } finally {
      native.resolve(png)
      await blocked
    }
  })

  it.each([
    { platform: 'darwin', configured: '4', concurrency: 1 },
    { platform: 'win32', configured: undefined, concurrency: 2 },
    { platform: 'win32', configured: '1', concurrency: 1 },
    { platform: 'win32', configured: '99', concurrency: 4 }
  ] as const)(
    'limits $platform native work to $concurrency with setting $configured',
    async ({ platform, configured, concurrency }) => {
      vi.stubEnv('ZTOOLS_WIN_ICON_CONCURRENCY', configured)
      const { getFileIconAsBase64 } = await loadIconProtocol(platform)
      const native = Promise.withResolvers<Buffer>()
      extractNative.mockReturnValue(native.promise)
      const results = Array.from({ length: 5 }, (_, index) =>
        getFileIconAsBase64(`app-${index}.exe`)
      )
      try {
        // 等待所有请求提交给调度器，首批任务仍被同一个原生 Promise 挂起。
        await vi.waitFor(() => expect(extractNative).toHaveBeenCalledTimes(concurrency))
      } finally {
        native.resolve(png)
        await Promise.all(results)
      }
      expect(extractNative).toHaveBeenCalledTimes(5)
    }
  )

  it('reuses the disk PNG across module reloads and invalidates it after a source change', async () => {
    const source = path.join(dataRoot, 'cached.exe')
    const diskCache = path.join(dataRoot, 'icon-cache')
    getPath.mockReturnValue(dataRoot)
    await writeFile(source, 'first')

    const first = await loadIconProtocol()
    await expect(first.getFileIconAsBase64(source)).resolves.toBe(dataUrl)
    await vi.waitFor(async () => {
      expect(await readdir(diskCache)).toEqual([expect.stringMatching(/^[0-9a-f]{40}\.png$/)])
    })
    expect(extractNative).toHaveBeenCalledTimes(1)

    const restart = await loadIconProtocol()
    await expect(restart.getFileIconAsBase64(source)).resolves.toBe(dataUrl)
    expect(restart.getIconCacheStats().diskHits).toBe(1)
    expect(extractNative).toHaveBeenCalledTimes(1)

    // 保留路径并改变内容长度，确保测试不依赖文件系统的时间精度。
    await writeFile(source, 'a different version with a different size')
    const update = await loadIconProtocol()
    await expect(update.getFileIconAsBase64(source)).resolves.toBe(dataUrl)
    expect(update.getIconCacheStats().diskHits).toBe(0)
    expect(extractNative).toHaveBeenCalledTimes(2)
    await vi.waitFor(async () => {
      const files = await readdir(diskCache)
      expect(files).toHaveLength(2)
      expect(files.every((name) => /^[0-9a-f]{40}\.png$/.test(name))).toBe(true)
    })
  })

  it.each([
    { target: '\\\\server\\share\\tool.exe' },
    { target: 'C:\\tool.exe', icon: '//server/share/icon.ico' },
    { target: '\\\\?\\UNC\\server\\share\\tool.exe' },
    { target: 'Z:\\tool.exe' }
  ])('预热快捷方式图标时不查询未知卷的目标元数据（%#）', async (details) => {
    const link = path.join(dataRoot, 'App.lnk')
    await writeFile(link, 'shortcut-bytes')
    getPath.mockReturnValue(dataRoot)
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    readShortcutLink.mockReturnValue(details)
    const { getFileIconAsBase64 } = await loadIconProtocol('win32')

    // 仅对临时快捷方式返回真实元数据，确保即使回归也不会访问网络。
    const linkStat = await fs.stat(link)
    const stat = vi.spyOn(fs, 'stat').mockResolvedValue(linkStat)
    await expect(getFileIconAsBase64(link)).resolves.toBe(dataUrl)
    expect(stat).not.toHaveBeenCalledWith(details.icon ?? details.target)
    expect(extractNative).toHaveBeenCalledExactlyOnceWith(link)
  })

  it('invalidates Windows .lnk disk cache when target icon resource changes while .lnk is untouched', async () => {
    const lnkPath = path.join(dataRoot, 'App.lnk')
    const targetExe = path.join(dataRoot, 'target.exe')
    const diskCache = path.join(dataRoot, 'icon-cache')
    getPath.mockReturnValue(dataRoot)
    await writeFile(lnkPath, 'shortcut-bytes')
    await writeFile(targetExe, 'v1')
    readShortcutLink.mockReturnValue({ target: targetExe, icon: targetExe, iconIndex: 0 })

    const first = await loadIconProtocol('win32')
    await expect(first.getFileIconAsBase64(lnkPath)).resolves.toBe(dataUrl)
    await vi.waitFor(async () => {
      expect(await listPublishedPngs(diskCache)).toHaveLength(1)
    })

    // 重载命中磁盘缓存。
    const second = await loadIconProtocol('win32')
    await expect(second.getFileIconAsBase64(lnkPath)).resolves.toBe(dataUrl)
    expect(second.getIconCacheStats().diskHits).toBe(1)

    // 保持 .lnk 原样，仅更新目标 EXE -> 磁盘缓存必须失效并重新提取。
    await writeFile(targetExe, 'v2-with-updated-icon-resource')
    const third = await loadIconProtocol('win32')
    await expect(third.getFileIconAsBase64(lnkPath)).resolves.toBe(dataUrl)
    expect(third.getIconCacheStats().diskHits).toBe(0)
    expect(extractNative).toHaveBeenCalledTimes(2)
    await vi.waitFor(async () => {
      expect(await listPublishedPngs(diskCache)).toHaveLength(2)
    })

    // 快捷方式无法解析目标时跳过磁盘缓存，不产生永不失效的脏缓存。
    readShortcutLink.mockImplementation(() => {
      throw new Error('unreadable shortcut')
    })
    const fourth = await loadIconProtocol('win32')
    await expect(fourth.getFileIconAsBase64(lnkPath)).resolves.toBe(dataUrl)
    expect(fourth.getIconCacheStats().diskHits).toBe(0)
    expect(extractNative).toHaveBeenCalledTimes(3)
  })

  it('invalidates macOS .app disk cache on .icns/Assets.car updates and rejects missing-IDAT PNGs', async () => {
    const appDir = path.join(dataRoot, 'Demo.app')
    const resourcesDir = path.join(appDir, 'Contents', 'Resources')
    const plistPath = path.join(appDir, 'Contents', 'Info.plist')
    const icnsPath = path.join(resourcesDir, 'AppIcon.icns')
    const assetsCarPath = path.join(resourcesDir, 'Assets.car')
    const diskCache = path.join(dataRoot, 'icon-cache')
    getPath.mockReturnValue(dataRoot)
    await mkdir(resourcesDir, { recursive: true })
    await writeFile(
      plistPath,
      '<plist><dict><key>CFBundleIconFile</key><string>AppIcon</string><key>CFBundleIconName</key><string>AppIcon</string></dict></plist>'
    )
    await writeFile(icnsPath, 'icns-v1')
    await writeFile(assetsCarPath, 'car-v1')

    const first = await loadIconProtocol('darwin')
    await expect(first.getFileIconAsBase64(appDir)).resolves.toBe(dataUrl)
    await vi.waitFor(async () => {
      expect(await listPublishedPngs(diskCache)).toHaveLength(1)
    })

    // 将磁盘缓存篡改为缺少 IDAT 块的 45 字节伪 PNG（仅签名 + IHDR + IEND），必须判定损坏并重新提取修复。
    const [cachedName] = await listPublishedPngs(diskCache)
    const cachedFile = path.join(diskCache, cachedName)
    const pngWithoutIdat = Buffer.concat([png.subarray(0, 33), png.subarray(png.length - 12)])
    expect(pngWithoutIdat.length).toBe(45)
    await writeFile(cachedFile, pngWithoutIdat)
    const repaired = await loadIconProtocol('darwin')
    await expect(repaired.getFileIconAsBase64(appDir)).resolves.toBe(dataUrl)
    expect(repaired.getIconCacheStats().diskHits).toBe(0)
    expect(extractNative).toHaveBeenCalledTimes(2)
    // 等待修复后的正式 PNG 完整发布并确认重载命中磁盘缓存后，再测试资源更新失效。
    await vi.waitFor(async () => {
      const content = await readFile(cachedFile)
      expect(content.equals(png)).toBe(true)
    })
    const verified = await loadIconProtocol('darwin')
    await expect(verified.getFileIconAsBase64(appDir)).resolves.toBe(dataUrl)
    expect(verified.getIconCacheStats().diskHits).toBe(1)

    // 保持 Info.plist 与 .icns 原样，仅原地更新 Assets.car -> 混合资源指纹必须失效并重新提取。
    await writeFile(assetsCarPath, 'car-v2-updated-asset-catalog')
    const afterCarUpdate = await loadIconProtocol('darwin')
    await expect(afterCarUpdate.getFileIconAsBase64(appDir)).resolves.toBe(dataUrl)
    expect(afterCarUpdate.getIconCacheStats().diskHits).toBe(0)
    expect(extractNative).toHaveBeenCalledTimes(3)
    await vi.waitFor(async () => {
      expect(await listPublishedPngs(diskCache)).toHaveLength(2)
    })

    // 保持 Info.plist 与 Assets.car 原样，仅替换 .icns 内容 -> 磁盘缓存同样必须失效。
    await writeFile(icnsPath, 'icns-v2-updated-icon-bytes')
    const afterIcnsUpdate = await loadIconProtocol('darwin')
    await expect(afterIcnsUpdate.getFileIconAsBase64(appDir)).resolves.toBe(dataUrl)
    expect(afterIcnsUpdate.getIconCacheStats().diskHits).toBe(0)
    expect(extractNative).toHaveBeenCalledTimes(4)
  })

  it('prunes stale orphaned temp files while preserving fresh temp files and unrelated files', async () => {
    const source = path.join(dataRoot, 'cleanup.exe')
    const diskCache = path.join(dataRoot, 'icon-cache')
    const staleTmp = path.join(
      diskCache,
      `${'a'.repeat(40)}.png.11111111-1111-4111-8111-111111111111.tmp`
    )
    const freshTmp = path.join(
      diskCache,
      `${'b'.repeat(40)}.png.22222222-2222-4222-8222-222222222222.tmp`
    )
    const unrelatedFile = path.join(diskCache, 'readme.txt')
    getPath.mockReturnValue(dataRoot)
    await mkdir(diskCache, { recursive: true })
    await writeFile(source, 'exe')
    await writeFile(staleTmp, 'orphan')
    await writeFile(freshTmp, 'writing')
    await writeFile(unrelatedFile, 'keep')
    // 将遗留临时文件的时间拨回 10 分钟前，使其超过 5 分钟安全回收阈值。
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000)
    await utimes(staleTmp, tenMinutesAgo, tenMinutesAgo)

    const mod = await loadIconProtocol()
    await expect(mod.getFileIconAsBase64(source)).resolves.toBe(dataUrl)

    // 后台清理在 1 秒后执行，验证仅删除过期临时文件，保留近期临时文件与无关文件。
    await vi.waitFor(
      async () => {
        const names = await readdir(diskCache)
        expect(names).not.toContain(path.basename(staleTmp))
        expect(names).toContain(path.basename(freshTmp))
        expect(names).toContain(path.basename(unrelatedFile))
      },
      { timeout: 3000 }
    )
  })

  it('negative-caches extraction failures and marks every 404 as no-store', async () => {
    const { getFileIconAsBase64, getIconCacheStats, registerIconProtocolForSession } =
      await loadIconProtocol()
    const request = createProtocolRequest(registerIconProtocolForSession)
    extractNative.mockRejectedValue(new Error('Native extraction failed'))

    for (let index = 0; index < 2; index++) {
      const response = await request('missing.exe')
      expect(response.status).toBe(404)
      expect(response.headers.get('cache-control')).toBe('no-store')
    }
    await expect(getFileIconAsBase64('missing.exe')).rejects.toThrow('Failed to extract icon')
    expect(extractNative).toHaveBeenCalledExactlyOnceWith('missing.exe')
    expect(getIconCacheStats().negativeHits).toBe(2)
  })

  it('prioritizes foreground requests and promotes a queued warmup when the requests merge', async () => {
    const { getFileIconAsBase64, warmupIcons, getIconCacheStats } = await loadIconProtocol('darwin')
    const native = Promise.withResolvers<Buffer>()
    extractNative.mockReturnValueOnce(native.promise)
    const warmup = warmupIcons(['active.exe', 'background.exe', 'promoted.exe'])
    await vi.waitFor(() => expect(extractNative).toHaveBeenCalledExactlyOnceWith('active.exe'))
    const foreground = getFileIconAsBase64('foreground.exe')
    const promoted = getFileIconAsBase64('promoted.exe')
    native.resolve(png)

    await Promise.all([warmup, foreground, promoted])
    expect(extractNative.mock.calls.flat()).toEqual([
      'active.exe',
      'promoted.exe',
      'foreground.exe',
      'background.exe'
    ])
    expect(getIconCacheStats().coalescedRequests).toBe(1)
  })

  it('allows whitelisted Windows root and PowerShell icon modules while blocking arbitrary paths', async () => {
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    extractSetting.mockResolvedValue(png)
    const { registerIconProtocolForSession } = await loadIconProtocol('win32')
    const request = createProtocolRequest(registerIconProtocolForSession)

    // 允许 Windows 根目录（regedit.exe）、PowerShell v1.0 与回收站 Shell 图标。
    const regeditResp = await request('windows-setting:C:\\Windows\\regedit.exe')
    expect(regeditResp.status).toBe(200)
    expect(extractSetting).toHaveBeenCalledWith('c:\\windows\\regedit.exe')

    const psResp = await request(
      'windows-setting:C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    )
    expect(psResp.status).toBe(200)
    expect(extractSetting).toHaveBeenCalledWith(
      'c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe'
    )

    const binResp = await request('windows-setting:shell:::{645FF040-5081-101B-9F08-00AA002F954E}')
    expect(binResp.status).toBe(200)
    expect(extractSetting).toHaveBeenCalledWith('shell:::{645FF040-5081-101B-9F08-00AA002F954E}')

    // 任意目录或路径穿越不得进入原生设置图标提取器，仅安全返回内置兜底图标。
    extractSetting.mockClear()
    const blockedResp = await request('windows-setting:C:\\Users\\evil\\app.exe')
    expect(blockedResp.status).toBe(200)
    expect(Buffer.from(await blockedResp.arrayBuffer())).not.toEqual(png)
    expect(extractSetting).not.toHaveBeenCalled()
    const traversalResp = await request('windows-setting:C:\\Windows\\..\\Users\\evil.exe')
    expect(traversalResp.status).toBe(200)
    expect(Buffer.from(await traversalResp.arrayBuffer())).not.toEqual(png)
    expect(extractSetting).not.toHaveBeenCalled()
  })

  it('Linux 状态未知时优先跨主题查找空桶，确认清空后不再尝试满桶', async () => {
    const mod = await loadIconProtocol('linux')
    const read = vi.spyOn(fs, 'readFile').mockResolvedValue(png)
    // 第一套主题缺少空桶时，优先查找下一套主题的空桶。
    read.mockRejectedValueOnce(new Error('missing'))
    await expect(mod.getFileIconAsBase64('system-trash')).resolves.toBe(dataUrl)
    expect(read.mock.calls.map(([file]) => file)).toEqual([
      '/usr/share/icons/Adwaita/128x128/places/user-trash.png',
      '/usr/share/icons/Yaru/128x128/places/user-trash.png'
    ])

    // 模拟所有空桶图标均缺失，已空时只能使用应用兜底资源。
    mod.invalidateSystemTrashIconCache('empty')
    read.mockClear().mockImplementation(async (file) => {
      if (String(file).endsWith('/user-trash.png')) throw new Error('missing')
      return png
    })
    await expect(mod.getFileIconAsBase64('system-trash')).resolves.toBe(dataUrl)
    expect(read.mock.calls[0][0]).toMatch(/\/user-trash\.png$/)
    expect(read.mock.calls.flat()).not.toContainEqual(expect.stringContaining('user-trash-full'))
  })

  it('macOS 探测异常时使用 TrashIcon，已空时跳过原生满桶和 Finder', async () => {
    isTrashQuerySupported.mockImplementationOnce(() => {
      throw new Error('missing symbol')
    })
    const mod = await loadIconProtocol('darwin')
    const access = vi.spyOn(fs, 'access').mockResolvedValue(undefined)
    vi.spyOn(fs, 'readFile').mockResolvedValue(png)
    vi.spyOn(fs, 'unlink').mockResolvedValue(undefined)
    mockExecFile.mockImplementation((_file, _args, callback) => callback(null))
    await expect(mod.getFileIconAsBase64('system-trash')).resolves.toBe(dataUrl)
    expect(mockExecFile).toHaveBeenCalledExactlyOnceWith(
      'sips',
      expect.arrayContaining([expect.stringMatching(/\/TrashIcon\.icns$/)]),
      expect.any(Function)
    )

    // 现有清空回调以无参形式刷新，空桶缺失也不能改取满桶。
    mod.invalidateSystemTrashIconCache()
    access.mockClear().mockRejectedValue(new Error('missing'))
    await expect(mod.getFileIconAsBase64('system-trash')).resolves.toBe(dataUrl)
    expect(access).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/TrashIcon\.icns$/))
    expect(isTrashQuerySupported).toHaveBeenCalledTimes(1)
    expect(mockExecFile).toHaveBeenCalledTimes(1)
    expect(extractNative).not.toHaveBeenCalled()
  })

  it('Windows 回收站和清空指令共享原生提取、失败重试和缓存失效', async () => {
    const mod = await loadIconProtocol('win32')
    const request = createProtocolRequest(mod.registerIconProtocolForSession)
    const shell = 'shell:::{645FF040-5081-101B-9F08-00AA002F954E}'
    const key = 'windows-setting:' + shell
    extractSetting.mockResolvedValueOnce(null).mockResolvedValue(png)

    // 两个入口并发出现时，即使首次提取失败也只重试一次。
    const [bin, action] = await Promise.all([request(key), mod.getFileIconAsBase64('system-trash')])
    expect(Buffer.from(await bin.arrayBuffer())).toEqual(png)
    expect(bin.headers.get('cache-control')).toBe('no-store')
    expect(action).toBe(dataUrl)
    await request(key.toLowerCase())
    expect(extractSetting.mock.calls).toEqual([[shell], [shell]])

    mod.invalidateSystemTrashIconCache()
    await request(key)
    await request('system-trash')
    expect(extractSetting).toHaveBeenCalledTimes(3)
  })

  it('Windows Shell 连续失败时临时使用系统空桶，下次请求恢复实时图标', async () => {
    vi.stubEnv('SystemRoot', 'D:\\Windows')
    const mod = await loadIconProtocol('win32')
    const request = createProtocolRequest(mod.registerIconProtocolForSession)
    const shell = 'shell:::{645FF040-5081-101B-9F08-00AA002F954E}'
    extractSetting
      .mockRejectedValueOnce(new Error('Shell unavailable'))
      .mockResolvedValueOnce(Buffer.from('invalid'))
      .mockResolvedValue(png)

    const fallback = await request('system-trash')
    expect(Buffer.from(await fallback.arrayBuffer())).toEqual(png)
    expect(fallback.headers.get('cache-control')).toBe('no-store')
    await request('system-trash')
    expect(extractSetting.mock.calls).toEqual([
      [shell],
      [shell],
      ['D:\\Windows\\System32\\imageres.dll,-55'],
      [shell]
    ])
  })

  it('Windows 回收站资源全部不可用时不返回通用设置齿轮', async () => {
    const mod = await loadIconProtocol('win32')
    const request = createProtocolRequest(mod.registerIconProtocolForSession)
    extractSetting.mockResolvedValue(null)
    const response = await request('system-trash')
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(extractSetting).toHaveBeenCalledTimes(3)
  })

  it.each(['正常', '失败'])('旧请求%s返回时不覆盖新缓存或重复提取', async (state) => {
    const mod = await loadIconProtocol('win32')
    const pending = Promise.withResolvers<Buffer | null>()
    extractSetting.mockReturnValueOnce(pending.promise).mockResolvedValue(png)
    const first = mod.getFileIconAsBase64('system-trash')
    await vi.waitFor(() => expect(extractSetting).toHaveBeenCalledTimes(1))
    mod.invalidateSystemTrashIconCache('empty')
    await expect(mod.getFileIconAsBase64('system-trash')).resolves.toBe(dataUrl)
    // 旧任务更晚完成时，有效图标不覆盖新缓存，失败也无需重新提取。
    const stale = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=',
      'base64'
    )
    pending.resolve(state === '正常' ? stale : null)
    await first
    await expect(mod.getFileIconAsBase64('system-trash')).resolves.toBe(dataUrl)
    expect(extractSetting).toHaveBeenCalledTimes(2)
  })

  it('resolves ztools-icon://system-trash to native OS trash icons and invalidates memory cache', async () => {
    // Windows 直接复用回收站 Shell 原生图标，并在失效缓存后重新提取。
    extractSetting.mockResolvedValue(png)
    const winProtocol = await loadIconProtocol('win32')
    const winRequest = createProtocolRequest(winProtocol.registerIconProtocolForSession)
    const winResp = await winRequest('system-trash')
    expect(winResp.status).toBe(200)
    expect(extractSetting).toHaveBeenCalledTimes(1)
    expect(extractSetting).toHaveBeenCalledWith('shell:::{645FF040-5081-101B-9F08-00AA002F954E}')

    // 失效缓存后再次请求应重新触发原生提取以刷新满/空桶状态。
    winProtocol.invalidateSystemTrashIconCache()
    const refreshedResp = await winRequest('system-trash')
    expect(refreshedResp.status).toBe(200)
    expect(extractSetting).toHaveBeenCalledTimes(2)

    // macOS 在新版原生动态库可用时直接走 Swift 原生 'trash' 提取器。
    isTrashQuerySupported.mockReturnValue(true)
    extractNative.mockResolvedValue(png)
    const macProtocol = await loadIconProtocol('darwin')
    const macRequest = createProtocolRequest(macProtocol.registerIconProtocolForSession)
    const macResp = await macRequest('system-trash')
    expect(macResp.status).toBe(200)
    expect(extractNative).toHaveBeenCalledWith('trash')

    // 旧版 macOS 动态库不支持原生回收站能力时，不得把 'trash' 误传给旧 Swift 提取器。
    extractNative.mockClear()
    isTrashQuerySupported.mockReturnValue(false)
    vi.spyOn(fs, 'access').mockRejectedValue(new Error('missing'))
    const legacyMacProtocol = await loadIconProtocol('darwin')
    const legacyMacRequest = createProtocolRequest(legacyMacProtocol.registerIconProtocolForSession)
    await legacyMacRequest('system-trash')
    expect(extractNative).not.toHaveBeenCalled()
  })
})
