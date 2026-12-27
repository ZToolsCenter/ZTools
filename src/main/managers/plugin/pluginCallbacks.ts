import type { WebContents } from 'electron'

const HEADLESS_FEATURE_TIMEOUT_MS = 30000

/**
 * 向插件请求一个短时回复，发送失败或插件关闭时交付默认值。
 * @param contents 目标插件页面。
 * @param requestChannel 请求通道。
 * @param resultPrefix 回复通道前缀。
 * @param data 请求数据。
 * @param fallback 无有效回复时返回的值。
 * @param trackCall 登记正在执行的调用并返回释放回调。
 * @param timeoutMs 等待时间，以毫秒计。
 * @returns 回复结果或默认值。
 */
export function requestPluginReply<T>(
  contents: WebContents,
  requestChannel: string,
  resultPrefix: string,
  data: object,
  fallback: T,
  trackCall: () => () => void,
  timeoutMs = 3000
): Promise<T> {
  if (contents.isDestroyed()) return Promise.resolve(fallback)
  const callId = Date.now() + '_' + Math.random().toString(36).slice(2)
  const channel = resultPrefix + callId
  const release = trackCall()
  return new Promise((resolve) => {
    /**
     * 清理所有终止路径的资源并交付结果。
     * @param value 回复结果。
     * @returns 无返回值。
     */
    const finish = (value: T): void => {
      clearTimeout(timer)
      contents.ipc.removeListener(channel, handler)
      contents.removeListener('destroyed', destroyed)
      release()
      resolve(value)
    }
    /**
     * 处理本次请求的插件回复。
     * @param _event Electron IPC 事件。
     * @param value 插件返回值。
     * @returns 无返回值。
     */
    const handler = (_event: Electron.IpcMainEvent, value: T): void => finish(value)
    /**
     * 目标销毁时提前结束等待。
     * @returns 无返回值。
     */
    const destroyed = (): void => finish(fallback)
    const timer = setTimeout(() => finish(fallback), timeoutMs)
    // 先监听再发送，避免漏掉目标页面立即返回的结果。
    contents.ipc.once(channel, handler)
    contents.once('destroyed', destroyed)
    try {
      contents.send(requestChannel, { ...data, callId })
    } catch {
      finish(fallback)
    }
  })
}

/**
 * 等待无界面功能或定时任务的回调结果。
 * @param contents 目标插件页面。
 * @param requestChannel 回调请求通道。
 * @param data 调用参数。
 * @param isScheduled 是否为定时任务。
 * @param trackCall 登记运行状态并返回释放回调。
 * @returns 插件函数执行结果。
 * @throws 插件页面已销毁、离开文档、执行失败或超时时抛错或拒绝。
 */
export function invokePluginCallback(
  contents: WebContents,
  requestChannel: 'call-plugin-method' | 'plugin:scheduled-tasks:run',
  data: object,
  isScheduled: boolean,
  trackCall: () => () => void
): Promise<any> {
  if (contents.isDestroyed()) {
    throw new Error('Plugin view is destroyed')
  }
  const callId = `${Date.now()}_${Math.random().toString(36).slice(2)}`
  const channel = isScheduled
    ? `plugin:scheduled-tasks:result-${callId}`
    : `plugin-method-result-${callId}`
  // 定时任务只接收本次投递所用主文档的回复。
  const ipc = isScheduled ? contents.mainFrame.ipc : contents.ipc
  const release = trackCall()
  return new Promise((resolve, reject) => {
    /**
     * 释放该调用关联的监听和运行标记。
     * @returns 无返回值。
     */
    const cleanup = (): void => {
      clearTimeout(timeout)
      ipc.removeListener(channel, reply)
      contents.removeListener('did-navigate', closed)
      contents.removeListener('destroyed', closed)
      contents.removeListener('render-process-gone', closed)
      release()
    }
    /**
     * 按插件回复结束本次调用。
     * @param _event Electron IPC 事件。
     * @param result 插件回调的执行结果。
     * @returns 无返回值。
     */
    const reply = (
      _event: Electron.IpcMainEvent,
      result: { success: boolean; result?: unknown; error?: string }
    ): void => {
      cleanup()
      if (result?.success) resolve(result.result)
      else reject(new Error(result?.error || '插件功能执行失败'))
    }
    /**
     * 目标页面离开文档时终止调用。
     * @returns 无返回值。
     */
    const closed = (): void => {
      cleanup()
      reject(new Error('插件页面已关闭或重载'))
    }
    const timeout = setTimeout(() => {
      // 保留定时任务的登记，直到旧回调结束或旧文档退出，避免重叠调度。
      if (!isScheduled) cleanup()
      reject(new Error('插件功能执行超时（30 秒）'))
    }, HEADLESS_FEATURE_TIMEOUT_MS)
    ipc.once(channel, reply)
    contents.once('did-navigate', closed)
    contents.once('destroyed', closed)
    contents.once('render-process-gone', closed)
    try {
      contents.send(requestChannel, { ...data, callId })
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}
