import type { WebContents } from 'electron'

/** 同一插件的安装、替换和卸载共用同一个进行中集合。 */
export const pluginOperations = new Set<string>()

/**
 * 在触发关闭前订阅实例销毁事件，等待所有实例销毁。
 * @param contents 插件持有的页面实例
 * @param close 触发插件关闭的回调
 * @param timeoutMs 等待销毁的上限
 * @returns 全部页面销毁后结束的 Promise
 * @throws 实例未能按时销毁或关闭回调失败时抛出异常
 */
export async function waitForPluginContentsDestroyed(
  contents: Set<WebContents>,
  close: () => void,
  timeoutMs: number
): Promise<void> {
  const handlers = new Map<WebContents, () => void>()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const destroyed = [...contents]
      .filter((item) => !item.isDestroyed())
      .map(
        (item) =>
          new Promise<void>((resolve) => {
            handlers.set(item, resolve)
            item.once('destroyed', resolve)
          })
      )
    // 要在关闭子窗口等同步销毁操作前订阅事件。
    close()
    if (destroyed.length === 0) return
    await Promise.race([
      Promise.all(destroyed),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('插件窗口未能及时关闭，请重试')), timeoutMs)
      })
    ])
  } finally {
    clearTimeout(timer)
    for (const [item, handler] of handlers) {
      if (!item.isDestroyed()) item.removeListener('destroyed', handler)
    }
  }
}
