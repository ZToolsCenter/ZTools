import { execFile } from 'child_process'
import { app, protocol, shell } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'fs'
import os from 'node:os'
import { promisify } from 'node:util'
import { LRUCache } from 'lru-cache'
import path from 'path'
import settingsFallbackIcon from '@shared/assets/icons/settings-fallback.png?asset'
import { IconExtractor, TrashManager, WindowsSettingsNative } from './native/index'
import {
  WINDOWS_CONTROL_PANEL_ICON,
  WINDOWS_RECYCLE_BIN_ICON,
  WINDOWS_SETTINGS_APP_ICON,
  WINDOWS_SETTING_ICON_PREFIX
} from './systemSettings/windowsSettingsTargets'

const execFileAsync = promisify(execFile)
const ICON_CACHE_VERSION = 2
const SYSTEM_TRASH_ICON_KEY = 'system-trash'
const WINDOWS_TRASH_ICON_KEY = WINDOWS_SETTING_ICON_PREFIX + WINDOWS_RECYCLE_BIN_ICON
const MAC_EMPTY_TRASH_ICON_PATHS = [
  '/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/TrashIcon.icns'
]
const MAC_TRASH_ICON_PATHS = [
  ...MAC_EMPTY_TRASH_ICON_PATHS,
  '/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/FullTrashIcon.icns'
]
const LINUX_EMPTY_TRASH_ICON_PATHS = [
  '/usr/share/icons/Adwaita/128x128/places/user-trash.png',
  '/usr/share/icons/Yaru/128x128/places/user-trash.png',
  '/usr/share/icons/breeze/places/64/user-trash.png',
  '/usr/share/icons/hicolor/128x128/places/user-trash.png',
  '/usr/share/icons/hicolor/64x64/places/user-trash.png'
]
const LINUX_TRASH_ICON_PATHS = [
  ...LINUX_EMPTY_TRASH_ICON_PATHS,
  ...LINUX_EMPTY_TRASH_ICON_PATHS.map((file) =>
    file.replace('user-trash.png', 'user-trash-full.png')
  )
]
let systemTrashState: 'empty' | 'unknown' = 'unknown'
const DISK_CACHE_FILE_LIMIT = 1024
const DISK_CACHE_CLEANUP_INTERVAL = 64
// 仅回收超过 5 分钟仍未发布的遗留临时文件，避免误删并发写入中的文件。
const STALE_TEMP_FILE_AGE_MS = 5 * 60 * 1000
const PNG_IEND_CHUNK = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
])
const iconMemoryCache = new LRUCache<string, Buffer>({
  max: 512,
  maxSize: 32 * 1024 * 1024,
  /**
   * 按 PNG 内容大小计算内存中的占用。
   * @param buffer 已提取的图标。
   * @returns 至少为 1 的字节数。
   */
  sizeCalculation: (buffer) => Math.max(1, buffer.byteLength)
})
const failedIcons = new LRUCache<string, true>({ max: 256, ttl: 30_000 })

const iconCacheStats = {
  memoryHits: 0,
  diskHits: 0,
  nativeExtractions: 0,
  coalescedRequests: 0,
  negativeHits: 0,
  queueWaitMs: 0,
  extractionMs: 0
}

interface IconPriority {
  foreground: boolean
}

interface QueuedIconTask {
  priority: IconPriority
  run: () => Promise<void>
}

interface InFlightIcon extends IconPriority {
  /** 临时静态图只供本次请求使用，下次仍应尝试获取实时状态。 */
  skipMemoryCache?: boolean
  promise: Promise<Buffer>
}

const inFlightIcons = new Map<string, InFlightIcon>()
let settingsFallback: Promise<Buffer> | undefined
let diskCleanupScheduled = false
let writesUntilDiskCleanup = 0

class IconQueue {
  private readonly queued: QueuedIconTask[] = []
  private running = 0

  /**
   * 创建带有独立并发上限的图标队列。
   * @param concurrency 可以同时执行的任务数。
   * @returns 无返回值。
   */
  constructor(private readonly concurrency: number) {}

