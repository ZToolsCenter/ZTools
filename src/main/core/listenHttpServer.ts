import { once } from 'node:events'
import type { Server } from 'node:http'

/**
 * 等待 HTTP 服务完成端口绑定，并在停止监听时取消正在等待的启动。
 * @param server 待启动的 HTTP 服务。
 * @param port 要绑定的端口。
 * @param host 要绑定的地址。
 * @returns 服务进入监听状态后完成的 Promise。
 * @throws 绑定失败或服务提前关闭时拒绝。
 */
export async function listenHttpServer(server: Server, port: number, host: string): Promise<void> {
  const controller = new AbortController()

  /**
   * 结束已关闭服务的监听等待。
   * @returns 无返回值。
   */
  const cancel = (): void => controller.abort(new Error('服务启动已取消'))

  // 关闭事件也需要结束等待，以免启动与停止重叠时调用方一直挂起。
  server.once('close', cancel)
  try {
    server.listen(port, host)
    await once(server, 'listening', { signal: controller.signal })
  } finally {
    server.off('close', cancel)
  }
}
