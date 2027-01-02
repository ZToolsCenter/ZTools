import type { IpcMainInvokeEvent, WebContents } from 'electron'
import windowManager from '../../../managers/windowManager.js'
import floatingOverlayWindowManager from '../../../core/floatingOverlayWindowManager'
import { getSettingDialogs } from '../../../managers/plugin/pluginViewFactory'
import detachedWindowManager from '../../../core/detachedWindowManager.js'
import settingsAPI from '../../renderer/settings.js'
import windowAPI from '../../renderer/window.js'
import { getPluginHostWindow } from '../pluginHostWindow'
import { getHostWindowMaterial } from '../../../utils/windowMaterial'
import type { WindowBackground } from '@shared/windowBackground'
import type {
  FloatingPopoverAnchor,
  FloatingPopoverOpenRequest,
  FloatingPopoverPayload
} from '@shared/floatingPopover'
import type { GlassContextMenuItem, GlassContextMenuShowOptions } from '@shared/contextMenu'
import type { InternalRegistrarContext } from './types'

/**
 * 将已鉴权的浮层请求解析到原视图或对应的可信设置栈顶子窗。
 * @param event 已经通过通道权限检查的 IPC 事件。
 * @param dialogName 设置主文档提交的子窗名称。
 * @returns 可用于定位的页面，子窗请求不可信或已失效时返回 null。
 */
function resolveOverlayAnchor(event: IpcMainInvokeEvent, dialogName?: string): WebContents | null {
  if (dialogName === undefined) return event.sender
  // 子窗坐标只允许原设置视图的顶层文档使用，事件和会话仍由该原视图持有。
  if (typeof dialogName !== 'string' || event.senderFrame !== event.sender.mainFrame) return null
  return getSettingDialogs(event.sender)?.resolveOverlayAnchor(dialogName) ?? null
}

