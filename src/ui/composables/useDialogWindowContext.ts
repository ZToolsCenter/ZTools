import { inject, provide, type ComputedRef, type InjectionKey } from 'vue'

export interface DialogWindowContext {
  /** 独立子窗的 window 对象；未处于子窗模式时为 null。 */
  targetWindow: ComputedRef<Window | null>
  /** 独立子窗的 document 对象；未处于子窗模式时为 null。 */
  targetDocument: ComputedRef<Document | null>
  /** 子窗内局部浮层（下拉框、Tooltip 等）应 Teleport 到的挂载容器。 */
  portalContainer: ComputedRef<HTMLElement | null>
  /** 当前子树是否处于跨文档独立无框子窗内。 */
  isChildWindow: ComputedRef<boolean>
  /**
   * 注册子窗内局部浮层的 ESC 关闭回调（按后进先出栈顺序优先消费 ESC）。
   * 回调返回 true 表示成功关闭浮层并阻止弹窗继续处理本次 ESC。
   */
  registerOverlay: (close: () => boolean) => () => void
}

export interface ChildPopoverAnchorOptions {
  /** 与触发器的水平对齐方式。 */
  align?: 'start' | 'center' | 'end'
  /** 与触发器之间的垂直间距（CSS 像素）。 */
  sideOffset?: number
  /** 浮层最小宽度（CSS 像素）。 */
  minWidth?: number
  /** 浮层最大宽度（CSS 像素）。 */
  maxWidth?: number
  /** 浮层理想最大高度（CSS 像素）。 */
  maxHeight?: number
  /** 距离子窗边缘的安全留白（CSS 像素）。 */
  margin?: number
}

export interface ChildPopoverPositionResult {
  /** 应用于外层浮层容器的 fixed 定位与尺寸样式。 */
  panelStyle: Record<string, string>
  /** 内部滚动列表允许的最大高度（CSS 像素）。 */
  listMaxHeight: number
  /** 最终展开方向。 */
  placement: 'bottom' | 'top'
}

const DIALOG_WINDOW_CONTEXT_KEY: InjectionKey<DialogWindowContext> = Symbol(
  'ztools-dialog-window-context'
)

/**
 * 向弹窗子树提供独立子窗上下文，使内部下拉框、Tooltip 与剪贴板工具正确归属到子窗文档。
 *
 * @param context 当前独立子窗的窗口、文档、浮层容器与局部 ESC 注册接口。
 * @returns 无返回值。
 */
export function provideDialogWindowContext(context: DialogWindowContext): void {
  // 通过统一 InjectionKey 注入，隔离外层主页面上下文。
  provide(DIALOG_WINDOW_CONTEXT_KEY, context)
}

/**
 * 读取当前组件所处的独立子窗上下文。
 *
 * @returns 处于独立子窗上下文中时返回上下文对象，否则返回 null。
 */
export function useDialogWindowContext(): DialogWindowContext | null {
  // 缺省返回 null，确保未包裹在子窗内的组件保持原有页内或跨窗行为。
  return inject(DIALOG_WINDOW_CONTEXT_KEY, null)
}

/**
 * 计算独立子窗内局部下拉浮层的 fixed 定位与可用最大高度，自动翻转上下方向并限制在子窗视口内。
 *
 * @param anchorRect 触发器在子窗视口中的边界矩形。
 * @param viewportWidth 子窗视口宽度（CSS 像素）。
 * @param viewportHeight 子窗视口高度（CSS 像素）。
 * @param options 对齐方式、偏移量与尺寸限制配置。
 * @returns 浮层容器定位样式、内部滚动区最大高度与展开方向。
 */
export function computeChildPopoverPosition(
  anchorRect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width'>,
  viewportWidth: number,
  viewportHeight: number,
  options: ChildPopoverAnchorOptions = {}
): ChildPopoverPositionResult {
  const align = options.align ?? 'start'
  const sideOffset = options.sideOffset ?? 4
  const margin = options.margin ?? 8
  const desiredMaxHeight = options.maxHeight ?? 240
  const maxViewportWidth = Math.max(120, Math.floor(viewportWidth - margin * 2))

  // 计算不超出子窗宽度的最小与最大宽度约束。
  const rawMinWidth = options.minWidth ?? Math.round(anchorRect.width)
  const resolvedMinWidth = Math.min(maxViewportWidth, Math.max(120, Math.round(rawMinWidth)))
  const rawMaxWidth = options.maxWidth ?? Math.max(resolvedMinWidth, 320)
  const resolvedMaxWidth = Math.min(
    maxViewportWidth,
    Math.max(resolvedMinWidth, Math.round(rawMaxWidth))
  )

  // 计算水平基准位置，并按估算宽度限制在安全视口范围内。
  let left = anchorRect.left
  if (align === 'end') {
    left = anchorRect.right - resolvedMinWidth
  } else if (align === 'center') {
    left = anchorRect.left + (anchorRect.width - resolvedMinWidth) / 2
  }
  const clampedLeft = Math.max(
    margin,
    Math.min(
      Math.round(left),
      Math.max(margin, Math.floor(viewportWidth - margin - resolvedMinWidth))
    )
  )

  // 比较触发器上下可用空间：下方充足或优于上方时向下展开，否则向上翻转。
  const availableBelow = Math.max(
    0,
    Math.floor(viewportHeight - anchorRect.bottom - sideOffset - margin)
  )
  const availableAbove = Math.max(0, Math.floor(anchorRect.top - sideOffset - margin))
  const preferBottom =
    availableBelow >= Math.min(desiredMaxHeight, 160) || availableBelow >= availableAbove
  const placement: 'bottom' | 'top' = preferBottom ? 'bottom' : 'top'
  const chosenSpace = preferBottom ? availableBelow : availableAbove

  // 预留外框内边距与边框高度，避免滚动列表顶出浮层边界。
  const chromeHeight = 10
  const listMaxHeight = Math.max(
    88,
    Math.min(desiredMaxHeight, Math.max(88, chosenSpace - chromeHeight))
  )

  const panelStyle: Record<string, string> = {
    left: `${clampedLeft}px`,
    minWidth: `${resolvedMinWidth}px`,
    maxWidth: `${resolvedMaxWidth}px`
  }

  // 向上翻转时锚定 bottom，确保列表高度变化时底边始终紧贴触发器上方。
  if (placement === 'bottom') {
    panelStyle.top = `${Math.max(margin, Math.round(anchorRect.bottom + sideOffset))}px`
  } else {
    const bottomOffset = Math.max(margin, Math.round(viewportHeight - anchorRect.top + sideOffset))
    panelStyle.bottom = `${bottomOffset}px`
  }

  return {
    panelStyle,
    listMaxHeight,
    placement
  }
}
