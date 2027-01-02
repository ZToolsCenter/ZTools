import { clipboard, nativeImage, type NativeImage } from 'electron'
import { existsSync, promises as fs } from 'fs'
import path from 'path'

import os from 'os'
import { randomUUID } from 'node:crypto'
import { storageManager } from '../core/lmdb/lmdbInstance'
import type {
  ClipboardHistoryOptions,
  ClipboardHistoryPage,
  ClipboardType
} from '../../shared/ipc/contracts'
import { ClipboardHistoryIndex, HISTORY_PREFIX, historyKey } from './clipboard/historyIndex'
import { getClipboardPath } from '../core/appData/appDataPaths'
import {
  hasClipboardFiles,
  readClipboardFilePaths,
  readClipboardFiles,
  writeClipboardFiles
} from '../utils/clipboardFiles'
import { sleep } from '../utils/common'
import databaseAPI from '../api/shared/database'
import pluginManager from './pluginManager'
import ClipboardMonitor, { WindowMonitor, WindowManager } from '../core/native'
import { ClipboardThumbnailCache } from './clipboard/thumbnailCache'
import {
  ClipboardWritebackGuard,
  computeBufferHash,
  computeFilePathsHash,
  computeTextHash
} from './clipboard/writebackGuard'

export type { ClipboardHistoryOptions } from '../../shared/ipc/contracts'

export type LastCopiedContent = {
  type: 'text' | 'image' | 'file'
  data: string | FileItem[]
  timestamp: number
  sequence: number
}

export type ClipboardWriteContentData =
  | { type: 'text'; content: string }
  | { type: 'image'; content: string }
  | { type: 'file'; content: string | string[] }

// 文件项
interface FileItem {
  path: string // 文件完整路径
  name: string // 文件名
  isDirectory: boolean // 是否为文件夹
}

// 剪贴板记录
interface ClipboardItem {
  id: string
  type: ClipboardType
  timestamp: number
  hash: string
  appName?: string // 复制时的应用名称
  bundleId?: string // 复制时的应用 Bundle ID
  content?: string // text: 文本内容
  files?: FileItem[] // file: 文件列表
  imagePath?: string // image: 保存的图片路径
  resolution?: string // image: 图片分辨率 "width * height"
  preview?: string // 预览文本
}

// 窗口激活信息
interface WindowActivationInfo {
  app?: string
  platform?: 'win32' | 'darwin'
  kind?: 'windows-explorer' | 'windows-file-dialog' | 'mac-finder' | 'mac-file-dialog'
  preciseTarget?: boolean
  bundleId?: string
  pid?: number
  title?: string
  x?: number
  y?: number
  width?: number
  height?: number
  appPath?: string
  className?: string // Windows 窗口类名（CabinetWClass/Progman/WorkerW 等）
  hwnd?: number // Windows 窗口句柄（用于 COM 查询 Explorer 路径）
  windowId?: number
  finderId?: number
  path?: string
  url?: string
  axRole?: string
  axSubrole?: string
}

// 配置
interface ClipboardConfig {
  maxImageSize: number // 单张图片最大大小（bytes）
  retentionDays: number // 历史记录保留天数
}

// 默认配置
const DEFAULT_CONFIG: ClipboardConfig = {
  maxImageSize: 10 * 1024 * 1024, // 10MB
  retentionDays: 180 // 默认半年
}

// 剪贴板准备等待时间（复制后有些应用需要一点时间才能真正写入剪贴板）
const CLIPBOARD_READY_WAIT_MS = 180
// 轮询间隔（短间隔重试，尽快拿到监听更新后的缓存）
const CLIPBOARD_RETRY_INTERVAL_MS = 30

class ClipboardManager {
  private isRunning = false
  private config: ClipboardConfig = DEFAULT_CONFIG
  private historyIndex?: ClipboardHistoryIndex
  private readonly IMAGE_DIR: string
  private readonly thumbnails: ClipboardThumbnailCache
  private readonly writebackGuard = new ClipboardWritebackGuard()
  private currentWindow: WindowActivationInfo | null = null
  private clipboardMonitor: ClipboardMonitor
  private windowMonitor: WindowMonitor

  // 记录最后一次复制的内容（统一管理）
  private lastCopiedContent: LastCopiedContent | null = null
  private lastCopiedSequence = 0
  private lastCopiedSequenceWaiters = new Map<number, Set<(content: LastCopiedContent) => void>>()

  // 按类型和内容区分连续复制，避免把文件误判成路径文本。
  private lastSavedKey: string | null = null
  // 复制时同步采集快照，保存和清空按请求顺序执行。
  private pendingHistory: Promise<void> = Promise.resolve()

  /**
   * 配置剪贴板存储和系统监听器。
   * @returns 无返回值。
   */
  constructor() {
    const clipboardPath = getClipboardPath()
    this.IMAGE_DIR = path.join(clipboardPath, 'images')
    this.thumbnails = new ClipboardThumbnailCache(
      this.IMAGE_DIR,
      path.join(clipboardPath, 'thumbnails')
    )
    this.clipboardMonitor = new ClipboardMonitor()
    this.windowMonitor = new WindowMonitor()
    this.init()
  }

