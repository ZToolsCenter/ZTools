import { describe, expect, it } from 'vitest'
import { ScanScopeCache } from '../../src/main/core/scanScopeCache'
import {
  SCAN_RETRY_DELAYS_MS,
  SCAN_SIGNATURE_INTERVAL_MS,
  toLocalPathKey,
  type LocalScanChild,
  type ScanScopeReadError,
  type ScanScopeReadResult
} from '../../src/main/core/localShortcutScan'

/**
 * 构造一个扫描范围子项。
 * @param name 子项名称。
 * @returns 仅包含名称、路径与类型的子项。
 */
function createChild(name: string): LocalScanChild {
  return { name, path: `C:/scope/${name}`, type: 'file' }
}

/**
 * 构造一次成功读取结果。
 * @param names 子项名称列表。
 * @returns 成功状态与对应子项。
 */
function okResult(names: string[]): ScanScopeReadResult {
  return { status: 'ok', children: names.map(createChild) }
}

/**
 * 构造一次失败读取结果。
 * @param error 失败原因。
 * @returns 失败状态。
 */
function failedResult(error: ScanScopeReadError): ScanScopeReadResult {
  return { status: 'failed', children: [], error }
}

/**
 * 等待一轮宏任务，让后台刷新完成。
 * @returns 定时器回调结束后的 Promise。
 */