  /**
   * 将图标操作加入队列，并统计排队和执行时间。
   * @param priority 可被前景请求提升的共享优先级。
   * @param operation 等待队列许可后执行的异步操作。
   * @returns 以操作结果完成的 Promise。
   */
  run<T>(priority: IconPriority, operation: () => Promise<T>): Promise<T> {
    const enqueuedAt = performance.now()
    return new Promise((resolve, reject) => {
      this.queued.push({
        priority,
        /**
         * 开始一个已获得队列许可的图标任务。
         * @returns 队列统计更新后结束的 Promise。
         */
        async run() {
          const startedAt = performance.now()
          iconCacheStats.queueWaitMs += startedAt - enqueuedAt
          try {
            resolve(await operation())
          } catch (error) {
            reject(error)
          } finally {
            iconCacheStats.extractionMs += performance.now() - startedAt
          }
        }
      })
      this.dispatch()
    })
  }

  /**
   * 有空闲位时先运行前景任务，同一优先级按入队顺序执行。
   * @returns 无返回值。
   */
  private dispatch(): void {
    if (this.running >= this.concurrency || this.queued.length === 0) return

    // 取任务时读取优先级，允许前景请求提升已有的预热任务。
    const foreground = this.queued.findIndex((task) => task.priority.foreground)
    const [task] = this.queued.splice(Math.max(0, foreground), 1)
    this.running++
    void task.run().finally(() => {
      // 成功或失败都释放许可，避免后续请求一直排队。
      this.running--
      this.dispatch()
    })
  }
}

/**
 * 计算平台允许的原生提取并发度。
 * @returns AppKit 串行，其他平台使用 1 至 4 路并发。
 */
function getNativeConcurrency(): number {
  // AppKit 高并发可能返回空图标，环境变量也不能覆盖串行限制。
  if (process.platform === 'darwin') return 1
  const configured = Number(process.env.ZTOOLS_WIN_ICON_CONCURRENCY || 2)
  return Number.isFinite(configured) ? Math.max(1, Math.min(4, Math.trunc(configured))) : 2
}

const pngQueue = new IconQueue(8)
const windowsSettingQueue = new IconQueue(2)
const nativeQueue = new IconQueue(getNativeConcurrency())

/**
 * 校验内容是否具备完整的 PNG 头部签名、合法块边界、IHDR、非空 IDAT 与结尾 IEND 块，避免截断或无图像数据的损坏文件污染磁盘缓存。
 *
 * @param buffer 待校验的文件内容。
 * @returns 是否为结构完整的 PNG 图片数据。
 */
function isPngBuffer(buffer: Buffer): boolean {
  if (buffer.length < 45) return false
  const hasSignature =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  if (!hasSignature) return false

  // 逐块遍历校验块长度与边界：首块必须为 13 字节 IHDR，至少含一个非空 IDAT，末块必须为标准 12 字节 IEND。
  let offset = 8
  let chunkIndex = 0
  let hasIdat = false
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const nextOffset = offset + 12 + length
    if (nextOffset > buffer.length) return false
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    if (chunkIndex === 0) {
      if (type !== 'IHDR' || length !== 13) return false
    } else if (type === 'IDAT' && length > 0) {
      hasIdat = true
    } else if (type === 'IEND') {
      return (
        hasIdat &&
        length === 0 &&
        nextOffset === buffer.length &&
        buffer.subarray(offset, nextOffset).equals(PNG_IEND_CHUNK)
      )
    }
    offset = nextOffset
    chunkIndex++
  }
  return false
}

/**
 * 限制图标协议的设置资源入口，只允许已知 Shell 项和 Windows 系统模块。
 * @param raw 协议请求中的图标源。
 * @returns 可交给原生提取器的来源，非法来源返回 undefined。
 */
