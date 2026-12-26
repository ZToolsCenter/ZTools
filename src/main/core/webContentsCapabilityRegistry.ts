import type { WebContents } from 'electron'

const REGISTRATION_TIMEOUT_MS = 5000
type Finish = (registered: boolean) => void

interface RegistrationState {
  names: Set<string>
  pending: Map<string, Set<Finish>>
}

/** 按 WebContents 和能力名协调 preload 的注册与异步调用。 */
export class WebContentsCapabilityRegistry {
  private readonly states = new WeakMap<WebContents, RegistrationState>()

  /**
   * 检查指定能力是否已注册。
   * @param contents 插件 WebContents。
   * @param name 能力名。
   * @returns 能力已注册时为 true。
   */
  public has(contents: WebContents, name: string): boolean {
    return this.states.get(contents)?.names.has(name) ?? false
  }

  /**
   * 发布已授权的能力注册，并唤醒等待该能力的调用方。
   * @param contents 插件 WebContents。
   * @param name 能力名。
   * @returns 无返回值。
   */
  public register(contents: WebContents, name: string): void {
    if (contents.isDestroyed()) return
    const state = this.getState(contents)
    state.names.add(name)
    for (const finish of state.pending.get(name) ?? []) finish(true)
  }

  /**
   * 等待指定能力注册，最多等待 5 秒。
   * @param contents 插件 WebContents。
   * @param name 能力名。
   * @returns 注册成功为 true，超时或窗口销毁为 false。
   */
  public async wait(contents: WebContents, name: string): Promise<boolean> {
    if (contents.isDestroyed()) return false
    if (this.has(contents, name)) return true
    const state = this.getState(contents)
    const callbacks = state.pending.get(name) ?? new Set<Finish>()
    state.pending.set(name, callbacks)

    const registered = await new Promise<boolean>((resolve) => {
      /**
       * 结束一次等待并清除其计时器。
       * @param registered 是否收到对应的能力注册。
       * @returns 无返回值。
       */
      const finish = (registered: boolean): void => {
        clearTimeout(timer)
        callbacks.delete(finish)
        if (callbacks.size === 0) state.pending.delete(name)
        resolve(registered)
      }

      const timer = setTimeout(() => finish(false), REGISTRATION_TIMEOUT_MS)
      callbacks.add(finish)
    })
    // 注册和销毁可以在同一轮事件循环中到达，以当前注册状态为准。
    return registered && this.has(contents, name)
  }

  /**
   * 获取或创建该 WebContents 的注册状态。
   * @param contents 插件 WebContents。
   * @returns 当前注册状态和等待队列。
   */
  private getState(contents: WebContents): RegistrationState {
    const current = this.states.get(contents)
    if (current) return current

    const state: RegistrationState = { names: new Set(), pending: new Map() }
    this.states.set(contents, state)
    contents.once('destroyed', () => {
      // 窗口销毁时立即释放所有等待者，包括尚未注册任何能力的窗口。
      this.states.delete(contents)
      for (const callbacks of state.pending.values()) {
        for (const finish of callbacks) finish(false)
      }
    })
    return state
  }
}
