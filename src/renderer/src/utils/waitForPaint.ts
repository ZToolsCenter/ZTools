const DEFAULT_PAINT_TIMEOUT_MS = 32

export interface PaintWaiter {
  /**
   * 等待单轮动画帧提交，并设置超时兜底防止隐藏窗口被合成器节流时永久阻塞。
   *
   * @param timeoutMs 等待绘制帧的最大超时时长（毫秒）。
   * @returns 动画帧完成、超时或被主动取消后结束的 Promise。
   */
  wait(timeoutMs?: number): Promise<void>

  /**
   * 取消当前尚未结束的绘制帧等待与超时定时器。
   *
   * @returns 无返回值。
   */
  cancel(): void
}

/**
 * 创建可取消的单帧绘制等待器，用于在隐藏浮层窗口显示前确认新帧已提交。
 *
 * @returns 包含 wait 与 cancel 方法的绘制等待器实例。
 */
export function createPaintWaiter(): PaintWaiter {
  let cancelCurrent: (() => void) | null = null

  /**
   * 取消当前尚未完成的帧等待并释放挂起句柄。
   *
   * @returns 无返回值。
   */
  function cancel(): void {
    cancelCurrent?.()
  }

  /**
   * 等待一轮 requestAnimationFrame 提交，超时后自动兜底放行。
   *
   * @param timeoutMs 等待绘制帧的最大超时时长（毫秒），默认 32ms。
   * @returns 绘制帧完成、超时或被主动取消后结束的 Promise。
   */
  function wait(timeoutMs = DEFAULT_PAINT_TIMEOUT_MS): Promise<void> {
    // 发起新一轮绘制等待前先清理上一次尚未结束的帧句柄与定时器。
    cancel()

    return new Promise((resolve) => {
      let settled = false
      let frameId = 0
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null

      /**
       * 释放未执行的动画帧与超时定时器，并结束本次绘制等待。
       *
       * @returns 无返回值。
       */
      const finish = (): void => {
        if (settled) return
        settled = true
        if (cancelCurrent === finish) cancelCurrent = null
        // 统一清理 rAF 句柄和兜底定时器，避免窗口隐藏或取消后残留回调。
        if (frameId) {
          window.cancelAnimationFrame(frameId)
          frameId = 0
        }
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer)
          fallbackTimer = null
        }
        resolve()
      }

      cancelCurrent = finish
      // 有界超时兜底，确保隐藏窗口在合成器节流时也能继续完成测量并上报 ready。
      fallbackTimer = setTimeout(finish, timeoutMs)
      frameId = window.requestAnimationFrame(() => {
        frameId = 0
        finish()
      })
    })
  }

  return { wait, cancel }
}