function getWindowsSettingIconSource(raw: string): string | undefined {
  if (process.platform !== 'win32') return undefined
  const source = raw.toLowerCase()
  if (source === WINDOWS_SETTINGS_APP_ICON.toLowerCase()) return WINDOWS_SETTINGS_APP_ICON
  if (source === WINDOWS_CONTROL_PANEL_ICON.toLowerCase()) return WINDOWS_CONTROL_PANEL_ICON
  if (source === WINDOWS_RECYCLE_BIN_ICON.toLowerCase()) return WINDOWS_RECYCLE_BIN_ICON

  // 图标 URL 可由渲染进程构造，只允许白名单系统目录内的独立模块名或诊断资源路径。
  const systemRoot = (process.env.SystemRoot || 'C:\\Windows').toLowerCase()
  const diagnostics =
    /^@?%(?:systemroot|windir)%\\(diagnostics\\(?:system|scheduled)\\[a-z0-9]+\\diagpackage\.dll,-?\d{1,10})$/.exec(
      source
    )
  if (diagnostics) return path.win32.join(systemRoot, diagnostics[1])

  const modulePattern = /^[a-z0-9_][a-z0-9_.-]*\.(?:dll|exe|cpl|msc)(?:,-?\d{1,10})?$/
  // 依次匹配 PowerShell v1.0、System32 与 Windows 根目录（覆盖 powershell.exe、regedit.exe 等系统工具）。
  const allowedDirectories = [
    path.win32.join(systemRoot, 'system32', 'windowspowershell', 'v1.0') + '\\',
    path.win32.join(systemRoot, 'system32') + '\\',
    systemRoot + '\\'
  ]
  const normalized = source.replace(/^@?(?:%systemroot%|%windir%)\\/, systemRoot + '\\')
  for (const dir of allowedDirectories) {
    if (normalized.startsWith(dir)) {
      const file = normalized.slice(dir.length)
      return modulePattern.test(file) ? dir + file : undefined
    }
  }
  const bareFile = source.replace(/^@/, '')
  return modulePattern.test(bareFile)
    ? path.win32.join(systemRoot, 'system32') + '\\' + bareFile
    : undefined
}

/**
 * 获取当前 Electron 实例的磁盘图标缓存目录。
 * @returns 缓存目录，Electron 路径不可用或采用隔离 E2E 模式时返回 undefined。
 */
function getDiskCacheDirectory(): string | undefined {
  if (process.env.ZTOOLS_E2E === '1') return undefined
  try {
    const userData = app?.getPath('userData')
    return userData ? path.join(userData, 'icon-cache') : undefined
  } catch {
    return undefined
  }
}

/**
 * 收集 macOS `.app` 包内实际图标资源文件的版本指纹；无法可靠识别图标资源时返回 undefined 以跳过磁盘缓存。
 * @param appPath `.app` 包路径。
 * @returns 图标资源指纹数组，或无法确定时返回 undefined。
 */
async function getMacAppIconFingerprint(
  appPath: string
): Promise<Array<string | number> | undefined> {
  const plistPath = path.join(appPath, 'Contents', 'Info.plist')
  const resourcesDir = path.join(appPath, 'Contents', 'Resources')
  const [plistStat, resourcesStat] = await Promise.all([fs.stat(plistPath), fs.stat(resourcesDir)])
  const parts: Array<string | number> = [
    plistStat.mtimeMs,
    plistStat.ctimeMs,
    plistStat.size,
    resourcesStat.mtimeMs,
    resourcesStat.ctimeMs
  ]

  // 优先解析 XML Info.plist 指定的 CFBundleIconFile，直接纳入该图标文件版本。
  const plistBuffer = await fs.readFile(plistPath).catch(() => undefined)
  if (plistBuffer && !plistBuffer.subarray(0, 6).equals(Buffer.from('bplist'))) {
    const xml = plistBuffer.toString('utf8')
    const match = /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)
    if (match?.[1]) {
      const rawName = match[1].trim()
      const candidates = rawName.endsWith('.icns') ? [rawName] : [`${rawName}.icns`, rawName]
      let matchedIcon = false
      for (const candidate of candidates) {
        const candidatePath = path.join(resourcesDir, candidate)
        const stat = await fs.stat(candidatePath).catch(() => undefined)
        if (stat?.isFile()) {
          parts.push(candidate, stat.mtimeMs, stat.ctimeMs, stat.size)
          matchedIcon = true
          break
        }
      }
      if (!matchedIcon) return undefined
      // 同时声明 CFBundleIconFile 与 Asset Catalog 时，若存在 Assets.car 也必须纳入版本指纹。
      const assetsCar = await fs.stat(path.join(resourcesDir, 'Assets.car')).catch(() => undefined)
      if (assetsCar?.isFile()) {
        parts.push('Assets.car', assetsCar.mtimeMs, assetsCar.ctimeMs, assetsCar.size)
      }
      return parts
    }
  }

  // 二进制 plist 或使用 Asset Catalog 时，枚举 Resources 下全部 .icns 与 Assets.car 的文件元数据。
  const entries = await fs.readdir(resourcesDir, { withFileTypes: true }).catch(() => undefined)
  if (!entries) return undefined
  const iconNames = entries
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.toLowerCase().endsWith('.icns') || entry.name === 'Assets.car')
    )
    .map((entry) => entry.name)
    .sort()
  if (iconNames.length === 0) return undefined
  for (const name of iconNames) {
    const stat = await fs.stat(path.join(resourcesDir, name)).catch(() => undefined)
    if (!stat) return undefined
    parts.push(name, stat.mtimeMs, stat.ctimeMs, stat.size)
  }
  return parts
}

