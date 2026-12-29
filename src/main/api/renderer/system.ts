import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  nativeImage,
  session,
  shell,
  type WebContents
} from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import clipboardManager from '../../managers/clipboardManager'
import appleScriptHelper from '../../utils/appleScriptHelper'
import { isWindows11, openDialog } from '../../utils/windowUtils'
import { getAvatarPath } from '../../core/appData/appDataPaths'
import floatingOverlayWindowManager from '../../core/floatingOverlayWindowManager'
import pluginToastAPI from '../plugin/toast'
import type {
  FloatingPopoverAnchor,
  FloatingPopoverOpenRequest,
  FloatingPopoverPayload
} from '@shared/floatingPopover'
import type { GlassContextMenuItem, GlassContextMenuShowOptions } from '@shared/contextMenu'

// 头像目录
const AVATAR_DIR = getAvatarPath()
const SEARCH_WALLPAPER_MAX_WIDTH = 1920
const SEARCH_WALLPAPER_JPEG_QUALITY = 85

/**
 * 系统集成API - 主程序专用
 * 包含终端、访达、剪贴板等系统功能
 */
export class SystemAPI extends MainWindowClient {
  /**
   * 绑定主窗口来源，初始化本模块的宿主服务。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @returns 无返回值。
   */
  public init(mainWindow: MainWindowSource): void {
    this.mainWindow = mainWindow
    this.setupIPC()
  }

  /**
   * 判断 IPC 是否来自默认会话的宿主顶层渲染窗口。
   * @param sender 发出请求的 WebContents。
   * @returns 发送方属于默认会话且为顶层窗口页面时返回 true。
   */
  private isHostWindowSender(sender: WebContents): boolean {
    return (
      BrowserWindow.fromWebContents(sender)?.webContents === sender &&
      sender.session === session.defaultSession
    )
  }

