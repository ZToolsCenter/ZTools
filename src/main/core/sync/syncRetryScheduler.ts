import { EventEmitter } from 'events'
import {
  classifySyncError,
  SyncRetryStatus,
  SyncTask,
  SyncTaskStatus,
  SyncTaskStore
} from './syncTaskStore'

export type SyncTaskRunner = (task: SyncTask) => Promise<void>

export class SyncRetryScheduler extends EventEmitter {
  private timer: NodeJS.Timeout | null = null
  private unsubscribe: (() => void) | null = null
  private rescheduleQueued = false
  private running = false
  private lastStatusKey = ''

  /**
   * 创建持久化同步任务的到期调度器。
   * @param store 同步任务存储。
   * @param runner 执行单个同步任务的函数。
   * @returns 调度器实例。
   */
  constructor(
    private store: SyncTaskStore,
    private runner: SyncTaskRunner
  ) {
    super()
  }

  /**
   * 恢复异常中断的任务，订阅变更并立即检查到期任务。
   * @returns 无返回值。
   */
  start(): void {
    this.stop()
    this.store.recoverRunningTasks()
    this.unsubscribe = this.store.onChange(() => this.queueReschedule())
    void this.runDue()
  }

  /**
   * 解除任务订阅和定时器，允许当前执行中的任务结束。
   * @returns 无返回值。
   */
  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.clearTimer()
  }

  /**
   * 同步认证恢复后继续处理已持久化的任务。
   * @returns 无返回值。
   */
  resumeIfStopped(): void {
    if (!this.unsubscribe) this.start()
  }

  /**
   * 将待重试任务设为立即到期，并在调度启用时立刻执行。
   * @returns 无返回值。
   */
  retryNow(): void {
    // 先更新整批任务的时间，再执行，确保同一轮可以取到全部任务。
    const now = Date.now()
    for (const task of this.store.list()) {
      if (task.status === 'pending') {
        this.store.upsert({
          id: task.id,
          type: task.type,
          payload: task.payload,
          nextRetryAt: now
        })
      }
    }
    void this.runDue()
    this.emitStatus()
  }

  getStatus(): SyncRetryStatus {
    return this.store.status()
  }

  emitStatus(): void {
    const status = this.getStatus()
    const statusKey = JSON.stringify(status)
    if (statusKey === this.lastStatusKey) return
    this.lastStatusKey = statusKey
    this.emit('status', status)
  }

  /**
   * 合并同一轮事件中的任务变更，避免批量写入反复扫描任务表。
   * @returns 无返回值。
   */
  private queueReschedule(): void {
    if (this.running || this.rescheduleQueued) return
    this.rescheduleQueued = true
    queueMicrotask(() => {
      this.rescheduleQueued = false
      this.scheduleNext()
    })
  }

  /**
   * 只为最早到期的任务设置一次性定时器。
   * @returns 无返回值。
   */
  private scheduleNext(): void {
    if (!this.unsubscribe || this.running) return
    this.clearTimer()
    const nextRetryAt = this.store.nextPendingRetryAt()
    if (nextRetryAt === undefined) return

    // Node 超过最大延迟会改用 1 ms，到达上限时按上限唤醒并重新计算。
    const delay = Math.min(Math.max(0, nextRetryAt - Date.now()), 2_147_483_647)
    this.timer = setTimeout(() => void this.runDue(), delay)
  }

  /**
   * 清除当前的一次性唤醒定时器。
   * @returns 无返回值。
   */
  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /**
   * 逐个处理待重试任务，在调度被暂停时保留剩余任务。
   * @returns 本轮调度结束后的 Promise。
   */
  private async runDue(): Promise<void> {
    const subscription = this.unsubscribe
    if (!subscription || this.running) return
    this.clearTimer()
    this.running = true
    try {
      const tasks = this.store.due()
      for (const task of tasks) {
        if (this.unsubscribe !== subscription) break
        // 前一个任务等待网络时，后续任务可能被删除、推迟或由其他流程接管。
        const current = this.store.get(task.id)
        if (current?.status === 'pending' && current.nextRetryAt <= Date.now()) {
          await this.runTask(current)
        }
      }
    } finally {
      this.running = false
      // 重新读取执行期间的任务变更，包括失败后写入的新到期时间。
      this.scheduleNext()
      this.emitStatus()
    }
  }

  private async runTask(task: SyncTask): Promise<void> {
    this.store.markRunning(task.id)
    this.emitStatus()
    try {
      await this.runner(task)
    } catch (err) {
      const status: SyncTaskStatus = classifySyncError(err)
      this.store.markFailed(task.id, err, status)
      this.emit('task-error', err)
    }
  }
}