/**
 * 收集 Windows 快捷方式的本地图标指纹，避免预热图标时访问未知网络卷。
 * @param lnkPath `.lnk` 快捷方式路径。
 * @returns 实际图标来源路径、图标索引与文件元数据指纹，解析失败返回 undefined。
 */
async function getWindowsShortcutIconFingerprint(
  lnkPath: string
): Promise<Array<string | number> | undefined> {
  if (typeof shell?.readShortcutLink !== 'function') return undefined
  let details: Electron.ShortcutDetails
  try {
    details = shell.readShortcutLink(lnkPath)
  } catch {
    return undefined
  }
  // 快捷方式优先使用显式 icon 字段，否则回退至目标可执行文件 target。
  const rawIconSource = details.icon?.trim() || details.target?.trim()
  if (!rawIconSource) return undefined
  // 其他盘符可能映射到网络共享，无法确认时只走原生提取，不额外查询目标元数据。
  const iconRoot = path.win32.parse(rawIconSource).root.toLowerCase()
  const linkRoot = path.win32.parse(lnkPath).root.toLowerCase()
  const systemRoot = path.win32.parse(process.env.SystemRoot || 'C:\\Windows').root.toLowerCase()
  if (!path.win32.isAbsolute(rawIconSource) || (iconRoot !== linkRoot && iconRoot !== systemRoot)) {
    return undefined
  }
  const iconStat = await fs.stat(rawIconSource).catch(() => undefined)
  if (!iconStat) return undefined
  return [
    path.win32.normalize(rawIconSource),
    details.iconIndex ?? 0,
    iconStat.mtimeMs,
    iconStat.ctimeMs,
    iconStat.size
  ]
}

/**
 * 根据原生图标来源及其文件版本计算缓存文件名，跳过 Windows 网络与设备路径。
 * @param directory 磁盘缓存目录。
 * @param source 可执行文件、快捷方式、应用包或受校验的系统模块资源。
 * @param isSetting 是否为 Windows 设置资源。
 * @returns 该版本的缓存文件路径，缺少可靠文件元数据时返回 undefined。
 */
async function getDiskCachePath(
  directory: string,
  source: string,
  isSetting: boolean
): Promise<string | undefined> {
  // Shell 虚拟项没有可核对的文件版本，模块资源则以模块文件元数据为准。
  if (isSetting && source.startsWith('shell:')) return undefined
  const sourceFile = isSetting ? source.replace(/,-?\d+$/, '') : source
  // 使用两种路径分隔符的 UNC 和设备路径均不参与磁盘缓存探测。
  if (process.platform === 'win32' && /^[\\/]{2}/.test(sourceFile)) return undefined
  try {
    const { mtimeMs, ctimeMs, size } = await fs.stat(sourceFile)
    const fingerprint: Array<string | number> = [mtimeMs, ctimeMs, size]
    const ext = path.extname(sourceFile).toLowerCase()
    if (!isSetting && process.platform === 'win32' && ext === '.lnk') {
      // 快捷方式本身不变时目标 EXE 或外部图标文件仍可能更新，必须纳入实际图标来源指纹。
      const shortcutFingerprint = await getWindowsShortcutIconFingerprint(sourceFile)
      if (!shortcutFingerprint) return undefined
      fingerprint.push(...shortcutFingerprint)
    } else if (!isSetting && process.platform === 'darwin' && ext === '.app') {
      // 仅替换 Contents/Resources 图标文件时包根目录时间可能不变，必须纳入实际图标资源指纹。
      const appFingerprint = await getMacAppIconFingerprint(sourceFile)
      if (!appFingerprint) return undefined
      fingerprint.push(...appFingerprint)
    }
    const normalizedPath = isSetting ? path.win32.normalize(source) : path.resolve(source)
    const key = createHash('sha1')
      .update(JSON.stringify([ICON_CACHE_VERSION, isSetting, normalizedPath, fingerprint]))
      .digest('hex')
    return path.join(directory, `${key}.png`)
  } catch {
    // 扩展名、已移除的文件或缺失可靠图标来源元数据的条目跳过磁盘缓存，仍走原生提取。
    return undefined
  }
}

