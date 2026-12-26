import { ipcMain } from 'electron'
import { WindowManager } from '../../core/native'
import clipboardManager, {
  type ClipboardHistoryOptions,
  type ClipboardWriteContentData
} from '../../managers/clipboardManager'
import windowManager from '../../managers/windowManager'

/**
 * 剪贴板历史管理API - 主程序和插件共享
 */
export class ClipboardAPI {
  public init(): void {
    this.setupIPC()
  }

  /**
   * 注册剪贴板历史、内容写入和配置管理相关的 IPC 处理器。
   *
   * @returns 无返回值
   */
  private setupIPC(): void {
    // 获取剪贴板历史
    ipcMain.handle(
      'clipboard:get-history',
      async (
        _event,
        page: number,
        pageSize: number,
        filter?: string,
        options?: ClipboardHistoryOptions
      ) => {
        try {
          return await clipboardManager.getHistory(page, pageSize, filter, options)
        } catch (error) {
          console.error('[Clipboard] 获取剪贴板历史失败:', error)
          return { items: [], total: 0, page, pageSize }
        }
      }
    )

    // 按需生成指定历史图片的缩略图。
    ipcMain.handle('clipboard:get-thumbnail', async (_event, idOrPath: string) => {
      try {
        return await clipboardManager.getImageThumbnail(idOrPath)
      } catch (error) {
        console.error('[Clipboard] 获取缩略图失败:', error)
        return null
      }
    })

    // 搜索剪贴板
    ipcMain.handle('clipboard:search', async (_event, keyword: string) => {
      try {
        return await clipboardManager.search(keyword)
      } catch (error) {
        console.error('[Clipboard] 搜索剪贴板失败:', error)
        return []
      }
    })

    // 删除剪贴板记录
    ipcMain.handle('clipboard:delete', async (_event, id: string) => {
      try {
        const result = await clipboardManager.deleteItem(id)
        return { success: result }
      } catch (error) {
        console.error('[Clipboard] 删除剪贴板记录失败:', error)
        return { success: false }
      }
    })

    // 清空剪贴板历史
    ipcMain.handle('clipboard:clear', async (_event, type?: string) => {
      try {
        const count = await clipboardManager.clear(type as any)
        return { success: true, count }
      } catch (error) {
        console.error('[Clipboard] 清空剪贴板历史失败:', error)
        return { success: false, count: 0 }
      }
    })

    // 获取剪贴板状态
    ipcMain.handle('clipboard:get-status', async () => {
      try {
        return await clipboardManager.getStatus()
      } catch (error) {
        console.error('[Clipboard] 获取剪贴板状态失败:', error)
        return {
          isRunning: false,
          itemCount: 0,
          imageCount: 0,
          imageStorageSize: 0
        }
      }
    })

    // 写回剪贴板
    ipcMain.handle('clipboard:write', async (_event, id: string, shouldPaste: boolean = true) => {
      // 先隐藏窗口
      windowManager.hideWindow()
      // 设置窗口激活状态
      const previousActiveWindow = windowManager.getPreviousActiveWindow()
      if (previousActiveWindow) {
        clipboardManager.activateApp(previousActiveWindow)
      }
      try {
        const result = await clipboardManager.writeToClipboard(id)
        if (shouldPaste) {
          WindowManager.simulatePaste()
        }
        return { success: result }
      } catch (error) {
        console.error('[Clipboard] 写回剪贴板失败:', error)
        return { success: false }
      }
    })

    // 直接写入内容并粘贴
    ipcMain.handle(
      'clipboard:write-content',
      async (_event, data: ClipboardWriteContentData, shouldPaste: boolean = true) => {
        // 先隐藏窗口
        windowManager.hideWindow()
        // 设置窗口激活状态
        const previousActiveWindow = windowManager.getPreviousActiveWindow()
        if (previousActiveWindow) {
          clipboardManager.activateApp(previousActiveWindow)
        }
        try {
          const result = clipboardManager.writeContent(data)
          if (result && shouldPaste) {
            WindowManager.simulatePaste()
          }
          return { success: result }
        } catch (error) {
          console.error('[Clipboard] 写入剪贴板内容失败:', error)
          return { success: false }
        }
      }
    )

    // 更新剪贴板配置
    ipcMain.handle('clipboard:update-config', (_event, config: any) => {
      try {
        clipboardManager.updateConfig(config)
        return { success: true }
      } catch (error) {
        console.error('[Clipboard] 更新剪贴板配置失败:', error)
        return { success: false }
      }
    })
  }
}

export default new ClipboardAPI()
