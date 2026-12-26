import type { Ref } from 'vue'

export const DEFAULT_OVERLAY_REOPEN_GUARD_MS = 180

export interface UseOverlayTriggerGuardReturn {
  /** 在触发器指针按下瞬间记录浮层状态，防止慢松手导致同一次点击重开浮层。 */
  handleTriggerPointerDown: () => void
  /** 在指针取消或键盘激活时重置点击抑制标记，避免误吞后续点击。 */
  handleTriggerPointerCancel: () => void
  /** 消费并返回本次点击是否应被防重开逻辑拦截。 */
  consumeSuppressedClick: () => boolean
  /** 校验当前是否允许打开浮层（未处于展开态且已过失焦防重开窗口）。 */
  canOpen: () => boolean
  /** 记录浮层关闭状态：失焦关闭时启动防重开窗口，主动或选中关闭时立即放行。 */
  markClosed: (shouldGuard: boolean) => void
}

/**
 * 封装跨窗浮层触发器的防重开保护逻辑，避免点击已展开触发器导致失焦收起后立刻重开。
 *
 * @param isOpen 当前浮层展开态的响应式引用或读取函数。
 * @param guardWindowMs 失焦关闭后的防重开时间窗口（毫秒），默认 180ms。
 * @returns 指针拦截、点击消费、打开校验与关闭标记方法集合。
 */
export function useOverlayTriggerGuard(
  isOpen: Ref<boolean> | (() => boolean),
  guardWindowMs = DEFAULT_OVERLAY_REOPEN_GUARD_MS
): UseOverlayTriggerGuardReturn {
  let lastClosedAt = 0
  let suppressNextClick = false

  /**
   * 读取当前浮层是否处于打开状态。
   *
   * @returns 浮层已展开时返回 true。
   */
  function readIsOpen(): boolean {
    return typeof isOpen === 'function' ? isOpen() : isOpen.value
  }

  /**
   * 判断当前时刻是否仍处于失焦关闭后的防重开时间窗口内。
   *
   * @returns 尚未超过保护窗口时返回 true。
   */
  function isWithinGuardWindow(): boolean {
    return Date.now() - lastClosedAt < guardWindowMs
  }

  /**
   * 在指针按下瞬间捕获浮层展开或刚关闭状态，无论按住多久再松手都不会误触重开。
   *
   * @returns 无返回值。
   */
  function handleTriggerPointerDown(): void {
    suppressNextClick = readIsOpen() || isWithinGuardWindow()
  }

  /**
   * 复位下一次点击抑制标记，防止指针中断或键盘操作时误吞点击。
   *
   * @returns 无返回值。
   */
  function handleTriggerPointerCancel(): void {
    suppressNextClick = false
  }

  /**
   * 消费当前点击抑制状态并立即复位。
   *
   * @returns 本次点击应被拦截时返回 true，否则返回 false。
   */
  function consumeSuppressedClick(): boolean {
    const wasSuppressed = suppressNextClick
    suppressNextClick = false
    return wasSuppressed
  }

  /**
   * 判断当前是否满足打开浮层的前置条件。
   *
   * @returns 未展开且已离开失焦防重开窗口时返回 true。
   */
  function canOpen(): boolean {
    return !readIsOpen() && !isWithinGuardWindow()
  }

  /**
   * 在浮层关闭时更新防重开时间戳。
   *
   * @param shouldGuard 是否因失焦/取消关闭而需要启用防重开时间窗口。
   * @returns 无返回值。
   */
  function markClosed(shouldGuard: boolean): void {
    // 失焦或取消关闭时记录当前时刻，选中或主动关闭则清零以允许立刻重开。
    lastClosedAt = shouldGuard ? Date.now() : 0
  }

  return {
    handleTriggerPointerDown,
    handleTriggerPointerCancel,
    consumeSuppressedClick,
    canOpen,
    markClosed
  }
}