  /**
   * 注册主渲染进程的系统集成服务。
   * @returns 无返回值。
   */
  private setupIPC(): void {
    // 基础工具
    ipcMain.handle('open-external', (_event, url: string) => this.openExternal(url))
    ipcMain.handle('copy-to-clipboard', (_event, text: string) => this.copyToClipboard(text))

    // 系统集成
    ipcMain.handle('open-terminal', (_event, path: string) => this.openTerminal(path))
    ipcMain.handle('get-finder-path', () => this.getFinderPath())
    ipcMain.handle('get-last-copied-content', (_event, timeLimit?: number) =>
      this.getLastCopiedContent(timeLimit)
    )
    ipcMain.handle('get-frontmost-app', () => this.getFrontmostApp())
    ipcMain.handle('activate-app', (_event, identifier: string, type?: string) =>
      this.activateApp(identifier, type)
    )
    ipcMain.handle('reveal-in-finder', (_event, filePath: string) => this.revealInFinder(filePath))
    ipcMain.handle('check-file-paths', (_event, paths: string[]) => this.checkFilePaths(paths))

    // UI
    ipcMain.handle('show-context-menu', (event, menuItems) =>
      this.showContextMenu(event, menuItems)
    )
    ipcMain.handle(
      'show-glass-context-menu',
      /**
       * 处理宿主渲染窗口打开独立菜单的请求（主窗口、更新窗、超级面板、分离标题栏等）。
       * @param event 请求菜单的 IPC 事件。
       * @param items 可跨进程传输的菜单条目。
       * @param options 可选的锚点或屏幕坐标。
       * @returns 选中的菜单项 ID，取消或请求来自非宿主页面时为 null。
       */
      (event, items: GlassContextMenuItem[], options?: GlassContextMenuShowOptions) => {
        // 仅放行默认会话的宿主顶层窗口，插件视图统一走带权限校验的内部通道。
        if (!this.isHostWindowSender(event.sender)) return null
        return floatingOverlayWindowManager.showMenu(event.sender, items, options)
      }
    )
    ipcMain.handle(
      'close-glass-context-menu',
      /**
       * 关闭该渲染进程打开的独立菜单。
       * @param event 调用方的 IPC 事件。
       * @param callerRequestId 可选的调用方请求序号，传入时仅关闭指定菜单。
       * @returns 找到并关闭该调用方的菜单时为 true。
       */
      (event, callerRequestId?: number) =>
        floatingOverlayWindowManager.closeMenu(event.sender, callerRequestId)
    )
    ipcMain.handle(
      'floating-popover:open',
      /**
       * 为宿主顶层渲染页面打开通用浮层。
       * @param event 调用方的 IPC 事件。
       * @param request 本次浮层请求。
       * @returns 请求是否已接受。
       */
      (event, request: FloatingPopoverOpenRequest) => {
        // 插件视图统一使用独立鉴权的内部通道。
        if (!this.isHostWindowSender(event.sender)) return false
        return floatingOverlayWindowManager.openPopover(event.sender, request)
      }
    )
    ipcMain.handle(
      'floating-popover:sync',
      /**
       * 为宿主顶层渲染页面同步当前浮层载荷。
       * @param event 调用方的 IPC 事件。
       * @param sessionId 调用方会话 ID。
       * @param payload 更新后的浮层载荷。
       * @param anchor 可选的调用方视口锚点。
       * @returns 当前调用方会话是否接收了更新。
       */
      (
        event,
        sessionId: string,
        payload: FloatingPopoverPayload,
        anchor?: FloatingPopoverAnchor
      ) => {
        if (!this.isHostWindowSender(event.sender)) return false
        return floatingOverlayWindowManager.syncPopover(event.sender, sessionId, payload, anchor)
      }
    )
    ipcMain.handle(
      'floating-popover:close',
      /**
       * 处理宿主顶层渲染页面主动关闭浮层的请求。
       * @param event 调用方的 IPC 事件。
       * @param sessionId 调用方会话 ID。
       * @returns 当前调用方会话是否已关闭。
       */
      (event, sessionId: string) => {
        if (!this.isHostWindowSender(event.sender)) return false
        return floatingOverlayWindowManager.closePopover(event.sender, sessionId)
      }
    )
    ipcMain.handle(
      'show-toast',
      /**
       * 处理宿主渲染窗口弹出全局非阻塞 Toast 提示的请求。
       * @param event 请求提示的 IPC 事件。
       * @param options 提示文案、语义类型、持续时长与位置。
       * @returns 展示成功返回 true，非宿主来源或消息为空时返回 false。
       */
      (
        event,
        options: {
          message: string
          type?: 'info' | 'success' | 'warning' | 'error'
          duration?: number
          position?: 'top' | 'bottom'
        }
      ) => {
        // 仅放行宿主顶层窗口，且拦截空白文案。
        if (!this.isHostWindowSender(event.sender)) return false
        const message = typeof options?.message === 'string' ? options.message.trim() : ''
        if (!message) return false
        pluginToastAPI.showToast({
          message,
          type: options.type,
          duration: options.duration,
          position: options.position
        })
        return true
      }
    )
    ipcMain.handle('select-avatar', () => this.selectAvatar())
    ipcMain.handle('select-image-file', () => this.selectImageFile())

    // App Info
    ipcMain.handle('get-app-version', () => app.getVersion())
    ipcMain.handle('get-app-name', () => app.getName())
    ipcMain.handle('get-system-versions', () => process.versions)
    ipcMain.on('get-platform', (event) => {
      event.returnValue = process.platform
    })
    ipcMain.handle('is-windows11', () => isWindows11())
  }

  private async openExternal(url: string): Promise<void> {
    try {
      await shell.openExternal(url)
    } catch (error) {
      console.error('[System] 打开外部链接失败:', error)
      throw error
    }
  }

  private async copyToClipboard(text: string): Promise<void> {
    try {
      clipboard.writeText(text)
    } catch (error) {
      console.error('[System] 复制到剪贴板失败:', error)
      throw error
    }
  }

  private async openTerminal(path: string): Promise<void> {
    try {
      await appleScriptHelper.openInTerminal(path)
    } catch (error) {
      console.error('[System] 在终端打开失败:', error)
      throw error
    }
  }

  private async getFinderPath(): Promise<string | null> {
    try {
      return await appleScriptHelper.getFinderPath()
    } catch (error) {
      console.error('[System] 获取访达路径失败:', error)
      return null
    }
  }

  /**
   * 获取最近复制的内容（供渲染进程被动即时查询）。
   *
   * @param timeLimit 可选的时间限制（毫秒），不传或传 0 表示无时间限制。
   * @returns 最近复制的内容对象；无有效内容时返回 null。
   */
  private async getLastCopiedContent(timeLimit?: number): Promise<{
    type: 'text' | 'image' | 'file'
    data: string | Array<{ path: string; name: string; isDirectory: boolean }>
    timestamp: number
  } | null> {
    try {
      return await clipboardManager.getLastCopiedContent(timeLimit)
    } catch (error) {
      console.error('[System] 获取最后复制内容失败:', error)
      return null
    }
  }