function flushAsyncWork(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * 缓存测试环境的观测句柄。
 */
interface ScanScopeHarness {
  /** 被测缓存实例 */
  cache: ScanScopeCache
  /** 已安排的退避定时器 */
  timers: Array<{ handler: () => void; delay: number }>
  /** 已发起的真实读取次数 */
  readonly calls: number
  /** 已触发的指令目录重建次数 */
  readonly invalidateCount: number
  /** 推进测试时钟 */
  advance: (ms: number) => void
}

/**
 * 创建可手动推进时钟、可统计 IO 与重建次数的缓存测试环境。
 * @param responses 依次返回的读取结果，超出长度后重复使用最后一个。
 * @returns 缓存实例与观测句柄。
 */
function createHarness(responses: ScanScopeReadResult[]): ScanScopeHarness {
  let clock = 0
  let callCount = 0
  let invalidateCount = 0
  const timers: Array<{ handler: () => void; delay: number }> = []
  const cache = new ScanScopeCache({
    readScope: async () => {
      const response = responses[Math.min(callCount, responses.length - 1)]
      callCount += 1
      return response
    },
    now: () => clock,
    invalidate: () => {
      invalidateCount += 1
    },
    setTimeoutImpl: (handler, delay) => {
      timers.push({ handler, delay })
      return timers.length as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeoutImpl: () => {}
  })
  return {
    cache,
    timers,
    get calls(): number {
      return callCount
    },
    get invalidateCount(): number {
      return invalidateCount
    },
    advance(ms: number): void {
      clock += ms
    }
  }
}

const SCOPE = 'C:/scope'

describe('扫描范围缓存', () => {
  it('首次读取成功时写入快照且不触发重建', async () => {
    const harness = createHarness([okResult(['a', 'b'])])

    const result = await harness.cache.ensureSnapshot(SCOPE)

    expect(result.status).toBe('ok')
    expect(result.snapshot?.children.map((child) => child.name)).toEqual(['a', 'b'])
    expect(harness.invalidateCount).toBe(0)
    expect(harness.timers).toHaveLength(0)
  })

  it('读取超时后保留上次成功快照并返回失败状态', async () => {
    const harness = createHarness([okResult(['a', 'b']), failedResult('timeout')])
    await harness.cache.ensureSnapshot(SCOPE)

    harness.advance(SCAN_SIGNATURE_INTERVAL_MS)
    const changed = await harness.cache.verifySignature(SCOPE)
    const view = harness.cache.getView(SCOPE)

    expect(changed).toBe(false)
    expect(view.status).toBe('failed')
    expect(view.error).toBe('timeout')
    // 失败不能清空已有快照，子项要继续可搜
    expect(view.snapshot?.children.map((child) => child.name)).toEqual(['a', 'b'])
  })

  it('退避期内不再发起真实 IO', async () => {
    const harness = createHarness([failedResult('timeout')])
    const first = await harness.cache.ensureSnapshot(SCOPE)
    expect(first.status).toBe('failed')

    harness.advance(SCAN_RETRY_DELAYS_MS[0] - 1)
    const second = await harness.cache.ensureSnapshot(SCOPE)
    // 签名校验同样受退避约束
    await harness.cache.verifySignature(SCOPE)

    expect(harness.calls).toBe(1)
    expect(second.status).toBe('failed')
    expect(second.snapshot).toBeUndefined()
  })

  it('退避到期后重试成功并补齐子项', async () => {
    const harness = createHarness([failedResult('timeout'), okResult(['a', 'b'])])
    await harness.cache.ensureSnapshot(SCOPE)

    harness.advance(SCAN_RETRY_DELAYS_MS[0])
    const result = await harness.cache.ensureSnapshot(SCOPE)

    expect(result.status).toBe('ok')
    expect(result.snapshot?.children).toHaveLength(2)
    expect(harness.cache.getView(SCOPE).retryAttempt).toBe(0)
  })

  it('恢复后内容变化会触发一次重建', async () => {
    const harness = createHarness([okResult(['a']), failedResult('timeout'), okResult(['a', 'b'])])
    await harness.cache.ensureSnapshot(SCOPE)

    harness.advance(SCAN_SIGNATURE_INTERVAL_MS * 2)
    expect(await harness.cache.verifySignature(SCOPE)).toBe(false)
    harness.advance(SCAN_RETRY_DELAYS_MS[0])
    const changed = await harness.cache.verifySignature(SCOPE)

    expect(changed).toBe(true)
    expect(harness.invalidateCount).toBe(1)
  })

  it('同一范围 10 秒内只校验一次', async () => {
    const harness = createHarness([okResult(['a'])])
    await harness.cache.ensureSnapshot(SCOPE)

    expect(await harness.cache.verifySignature(SCOPE)).toBe(false)
    expect(harness.calls).toBe(1)

    harness.advance(SCAN_SIGNATURE_INTERVAL_MS)
    await harness.cache.verifySignature(SCOPE)
    expect(harness.calls).toBe(2)
  })

  it('内容未变化时不触发重建', async () => {
    const harness = createHarness([okResult(['a']), okResult(['a'])])
    await harness.cache.ensureSnapshot(SCOPE)

    harness.advance(SCAN_SIGNATURE_INTERVAL_MS)
    const changed = await harness.cache.verifySignature(SCOPE)

    expect(changed).toBe(false)
    expect(harness.invalidateCount).toBe(0)
  })

  it('重新扫描跳过节流并无条件通知重建', async () => {
    const harness = createHarness([okResult(['a'])])
    await harness.cache.ensureSnapshot(SCOPE)

    const result = await harness.cache.rescan(SCOPE)

    expect(harness.calls).toBe(2)
    expect(result.status).toBe('ok')
    expect(harness.invalidateCount).toBe(1)
  })

  it('有快照时先返回旧值再后台刷新', async () => {
    const harness = createHarness([okResult(['a']), okResult(['a', 'b'])])
    await harness.cache.ensureSnapshot(SCOPE)

    harness.advance(SCAN_SIGNATURE_INTERVAL_MS)
    const result = await harness.cache.ensureSnapshot(SCOPE)
    // 同步返回的是旧快照，刷新在后台进行
    expect(result.snapshot?.children).toHaveLength(1)

    await flushAsyncWork()
    expect(harness.calls).toBe(2)
    expect(harness.cache.getView(SCOPE).snapshot?.children).toHaveLength(2)
    expect(harness.invalidateCount).toBe(1)
  })

  it('失败后按 1/2 分钟退避安排后台重试', async () => {
    const harness = createHarness([failedResult('timeout'), failedResult('eacces')])
    await harness.cache.ensureSnapshot(SCOPE)
    expect(harness.timers[0].delay).toBe(SCAN_RETRY_DELAYS_MS[0])

    harness.timers[0].handler()
    await flushAsyncWork()

    expect(harness.calls).toBe(2)
    expect(harness.timers[1].delay).toBe(SCAN_RETRY_DELAYS_MS[1])
  })

  it('forget 后重新读取而不是复用旧快照', async () => {
    const harness = createHarness([okResult(['a']), okResult(['b'])])
    await harness.cache.ensureSnapshot(SCOPE)

    harness.cache.forget(SCOPE)
    const result = await harness.cache.ensureSnapshot(SCOPE)

    expect(harness.calls).toBe(2)
    expect(result.snapshot?.children.map((child) => child.name)).toEqual(['b'])
  })

  it('首次读取失败后恢复也会触发一次重建', async () => {
    const harness = createHarness([failedResult('timeout'), okResult(['a'])])
    const first = await harness.cache.ensureSnapshot(SCOPE)
    expect(first.status).toBe('failed')
    expect(harness.invalidateCount).toBe(0)

    harness.advance(SCAN_RETRY_DELAYS_MS[0])
    const second = await harness.cache.ensureSnapshot(SCOPE)

    expect(second.status).toBe('ok')
    expect(second.snapshot?.children).toHaveLength(1)
    // 从未成功过就没有旧签名可比，但恢复后仍必须重建一次
    expect(harness.invalidateCount).toBe(1)
  })

  it('并发读取同一范围只发起一次底层读取', async () => {
    const harness = createHarness([okResult(['a', 'b'])])

    const [first, second] = await Promise.all([
      harness.cache.ensureSnapshot(SCOPE),
      harness.cache.ensureSnapshot(SCOPE)
    ])

    expect(harness.calls).toBe(1)
    expect(first.snapshot).toBe(second.snapshot)
    expect(second.status).toBe('ok')
  })

  it('单个范围读取异常不影响其他范围', async () => {
    const cache = new ScanScopeCache({
      readScope: async (scopePath) => {
        if (scopePath === 'C:/broken') throw new Error('读取异常')
        return okResult(['a'])
      },
      now: () => 0
    })

    const views = await cache.ensureMany(['C:/broken', 'C:/healthy'])

    expect(views.get(toLocalPathKey('C:/broken'))?.status).toBe('failed')
    expect(views.get(toLocalPathKey('C:/healthy'))?.status).toBe('ok')
    expect(views.get(toLocalPathKey('C:/healthy'))?.snapshot?.children).toHaveLength(1)
  })

  it('超过总预算的范围先返回 unknown，并由后台补齐', async () => {
    const cache = new ScanScopeCache({
      readScope: async () => {
        // 模拟慢盘：读取明显晚于整批预算返回
        await new Promise((resolve) => setTimeout(resolve, 30))
        return okResult(['a'])
      },
      now: () => 0
    })

    const views = await cache.ensureMany(['C:/slow'], 1)

    expect(views.get(toLocalPathKey('C:/slow'))?.status).toBe('unknown')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(cache.getView('C:/slow').status).toBe('ok')
  })
})