  /**
   * 准备剪贴板历史资源并读取设备配置。
   * @returns 初始化完成后结束的 Promise。
   */
  private async init(): Promise<void> {
    // 确保图片目录存在
    await fs.mkdir(this.IMAGE_DIR, { recursive: true })

    // 读取剪贴板配置（如：历史记录保存天数）
    try {
      const settings = databaseAPI.dbGet('settings-general')
      if (settings && typeof settings.clipboardRetentionDays === 'number') {
        this.updateConfig({ retentionDays: settings.clipboardRetentionDays })
        console.log('[Clipboard] 加载剪贴板配置，保存天数:', this.config.retentionDays)
      }
    } catch (error) {
      console.error('[Clipboard] 加载剪贴板配置失败:', error)
    }

    // 监听器可能立即上报当前内容，需先恢复当前账号的连续去重状态。
    try {
      this.getHistoryIndex()
    } catch (error) {
      // 数据库暂不可用时仍启动监听，下一次访问历史时重试。
      console.error('[Clipboard] 恢复剪贴板历史失败:', error)
    }

    // 启动剪贴板监听器（原生事件已做去重）
    this.clipboardMonitor.start(() => {
      console.log('[Clipboard] 剪贴板变化事件触发')
      this.handleClipboardChange()
    })

    // 启动窗口激活监听
    this.windowMonitor.start((windowInfo) => {
      // console.log('[Clipboard] 窗口激活事件：', windowInfo)
      this.handleWindowActivation(windowInfo)
    })

    this.isRunning = true
    console.log('[Clipboard] 剪贴板监听已启动（原生事件模式）')
    console.log('[Clipboard] 窗口激活监听已启动')
  }

  // 处理窗口激活事件
  private handleWindowActivation(data: {
    app: string
    bundleId?: string
    pid?: number
    title?: string
    x?: number
    y?: number
    width?: number
    height?: number
    appPath?: string
    className?: string
    hwnd?: number
  }): void {
    //Windows下任务栏成为前台窗口时，阻止当前窗口数据的切换
    if (data.app === 'explorer.exe' && data.className === 'Shell_TrayWnd') {
      return
    }
    // 直接使用原生数据，保留所有字段
    this.currentWindow = {
      app: data.app,
      bundleId: data.bundleId,
      pid: data.pid,
      title: data.title,
      x: data.x,
      y: data.y,
      width: data.width,
      height: data.height,
      appPath: data.appPath,
      className: data.className,
      hwnd: data.hwnd
    }

    // console.log(`窗口激活变化: ${data.app} (${data.bundleId || data.pid})`)
  }

  // 获取当前激活的窗口
  public getCurrentWindow(): WindowActivationInfo | null {
    return this.currentWindow
  }

  // 激活指定应用
  public activateApp(info: WindowActivationInfo): boolean {
    try {
      const identifier = os.platform() === 'win32' ? info.pid : info.bundleId
      if (!identifier) {
        console.error('[Clipboard] 无法激活应用：缺少必要的标识符 (bundleId 或 pid)')
        return false
      }
      const success = WindowManager.activateWindow(identifier)
      console.log(`激活应用 ${identifier}: ${success ? '成功' : '失败'}`)
      return success
    } catch (error) {
      console.error('[Clipboard] 激活应用失败:', error)
      return false
    }
  }

  /**
   * 兼容无哈希的暂停调用；提供哈希时仅跳过匹配的写入。
   * @param hash 可选的写入内容哈希。
   * @returns 无返回值。
   */
  public temporaryCancelWatch(hash?: string): void {
    if (hash === undefined) {
      this.writebackGuard.pauseWatch()
    } else {
      this.suppressNextWriteback(hash)
    }
  }

  /**
   * 登记应用内写入，以便跳过其系统通知。
   * @param hash 与读出内容一致的哈希。
   * @param type 已知的剪贴板类型，用于区分不同格式的相同哈希。
   * @param ttlMs 等待系统通知的最长时间，以毫秒计。
   * @returns 无返回值。
   */
  public suppressNextWriteback(hash: string, type?: ClipboardType, ttlMs?: number): void {
    // 旧调用方可能省略类型；一次登记包含所有可匹配的格式。
    const types: ClipboardType[] = type ? [type] : ['text', 'image', 'file']
    const hashes = types.map((kind) => `${kind}:${hash}`)
    this.writebackGuard.suppressHashes(hashes, ttlMs)
  }

