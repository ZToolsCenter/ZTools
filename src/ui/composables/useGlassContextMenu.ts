import { onBeforeUnmount } from 'vue'
import type { GlassContextMenuBridge } from '@shared/contextMenu'
import { resolveZToolsBridgeMethod } from '../utils/bridge'
import { useDialogWindowContext } from './useDialogWindowContext'

export type GlassContextMenuCallerBridge = Partial<
  Pick<GlassContextMenuBridge, 'showGlassContextMenu' | 'closeGlassContextMenu'>
>

export interface UseGlassContextMenuOptions {
  /** 日志前缀标识，用于区分调用组件。 */
  logTag?: string
}

type ShowGlassContextMenuFn = NonNullable<GlassContextMenuBridge['showGlassContextMenu']>
type CloseGlassContextMenuFn = NonNullable<GlassContextMenuBridge['closeGlassContextMenu']>
let nextRequestId = 0

/**
 * 解析内置插件或主渲染进程暴露的原生玻璃菜单桥接方法。
 *
 * @returns 可用的打开与关闭原生玻璃菜单函数集合。
 */
export function resolveGlassContextMenuBridge(): GlassContextMenuCallerBridge {
  // 通过共享桥接探测器解析内置插件 internal 或主渲染进程的菜单桥接方法。
  return {
    showGlassContextMenu: resolveZToolsBridgeMethod<ShowGlassContextMenuFn>('showGlassContextMenu'),
    closeGlassContextMenu:
      resolveZToolsBridgeMethod<CloseGlassContextMenuFn>('closeGlassContextMenu')
  }
}

/**
 * 统一接入原生玻璃菜单桥接，并在宿主组件卸载时自动收起仍处于展开态的菜单浮层。
 *
 * @param options 可选日志标识。
 * @returns 原生玻璃菜单的打开与关闭函数集合。
 */
export function useGlassContextMenu(
  options: UseGlassContextMenuOptions
): GlassContextMenuCallerBridge {
  const bridge = resolveGlassContextMenuBridge()
  const dialogContext = useDialogWindowContext()
  let activeRequestId: number | undefined
  let unregisterOverlay: (() => void) | undefined

  /**
   * 通过原文档桥接打开菜单，并为子窗等待焦点交接的阶段接管 ESC。
   * @param items 待展示的菜单项。
   * @param menuOptions 菜单的几何与样式参数。
   * @returns 菜单选中的条目 ID，取消时为 null。
   * @throws 打开菜单的 IPC 调用失败时抛出错误。
   */
  const showGlassContextMenu: ShowGlassContextMenuFn = async (items, menuOptions) => {
    // 使用负数请求序号，与搜索结果直接发送的正数序号分开。
    const requestId = --nextRequestId
    activeRequestId = requestId
    unregisterOverlay?.()
    const dialogName = dialogContext?.targetWindow.value?.name
    unregisterOverlay = dialogName ? dialogContext?.registerOverlay(cancelForEscape) : undefined
    try {
      return (
        (await bridge.showGlassContextMenu?.(items, {
          ...menuOptions,
          callerRequestId: requestId,
          dialogName
        })) ?? null
      )
    } finally {
      if (activeRequestId === requestId) {
        unregisterOverlay?.()
        unregisterOverlay = undefined
        activeRequestId = undefined
      }
    }
  }

  /**
   * 关闭当前组件持有的菜单请求。
   * @returns 已取消活动请求时为 true。
   */
  async function closeGlassContextMenu(): Promise<boolean> {
    // 延迟到达的关闭不得影响同一设置页面打开的新菜单。
    if (activeRequestId === undefined) return false
    try {
      return (await bridge.closeGlassContextMenu?.(activeRequestId)) ?? false
    } catch (error) {
      console.error(`[${options.logTag ?? 'useGlassContextMenu'}] 关闭菜单失败:`, error)
      return false
    }
  }

  /**
   * 在子窗仍接收键盘输入时先消费菜单的 ESC。
   * @returns 存在活动菜单请求时为 true。
   */
  function cancelForEscape(): boolean {
    if (activeRequestId === undefined) return false
    void closeGlassContextMenu()
    return true
  }

  onBeforeUnmount(cancelForEscape)

  return {
    showGlassContextMenu: bridge.showGlassContextMenu ? showGlassContextMenu : undefined,
    closeGlassContextMenu
  }
}