  private async getFrontmostApp(): Promise<{
    name: string
    bundleId: string
    path: string
  } | null> {
    try {
      return await appleScriptHelper.getFrontmostApp()
    } catch (error) {
      console.error('[System] 获取当前激活应用失败:', error)
      return null
    }
  }

  private async activateApp(
    identifier: string,
    type: string = 'name'
  ): Promise<{ success: boolean; error?: string }> {
    try {
      let result = false

      switch (type) {
        case 'bundleId':
          result = await appleScriptHelper.activateAppByBundleId(identifier)
          break
        case 'path':
          result = await appleScriptHelper.activateAppByPath(identifier)
          break
        case 'name':
        default:
          result = await appleScriptHelper.activateAppByName(identifier)
          break
      }

      if (result) {
        return { success: true }
      } else {
        return { success: false, error: '激活应用失败' }
      }
    } catch (error: unknown) {
      console.error('[System] 激活应用失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 在文件管理器中显示文件位置（跨平台）
   * macOS: 在 Finder 中显示并选中文件
   * Windows: 在资源管理器中显示并选中文件
   * Linux: 在文件管理器中显示并选中文件
   *
   * Electron 的 shell.showItemInFolder() 是跨平台的 API，
   * 会自动根据操作系统选择相应的文件管理器
   */
  public async revealInFinder(filePath: string): Promise<void> {
    try {
      if (!filePath) {
        throw new Error('文件路径不能为空')
      }

      // Electron 的 shell.showItemInFolder() 是跨平台的
      // 在 macOS 上会自动使用 Finder，Windows 上使用资源管理器，Linux 上使用文件管理器
      shell.showItemInFolder(filePath)
    } catch (error: unknown) {
      const platformName =
        process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'
      console.error(`[System] 在${platformName}文件管理器中显示文件失败:`, error)
      throw error
    }
  }

  /**
   * 为宿主打开独立菜单，并通过原有命令事件返回选择。
   * @param event 触发菜单的 IPC 事件。
   * @param menuItems 可跨 IPC 序列化的菜单项。
   * @returns 菜单结束或拒绝非宿主请求时结束的 Promise。
   */
  private async showContextMenu(
    event: Electron.IpcMainInvokeEvent,
    menuItems: GlassContextMenuItem[]
  ): Promise<void> {
    const { sender } = event
    // 旧通道与独立菜单通道使用同一宿主校验。
    if (!this.isHostWindowSender(sender)) return
    const selectedId = await floatingOverlayWindowManager.showMenu(sender, menuItems)

    // 菜单存续期间调用窗口可能已经关闭，只向仍有效的调用方回传。
    if (selectedId !== null && !sender.isDestroyed()) {
      sender.send('context-menu-command', selectedId)
    }
  }

  public async selectAvatar(): Promise<any> {
    try {
      const result = await openDialog(
        this.mainWindow,
        {
          title: '选择头像图片',
          filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
          properties: ['openFile']
        },
        '未选择文件'
      )
      if (!result.success) {
        return result
      }
      const originalPath = result.data!.filePaths[0]
      const ext = path.extname(originalPath)
      const fileName = `avatar${ext}`

      await fs.mkdir(AVATAR_DIR, { recursive: true })
      const avatarPath = path.join(AVATAR_DIR, fileName)
      await fs.copyFile(originalPath, avatarPath)

      return { success: true, path: pathToFileURL(avatarPath).href }
    } catch (error: unknown) {
      console.error('[System] 选择头像失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  public async selectImageFile(): Promise<any> {
    try {
      const result = await openDialog(
        this.mainWindow,
        {
          title: '选择图片',
          filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
          properties: ['openFile']
        },
        '未选择文件'
      )
      if (!result.success) {
        return result
      }
      const filePath = result.data!.filePaths[0]
      return { success: true, path: filePath, url: pathToFileURL(filePath).href }
    } catch (error: unknown) {
      console.error('[System] 选择图片失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 选择主搜索窗口壁纸，并将托管副本保存到头像目录。
   * @returns 包含托管文件路径、URL 和压缩状态的选择结果
   */
  public async selectSearchWallpaper(): Promise<{
    success: boolean
    path?: string
    url?: string
    width?: number
    height?: number
    compressed?: boolean
    error?: string
  }> {
    try {
      const result = await openDialog(
        this.mainWindow,
        {
          title: '选择主搜索窗口壁纸',
          filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
          properties: ['openFile']
        },
        '未选择文件'
      )
      if (!result.success) {
        return { success: false, error: result.error }
      }

      // 先解码原图并读取像素尺寸，无法识别的文件不写入托管目录。
      const originalPath = result.data!.filePaths[0]
      const sourceImage = nativeImage.createFromPath(originalPath)
      if (sourceImage.isEmpty()) {
        return { success: false, error: '无法读取所选图片' }
      }
      const sourceSize = sourceImage.getSize()
      if (sourceSize.width <= 0 || sourceSize.height <= 0) {
        return { success: false, error: '所选图片尺寸无效' }
      }

      // 使用唯一文件名规避 Chromium 对同 URL 图片资源的缓存。
      const shouldCompress = sourceSize.width > SEARCH_WALLPAPER_MAX_WIDTH
      const sourceExtension = path.extname(originalPath).toLowerCase()
      const managedExtension = shouldCompress
        ? sourceExtension === '.jpg' || sourceExtension === '.jpeg'
          ? '.jpg'
          : '.png'
        : sourceExtension
      const wallpaperPath = path.join(
        AVATAR_DIR,
        `search-wallpaper-${Date.now()}${managedExtension}`
      )

      await fs.mkdir(AVATAR_DIR, { recursive: true })

      let outputSize = sourceSize
      if (shouldCompress) {
        // 超宽图片等比缩小到 1920px，避免主窗口加载过大的纹理。
        const resizedImage = sourceImage.resize({
          width: SEARCH_WALLPAPER_MAX_WIDTH,
          quality: 'best'
        })
        if (resizedImage.isEmpty()) {
          return { success: false, error: '壁纸压缩失败' }
        }
        outputSize = resizedImage.getSize()
        const outputBuffer =
          managedExtension === '.jpg'
            ? resizedImage.toJPEG(SEARCH_WALLPAPER_JPEG_QUALITY)
            : resizedImage.toPNG()
        await fs.writeFile(wallpaperPath, outputBuffer)
      } else {
        // 未超过宽度限制时保留原始编码，避免不必要的画质损失。
        await fs.copyFile(originalPath, wallpaperPath)
      }

      // 新文件成功落盘后再清理旧托管副本，确保失败时仍可使用旧壁纸。
      await this.cleanupManagedSearchWallpapers(wallpaperPath)

      return {
        success: true,
        path: wallpaperPath,
        url: pathToFileURL(wallpaperPath).href,
        width: outputSize.width,
        height: outputSize.height,
        compressed: shouldCompress
      }
    } catch (error: unknown) {
      console.error('[System] 选择主搜索窗口壁纸失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 清理头像目录中的旧壁纸托管副本，仅保留当前文件。
   * @param keptFilePath 当前正在使用且必须保留的壁纸路径
   * @returns 清理完成后结束的 Promise
   */
  private async cleanupManagedSearchWallpapers(keptFilePath: string): Promise<void> {
    try {
      const entries = await fs.readdir(AVATAR_DIR, { withFileTypes: true })
      const keptPath = path.resolve(keptFilePath)

      // 删除范围严格限定为本功能生成的普通文件，避免影响头像和其他资源。
      await Promise.all(
        entries
          .filter((entry) => entry.isFile() && entry.name.startsWith('search-wallpaper-'))
          .map(async (entry) => {
            const candidatePath = path.resolve(AVATAR_DIR, entry.name)
            if (candidatePath !== keptPath) {
              await fs.unlink(candidatePath)
            }
          })
      )
    } catch (error) {
      // 清理失败不应回滚已经成功生成的新壁纸。
      console.warn('[System] 清理旧主搜索窗口壁纸失败:', error)
    }
  }

  private async checkFilePaths(
    paths: string[]
  ): Promise<Array<{ path: string; isDirectory: boolean; exists: boolean }>> {
    try {
      const results = await Promise.all(
        paths.map(async (filePath) => {
          try {
            const stats = await fs.stat(filePath)
            const result = {
              path: filePath,
              isDirectory: stats.isDirectory(),
              exists: true
            }
            return result
          } catch (error) {
            console.log('[System] 主进程：文件不存在或无权访问:', filePath, error)
            return {
              path: filePath,
              isDirectory: false,
              exists: false
            }
          }
        })
      )
      return results
    } catch (error) {
      console.error('[System] 主进程：检查文件路径失败:', error)
      return []
    }
  }
}

export default new SystemAPI()