/**
 * 读取并检查可能来自本地源文件或磁盘缓存的 PNG。
 * @param filePath 待读取的 PNG 路径。
 * @returns 具有 PNG 签名的内容，读取或校验失败时返回 undefined。
 */
async function readPng(filePath: string): Promise<Buffer | undefined> {
  try {
    const buffer = await fs.readFile(filePath)
    return isPngBuffer(buffer) ? buffer : undefined
  } catch {
    return undefined
  }
}

/**
 * 在后台清理超出文件数上限的旧图标缓存，以及异常退出遗留的过期临时文件。
 * @param directory 磁盘缓存目录。
 * @returns 清理结束后完成的 Promise。
 */
async function pruneDiskCache(directory: string): Promise<void> {
  try {
    // 只清理当前缓存命名规则下的 PNG 和过期临时文件，逐个 stat 避免占满文件 I/O 队列。
    const entries = await fs.readdir(directory, { withFileTypes: true })
    const now = Date.now()
    for (const entry of entries) {
      if (!entry.isFile() || !/^[0-9a-f]{40}\.png\.[0-9a-f-]{36}\.tmp$/i.test(entry.name)) continue
      const tempPath = path.join(directory, entry.name)
      const stat = await fs.stat(tempPath).catch(() => undefined)
      if (stat && now - stat.mtimeMs > STALE_TEMP_FILE_AGE_MS) {
        await fs.unlink(tempPath).catch(() => undefined)
      }
    }

    const pngs = entries.filter((entry) => entry.isFile() && /^[0-9a-f]{40}\.png$/.test(entry.name))
    if (pngs.length <= DISK_CACHE_FILE_LIMIT) return
    const files: { filePath: string; mtimeMs: number }[] = []
    for (const entry of pngs) {
      const filePath = path.join(directory, entry.name)
      const stat = await fs.stat(filePath).catch(() => undefined)
      if (stat) files.push({ filePath, mtimeMs: stat.mtimeMs })
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const file of files.slice(0, Math.max(0, files.length - DISK_CACHE_FILE_LIMIT))) {
      await fs.unlink(file.filePath).catch(() => undefined)
    }
  } catch {
    // 首次启动时目录可能尚未创建，清理失败也不影响图标请求。
  }
}

/**
 * 在首次使用缓存及其后批量写入时安排后台清理。
 * @param directory 磁盘缓存目录。
 * @returns 无返回值。
 */
function scheduleDiskCleanup(directory: string): void {
  if (diskCleanupScheduled || writesUntilDiskCleanup > 0) return
  diskCleanupScheduled = true
  writesUntilDiskCleanup = DISK_CACHE_CLEANUP_INTERVAL
  // 推迟目录扫描，并让应用关闭时无需等待未开始的清理。
  setTimeout(() => {
    void pruneDiskCache(directory).finally(() => {
      diskCleanupScheduled = false
      scheduleDiskCleanup(directory)
    })
  }, 1000).unref()
}

/**
 * 原子发布经校验的 PNG，并清理写入失败留下的临时文件。
 * @param cachePath 目标缓存文件路径。
 * @param source 原生图标来源。
 * @param isSetting 是否为 Windows 设置资源。
 * @param buffer 原生提取的 PNG 内容。
 * @returns 写入结束后完成的 Promise，失败时静默降级。
 */
async function writeDiskIcon(
  cachePath: string,
  source: string,
  isSetting: boolean,
  buffer: Buffer
): Promise<void> {
  if (!isPngBuffer(buffer)) return
  const directory = path.dirname(cachePath)
  const temporary = `${cachePath}.${randomUUID()}.tmp`
  let created = false
  let published = false
  try {
    await fs.mkdir(directory, { recursive: true })
    const file = await fs.open(temporary, 'wx')
    created = true
    try {
      await file.writeFile(buffer)
    } finally {
      // Windows 在文件句柄关闭后才能可靠地重命名或清理临时文件。
      await file.close()
    }
    // 提取期间源文件可能已经更新，旧版本文件名下不能发布新版本的图标。
    if ((await getDiskCachePath(directory, source, isSetting)) !== cachePath) return
    await fs.rename(temporary, cachePath)
    published = true
    writesUntilDiskCleanup--
    scheduleDiskCleanup(directory)
  } catch {
    // 缓存目录不可写或文件正在使用时，内存结果仍可正常返回。
  } finally {
    if (created && !published) await fs.unlink(temporary).catch(() => undefined)
  }
}

