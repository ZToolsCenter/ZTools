import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncRetryScheduler } from '../../src/main/core/sync/syncRetryScheduler'
import { SyncTaskStore, type SyncTask } from '../../src/main/core/sync/syncTaskStore'

/**
 * 创建支持任务存储读写和扫描的内存数据库。
 * @returns 任务仓库以及可用于断言扫描次数的数据库替身。
 */
function createTaskStore(): { store: SyncTaskStore; getRange: ReturnType<typeof vi.fn> } {
  const records = new Map<string, string>()
  const getRange = vi.fn(() => Array.from(records.values(), (value) => ({ value })))
  const store = new SyncTaskStore({
    get: records.get.bind(records),
    putSync: records.set.bind(records),
    removeSync: records.delete.bind(records),
    getRange
  })
  return { store, getRange }
}

/**
 * 按指定到期时间写入测试任务。
 * @param store 写入任务的存储。
 * @param id 测试任务的 ID。
 * @param nextRetryAt 计划重试时间。
 * @param status 初始任务状态。
 * @returns 已写入的任务。
 */
function addTask(
  store: SyncTaskStore,
  id: string,
  nextRetryAt: number,
  status: SyncTask['status'] = 'pending'
): SyncTask {
  return store.upsert({
    id,
    type: 'download_blob',
    payload: { docId: id, digest: 'test-digest' },
    nextRetryAt,
    status
  })
}

describe('SyncRetryScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not schedule or scan the store while idle', async () => {
    const { store, getRange } = createTaskStore()
    const run = vi.fn()
    const scheduler = new SyncRetryScheduler(store, run)
    scheduler.start()
    expect(vi.getTimerCount()).toBe(0)
    getRange.mockClear()

    scheduler.resumeIfStopped()
    await vi.advanceTimersByTimeAsync(120_000)

    expect(run).not.toHaveBeenCalled()
    expect(getRange).not.toHaveBeenCalled()
    scheduler.stop()
  })

  it('rearms when earlier work is added or removed and executes at the exact due time', async () => {
    const { store, getRange } = createTaskStore()
    const run = vi.fn(async (task: SyncTask) => {
      store.remove(task.id)
    })
    const scheduler = new SyncRetryScheduler(store, run)
    addTask(store, 'late', 8_500)
    scheduler.start()
    addTask(store, 'removed', 1_500)
    await Promise.resolve()
    store.remove('removed')
    addTask(store, 'early', 3_250)
    await Promise.resolve()
    getRange.mockClear()

    await vi.advanceTimersByTimeAsync(2_249)
    expect(run).not.toHaveBeenCalled()
    expect(getRange).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run.mock.calls.map(([task]) => task.id)).toEqual(['early'])
    await vi.advanceTimersByTimeAsync(5_250)
    expect(run.mock.calls.map(([task]) => task.id)).toEqual(['early', 'late'])
    expect(vi.getTimerCount()).toBe(0)
    scheduler.stop()
  })

  it('rearms from backoff, honors stop and resumes overdue work explicitly', async () => {
    const { store } = createTaskStore()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary error'))
      .mockResolvedValue(undefined)
    const scheduler = new SyncRetryScheduler(store, run)
    addTask(store, 'retry', Date.now(), 'running')
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledOnce()
    expect(store.get('retry')?.nextRetryAt).toBe(2_000)

    scheduler.stop()
    scheduler.retryNow()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledOnce()
    scheduler.resumeIfStopped()
    expect(run).toHaveBeenCalledTimes(2)
    scheduler.stop()
  })
})