  /**
   * 在写入后同步读回系统剪贴板，并登记可能被系统转换的内容。
   * @param type 已写入的剪贴板类型。
   * @param fallbackHash 原始写入内容的备用哈希。
   * @param ttlMs 等待系统通知的最长时间，以毫秒计。
   * @returns 无返回值。
   */
  public suppressCurrentClipboardWriteback(
    type: ClipboardType,
    fallbackHash?: string,
    ttlMs?: number
  ): void {
    let observedHash: string | undefined
    try {
      // 使用监听器可观察到的格式，兼容系统对写入内容的转换。
      if (type === 'text') {
        const text = clipboard.readText()
        if (text) observedHash = computeTextHash(text)
      } else if (type === 'image') {
        const image = clipboard.readImage()
        if (!image.isEmpty()) observedHash = computeBufferHash(image.toPNG())
      } else {
        const files = readClipboardFilePaths()
        if (files.length) observedHash = computeFilePathsHash(files)
      }
    } catch (error) {
      console.warn('[Clipboard] 读取已写入的剪贴板内容失败:', error)
    }

    // 将读回值与原始值登记为同一次写入，任一命中后整组失效。
    const hashes = [observedHash, fallbackHash].filter(Boolean).map((hash) => `${type}:${hash}`)
    this.writebackGuard.suppressHashes(hashes, ttlMs)
  }

  /**
   * 更新剪贴板配置，启动设置和运行时更新共用保留期限校验。
   * @param config 要更新的配置字段。
   * @returns 无返回值。
   */
  public updateConfig(config: Partial<ClipboardConfig>): void {
    // 非法期限沿用上次的有效配置，避免误将全部历史判定为已过期。
    const { retentionDays, ...rest } = config
    this.config = { ...this.config, ...rest }
    if (typeof retentionDays === 'number' && Number.isFinite(retentionDays) && retentionDays >= 1) {
      this.config.retentionDays = retentionDays
    }
  }

  /**
   * 读取剪贴板变化，发布用户复制状态并将其加入历史。
   * @returns 本次变化处理完成后结束的 Promise。
   */
  private async handleClipboardChange(): Promise<void> {
    // 无哈希的兼容暂停必须发生在读取系统剪贴板前。
    if (this.writebackGuard.isWatchPaused()) return

    try {
      // Windows 的文件检测本身就会读取文件列表，只采集一次，避免两次读取跨越不同复制事件。
      let files: FileItem[] = []
      try {
        if (os.platform() === 'win32' || hasClipboardFiles()) files = readClipboardFiles()
      } catch (error) {
        console.error('[Clipboard] 检测文件剪贴板失败:', error)
      }

      // QQ、微信截图会同时提供临时图片文件和位图，资源管理器复制文件通常只有路径。
      const image = this.readClipboardImage(files)
      let item: (ClipboardItem & { imageBuffer?: Buffer }) | null
      if (image) {
        item = this.handleImage(image, files[0]?.path)
      } else if (files.length) {
        item = this.handleFile(files)
      } else {
        item = this.handleText()
      }
      if (!item) return

      // 先发布用户复制，再排队持久化。前一次失败不应阻塞后续保存。
      const history = this.getHistoryIndex()
      const { imageBuffer, ...record } = item
      if (this.currentWindow) {
        record.appName = this.currentWindow.app
        record.bundleId = this.currentWindow.bundleId
      }
      await this.enqueueHistory(() => this.saveItem(history, record, imageBuffer))
    } catch (error) {
      console.error('[Clipboard] 处理剪贴板失败:', error)
    }
  }

  /**
   * 读取可作为图片处理的位图，保留常规文件复制和 Office 文本的优先级。
   * @param files 本次通知中的文件快照。
   * @returns 可直接采集的位图，其他格式或读取失败时为 null。
   */
  private readClipboardImage(files: FileItem[]): NativeImage | null {
    try {
      // 仅 Windows 的单个图片文件可能是双格式截图，目录和多选始终按文件处理。
      if (files.length) {
        const file = files[0]
        if (
          os.platform() !== 'win32' ||
          files.length !== 1 ||
          file.isDirectory ||
          !file.path ||
          !/^\.(png|jpe?g|bmp|gif|webp|tiff?)$/i.test(path.extname(file.path))
        )
          return null
      }

      // 不能从路径加载位图，否则资源管理器直接复制图片文件也会命中。
      const image = clipboard.readImage()
      if (image.isEmpty()) return null
      // Word/WPS 可能在纯文本旁附带选区渲染，仅在没有文件时优先处理文本。
      if (!files.length && clipboard.readText().trim()) return null
      return image
    } catch (error) {
      console.error('[Clipboard] 检测图片剪贴板失败:', error)
      return null
    }
  }

  /**
   * 采集剪贴板文件元数据并生成历史记录。
   * @param files 已读取的非空文件列表。
   * @returns 文件记录，内容无效或属于应用内写入时为 null。
   */
  private handleFile(files: FileItem[]): ClipboardItem | null {
    try {
      // 回写识别和历史去重使用相同的路径编码，兼容文件名中的分隔符。
      const filePaths = files.map((file) => file.path)
      const hash = computeFilePathsHash(filePaths)
      if (this.writebackGuard.consumeIfSuppressed(`file:${hash}`)) {
        return null
      }
      this.publishLastCopiedContent('file', files)

      // 生成预览文本
      let preview = ''
      if (files.length === 1) {
        const file = files[0]
        preview = `[${file.isDirectory ? '文件夹' : '文件'}] ${file.name}`
      } else {
        const fileCount = files.filter((f) => !f.isDirectory).length
        const dirCount = files.filter((f) => f.isDirectory).length
        const parts: string[] = []
        if (fileCount > 0) parts.push(`${fileCount}个文件`)
        if (dirCount > 0) parts.push(`${dirCount}个文件夹`)
        preview = `[${parts.join('、')}]`
      }

      return {
        id: randomUUID(),
        type: 'file',
        timestamp: Date.now(),
        hash,
        files,
        preview
      }
    } catch (error) {
      console.error('[Clipboard] 处理文件失败:', error)
      return null
    }
  }

