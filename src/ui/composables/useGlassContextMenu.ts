import { onBeforeUnmount, type Ref } from 'vue'
import type { GlassContextMenuBridge } from '@shared/contextMenu'
import { resolveZToolsBridgeMethod } from '../utils/bridge'

export type GlassContextMenuCallerBridge = Partial<
  Pick<GlassContextMenuBridge, 'showGlassContextMenu' | 'closeGlassContextMenu'>
>

export interface UseGlassContextMenuOptions {
  /** 当前原生玻璃菜单是否处于展开状态的响应式引用或读取函数。 */
  isOpen: Ref<boolean> | (() => boolean)
  /** 日志前缀标识，用于区分调用组件。 */
  logTag?: string
}

type ShowGlassContextMenuFn = NonNullable<GlassContextMenuBridge['showGlassContextMenu']>
type CloseGlassContextMenuFn = NonNullable<GlassContextMenuBridge['closeGlassContextMenu']>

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
 * @param options 菜单展开态追踪器及可选日志标识。
 * @returns 原生玻璃菜单的打开与关闭函数集合。
 */
export function useGlassContextMenu(
  options: UseGlassContextMenuOptions
): GlassContextMenuCallerBridge {
  const bridge = resolveGlassContextMenuBridge()

  onBeforeUnmount(() => {
    // 卸载时仅在菜单仍展开时通知主进程收起，避免残留悬空窗口或误关其他调用方菜单。
    const open = typeof options.isOpen === 'function' ? options.isOpen() : options.isOpen.value
    if (!open) return
    const tag = options.logTag ?? 'useGlassContextMenu'
    void bridge.closeGlassContextMenu?.().catch((error) => {
      console.error(`[${tag}] 关闭菜单失败:`, error)
    })
  })

  return bridge
}
