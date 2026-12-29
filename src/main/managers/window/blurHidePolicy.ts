import { FloatingOverlayBlurSuppression } from '../../utils/floatingOverlay'

const DEFAULT_MODAL_DIALOG_BLUR_HIDE_RELEASE_DELAY_MS = 500

/** 统一处理临时操作需要保留主窗口的失焦保护。 */
export class BlurHidePolicy {
  private suppressBlurHide: boolean = false // 临时抑制 blur 事件隐藏窗口（文件关联打开等场景）
  // 原生模态对话框关闭前后可能发出排队的 blur/mouseup 事件。
  private modalDialogBlurHideSuppressed: boolean = false
  private readonly overlayBlurHideSuppression = new FloatingOverlayBlurSuppression()
  private modalDialogBlurHideReleaseTimer: ReturnType<typeof setTimeout> | null = null
  private modalDialogBlurHideSuppressionDepth: number = 0

  /**
   * 设置文件关联等入口所需的临时失焦保护。
   * @param suppressed 是否保留主窗口。
   * @returns 无返回值。
   */
  public setSuppressed(suppressed: boolean): void {
    this.suppressBlurHide = suppressed
  }

  /**
   * 检查文件关联、模态对话框、独立浮层和 E2E 是否要求保留主窗口。
   * @returns 需要忽略失焦和窗外点击时返回 true。
   */
  public isBlurHideSuppressed(): boolean {
    return (
      process.env.ZTOOLS_E2E === '1' ||
      this.suppressBlurHide ||
      this.modalDialogBlurHideSuppressed ||
      this.overlayBlurHideSuppression.active
    )
  }

  /**
   * 在独立浮层接管焦点前取得一次主窗口失焦保护。
   * @returns 仅释放本次保护的函数。
   */
  public acquireBlurHideSuppression(): () => void {
    return this.overlayBlurHideSuppression.acquire()
  }

  /**
   * 在原生对话框操作和关闭后的事件排队期间保留主窗口。
   * @param callback 需要失焦保护的操作。
   * @param releaseDelayMs 操作结束后继续保护的时长，单位为毫秒。
   * @returns 同步返回值，异步操作则返回承载结果的 Promise。
   * @throws 回调同步抛错时继续抛出原错误。
   */
  public withBlurHideSuppressed<T>(
    callback: () => T | PromiseLike<T>,
    releaseDelayMs: number = DEFAULT_MODAL_DIALOG_BLUR_HIDE_RELEASE_DELAY_MS
  ): T | Promise<T> {
    // 在调用原生操作前覆盖当前失焦事件，嵌套操作分别计数。
    this.beginModalDialogBlurHideSuppression()
    try {
      const result = callback()
      if (this.isPromiseLike(result)) {
        return Promise.resolve(result).finally(() => {
          this.endModalDialogBlurHideSuppression(releaseDelayMs)
        })
      }

      this.endModalDialogBlurHideSuppression(releaseDelayMs)
      return result
    } catch (error) {
      // 失败路径也必须释放本次操作占用的保护。
      this.endModalDialogBlurHideSuppression(releaseDelayMs)
      throw error
    }
  }

  /**
   * 在原生对话框操作和关闭后的事件排队期间保留主窗口。
   * @param callback 需要失焦保护的操作。
   * @param releaseDelayMs 操作结束后继续保护的时长，单位为毫秒。
   * @returns 操作的同步返回值。
   * @throws 回调抛错或返回 Promise 时抛出。
   */
  public withBlurHideSuppressedSync<T>(
    callback: () => T,
    releaseDelayMs: number = DEFAULT_MODAL_DIALOG_BLUR_HIDE_RELEASE_DELAY_MS
  ): T {
    // 在调用原生操作前覆盖当前失焦事件，嵌套操作分别计数。
    this.beginModalDialogBlurHideSuppression()
    try {
      const result = callback()
      if (this.isPromiseLike(result)) {
        throw new TypeError('withBlurHideSuppressedSync callback must not return a Promise')
      }

      this.endModalDialogBlurHideSuppression(releaseDelayMs)
      return result
    } catch (error) {
      // 失败路径也必须释放本次操作占用的保护。
      this.endModalDialogBlurHideSuppression(releaseDelayMs)
      throw error
    }
  }

  /**
   * 开始一次模态操作，取消前一次关闭时安排的保护释放。
   * @returns 无返回值。
   */
  private beginModalDialogBlurHideSuppression(): void {
    if (this.modalDialogBlurHideReleaseTimer) {
      clearTimeout(this.modalDialogBlurHideReleaseTimer)
      this.modalDialogBlurHideReleaseTimer = null
    }

    this.modalDialogBlurHideSuppressionDepth += 1
    this.modalDialogBlurHideSuppressed = true
  }

  /**
   * 在最后一层模态操作完成后延时释放保护。
   * @param releaseDelayMs 关闭后的保护时长，单位为毫秒。
   * @returns 无返回值。
   */
  private endModalDialogBlurHideSuppression(releaseDelayMs: number): void {
    this.modalDialogBlurHideSuppressionDepth = Math.max(
      0,
      this.modalDialogBlurHideSuppressionDepth - 1
    )
    if (this.modalDialogBlurHideSuppressionDepth > 0) return

    if (this.modalDialogBlurHideReleaseTimer) {
      clearTimeout(this.modalDialogBlurHideReleaseTimer)
    }

    // 给已排队的 blur 和 mouseup 事件留出处理时间。
    this.modalDialogBlurHideReleaseTimer = setTimeout(() => {
      this.modalDialogBlurHideSuppressed = false
      this.modalDialogBlurHideReleaseTimer = null
    }, releaseDelayMs)
  }

  /**
   * 检查操作结果是否需要等待异步完成。
   * @param value 需要检查的操作结果。
   * @returns 可等待的 PromiseLike 返回 true。
   * @throws 读取结果的 then 属性抛错时继续抛出原错误。
   */
  private isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
    return (
      value !== null &&
      (typeof value === 'object' || typeof value === 'function') &&
      typeof (value as { then?: unknown }).then === 'function'
    )
  }
}