/**
 * 在 macOS 上使用系统内置 `sips` 将 `.icns` 转为 PNG（规避 Electron Skia 不直接解码 ICNS 的限制）。
 * @param icnsPath 系统 `.icns` 文件绝对路径。
 * @returns 合法的 PNG 缓冲区；转换失败或文件不存在时返回 undefined。
 */
async function convertMacIcnsToPng(icnsPath: string): Promise<Buffer | undefined> {
  const tempPng = path.join(os.tmpdir(), `ztools-trash-icon-${randomUUID()}.png`)
  try {
    await fs.access(icnsPath)
    await execFileAsync('sips', [
      '-s',
      'format',
      'png',
      '-z',
      '128',
      '128',
      icnsPath,
      '--out',
      tempPng
    ])
    return await readPng(tempPng)
  } catch {
    return undefined
  } finally {
    await fs.unlink(tempPng).catch(() => undefined)
  }
}

/**
 * 根据已知清空状态读取系统回收站 / 废纸篓图标，避免使用固定满桶资源。
 * @param priority 共享请求，使用临时图标时标记为不缓存。
 * @returns 原生回收站 / 废纸篓图标 PNG 数据。
 * @throws 当前平台的原生图标与备用资源均不可用时抛出错误。
 */
async function loadSystemTrashIcon(priority: InFlightIcon): Promise<Buffer> {
  if (process.platform === 'win32') {
    // Shell 首次读取偶尔返回空值。重新排队一次，仍不可用时读取 Windows 自带的空桶资源。
    const emptyBin = path.win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'imageres.dll,-55'
    )
    for (const source of [WINDOWS_RECYCLE_BIN_ICON, WINDOWS_RECYCLE_BIN_ICON, emptyBin]) {
      const buffer = await windowsSettingQueue
        .run(priority, async () => {
          iconCacheStats.nativeExtractions++
          return WindowsSettingsNative.getIcon(source)
        })
        .catch(() => undefined)
      if (!buffer || !isPngBuffer(buffer)) {
        // 清空后旧请求已失效，复用新状态的结果，避免再为旧状态排队重试。
        if (inFlightIcons.get(SYSTEM_TRASH_ICON_KEY) !== priority) {
          return getIcon(SYSTEM_TRASH_ICON_KEY, priority.foreground)
        }
        continue
      }

      // 静态图无法反映满桶状态，不能盖住后续恢复的 Shell 图标。
      priority.skipMemoryCache = source === emptyBin
      return buffer
    }
    // 让调用方处理真正的缺图，不能把通用设置齿轮作为回收站图标缓存。
    throw new Error('Windows recycle bin icon unavailable')
  }

  if (process.platform === 'darwin') {
    // Swift 提取器可能固定返回满桶，已知为空时直接使用系统空桶资源。
    try {
      if (systemTrashState !== 'empty' && TrashManager.isQuerySupported()) {
        const nativeBuffer = await nativeQueue.run(priority, () =>
          IconExtractor.getFileIcon('trash')
        )
        if (nativeBuffer && isPngBuffer(nativeBuffer)) return nativeBuffer
      }
    } catch {
      // 旧动态库可能在能力探测或提取时抛错，两者都允许回退到系统图标。
    }
    // 仅转换系统图标，不查询 Finder。已确认清空时禁止回退到满桶图标。
    const candidates =
      systemTrashState === 'empty' ? MAC_EMPTY_TRASH_ICON_PATHS : MAC_TRASH_ICON_PATHS
    for (const icnsPath of candidates) {
      const pngBuffer = await convertMacIcnsToPng(icnsPath)
      if (pngBuffer) return pngBuffer
    }
  }

  if (process.platform === 'linux') {
    // 优先尝试所有主题的空桶图标，只有状态未知时才允许使用满桶资源兜底。
    const candidates =
      systemTrashState === 'empty' ? LINUX_EMPTY_TRASH_ICON_PATHS : LINUX_TRASH_ICON_PATHS
    for (const candidate of candidates) {
      const png = await pngQueue.run(priority, () => readPng(candidate))
      if (png) return png
    }
  }

  settingsFallback ??= fs.readFile(settingsFallbackIcon).catch((error: unknown) => {
    settingsFallback = undefined
    throw error
  })
  return settingsFallback
}

/**
 * 记录静态图标回退所用的回收站状态，并使下次请求重新提取原生图标。
 * @param state 已知状态，现有无参调用来自清空成功回调，默认标记已空。
 * @returns 无返回值。
 */
