import { createHash } from 'crypto'
import { clipboard, nativeImage } from 'electron'
import { existsSync, promises as fs } from 'fs'
import path from 'path'

import os from 'os'
import { randomUUID } from 'node:crypto'
import lmdbInstance from '../core/lmdb/lmdbInstance'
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
// 剪贴板类型
type ClipboardType = 'text' | 'image' | 'file'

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
  maxItems: number // 最大条数
  maxImageSize: number // 单张图片最大大小（bytes）
  maxTotalImageSize: number // 图片总大小限制（bytes）
  retentionDays: number // 历史记录保留天数
}

// 默认配置
const DEFAULT_CONFIG: ClipboardConfig = {
  maxItems: 1000,
  maxImageSize: 10 * 1024 * 1024, // 10MB
  maxTotalImageSize: 500 * 1024 * 1024, // 500MB
  retentionDays: 180 // 默认半年
}

// 剪贴板准备等待时间（复制后有些应用需要一点时间才能真正写入剪贴板）
const CLIPBOARD_READY_WAIT_MS = 180
// 轮询间隔（短间隔重试，尽快拿到监听更新后的缓存）
const CLIPBOARD_RETRY_INTERVAL_MS = 30

class ClipboardManager {
  private isRunning = false
  private config: ClipboardConfig = DEFAULT_CONFIG
  private readonly DB_BUCKET = 'CLIPBOARD'
  private readonly IMAGE_DIR: string
  private currentWindow: WindowActivationInfo | null = null
  private clipboardMonitor: ClipboardMonitor
  private windowMonitor: WindowMonitor

  // 记录最后一次复制的内容（统一管理）
  private lastCopiedContent: LastCopiedContent | null = null
  private lastCopiedSequence = 0
  private lastCopiedSequenceWaiters = new Map<number, Set<(content: LastCopiedContent) => void>>()

  // 上一次保存到历史的 hash，用于连续重复内容去重
  private lastSavedHash: string | null = null

