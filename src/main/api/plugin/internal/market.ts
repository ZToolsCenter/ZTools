import pluginsAPI from '../../renderer/plugins.js'
import notificationsAPI from '../../renderer/notifications.js'
import { getMarketInstallHistory } from '../../../core/storage/marketInstallHistory'
import type { InternalRegistrarContext } from './types'

/**
 * 注册插件市场、安装历史和通知相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerMarket(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  handleProtectedInternal('internal:get-market-install-history', (_event) => {
    return getMarketInstallHistory()
  })

  handleProtectedInternal(
    'internal:delete-market-install-history',
    (_event, username: string, names: string[]) => {
      return pluginsAPI.deleteMarketInstallHistory(username, names)
    },
    'bundled-setting'
  )

  handleProtectedInternal(
    'internal:merge-local-market-install-history',
    (_event, username: string) => {
      return pluginsAPI.mergeLocalMarketInstallHistory(username)
    },
    'bundled-setting'
  )

  handleProtectedInternal('internal:fetch-plugin-market', async (_event) => {
    return await pluginsAPI.market.fetchPluginMarket()
  })

  handleProtectedInternal(
    'internal:fetch-plugin-market-platforms',
    (_event, name: string) => pluginsAPI.market.fetchPluginMarketPlatforms(name),
    'bundled-setting'
  )

  handleProtectedInternal(
    'internal:fetch-plugin-market-recommendations',
    async (_event, limit?: number) => {
      return await pluginsAPI.market.fetchPluginMarketRecommendations(limit)
    }
  )

  handleProtectedInternal(
    'internal:fetch-plugin-market-comments',
    async (_event, pluginName: string, page?: number, pageSize?: number, anchorId?: number) => {
      return await pluginsAPI.market.fetchComments(pluginName, page, pageSize, anchorId)
    }
  )

  handleProtectedInternal(
    'internal:create-plugin-market-comment',
    async (_event, input: { pluginName: string; content: string; parentId?: number | null }) => {
      return await pluginsAPI.market.createComment(input)
    }
  )

  handleProtectedInternal(
    'internal:toggle-plugin-market-comment-like',
    async (_event, commentId: number) => {
      return await pluginsAPI.market.toggleCommentLike(commentId)
    }
  )

  handleProtectedInternal(
    'internal:delete-plugin-market-comment',
    async (_event, commentId: number) => {
      return await pluginsAPI.market.deleteComment(commentId)
    }
  )

  handleProtectedInternal('internal:notification-summary', async (_event) => {
    return await notificationsAPI.summary()
  })

  handleProtectedInternal(
    'internal:notification-list',
    async (_event, beforeId?: number, limit?: number, unreadOnly?: boolean) => {
      return await notificationsAPI.list(beforeId, limit, unreadOnly)
    }
  )

  handleProtectedInternal('internal:notification-mark-read', async (_event, id: number) => {
    return await notificationsAPI.markRead(id)
  })

  handleProtectedInternal('internal:notification-mark-all-read', async (_event) => {
    return await notificationsAPI.markAllRead()
  })

  handleProtectedInternal('internal:notification-archive', async (_event, id: number) => {
    return await notificationsAPI.archive(id)
  })

  handleProtectedInternal('internal:install-plugin-from-market', async (event, plugin: any) => {
    return await pluginsAPI.installer.installPluginFromMarket(plugin, event.sender)
  })

  handleProtectedInternal(
    'internal:cancel-plugin-market-download',
    async (_event, pluginNameOrTaskId: string) => {
      return pluginsAPI.installer.cancelPluginMarketDownload(pluginNameOrTaskId)
    }
  )

  handleProtectedInternal(
    'internal:install-plugin-from-npm',
    async (_event, options: { packageName: string; useChinaMirror?: boolean }) => {
      return await pluginsAPI.installer.installPluginFromNpm(
        options.packageName,
        options.useChinaMirror
      )
    }
  )
}
