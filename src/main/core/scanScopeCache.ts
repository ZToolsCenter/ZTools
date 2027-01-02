import {
  SCAN_EXPANSION_BUDGET_MS,
  SCAN_RETRY_DELAYS_MS,
  SCAN_SIGNATURE_INTERVAL_MS,
  computeScanSignature,
  readScanScopeChildren,
  toLocalPathKey,
  type LocalScanChild,
  type ScanScopeReadError,
  type ScanScopeReadResult,
  type ScanScopeReadStatus
} from './localShortcutScan'

/** 成功读取后保留的快照，读取失败时继续复用。 */
export interface ScanScopeSnapshot {
  /** 扫描范围目录路径 */
  scopePath: string
  /** 已过滤噪声并排序的一级子项 */
  children: LocalScanChild[]
  /** 内容签名，用于判断是否发生变化 */
  signature: string
  /** 快照生成时间 */
  readAt: number
}

/** 单个扫描范围的缓存视图。 */
export interface ScanScopeView {
  snapshot?: ScanScopeSnapshot
  status: 'unknown' | ScanScopeReadStatus
  error?: ScanScopeReadError
  lastAttemptAt: number
  retryAttempt: number
  nextRetryAt: number
  lastSignatureCheckAt: number
}

/** 扫描范围快照读取结果。 */
export interface ScanScopeSnapshotResult {
  snapshot?: ScanScopeSnapshot
  status: 'unknown' | ScanScopeReadStatus
  error?: ScanScopeReadError
}

/** 扫描范围缓存依赖，便于单元测试替换计时器与读取实现。 */
export interface ScanScopeCacheOptions {
  /** 读取单个扫描范围，默认使用真实文件系统 */
  readScope?: (scopePath: string) => Promise<ScanScopeReadResult>
  /** 当前时间，默认 Date.now */
  now?: () => number
  /** 目录内容变化后通知指令目录重建 */
  invalidate?: () => void
  /** 创建定时器，默认使用全局 setTimeout */
  setTimeoutImpl?: (handler: () => void, delay: number) => ReturnType<typeof setTimeout>
  /** 清理定时器，默认使用全局 clearTimeout */
  clearTimeoutImpl?: (timer: ReturnType<typeof setTimeout>) => void
}

/** 内部状态，包含快照、退避与在途刷新。 */
interface ScanScopeState {
  snapshot?: ScanScopeSnapshot
  status: 'unknown' | ScanScopeReadStatus
  error?: ScanScopeReadError
  lastAttemptAt: number
  retryAttempt: number
  nextRetryAt: number
  lastSignatureCheckAt: number
  refreshing?: Promise<boolean>
  retryTimer?: ReturnType<typeof setTimeout>
}

/**
 * 维护扫描范围的最近一次成功快照，并负责超时、退避与签名校验。
 * 读取失败时不清空快照，返回状态由调用方决定展示与清理策略。
 */
export class ScanScopeCache {
  private readonly states = new Map<string, ScanScopeState>()
  private readonly readScope: (scopePath: string) => Promise<ScanScopeReadResult>
  private readonly now: () => number
  private readonly setTimeoutImpl: (
    handler: () => void,
    delay: number
  ) => ReturnType<typeof setTimeout>
  private readonly clearTimeoutImpl: (timer: ReturnType<typeof setTimeout>) => void
  private invalidate: () => void

  /**
   * 创建扫描范围缓存。
   * @param options 读取、计时与失效通知依赖。
   * @returns 扫描范围缓存实例。
   */
  constructor(options: ScanScopeCacheOptions = {}) {
    this.readScope = options.readScope ?? readScanScopeChildren
    this.now = options.now ?? (() => Date.now())
    this.invalidate = options.invalidate ?? (() => {})
    this.setTimeoutImpl = options.setTimeoutImpl ?? ((handler, delay) => setTimeout(handler, delay))
    this.clearTimeoutImpl = options.clearTimeoutImpl ?? ((timer) => clearTimeout(timer))
  }

  /**
   * 替换目录变化后的失效回调，运行期由本地启动 API 注入。
   * @param invalidator 触发指令目录重建的回调。
   * @returns 无返回值。
   */
  setInvalidator(invalidator: () => void): void {
    this.invalidate = invalidator
  }

  /**
   * 读取单个扫描范围的缓存视图，不触发 IO。
   * @param scopePath 扫描范围目录路径。
   * @returns 当前快照与状态。
   */
  getView(scopePath: string): ScanScopeView {
    const state = this.state(scopePath)
    return {
      snapshot: state.snapshot,
      status: state.status,
      error: state.error,
      lastAttemptAt: state.lastAttemptAt,
      retryAttempt: state.retryAttempt,
      nextRetryAt: state.nextRetryAt,
      lastSignatureCheckAt: state.lastSignatureCheckAt
    }
  }

