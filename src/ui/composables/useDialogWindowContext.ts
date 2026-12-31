import { inject, provide, type ComputedRef, type InjectionKey } from 'vue'

export interface DialogWindowContext {
  /** 独立子窗的 window 对象；未处于子窗模式时为 null。 */
  targetWindow: ComputedRef<Window | null>
  /** 独立子窗的 document 对象；未处于子窗模式时为 null。 */
  targetDocument: ComputedRef<Document | null>
  /** 子窗内 Tooltip 等局部浮层的 Teleport 容器。 */
  portalContainer: ComputedRef<HTMLElement | null>
  /** 当前子树是否处于跨文档独立无框子窗内。 */
  isChildWindow: ComputedRef<boolean>
  /**
   * 注册浮层在子窗仍接收键盘输入时的 ESC 关闭回调（按后进先出顺序处理）。
   * 回调返回 true 表示成功关闭浮层并阻止弹窗继续处理本次 ESC。
   */
  registerOverlay: (close: () => boolean) => () => void
}

const DIALOG_WINDOW_CONTEXT_KEY: InjectionKey<DialogWindowContext> = Symbol(
  'ztools-dialog-window-context'
)

/**
 * 向弹窗子树提供独立子窗上下文，供浮层定位、Tooltip 与剪贴板工具使用。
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
