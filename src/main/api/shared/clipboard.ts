import { z } from 'zod'
import {
  clipboardContracts as contracts,
  type ClipboardHistoryPage
} from '../../../shared/ipc/contracts'
import { defineIpcHandler } from '../../common/ipcContract'
import { WindowManager } from '../../core/native'
import clipboardManager from '../../managers/clipboardManager'
import windowManager from '../../managers/windowManager'

const optionalPaste = z.boolean().nullish()
const writeContentSchema = z.discriminatedUnion('type', [
  z.looseObject({ type: z.literal('text'), content: z.string() }),
  z.looseObject({ type: z.literal('image'), content: z.string() }),
  // 兼容旧插件的混合数组，文件管理器会继续检查路径是否有效。
  z.looseObject({
    type: z.literal('file'),
    content: z.union([
      z.string(),
      z.array(z.unknown()).transform((paths) => paths.filter((path) => typeof path === 'string'))
    ])
  })
])
// 旧插件仍可能传入历史条数或图片总容量，忽略这些已移除的配置。
const configSchema = z.object({
  maxImageSize: z.number().optional(),
  retentionDays: z.number().optional()
})
const unavailableStatus = {
  isRunning: false,
  itemCount: 0,
  imageCount: 0,
  imageStorageSize: 0
}

/**
 * 为查询失败或无效参数构造空历史分页。
 * @param page 原调用的页码，缺省或无效时使用历史查询默认值。
 * @param pageSize 原调用的每页条数，缺省或无效时使用历史查询默认值。
 * @returns 兼容旧调用方的空分页。
 */
function emptyHistory(page: unknown, pageSize: unknown): ClipboardHistoryPage {
  return {
    items: [],
    total: 0,
    page: typeof page === 'number' && Number.isFinite(page) ? page : 1,
    pageSize: typeof pageSize === 'number' && Number.isFinite(pageSize) ? pageSize : 50
  }
}

/**
 * 剪贴板历史管理API - 主程序和插件共享
 */
export class ClipboardAPI {
  /**
   * 安装主程序和插件共用的剪贴板调用处理器。
   * @returns 无返回值。
   */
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
    defineIpcHandler(
      contracts.getHistory,
      async (_event, ...[page, pageSize, filter, options]) => {
        try {
          // 保留历史调用方显式传入 null 分页参数时的原有透传语义。
          return await clipboardManager.getHistory(
            page as number | undefined,
            pageSize as number | undefined,
            filter ?? undefined,
            options ?? undefined
          )
        } catch (error) {
          console.error('[Clipboard] 获取剪贴板历史失败:', error)
          // 管理器异常时保留已通过校验的显式 null 分页元数据，与旧实现保持一致。
          return {
            items: [],
            total: 0,
            page: page === undefined ? 1 : page,
            pageSize: pageSize === undefined ? 50 : pageSize
          }
        }
      },
      {
        argsSchema: z.tuple([
          z.number().nullish(),
          z.number().nullish(),
          z.string().nullish(),
          z
            .looseObject({
              type: z.enum(['text', 'image', 'file']).optional(),
              projection: z.enum(['full', 'summary']).optional()
            })
            .nullish()
        ]),
        onValidationError: (_error, [page, pageSize]) => emptyHistory(page, pageSize)
      }
    )

    // 按需生成指定历史图片的缩略图。
    defineIpcHandler(
      contracts.getImageThumbnail,
      async (_event, idOrPath) => {
        try {
          return await clipboardManager.getImageThumbnail(idOrPath)
        } catch (error) {
          console.error('[Clipboard] 获取缩略图失败:', error)
          return null
        }
      },
      { argsSchema: z.tuple([z.string()]), onValidationError: () => null }
    )

    // 搜索剪贴板
    defineIpcHandler(
      contracts.search,
      async (_event, keyword = '') => {
        try {
          return await clipboardManager.search(keyword ?? '')
        } catch (error) {
          console.error('[Clipboard] 搜索剪贴板失败:', error)
          return []
        }
      },
      { argsSchema: z.tuple([z.string().nullish()]), onValidationError: () => [] }
    )

    // 删除剪贴板记录
    defineIpcHandler(
      contracts.delete,
      async (_event, id) => {
        try {
          const result = await clipboardManager.deleteItem(id)
          return { success: result }
        } catch (error) {
          console.error('[Clipboard] 删除剪贴板记录失败:', error)
          return { success: false }
        }
      },
      { argsSchema: z.tuple([z.string()]), onValidationError: () => ({ success: false }) }
    )

    // 清空剪贴板历史
    defineIpcHandler(
      contracts.clear,
      async (_event, type = undefined) => {
        try {
          // 兼容旧插件传入空字符串表示清空全部分类。
          const count = await clipboardManager.clear(type || undefined)
          return { success: true, count }
        } catch (error) {
          console.error('[Clipboard] 清空剪贴板历史失败:', error)
          return { success: false, count: 0 }
        }
      },
      {
        argsSchema: z.tuple([z.enum(['text', 'image', 'file', '']).nullish()]),
        onValidationError: () => ({ success: false, count: 0 })
      }
    )

    // 获取剪贴板状态
    defineIpcHandler(
      contracts.getStatus,
      async () => {
        try {
          return await clipboardManager.getStatus()
        } catch (error) {
          console.error('[Clipboard] 获取剪贴板状态失败:', error)
          return unavailableStatus
        }
      },
      { argsSchema: z.tuple([]), onValidationError: () => unavailableStatus }
    )

    // 写回剪贴板
    defineIpcHandler(
      contracts.write,
      async (_event, id, shouldPaste = true) => {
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
      },
      {
        argsSchema: z.tuple([z.string(), optionalPaste]),
        onValidationError: () => ({ success: false })
      }
    )

    // 直接写入内容并粘贴
    defineIpcHandler(
      contracts.writeContent,
      async (_event, data, shouldPaste = true) => {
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
      },
      {
        argsSchema: z.tuple([writeContentSchema, optionalPaste]),
        onValidationError: () => ({ success: false })
      }
    )

    // 更新剪贴板配置
    defineIpcHandler(
      contracts.updateConfig,
      (_event, config) => {
        try {
          clipboardManager.updateConfig(config)
          return { success: true }
        } catch (error) {
          console.error('[Clipboard] 更新剪贴板配置失败:', error)
          return { success: false }
        }
      },
      {
        argsSchema: z.tuple([configSchema]),
        onValidationError: () => ({ success: false })
      }
    )
  }
}

export default new ClipboardAPI()