  // 临时取消剪贴板监听的计时器（防止 paste API 写入剪贴板时自我触发）
  private cancelWatchTimeout: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.IMAGE_DIR = path.join(getClipboardPath(), 'images')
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
        console.log('[Clipboard] 加载剪贴板配置，保存天数:', settings.clipboardRetentionDays)
        this.updateConfig({ retentionDays: settings.clipboardRetentionDays })
      }
    } catch (error) {
      console.error('[Clipboard] 加载剪贴板配置失败:', error)
    }

    // 启动剪贴板监听器（原生事件已做去重）
    this.clipboardMonitor.start(() => {
      if (this.cancelWatchTimeout) return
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
   * 暂停剪贴板监听 300ms，防止 paste API 写入剪贴板时自我触发
   */
  public temporaryCancelWatch(): void {
    if (this.cancelWatchTimeout) {
      clearTimeout(this.cancelWatchTimeout)
    }
    this.cancelWatchTimeout = setTimeout(() => {
      this.cancelWatchTimeout = null
    }, 300)
  }

  // 更新配置
  public updateConfig(config: Partial<ClipboardConfig>): void {
    this.config = { ...this.config, ...config }
  }

  // 处理剪贴板变化（原生事件已去重，直接处理）
  private async handleClipboardChange(): Promise<void> {
    try {
      let item: Partial<ClipboardItem> | null = null

      // 优先级：文件 > 图片（仅纯图片）> 文本
      // 跨平台文件检测
      let hasFiles = false
      try {
        hasFiles = hasClipboardFiles()
      } catch (error) {
        console.error('[Clipboard] 检测文件剪贴板失败:', error)
        hasFiles = false
      }

      if (hasFiles) {
        item = await this.handleFile()
      } else if (this.shouldTreatAsImage()) {
        item = await this.handleImage()
      } else {
        item = await this.handleText()
      }

      if (item) {
        // 连续复制相同内容时跳过记录（保留顺序去重）
        if (item.hash && item.hash === this.lastSavedHash) {
          console.log('[Clipboard] 连续重复内容，跳过保存:', item.preview)
          return
        }
        await this.saveItem(item as ClipboardItem)
        if (item.hash) {
          this.lastSavedHash = item.hash
        }
        // 通知插件剪贴板变化
        pluginManager?.sendPluginMessage('clipboard-change', item)
      }
    } catch (error) {
      console.error('[Clipboard] 处理剪贴板失败:', error)
    }
  }

  /**
   * 判断剪贴板是否应按图片处理。
   *
   * Word / WPS 等 Office 应用复制文本时，会额外写入选区的 TIFF/PDF 渲染，
   * 使 readImage() 非空。这类情况下板上同时存在有效纯文本，应按文本处理。
   */
  private shouldTreatAsImage(): boolean {
    try {
      if (clipboard.readImage().isEmpty()) {
        return false
      }
      return clipboard.readText().trim().length === 0
    } catch (error) {
      console.error('[Clipboard] 检测图片剪贴板失败:', error)
      return false
    }
  }

  // 处理文件
  private async handleFile(): Promise<Partial<ClipboardItem>> {
    try {
      let files: FileItem[] = []

      if (os.platform() === 'darwin' || os.platform() === 'win32') {
        files = readClipboardFiles()
        console.log('[Clipboard] 读取到的文件列表:', files)
      }

      if (!Array.isArray(files) || files.length === 0) {
        console.error('[Clipboard] 文件列表为空')
        return null as any
      }

      // 记录最后一次复制的文件列表（包含完整元数据）
      this.lastCopiedContent = {
        type: 'file',
        data: files, // 存储完整的 FileItem 对象
        timestamp: Date.now(),
        sequence: ++this.lastCopiedSequence
      }
      this.resolveLastCopiedSequenceWaiters(this.lastCopiedContent)

      // 生成 hash（基于所有文件路径）
      const hashContent = files.map((f) => f.path).join('|')
      const hash = createHash('md5').update(hashContent).digest('hex')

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
      return null as any
    }
  }

  // 处理图片内容
  private async handleImage(): Promise<Partial<ClipboardItem>> {
    try {
      const image = clipboard.readImage()
      const buffer = image.toPNG()

      // 记录最后一次复制的图片（转为 base64）
      const base64 = `data:image/png;base64,${buffer.toString('base64')}`
      this.lastCopiedContent = {
        type: 'image',
        data: base64,
        timestamp: Date.now(),
        sequence: ++this.lastCopiedSequence
      }
      this.resolveLastCopiedSequenceWaiters(this.lastCopiedContent)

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
          hash: createHash('md5').update(buffer).digest('hex'),
          preview: `[图片] 过大未保存 (${(buffer.length / 1024 / 1024).toFixed(2)}MB)`
        }
      }

      // 检查总存储大小
      await this.checkAndCleanImageStorage()

      // 保存图片
      const imageName = `${Date.now()}-${randomUUID().slice(0, 8)}.png`
      const imagePath = path.join(this.IMAGE_DIR, imageName)
      await fs.writeFile(imagePath, buffer)

      const size = (buffer.length / 1024).toFixed(2)
      const { width, height } = image.getSize()
      const resolution = `${width} * ${height}`

      return {
        id: randomUUID(),
        type: 'image',
        timestamp: Date.now(),
        hash: createHash('md5').update(buffer).digest('hex'),
        imagePath,
        resolution,
        preview: `[图片] ${size}KB`
      }
    } catch (error) {
      console.error('[Clipboard] 处理图片失败:', error)
      return null as any
    }
  }

  // 处理纯文本
  private async handleText(): Promise<Partial<ClipboardItem>> {
    const text = clipboard.readText()

    if (!text) {
      return null as any
    }

    // 记录最后一次复制的文本
    this.lastCopiedContent = {
      type: 'text',
      data: text,
      timestamp: Date.now(),
      sequence: ++this.lastCopiedSequence
    }
    this.resolveLastCopiedSequenceWaiters(this.lastCopiedContent)

    return {
      id: randomUUID(),
      type: 'text',
      timestamp: Date.now(),
      hash: createHash('md5').update(text).digest('hex'),
      content: text,
      preview: text.length > 100 ? text.slice(0, 100) + '...' : text
    }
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

  // 保存记录
  private async saveItem(item: ClipboardItem): Promise<void> {
    try {
      // 添加当前窗口信息
      if (this.currentWindow) {
        item.appName = this.currentWindow.app
        item.bundleId = this.currentWindow.bundleId
      }

      // 构造文档并保存到 LMDB
      const doc = {
        _id: `${this.DB_BUCKET}/${item.id}`,
        type: item.type,
        timestamp: item.timestamp,
        hash: item.hash,
        appName: item.appName,
        bundleId: item.bundleId,
        content: item.content,
        files: item.files,
        imagePath: item.imagePath,
        resolution: item.resolution,
        preview: item.preview
      }

      await lmdbInstance.promises.put(doc)

      console.log(
        '剪贴板记录已保存:',
        item.type,
        item.preview,
        item.appName ? `来自: ${item.appName}` : ''
      )

      // 检查并清理旧记录
      await this.checkAndCleanOldItems()
    } catch (error) {
      console.error('[Clipboard] 保存剪贴板记录失败:', error)
    }
  }

  // 检查并清理旧记录（超过最大条数或超过保留天数）
  private async checkAndCleanOldItems(): Promise<void> {
    try {
      const allItems = await this.getAllItems()
      if (allItems.length === 0) return

      // 按时间排序，旧的在前
      const sortedItems = allItems.sort((a, b) => a.timestamp - b.timestamp)
      const toDelete = new Set<ClipboardItem>()

      // 1. 基于保留天数过滤过期记录
      const expirationTimestamp = Date.now() - this.config.retentionDays * 24 * 60 * 60 * 1000
      for (const item of sortedItems) {
        if (item.timestamp < expirationTimestamp) {
          toDelete.add(item)
        } else {
          // 由于已按时间排序，如果当前这条不过期，后面的肯定更不过期
          break
        }
      }

      // 2. 基于最大条数过滤多出记录
      const remainingCount = sortedItems.length - toDelete.size
      if (remainingCount > this.config.maxItems) {
        let countToDelete = remainingCount - this.config.maxItems
        for (const item of sortedItems) {
          if (!toDelete.has(item)) {
            toDelete.add(item)
            countToDelete--
          }
          if (countToDelete <= 0) break
        }
      }

      if (toDelete.size > 0) {
        for (const item of toDelete) {
          await this.deleteItem(item.id)
        }
        console.log(`[Clipboard] 清理了 ${toDelete.size} 条过期/超限的旧记录`)
      }
    } catch (error) {
      console.error('[Clipboard] 清理旧记录失败:', error)
    }
  }

  // 检查并清理图片存储（超过总大小限制）
  private async checkAndCleanImageStorage(): Promise<void> {
    try {
      const allItems = await this.getAllItems()
      const imageItems = allItems.filter((item) => item.type === 'image' && item.imagePath)

      // 计算总大小
      let totalSize = 0
      for (const item of imageItems) {
        try {
          const stat = await fs.stat(item.imagePath!)
          totalSize += stat.size
        } catch {
          // 文件不存在，忽略
        }
      }

      // 超过限制，删除最旧的图片
      if (totalSize > this.config.maxTotalImageSize) {
        const sortedImages = imageItems.sort((a, b) => a.timestamp - b.timestamp)

        for (const item of sortedImages) {
          if (totalSize <= this.config.maxTotalImageSize * 0.8) {
            break
          }

          try {
            const stat = await fs.stat(item.imagePath!)
            await fs.unlink(item.imagePath!)
            totalSize -= stat.size
            console.log('[Clipboard] 删除旧图片:', item.imagePath)
          } catch {
            // 文件已不存在
          }
        }
      }
    } catch (error) {
      console.error('[Clipboard] 清理图片存储失败:', error)
    }
  }

  // 获取所有记录
  private async getAllItems(): Promise<ClipboardItem[]> {
    try {
      const docs = await lmdbInstance.promises.allDocs(`${this.DB_BUCKET}/`)
      if (!docs || !Array.isArray(docs)) {
        return []
      }

      return docs.map((doc) => {
        // 从 _id 中提取原始 id (移除前缀)
        return {
          id: doc._id.replace(`${this.DB_BUCKET}/`, ''),
          ...doc
        } as unknown as ClipboardItem
      })
    } catch (error) {
      console.error('[Clipboard] 获取所有记录失败:', error)
      return []
    }
  }

  // 分页查询
  public async getHistory(
    page: number = 1,
    pageSize: number = 50,
    filter?: string
  ): Promise<{ items: any[]; total: number; page: number; pageSize: number }> {
    try {
      let allItems = await this.getAllItems()

      // 过滤（只支持关键词搜索）
      if (filter) {
        const keyword = filter.toLowerCase()
        allItems = allItems.filter((item) => {
          // 搜索文本内容
          if (item.content?.toLowerCase().includes(keyword)) {
            return true
          }
          // 搜索文件名（搜索 files 数组中的所有文件名）
          if (item.files) {
            return item.files.some((file: FileItem) => file.name.toLowerCase().includes(keyword))
          }
          // 搜索预览文本
          if (item.preview?.toLowerCase().includes(keyword)) {
            return true
          }
          return false
        })
      }

      // 按时间倒序
      allItems.sort((a, b) => b.timestamp - a.timestamp)

      const total = allItems.length
      const start = (page - 1) * pageSize
      const end = start + pageSize
      const items = allItems.slice(start, end)

      // 对于文件类型，检查文件是否存在
      const itemsWithStatus = await Promise.all(
        items.map(async (item) => {
          if (item.type === 'file' && item.files) {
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
          return item
        })
      )

      return {
        items: itemsWithStatus,
        total,
        page,
        pageSize
      }
    } catch (error) {
      console.error('[Clipboard] 查询历史记录失败:', error)
      return { items: [], total: 0, page, pageSize }
    }
  }

  // 搜索
  public async search(keyword: string): Promise<ClipboardItem[]> {
    const result = await this.getHistory(1, 1000, keyword)
    return result.items
  }

  // 删除单条记录
  public async deleteItem(id: string): Promise<boolean> {
    try {
      const docId = `${this.DB_BUCKET}/${id}`
      const doc = await lmdbInstance.promises.get(docId)

      if (doc) {
        // 如果是图片，删除文件
        if (doc.type === 'image' && doc.imagePath) {
          try {
            await fs.unlink(doc.imagePath)
            console.log('[Clipboard] 删除图片文件:', doc.imagePath)
          } catch {
            // 文件可能已被删除
          }
        }

        await lmdbInstance.promises.remove(docId)
        console.log('[Clipboard] 删除剪贴板记录:', id)
        return true
      }
      return false
    } catch (error) {
      console.error('[Clipboard] 删除记录失败:', error)
      return false
    }
  }

  // 清空历史
  public async clear(type?: ClipboardType): Promise<number> {
    try {
      let allItems = await this.getAllItems()

      if (type) {
        allItems = allItems.filter((item) => item.type === type)
      }

      let count = 0
      for (const item of allItems) {
        const success = await this.deleteItem(item.id)
        if (success) count++
      }

      console.log(`清空了 ${count} 条记录`)
      return count
    } catch (error) {
      console.error('[Clipboard] 清空历史失败:', error)
      return 0
    }
  }

  // 写回剪贴板
  public async writeToClipboard(id: string): Promise<boolean> {
    try {
      const docId = `${this.DB_BUCKET}/${id}`
      const doc = await lmdbInstance.promises.get(docId)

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
            const currentHash = createHash('md5').update(currentBuffer).digest('hex')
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

      // 删除原纪录
      await lmdbInstance.promises.remove(docId)

      // 根据类型写回（原生模块会处理去重，不会触发重复事件）
      switch (item.type) {
        case 'text':
          if (item.content) {
            clipboard.writeText(item.content)
            return true
          }
          break

        case 'image':
          if (item.imagePath) {
            try {
              const imageBuffer = await fs.readFile(item.imagePath)
              const image = nativeImage.createFromBuffer(imageBuffer)
              clipboard.writeImage(image)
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
              writeClipboardFiles(filePaths)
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

  // 获取状态
  public async getStatus(): Promise<{
    isRunning: boolean
    itemCount: number
    imageCount: number
    imageStorageSize: number
  }> {
    try {
      const allItems = await this.getAllItems()
      const imageItems = allItems.filter((item) => item.type === 'image' && item.imagePath)

      let imageStorageSize = 0
      for (const item of imageItems) {
        try {
          const stat = await fs.stat(item.imagePath!)
          imageStorageSize += stat.size
        } catch {
          // 忽略
        }
      }

      return {
        isRunning: this.isRunning,
        itemCount: allItems.length,
        imageCount: imageItems.length,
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