/**
 * 注册宿主窗口外观、主题和插件浮层相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerWindowAndTheme(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  handleProtectedInternal('internal:set-window-opacity', async (_event, opacity: number) => {
    return await windowAPI.setWindowOpacity(opacity)
  })

  handleProtectedInternal(
    'internal:get-window-background',
    /**
     * 读取宿主当前显示的明暗背景覆盖值，包括进行中的预览。
     * @param _event 发起请求的插件 IPC 事件。
     * @returns 当前的明暗背景覆盖值。
     * @throws 调用方未获此内部 API 的权限时抛出错误。
     */
    (_event) => {
      // 通过内置 API 鉴权后才读取宿主设置。
      return context.getWindowBackgroundHost().getCurrentWindowBackground()
    }
  )

  handleProtectedInternal(
    'internal:update-window-background',
    /**
     * 鉴权后预览或保存宿主背景，并将预览绑定到调用页面。
     * @param event 请求更新背景的 IPC 事件。
     * @param mode 要更新的主题。
     * @param color 新 RGBA 色值，null 表示重置。
     * @param preview 是否仅更新预览。
     * @returns 无返回值。
     * @throws 缺少权限或保存失败时抛出错误。
     */
    (event, mode: keyof WindowBackground, color: string | null, preview: boolean) => {
      // 使用内置设置通道的现有鉴权，避免普通插件修改宿主外观。
      context.getWindowBackgroundHost().updateWindowBackground(mode, color, preview, event.sender)
    }
  )

  handleProtectedInternal('internal:set-window-default-height', async (_event, height: number) => {
    return await settingsAPI.setWindowDefaultHeight(height)
  })

  handleProtectedInternal(
    'internal:set-compact-main-window-header',
    async (_event, enabled: boolean) => {
      return settingsAPI.setCompactMainWindowHeader(enabled)
    }
  )

  handleProtectedInternal('internal:set-theme', async (_event, theme: string) => {
    return await settingsAPI.setTheme(theme)
  })

  handleProtectedInternal('internal:get-window-material', (event) => {
    return getHostWindowMaterial(getPluginHostWindow(event.sender, context.getMainWindow()))
  })

  // 更新窗口呼出位置策略（直接通知主进程）
  handleProtectedInternal(
    'internal:update-window-position-strategy',
    async (_event, strategy: string) => {
      await windowAPI.updateWindowPositionStrategy(strategy)
      return { success: true }
    }
  )

  handleProtectedInternal(
    'internal:show-glass-context-menu',
    /**
     * 以插件视图为调用方打开独立菜单。
     * @param event 调用菜单的插件 IPC 事件。
     * @param items 可跨进程传输的菜单条目。
     * @param options 可选的锚点或屏幕坐标。
     * @returns 选中的菜单项 ID，取消时为 null。
     * @throws 调用方没有此内部 API 的权限时抛出权限错误。
     */
    async (event, items: GlassContextMenuItem[], options?: GlassContextMenuShowOptions) => {
      // 通过已登记的宿主定位和移交焦点，会话仍绑定原有调用方。
      const anchor = resolveOverlayAnchor(event, options?.dialogName)
      if (!anchor) return null
      return floatingOverlayWindowManager.showMenu(event.sender, items, options, undefined, anchor)
    }
  )
  handleProtectedInternal(
    'internal:close-glass-context-menu',
    /**
     * 关闭该插件视图打开的独立菜单。
     * @param event 调用方的 IPC 事件。
     * @param callerRequestId 可选的调用方请求序号，传入时仅关闭指定菜单。
     * @returns 找到并关闭该调用方的菜单时为 true。
     * @throws 调用方没有此内部 API 的权限时抛出权限错误。
     */
    (event, callerRequestId?: number) => {
      // 内部通道先鉴权，再由浮层管理器校验菜单归属。
      return floatingOverlayWindowManager.closeMenu(event.sender, callerRequestId)
    }
  )
  handleProtectedInternal(
    'internal:floating-popover-open',
    /**
     * 以插件视图为调用方打开通用浮层。
     * @param event 调用方的 IPC 事件。
     * @param request 本次浮层请求。
     * @returns 请求是否已接受。
     * @throws 调用方未获授权时抛出 PermissionDeniedError。
     */
    (event, request: FloatingPopoverOpenRequest) => {
      // 时间、颜色和多选共用同一个受信子窗锚点。
      const anchor = resolveOverlayAnchor(event, request?.dialogName)
      return !!anchor && floatingOverlayWindowManager.openPopover(event.sender, request, anchor)
    }
  )
  handleProtectedInternal(
    'internal:floating-popover-sync',
    /**
     * 同步插件视图所持有会话的浮层载荷。
     * @param event 调用方的 IPC 事件。
     * @param sessionId 调用方会话 ID。
     * @param payload 更新后的浮层载荷。
     * @param anchor 可选的调用方视口锚点。
     * @returns 当前调用方会话是否接收了更新。
     * @throws 调用方未获授权时抛出 PermissionDeniedError。
     */
    (event, sessionId: string, payload: FloatingPopoverPayload, anchor?: FloatingPopoverAnchor) => {
      return floatingOverlayWindowManager.syncPopover(event.sender, sessionId, payload, anchor)
    }
  )
  handleProtectedInternal(
    'internal:floating-popover-close',
    /**
     * 关闭当前插件视图持有的浮层会话。
     * @param event 调用方的 IPC 事件。
     * @param sessionId 调用方会话 ID。
     * @returns 当前调用方会话是否已关闭。
     * @throws 调用方未获授权时抛出 PermissionDeniedError。
     */
    (event, sessionId: string) => {
      return floatingOverlayWindowManager.closePopover(event.sender, sessionId)
    }
  )

  // 通知主渲染进程更新主题色
  handleProtectedInternal(
    'internal:update-primary-color',
    /**
     * 校验设置页权限并发布主题色变更。
     * @param _event 发起更新的 IPC 事件。
     * @param primaryColor 主题色名称。
     * @param customColor 自定义主题色。
     * @returns 发布成功结果的 Promise。
     * @throws 调用方无权更新主题色时拒绝请求。
     */
    async (_event, primaryColor: string, customColor?: string) => {
      // 通过主窗口的广播入口，让打开的独立窗口收到同一次更新。
      windowManager.broadcastPrimaryColor(primaryColor, customColor)

      return { success: true }
    }
  )

  // 通知主渲染进程更新亚克力透明度
  handleProtectedInternal(
    'internal:update-acrylic-opacity',
    async (_event, lightOpacity: number, darkOpacity: number) => {
      // 广播到主渲染进程
      context
        .getMainWindow()
        ?.webContents.send('update-acrylic-opacity', { lightOpacity, darkOpacity })

      // 广播到所有分离窗口
      detachedWindowManager.broadcastToAllWindows('update-acrylic-opacity', {
        lightOpacity,
        darkOpacity
      })

      return { success: true }
    }
  )
}