  /**
   * 采集位图并暂存允许写盘的 PNG 数据，等待历史判重。
   * @param image 本次通知中已确认非空的位图。
   * @param filePath 双格式截图附带的图片文件路径。
   * @returns 待保存的图片记录，读取失败或属于应用内写入时为 null。
   */
  private handleImage(
    image: NativeImage,
    filePath?: string
  ): (ClipboardItem & { imageBuffer?: Buffer }) | null {
    try {
      const buffer = image.toPNG()

      // 双格式通知只消费一次回写登记，任一种格式命中都不发布用户复制。
      const hash = computeBufferHash(buffer)
      const fileHash = filePath ? `file:${computeFilePathsHash([filePath])}` : undefined
      if (this.writebackGuard.consumeIfSuppressed(`image:${hash}`, fileHash)) return null
      const base64 = `data:image/png;base64,${buffer.toString('base64')}`
      this.publishLastCopiedContent('image', base64)

      // 检查图片大小
      if (buffer.length > this.config.maxImageSize) {
        console.log(
          '[Clipboard] 图片过大，跳过保存:',
          (buffer.length / 1024 / 1024).toFixed(2),
          'MB'
        )
        return {
          id: randomUUID(),
          type: 'image',
          timestamp: Date.now(),
          hash,
          preview: `[图片] 过大未保存 (${(buffer.length / 1024 / 1024).toFixed(2)}MB)`
        }
      }

      // 记录采集时间和分辨率，避免排队期间再次读取系统剪贴板。
      const size = (buffer.length / 1024).toFixed(2)
      const { width, height } = image.getSize()
      const resolution = `${width} * ${height}`

      return {
        id: randomUUID(),
        type: 'image',
        timestamp: Date.now(),
        hash,
        imageBuffer: buffer,
        resolution,
        preview: `[图片] ${size}KB`
      }
    } catch (error) {
      console.error('[Clipboard] 处理图片失败:', error)
      return null
    }
  }

  /**
   * 采集剪贴板纯文本并生成历史记录。
   * @returns 文本记录，内容为空或属于应用内写入时为 null。
   */
  private handleText(): ClipboardItem | null {
    const text = clipboard.readText()
    const hash = computeTextHash(text)

    // 应用内写入不发布复制事件，也不唤醒等待用户复制的调用方。
    if (this.writebackGuard.consumeIfSuppressed(`text:${hash}`) || !text) return null
    this.publishLastCopiedContent('text', text)

    return {
      id: randomUUID(),
      type: 'text',
      timestamp: Date.now(),
      hash,
      content: text,
      preview: text.length > 100 ? text.slice(0, 100) + '...' : text
    }
  }

  /**
   * 发布最近一次用户复制，并唤醒等待新复制序号的调用方。
   * @param type 复制内容的类型。
   * @param data 文本、图片 Data URL 或文件元数据。
   * @returns 无返回值。
   */
  private publishLastCopiedContent(type: ClipboardType, data: LastCopiedContent['data']): void {
    this.lastCopiedContent = {
      type,
      data,
      timestamp: Date.now(),
      sequence: ++this.lastCopiedSequence
    }
    this.resolveLastCopiedSequenceWaiters(this.lastCopiedContent)
  }

  private resolveLastCopiedSequenceWaiters(content: LastCopiedContent): void {
    for (const [minSequence, waiters] of this.lastCopiedSequenceWaiters.entries()) {
      if (content.sequence <= minSequence) {
        continue
      }

      for (const resolve of waiters) {
        resolve(content)
      }
      this.lastCopiedSequenceWaiters.delete(minSequence)
    }
  }

  /**
   * 按当前账号懒加载索引，切换数据库后重建，防止混用其他账号的历史。
   * @returns 当前账号的剪贴板索引。
   */
  private getHistoryIndex(): ClipboardHistoryIndex {
    const db = storageManager.getAccountDb()
    if (!this.historyIndex || this.historyIndex.db !== db) {
      // 构建完成后再切换索引和去重状态，读取失败时允许下次重试。
      this.historyIndex = new ClipboardHistoryIndex(db)
      this.lastSavedKey = this.historyIndex.latestKey
    }
    return this.historyIndex
  }