  /**
   * 获取快照：有快照立即返回旧值并在后台校验，无快照时才同步读取。
   * @param scopePath 扫描范围目录路径。
   * @returns 快照与读取状态。
   */
  async ensureSnapshot(scopePath: string): Promise<ScanScopeSnapshotResult> {
    const state = this.state(scopePath)
    if (state.snapshot) {
      // 先把旧快照给调用方，刷新放到后台，避免目录 IO 拖慢目录重建。
      void this.revalidateInBackground(scopePath)
      return { snapshot: state.snapshot, status: state.status, error: state.error }
    }
    // 退避期内不再发起真实 IO，避免不可用目录反复阻塞。
    if (state.status === 'failed' && this.now() < state.nextRetryAt) {
      return { status: state.status, error: state.error }
    }
    await this.refresh(scopePath)
    return { snapshot: state.snapshot, status: state.status, error: state.error }
  }

  /**
   * 校验单个扫描范围的内容签名，变化时触发指令目录重建。
   * @param scopePath 扫描范围目录路径。
   * @param options.force 是否跳过 10 秒节流与退避限制。
   * @returns 内容签名是否发生变化。
   */
  async verifySignature(scopePath: string, options: { force?: boolean } = {}): Promise<boolean> {
    const state = this.state(scopePath)
    const now = this.now()
    // 同一范围 10 秒内只校验一次；退避期内同样不重复 IO。
    if (!options.force) {
      if (now - state.lastSignatureCheckAt < SCAN_SIGNATURE_INTERVAL_MS) return false
      if (now < state.nextRetryAt) return false
    }
    state.lastSignatureCheckAt = now
    return this.refresh(scopePath)
  }

  /**
   * 并发读取多个扫描范围，超过总预算仍未完成的范围按 unknown 返回。
   * 单个范围读取异常只影响自身，其余范围照常返回结果。
   * @param scopePaths 扫描范围目录路径列表。
   * @param budgetMs 整批等待预算，超出后不等剩余范围。
   * @returns 以路径键为索引的结果，未完成的范围状态为 unknown。
   */
  async ensureMany(
    scopePaths: string[],
    budgetMs: number = SCAN_EXPANSION_BUDGET_MS
  ): Promise<Map<string, ScanScopeSnapshotResult>> {
    const results = new Map<string, ScanScopeSnapshotResult>()
    if (!scopePaths.length) return results
    // 总预算只影响本批等待，未完成的范围继续在后台补齐快照。
    let budgetTimer: ReturnType<typeof setTimeout> | undefined
    const budget = new Promise<null>((resolve) => {
      budgetTimer = this.setTimeoutImpl(() => resolve(null), budgetMs)
    })
    const tasks = scopePaths.map((scopePath) =>
      this.ensureSnapshot(scopePath).catch((error) => {
        // 单个范围失败不能中断整批展开。
        console.warn('[ScanScope] 读取扫描范围失败:', scopePath, error)
        return { status: 'failed', error: 'unknown' } satisfies ScanScopeSnapshotResult
      })
    )
    const settled = await Promise.all(tasks.map((task) => Promise.race([task, budget])))
    if (budgetTimer) this.clearTimeoutImpl(budgetTimer)
    scopePaths.forEach((scopePath, index) => {
      results.set(toLocalPathKey(scopePath), settled[index] ?? { status: 'unknown' })
    })
    return results
  }

  /**
   * 批量校验扫描范围签名，供窗口显示与进入设置页时调用。
   * @param scopePaths 需要校验的扫描范围目录列表。
   * @returns 发生变化的范围数量。
   */
  async verifyAll(scopePaths: string[]): Promise<number> {
    let changedCount = 0
    for (const scopePath of scopePaths) {
      try {
        if (await this.verifySignature(scopePath)) changedCount++
      } catch (error) {
        console.warn('[ScanScope] 校验扫描范围失败:', scopePath, error)
      }
    }
    return changedCount
  }

  /**
   * 手动重新扫描单个范围作为兜底，无论签名是否变化都通知重建。
   * @param scopePath 扫描范围目录路径。
   * @returns 刷新后的状态与内容是否变化。
   */
  async rescan(scopePath: string): Promise<{
    changed: boolean
    status: 'unknown' | ScanScopeReadStatus
    error?: ScanScopeReadError
  }> {
    const changed = await this.refresh(scopePath)
    const state = this.state(scopePath)
    // 手动操作后无条件失效，保证列表与搜索使用最新结果。
    this.invalidate()
    return { changed, status: state.status, error: state.error }
  }