export function invalidateSystemTrashIconCache(state: 'empty' | 'unknown' = 'empty'): void {
  systemTrashState = state
  // 解除旧请求的共享，避免清空前启动的提取覆盖刷新后的图标。
  iconMemoryCache.delete(SYSTEM_TRASH_ICON_KEY)
  failedIcons.delete(SYSTEM_TRASH_ICON_KEY)
  inFlightIcons.delete(SYSTEM_TRASH_ICON_KEY)
}

/**
 * 从各自的队列读取源 PNG 或提取原生图标，并复用有效的磁盘结果。
 * @param iconPath 图片、文件、扩展名或 Windows 设置资源。
 * @param priority 共享请求，包含调度优先级和缓存策略。
 * @returns 可返回给调用方的 PNG 内容。
 * @throws 原生提取或内置兜底无法提供有效 PNG 时抛出错误。
 */
async function loadIcon(iconPath: string, priority: InFlightIcon): Promise<Buffer> {
  if (iconPath === SYSTEM_TRASH_ICON_KEY) {
    return loadSystemTrashIcon(priority)
  }

  const isSetting = iconPath.startsWith(WINDOWS_SETTING_ICON_PREFIX)
  if (!isSetting && path.extname(iconPath).toLowerCase() === '.png') {
    // UWP 图标直接读取源文件，缺失或损坏时交给文件图标提取器。
    const png = await pngQueue.run(priority, () => readPng(iconPath))
    if (png) return png
  }

  const source = isSetting
    ? getWindowsSettingIconSource(iconPath.slice(WINDOWS_SETTING_ICON_PREFIX.length))
    : iconPath
  const directory = source ? getDiskCacheDirectory() : undefined
  let cachePath: string | undefined
  let buffer: Buffer | null | undefined
  if (directory && source) {
    scheduleDiskCleanup(directory)
    cachePath = await getDiskCachePath(directory, source, isSetting)
    if (cachePath) {
      buffer = await readPng(cachePath)
      if (buffer) {
        iconCacheStats.diskHits++
        return buffer
      }
    }
  }

  // Windows 设置资源使用独立的队列，原生入口继续负责平台兼容性。
  if (source) {
    const queue = isSetting ? windowsSettingQueue : nativeQueue
    buffer = await queue
      .run(priority, async () => {
        iconCacheStats.nativeExtractions++
        return isSetting ? WindowsSettingsNative.getIcon(source) : IconExtractor.getFileIcon(source)
      })
      .catch((error: unknown) => {
        if (!isSetting) throw error
        return undefined
      })
  }
  if (buffer && isPngBuffer(buffer)) {
    // 不等待磁盘发布，已提取的 PNG 立即交给前景调用方。
    if (cachePath && source) void writeDiskIcon(cachePath, source, isSetting, buffer)
    return buffer
  }

  if (isSetting) {
    // 兜底图标在整个进程中共享，读取失败时允许后续请求重试。
    settingsFallback ??= fs.readFile(settingsFallbackIcon).catch((error: unknown) => {
      settingsFallback = undefined
      throw error
    })
    return settingsFallback
  }
  throw new Error('Failed to extract icon')
}

/**
 * 判断 Windows 图标是否指向同一个回收站，兼容 Shell 标识的大小写差异。
 * @param source 解码后的图标来源。
 * @returns 是否应共享回收站的提取和缓存策略。
 */
function isWindowsTrashIcon(source: string): boolean {
  return (
    process.platform === 'win32' &&
    (source === SYSTEM_TRASH_ICON_KEY ||
      (source.startsWith(WINDOWS_SETTING_ICON_PREFIX) &&
        source.toLowerCase() === WINDOWS_TRASH_ICON_KEY.toLowerCase()))
  )
}

/**
 * 归一化回收站入口后，复用内存、负缓存及正在提取的图标。
 * @param source 原始图标来源。
 * @param foreground 是否由可见图标或调用方主动请求。
 * @returns 图标 PNG 内容。
 * @throws 提取失败或来源仍处于负缓存期间时拒绝 Promise。
 */