  /**
   * 将历史写入和清空串行化，使清空只覆盖在它之前入队的复制。
   * @param task 到达队首后执行的历史操作。
   * @returns 保留本次操作返回值或失败原因的 Promise。
   * @throws 操作失败时由返回的 Promise 将错误传给调用方。
   */
  private enqueueHistory<T>(task: () => Promise<T>): Promise<T> {
    const result = this.pendingHistory.then(task)
    // 调用方处理本次错误，队列本身必须继续接受后续操作。
    this.pendingHistory = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  /**
   * 按采集顺序保存历史，成功后清理重复记录和过期记录。
   * @param history 采集时所在账号的索引。
   * @param item 本次采集的记录。
   * @param imageBuffer 判重后需要落盘的原图。
   * @returns 保存和清理完成后结束的 Promise。
   * @throws 原图或数据库写入失败时抛出错误，由保存队列捕获。
   */
  private async saveItem(
    history: ClipboardHistoryIndex,
    item: ClipboardItem,
    imageBuffer?: Buffer
  ): Promise<void> {
    // 排队期间账号可能已切换。连续重复仍发布复制状态，但不写盘或通知插件。
    const key = historyKey(item.type, item.hash, !!imageBuffer)
    if (history.db !== storageManager.getAccountDb() || key === this.lastSavedKey) return

    // 超限提示不能替换已保存的原图。放宽限制后允许完整图片替换之前的提示。
    const duplicateIds = history.idsForKey(key)
    if (item.type === 'image') {
      if (!imageBuffer && history.idsForKey(historyKey('image', item.hash)).length) return
      if (imageBuffer)
        duplicateIds.push(...history.idsForKey(historyKey('image', item.hash, false)))
    }
    try {
      if (imageBuffer) {
        item.imagePath = path.join(this.IMAGE_DIR, `${item.timestamp}-${item.id}.png`)
        await fs.writeFile(item.imagePath, imageBuffer)
        // 写盘期间切换账号时放弃本次保存，不把旧账号的截图写入新账号。
        if (history.db !== storageManager.getAccountDb()) {
          await fs.unlink(item.imagePath).catch(() => {})
          return
        }
      }

      // 新记录写入成功之前保留全部旧副本，防止落库失败导致历史丢失。
      const { id, ...fields } = item
      const result = history.db.put({ _id: HISTORY_PREFIX + id, ...fields })
      if (!result.ok) throw new Error(result.message || '剪贴板写入失败')
    } catch (error) {
      // 回滚未被历史引用的新图，不触碰旧记录的原图和缩略图。
      if (item.imagePath) await fs.unlink(item.imagePath).catch(() => {})
      throw error
    }
    history.add({ id: item.id, type: item.type, timestamp: item.timestamp, key })
    this.lastSavedKey = key

    // 复用统一删除流程，避免重复项和过期项交叠时二次清理。
    await this.deleteItems(history, duplicateIds)
    const cutoff = Date.now() - this.config.retentionDays * 86_400_000
    await this.deleteItems(history, history.expiredIds(cutoff))
    if (history.db === storageManager.getAccountDb()) {
      pluginManager?.sendPluginMessage('clipboard-change', item)
    }
  }

  /**
   * 分批清理当前账号的历史，遇到账号切换时停止。
   * @param history 生成待删除列表的索引。
   * @param ids 按最旧优先排列的记录 ID。
   * @returns 成功删除的记录数。
   */
  private async deleteItems(history: ClipboardHistoryIndex, ids: string[]): Promise<number> {
    let count = 0
    for (const [i, id] of ids.entries()) {
      // 大批过期记录清理期间为主进程保留响应窗口。
      if (i > 0 && i % 100 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
      if (history.db !== storageManager.getAccountDb()) break
      if (await this.deleteItem(id)) count++
    }
    return count
  }

  /**
   * 先筛选类型和关键词，再读取当前页的完整记录或摘要。
   * @param page 页码，从 1 开始。
   * @param pageSize 每页条数。
   * @param filter 用于筛选文本、文件名和预览的关键词。
   * @param options 类型筛选和投影选项，默认返回全部类型的完整记录。
   * @returns 当前页及匹配记录总数。
   */
  public async getHistory(
    page: number = 1,
    pageSize: number = 50,
    filter?: string,
    options?: ClipboardHistoryOptions
  ): Promise<ClipboardHistoryPage> {
    try {
      const history = this.getHistoryIndex()
      const matches = history.query(options?.type, filter)
      const total = matches.length
      const start = (page - 1) * pageSize
      const keys = matches.slice(start, start + pageSize).map(({ id }) => HISTORY_PREFIX + id)
      const items = history.db.allDocs(keys).map(
        (doc) =>
          ({
            id: doc._id.slice(HISTORY_PREFIX.length),
            ...doc
          }) as unknown as ClipboardItem
      )

      // 对于文件类型，检查文件是否存在
      const itemsWithStatus = await Promise.all(
        items.map(async (item) => {
          // 损坏的旧文件列表不能让整页查询失败。
          if (item.type === 'file' && Array.isArray(item.files)) {
            // 检查每个文件是否存在
            const filesWithStatus = await Promise.all(
              item.files.map(async (file: FileItem) => {
                try {
                  await fs.access(file.path)
                  return { ...file, exists: true }
                } catch {
                  return { ...file, exists: false }
                }
              })
            )
            return { ...item, files: filesWithStatus }
          }
          // 摘要只裁剪返回值，筛选和排序使用原始历史记录。
          if (options?.projection === 'summary') {
            if (typeof item.content === 'string' && item.content.length > 512) {
              const { content, ...summary } = item
              return { ...summary, contentLength: content.length, truncated: true }
            }
            if (item.type === 'image' && item.imagePath) {
              const thumbnailPath = await this.thumbnails.getImageThumbnail(item.imagePath)
              if (thumbnailPath) return { ...item, thumbnailPath }
            }
          }
          return item
        })
      )

      return {
        items: itemsWithStatus,
        ...(options?.type && { type: options.type }),
        total,
        page,
        pageSize
      }
    } catch (error) {
      console.error('[Clipboard] 查询历史记录失败:', error)
      return { items: [], total: 0, page, pageSize }
    }
  }

  /**
   * 为剪贴板历史图片按需获取可显示的缩略图。
   * @param idOrPath 图片历史 ID，或图片存储目录中的原图绝对路径。
   * @returns 可读取的图片路径，无对应图片时为 null。
   */
  public async getImageThumbnail(idOrPath: string): Promise<string | null> {
    if (typeof idOrPath !== 'string' || !idOrPath) return null
    if (path.isAbsolute(idOrPath)) return this.thumbnails.getImageThumbnail(idOrPath)

    // 仅从历史记录读取 ID 对应的图片路径；路径校验由缓存统一负责。
    const doc = storageManager.getAccountDb().get(HISTORY_PREFIX + idOrPath)
    if (doc?.type !== 'image' || typeof doc.imagePath !== 'string') return null
    return this.thumbnails.getImageThumbnail(doc.imagePath)
  }

  /**
   * 返回当前历史中所有匹配的记录。
   * @param keyword 搜索关键词。
   * @returns 匹配的历史记录列表。
   */
  public async search(keyword: string): Promise<ClipboardItem[]> {
    const result = await this.getHistory(1, Number.MAX_SAFE_INTEGER, keyword)
    return result.items
  }

  /**
   * 删除一条历史记录以及它关联的原图和缩略图。
   * @param id 要删除的记录 ID。
   * @returns 记录删除成功时为 true。
   */
  public async deleteItem(id: string): Promise<boolean> {
    try {
      const history = this.getHistoryIndex()
      const docId = HISTORY_PREFIX + id
      const doc = history.db.get(docId)

      // 删除失败时保留记录对应的索引和文件。
      if (!doc || !history.db.remove(docId).ok) return false
      history.remove(id)
      // 删除最后保存的记录后，允许用户立即重新复制相同内容。
      const key = historyKey(doc.type, doc.hash, !!doc.imagePath)
      if (key === this.lastSavedKey && history.latestKey !== key) {
        this.lastSavedKey = null
      }
      if (doc.type === 'image' && doc.imagePath) {
        await fs.unlink(doc.imagePath).catch(() => {})
        await this.thumbnails.removeThumbnail(doc.imagePath)
      }
      return true
    } catch (error) {
      console.error('[Clipboard] 删除记录失败:', error)
      return false
    }
  }

  /**
   * 清空指定类型或全部历史，并清理对应的缩略图。
   * @param type 要清空的内容类型，省略时清空所有类型。
   * @returns 成功删除的历史记录条数。
   */
  public async clear(type?: ClipboardType): Promise<number> {
    try {
      const history = this.getHistoryIndex()
      // 在请求时绑定账号，到达队首才读取快照，避免漏掉仍在写盘的记录。
      return await this.enqueueHistory(async () => {
        if (history.db !== storageManager.getAccountDb()) return 0
        const ids = history
          .query(type)
          .map((entry) => entry.id)
          .reverse()
        const count = await this.deleteItems(history, ids)

        // 分批清理期间切换账号时，不再清扫缩略图目录。
        if ((!type || type === 'image') && history.db === storageManager.getAccountDb()) {
          await this.thumbnails.clearThumbnails()
        }
        return count
      })
    } catch (error) {
      console.error('[Clipboard] 清空历史失败:', error)
      return 0
    }
  }

  /**
   * 写回历史记录，让系统监听以最新复制重新记录该条目。
   * @param id 要写回的历史记录 ID。
   * @returns 写回成功或当前剪贴板已有相同内容时为 true。
   */
  public async writeToClipboard(id: string): Promise<boolean> {
    try {
      const history = this.getHistoryIndex()
      const docId = HISTORY_PREFIX + id
      const doc = history.db.get(docId)

      if (!doc) {
        console.error('[Clipboard] 记录不存在:', id)
        return false
      }

      const item: ClipboardItem = doc as any

      // 先检查当前剪贴板内容是否与要写回的内容一致
      let isSame = false

      switch (item.type) {
        case 'text': {
          const currentText = clipboard.readText()
          isSame = currentText === item.content
          break
        }

        case 'image': {
          const currentImage = clipboard.readImage()
          if (!currentImage.isEmpty()) {
            const currentBuffer = currentImage.toPNG()
            const currentHash = computeBufferHash(currentBuffer)
            isSame = currentHash === item.hash
          }
          break
        }

        case 'file': {
          try {
            const currentFilePaths = readClipboardFilePaths()
            const itemFilePaths = item.files?.map((f) => f.path) || []
            // 比较文件路径列表（顺序也要一致）
            isSame = JSON.stringify(currentFilePaths) === JSON.stringify(itemFilePaths)
          } catch (error) {
            console.error('[Clipboard] 获取当前剪贴板文件列表失败:', error)
          }
          break
        }
      }

      // 如果内容一致，不执行写回和删除操作
      if (isSame) {
        console.log('[Clipboard] 剪贴板内容与要写回的内容一致，跳过操作:', item.type, item.preview)
        return true
      }

      /**
       * 允许监听器重新保存本次写回，旧记录保留到新记录落库成功。
       * @returns 无返回值。
       */
      const markHistoryWritebackSucceeded = (): void => {
        // 系统可能合并通知，不能在此提前删除记录和图片。
        this.writebackGuard.clearSuppressedHashes()
        if (
          history === this.historyIndex &&
          this.lastSavedKey === historyKey(item.type, item.hash, !!item.imagePath)
        ) {
          this.lastSavedKey = null
        }
      }

      // 根据类型写回（原生模块会处理去重，不会触发重复事件）
      switch (item.type) {
        case 'text':
          if (item.content) {
            clipboard.writeText(item.content)
            markHistoryWritebackSucceeded()
            return true
          }
          break

        case 'image':
          if (item.imagePath) {
            try {
              const imageBuffer = await fs.readFile(item.imagePath)
              const image = nativeImage.createFromBuffer(imageBuffer)
              if (image.isEmpty()) return false
              clipboard.writeImage(image)
              markHistoryWritebackSucceeded()
              return true
            } catch (error) {
              console.error('[Clipboard] 读取图片失败:', error)
              return false
            }
          }
          break

        case 'file':
          if (item.files && item.files.length > 0) {
            try {
              const filePaths = item.files.map((f: FileItem) => f.path)
              if (!writeClipboardFiles(filePaths)) return false
              markHistoryWritebackSucceeded()
              console.log('[Clipboard] 文件列表已写回剪贴板:', filePaths)
              return true
            } catch (error) {
              console.error('[Clipboard] 写回文件列表失败:', error)
              return false
            }
          }
          break
      }

      return false
    } catch (error) {
      console.error('[Clipboard] 写回剪贴板失败:', error)
      return false
    }
  }

  /**
   * 将文本、图片或文件路径直接写入系统剪贴板。
   *
   * @param data 待写入的剪贴板内容，文件类型支持单路径或路径数组
   * @returns 内容成功写入系统剪贴板时返回 true，否则返回 false
   */
  public writeContent(data: ClipboardWriteContentData): boolean {
    try {
      if (data.type === 'text') {
        // 文本内容必须保持字符串形式，拒绝来自无类型调用方的数组输入。
        if (typeof data.content !== 'string') {
          return false
        }
        clipboard.writeText(data.content)
        return true
      } else if (data.type === 'image') {
        // 图片内容必须为可解析的字符串，避免数组被隐式转换。
        if (typeof data.content !== 'string') {
          return false
        }

        // 优先按 Data URL 解析图片内容。
        let image = nativeImage.createFromDataURL(data.content)

        // Data URL 无效时尝试将内容作为本地图片路径。
        if (image.isEmpty()) {
          image = nativeImage.createFromPath(data.content)
        }

        // 路径无效时最后尝试将裸 Base64 内容解码为图片。
        if (image.isEmpty()) {
          try {
            image = nativeImage.createFromBuffer(Buffer.from(data.content, 'base64'))
          } catch {
            // ignore
          }
        }

        if (!image.isEmpty()) {
          clipboard.writeImage(image)
          return true
        }

        console.error('[Clipboard] 无效的图片内容')
        return false
      } else if (data.type === 'file') {
        // 统一转换为数组，并过滤空路径、不存在路径及无类型调用方传入的非法成员。
        const contents = Array.isArray(data.content) ? data.content : [data.content]
        const filePaths = contents.filter(
          (filePath): filePath is string =>
            typeof filePath === 'string' && filePath.trim().length > 0 && existsSync(filePath)
        )

        // 不允许写入空文件列表，避免清空或污染当前系统剪贴板。
        if (filePaths.length === 0) {
          console.error('[Clipboard] 没有可写入剪贴板的有效文件路径')
          return false
        }

        return writeClipboardFiles(filePaths)
      }
      return false
    } catch (error) {
      console.error('[Clipboard] 写入内容失败:', error)
      return false
    }
  }

  // 获取最后一次复制内容的序号
  public getLastCopiedSequence(): number {
    return this.lastCopiedContent?.sequence ?? 0
  }

  /**
   * 等待下一次晚于指定序号的复制内容。
   * 若复制动作没有真正写入剪贴板，会在超时后返回 null，避免快捷键链路永久挂起。
   */
  public waitForNextCopiedContent(
    minSequence: number,
    timeoutMs: number = 1500
  ): Promise<LastCopiedContent | null> {
    const latestContent = this.lastCopiedContent
    if (latestContent && latestContent.sequence > minSequence) {
      return Promise.resolve(latestContent)
    }

    return new Promise((resolve) => {
      const waiters = this.lastCopiedSequenceWaiters.get(minSequence) ?? new Set()
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        waiters.delete(wrappedResolve)
        if (waiters.size === 0) {
          this.lastCopiedSequenceWaiters.delete(minSequence)
        }
        resolve(null)
      }, timeoutMs)

      const wrappedResolve = (content: LastCopiedContent): void => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        resolve(content)
      }

      waiters.add(wrappedResolve)
      this.lastCopiedSequenceWaiters.set(minSequence, waiters)
    })
  }

  // 获取最后一次复制的文本（在指定时间内）- 兼容旧 API
  public async getLastCopiedText(timeLimit: number): Promise<string | null> {
    const content = await this.getLastCopiedContent(timeLimit)
    return content?.type === 'text' ? (content.data as string) : null
  }

  // 获取最后复制的图片（自动粘贴功能）- 兼容旧 API
  public async getLastCopiedImage(timeLimit: number): Promise<string | null> {
    const content = await this.getLastCopiedContent(timeLimit)
    return content?.type === 'image' ? (content.data as string) : null
  }

  /**
   * 获取最近复制的内容。
   * 当未指定 minSequence 时，仅执行被动即时查询，无有效缓存时立即返回 null；
   * 当指定了 minSequence（如超级面板模拟复制后）时，会轮询等待新序号的复制事件。
   *
   * @param timeLimit 可选的时间限制（毫秒），不传或传 0 表示无时间限制。
   * @param minSequence 可选的最小序号，仅接受晚于该序号的新复制内容。
   * @returns 最近复制的内容对象；若无有效内容或等待超时则返回 null。
   */
  public async getLastCopiedContent(
    timeLimit?: number,
    minSequence?: number
  ): Promise<LastCopiedContent | null> {
    // 优先尝试读取当前内存中的有效复制缓存
    const cachedContent = this.getValidLastCopiedContent(timeLimit)
    if (cachedContent && (!minSequence || cachedContent.sequence > minSequence)) {
      console.log('[Clipboard] 获取到有效的最后复制内容，直接返回缓存')
      return cachedContent
    }

    // 未指定 minSequence 时属于被动查询（如搜索框自动粘贴），未命中缓存立即返回，不进行轮询等待
    if (minSequence === undefined) {
      console.log('[Clipboard] 未获取到有效的最后复制内容，不等待直接返回')
      return null
    }

    // 主动等待新复制事件（如超级面板划词）
    const initialSequence = Math.max(this.lastCopiedContent?.sequence ?? 0, minSequence)
    const waitMs =
      timeLimit && timeLimit > 0
        ? Math.min(timeLimit, CLIPBOARD_READY_WAIT_MS)
        : CLIPBOARD_READY_WAIT_MS
    const waitStartAt = Date.now()
    const deadline = waitStartAt + waitMs

    while (Date.now() < deadline) {
      await sleep(CLIPBOARD_RETRY_INTERVAL_MS)

      const latestContent = this.getValidLastCopiedContent(timeLimit)
      if (latestContent && latestContent.sequence > initialSequence) {
        console.log(
          `[Clipboard] 在等待期间检测到新的复制内容，已更新缓存，等待了 ${Date.now() - waitStartAt}ms`
        )
        return latestContent
      }
    }

    console.log('[Clipboard] 等待新的复制内容超时，返回 null')

    return null
  }

  // 获取在有效时间范围内的最后复制内容
  private getValidLastCopiedContent(timeLimit?: number): LastCopiedContent | null {
    if (!this.isContentWithinTimeLimit(this.lastCopiedContent, timeLimit)) {
      return null
    }
    return this.lastCopiedContent
  }

  // 检查复制内容是否仍在允许的时间范围内
  private isContentWithinTimeLimit(
    content: LastCopiedContent | null,
    timeLimit?: number
  ): content is LastCopiedContent {
    if (!content) {
      return false
    }

    if (!timeLimit || timeLimit <= 0) {
      return true
    }

    return Date.now() - content.timestamp <= timeLimit
  }

  /**
   * 按需统计当前历史和图片文件占用。
   * @returns 监听状态和存储统计。
   */
  public async getStatus(): Promise<{
    isRunning: boolean
    itemCount: number
    imageCount: number
    imageStorageSize: number
  }> {
    try {
      const history = this.getHistoryIndex()
      const itemCount = history.query().length
      const paths = history
        .query('image')
        .map(({ id }) => history.db.get(HISTORY_PREFIX + id)?.imagePath)
        .filter(Boolean)

      let imageStorageSize = 0
      for (const imagePath of paths) {
        try {
          const stat = await fs.stat(imagePath)
          imageStorageSize += stat.size
        } catch {
          // 忽略
        }
      }

      return {
        isRunning: this.isRunning,
        itemCount,
        imageCount: paths.length,
        imageStorageSize
      }
    } catch (error) {
      console.error('[Clipboard] 获取状态失败:', error)
      return {
        isRunning: this.isRunning,
        itemCount: 0,
        imageCount: 0,
        imageStorageSize: 0
      }
    }
  }
}

export default new ClipboardManager()
