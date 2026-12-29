import { Worker } from 'node:worker_threads'
import workerPath from './pluginZipWorker.mjs?modulePath'

const EXTRACT_TIMEOUT_MS = 5 * 60_000

/**
 * 在一次性工作线程中解压 ZIP，等待其退出后才交还暂存目录。
 * @param archivePath ZIP 安装包路径。
 * @param stagingPath 由安装事务管理的暂存目录。
 * @returns 工作线程成功退出后结束的 Promise。
 * @throws ZIP 解压失败、工作线程异常退出或超时时拒绝。
 */
export function extractPluginZip(archivePath: string, stagingPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // electron-vite 根据调用方所在的输出 chunk 计算 Worker 路径。
    const worker = new Worker(workerPath, {
      workerData: { archivePath, stagingPath }
    })
    let extracted = false
    let failure: Error | undefined
    const timer = setTimeout(() => {
      failure = new Error('插件 ZIP 解压超时')
      void worker.terminate().catch(reject)
    }, EXTRACT_TIMEOUT_MS)

    worker.once('message', (value: unknown) => {
      extracted = value === 'extracted'
    })
    worker.once('error', (error) => {
      failure ??= error instanceof Error ? error : new Error(String(error))
    })
    // 等待退出以释放文件句柄，特别是 Windows 上后续的重命名和回滚。
    worker.once('exit', (code) => {
      clearTimeout(timer)
      if (failure) reject(failure)
      else if (code !== 0 || !extracted) reject(new Error(`插件 ZIP 解压线程异常退出 (${code})`))
      else resolve()
    })
  })
}