  /**
   * 丢弃指定范围的缓存，用于条目被删除后释放内存。
   * @param scopePath 扫描范围目录路径。
   * @returns 无返回值。
   */
  forget(scopePath: string): void {
    const key = toLocalPathKey(scopePath)
    const state = this.states.get(key)
    if (!state) return
    if (state.retryTimer) this.clearTimeoutImpl(state.retryTimer)
    this.states.delete(key)
  }

  /**
   * 清空全部缓存状态，供单元测试隔离与账号切换时复用。
   * @returns 无返回值。
   */
  reset(): void {
    for (const state of this.states.values()) {
      if (state.retryTimer) this.clearTimeoutImpl(state.retryTimer)
    }
    this.states.clear()
  }

  /**
   * 读取或初始化指定范围的内部状态。
   * @param scopePath 扫描范围目录路径。
   * @returns 内部状态对象。
   */
  private state(scopePath: string): ScanScopeState {
    const key = toLocalPathKey(scopePath)
    let state = this.states.get(key)
    if (!state) {
      state = {
        status: 'unknown',
        lastAttemptAt: 0,
        retryAttempt: 0,
        nextRetryAt: 0,
        lastSignatureCheckAt: 0
      }
      this.states.set(key, state)
    }
    return state
  }

  /**
   * 后台校验一次，供 stale-while-revalidate 使用。
   * @param scopePath 扫描范围目录路径。
   * @returns 校验完成的 Promise，无返回值。
   */
  private async revalidateInBackground(scopePath: string): Promise<void> {
    try {
      await this.verifySignature(scopePath)
    } catch (error) {
      console.warn('[ScanScope] 后台校验扫描范围失败:', scopePath, error)
    }
  }

  /**
   * 执行一次真实读取并更新快照、退避与失效通知。
   * @param scopePath 扫描范围目录路径。
   * @returns 内容签名是否变化。
   */
  private async refresh(scopePath: string): Promise<boolean> {
    const state = this.state(scopePath)
    // 已有在途读取时复用同一个 Promise，调用方按签名自行决定是否失效。
    if (state.refreshing) return state.refreshing
    const task = this.performRefresh(scopePath, state)
    state.refreshing = task
    try {
      return await task
    } finally {
      state.refreshing = undefined
    }
  }

  /**
   * 读取目录并更新状态，失败时保留上一次成功快照。
   * @param scopePath 扫描范围目录路径。
   * @param state 该范围的内部状态。
   * @returns 内容签名是否变化。
   */
  private async performRefresh(scopePath: string, state: ScanScopeState): Promise<boolean> {
    const now = this.now()
    state.lastAttemptAt = now
    state.lastSignatureCheckAt = now
    const result = await this.readScope(scopePath)
    if (result.status === 'ok') {
      const signature = computeScanSignature(result.children)
      const previousSignature = state.snapshot?.signature
      const changed = previousSignature !== undefined && previousSignature !== signature
      const recovered = state.status === 'failed'
      state.snapshot = {
        scopePath,
        children: result.children,
        signature,
        readAt: now
      }
      state.status = 'ok'
      state.error = undefined
      state.retryAttempt = 0
      state.nextRetryAt = 0
      this.clearRetryTimer(state)
      // 首读失败后恢复同样要重建：否则子项要等到下一次签名变化才进入搜索。
      if (changed || recovered) {
        this.invalidate()
      }
      return changed
    }
    state.status = 'failed'
    state.error = result.error
    state.retryAttempt += 1
    const delay =
      SCAN_RETRY_DELAYS_MS[Math.min(state.retryAttempt - 1, SCAN_RETRY_DELAYS_MS.length - 1)]
    state.nextRetryAt = now + delay
    this.scheduleRetry(scopePath, state, delay)
    return false
  }

  /**
   * 按退避间隔安排一次后台重试。
   * @param scopePath 扫描范围目录路径。
   * @param state 该范围的内部状态。
   * @param delay 重试延迟毫秒数。
   * @returns 无返回值。
   */
  private scheduleRetry(scopePath: string, state: ScanScopeState, delay: number): void {
    this.clearRetryTimer(state)
    state.retryTimer = this.setTimeoutImpl(() => {
      state.retryTimer = undefined
      void this.refresh(scopePath).catch((error) => {
        console.warn('[ScanScope] 退避重试扫描范围失败:', scopePath, error)
      })
    }, delay)
  }

  /**
   * 清理已安排的重试定时器。
   * @param state 该范围的内部状态。
   * @returns 无返回值。
   */
  private clearRetryTimer(state: ScanScopeState): void {
    if (!state.retryTimer) return
    this.clearTimeoutImpl(state.retryTimer)
    state.retryTimer = undefined
  }
}

/** 主进程共享的扫描范围缓存，失效回调由本地启动 API 注入。 */
export const scanScopeCache = new ScanScopeCache()