async function getIcon(source: string, foreground: boolean): Promise<Buffer> {
  // “回收站”和“清空回收站”指向同一个 Shell 对象，读取与失效必须共享同一份状态。
  const iconPath = isWindowsTrashIcon(source) ? SYSTEM_TRASH_ICON_KEY : source
  const cached = iconMemoryCache.get(iconPath)
  if (cached) {
    iconCacheStats.memoryHits++
    return cached
  }
  if (failedIcons.has(iconPath)) {
    iconCacheStats.negativeHits++
    throw new Error('Failed to extract icon')
  }

  const pending = inFlightIcons.get(iconPath)
  if (pending) {
    iconCacheStats.coalescedRequests++
    if (foreground) pending.foreground = true
    return pending.promise
  }

  // 先登记共享任务，再执行 I/O，使同时到达的协议请求与主动调用复用同一结果。
  const task: InFlightIcon = {
    foreground,
    promise: Promise.resolve().then(() => loadIcon(iconPath, task))
  }
  inFlightIcons.set(iconPath, task)
  try {
    const buffer = await task.promise
    // 已失效的任务只向原请求返回结果，不再发布缓存或移除后续任务。
    if (inFlightIcons.get(iconPath) === task && !task.skipMemoryCache) {
      iconMemoryCache.set(iconPath, buffer)
    }
    return buffer
  } catch (error) {
    if (inFlightIcons.get(iconPath) === task) failedIcons.set(iconPath, true)
    throw error
  } finally {
    if (inFlightIcons.get(iconPath) === task) inFlightIcons.delete(iconPath)
  }
}

/**
 * 低优先级预热启动器首屏的前 16 个不同图标。
 * @param iconPaths 已按显示顺序排列的原始图标来源。
 * @returns 所有预热请求结束后完成的 Promise。
 */
export async function warmupIcons(iconPaths: string[]): Promise<void> {
  const firstIcons = [...new Set(iconPaths)].slice(0, 16)
  await Promise.allSettled(firstIcons.map((iconPath) => getIcon(iconPath, false)))
}

/**
 * 读取图标管线累计统计，供测试与性能诊断使用。
 * @returns 统计快照，耗时以毫秒计。
 */
export function getIconCacheStats(): Readonly<typeof iconCacheStats> {
  return { ...iconCacheStats }
}

/**
 * 创建协议的成功响应。
 * @param buffer PNG 图标内容。
 * @returns 包含图片类型及长度的响应。
 */
function createIconResponse(buffer: Buffer): Response {
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'content-type': 'image/png',
      'content-length': buffer.length.toString(),
      'access-control-allow-origin': '*'
    }
  })
}

/**
 * 在 app.ready 之前注册 ztools-icon:// 特权协议。
 * @returns 无返回值。
 */
export function registerIconScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'ztools-icon',
      privileges: {
        bypassCSP: true,
        secure: true,
        standard: false,
        supportFetchAPI: true,
        corsEnabled: false,
        stream: false
      }
    }
  ])
}

/**
 * 获取文件图标的 base64 Data URL（异步）
 * 支持文件路径或文件扩展名（如 ".txt"）
 * @param filePath 文件路径或扩展名。
 * @returns 包含 PNG 图标的 Data URL。
 * @throws 无法提取图标时抛出错误。
 */
export async function getFileIconAsBase64(filePath: string): Promise<string> {
  const buffer = await getIcon(filePath, true)
  return `data:image/png;base64,${buffer.toString('base64')}`
}

/**
 * 处理会话内的图标协议请求。
 * @param request Chromium 转交的图标请求。
 * @returns PNG 响应，来源不可用时返回禁止浏览器缓存的 404。
 */
async function handleIconRequest(request: Request): Promise<Response> {
  try {
    const iconPath = decodeURIComponent(request.url.slice('ztools-icon://'.length))
    const response = createIconResponse(await getIcon(iconPath, true))
    // 两个 URL 都由主进程维护状态，避免 Chromium 单独留存临时图标。
    if (isWindowsTrashIcon(iconPath)) response.headers.set('cache-control', 'no-store')
    return response
  } catch {
    // Blink 必须能够在主进程的负缓存过期后重新请求瞬时失败的来源。
    return new Response('Icon Error', { status: 404, headers: { 'cache-control': 'no-store' } })
  }
}

/**
 * 在指定 session 中注册 ztools-icon:// 协议 handler
 * 供内置插件使用（外部插件不需要访问应用图标）
 * @param targetSession 要处理图标请求的 Electron 会话。
 * @returns 无返回值。
 */
export function registerIconProtocolForSession(targetSession: Electron.Session): void {
  if (targetSession.protocol.isProtocolHandled('ztools-icon')) {
    return
  }

  targetSession.protocol.handle('ztools-icon', handleIconRequest)
}
