import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { copyTextToClipboard, useClipboardCopy } from '@ui/composables/useClipboardCopy'

interface MockTextarea {
  value: string
  style: Record<string, string>
  setAttribute: ReturnType<typeof vi.fn>
  focus: ReturnType<typeof vi.fn>
  select: ReturnType<typeof vi.fn>
  setSelectionRange: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

/**
 * 创建可控异步 Deferred 对象，用于精确模拟并发复制与卸载竞态。
 *
 * @returns 包含 promise 与手动 resolve/reject 句柄的对象。
 */
function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * 构造极简 document 替身，覆盖 execCommand('copy') 降级路径的创建、选择、执行与清理行为。
 *
 * @param execResult execCommand('copy') 返回的布尔结果或抛错回调。
 * @returns mock document 与临时 textarea 追踪句柄。
 */
function createMockDocument(execResult: boolean | (() => never)): {
  doc: Record<string, unknown>
  appendChild: ReturnType<typeof vi.fn>
  execCommand: ReturnType<typeof vi.fn>
  textarea: MockTextarea
} {
  const textarea: MockTextarea = {
    value: '',
    style: {},
    setAttribute: vi.fn(),
    focus: vi.fn(),
    select: vi.fn(),
    setSelectionRange: vi.fn(),
    remove: vi.fn()
  }
  const appendChild = vi.fn()
  const execCommand = vi.fn(() => {
    if (typeof execResult === 'function') return execResult()
    return execResult
  })
  const doc = {
    body: { appendChild },
    activeElement: null,
    createElement: vi.fn(() => textarea),
    getSelection: vi.fn(() => null),
    execCommand
  }
  return { doc, appendChild, execCommand, textarea }
}

describe('useClipboardCopy & copyTextToClipboard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('Clipboard API 可用且成功时返回 true 并在 copiedDuring 后自动复位', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    const scope = effectScope()
    const state = scope.run(() => useClipboardCopy({ copiedDuring: 1200 }))!

    const ok = await state.copy('hello-ztools')
    expect(ok).toBe(true)
    expect(writeText).toHaveBeenCalledWith('hello-ztools')
    expect(state.copied.value).toBe(true)

    vi.advanceTimersByTime(1200)
    expect(state.copied.value).toBe(false)
    scope.stop()
  })

  it('Clipboard API 失败且 execCommand 返回 true 时降级成功并清理临时节点', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'))
    const { doc, appendChild, execCommand, textarea } = createMockDocument(true)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.stubGlobal('document', doc)

    const ok = await copyTextToClipboard('fallback-ok')
    expect(ok).toBe(true)
    expect(appendChild).toHaveBeenCalledWith(textarea)
    expect(textarea.value).toBe('fallback-ok')
    expect(textarea.select).toHaveBeenCalled()
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(textarea.remove).toHaveBeenCalled()
  })

  it('Clipboard API 失败且 execCommand 返回 false 时不得误报复制成功', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Document not focused'))
    const { doc, execCommand, textarea } = createMockDocument(false)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.stubGlobal('document', doc)

    const scope = effectScope()
    const state = scope.run(() => useClipboardCopy({ copiedDuring: 1500 }))!

    const ok = await state.copy('should-fail')
    expect(ok).toBe(false)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(state.copied.value).toBe(false)
    expect(textarea.remove).toHaveBeenCalled()
    scope.stop()
  })

  it('两种复制通道均不可用时安全返回 false', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('document', undefined)

    expect(await copyTextToClipboard('no-api')).toBe(false)
  })

  it('并发复制竞态：较早发起但晚返回的请求不得覆盖最新复制状态或泄露定时器', async () => {
    const first = createDeferred<void>()
    const second = createDeferred<void>()
    const writeText = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.stubGlobal('document', undefined)

    const scope = effectScope()
    const state = scope.run(() => useClipboardCopy({ copiedDuring: 1500 }))!

    // 场景 1：请求 2 先成功，随后请求 1 失败返回，不得把 copied 覆盖成 false。
    const firstPromise = state.copy('older-slow')
    const secondPromise = state.copy('newer-fast')

    second.resolve()
    expect(await secondPromise).toBe(true)
    expect(state.copied.value).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(500)
    first.reject(new Error('stale failure'))
    expect(await firstPromise).toBe(false)
    expect(state.copied.value).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(1000)
    expect(state.copied.value).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    // 场景 2：请求 4 先失败，随后过时的请求 3 成功返回，不得误置 copied 或注册新定时器。
    const third = createDeferred<void>()
    const fourth = createDeferred<void>()
    writeText.mockReturnValueOnce(third.promise).mockReturnValueOnce(fourth.promise)

    const thirdPromise = state.copy('stale-ok')
    const fourthPromise = state.copy('latest-fail')

    fourth.reject(new Error('latest failed'))
    expect(await fourthPromise).toBe(false)
    expect(state.copied.value).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    third.resolve()
    expect(await thirdPromise).toBe(true)
    expect(state.copied.value).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    scope.stop()
  })

  it('effectScope 销毁后在途复制才完成时，不回写 copied 且不创建任何复位定时器', async () => {
    const inflight = createDeferred<void>()
    const writeText = vi.fn().mockReturnValueOnce(inflight.promise)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    const scope = effectScope()
    const state = scope.run(() => useClipboardCopy({ copiedDuring: 1500 }))!

    const pending = state.copy('after-unmount')
    // 模拟组件卸载：在 await 尚未结束前销毁 scope。
    scope.stop()

    inflight.resolve()
    expect(await pending).toBe(true)
    expect(state.copied.value).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('较早复制请求晚失败且 execCommand 降级可用时，不得覆盖更新请求已写入的系统剪贴板', async () => {
    const first = createDeferred<void>()
    const second = createDeferred<void>()
    const writeText = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const execCommand = vi.fn().mockReturnValue(true)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.stubGlobal('document', {
      activeElement: null,
      body: {
        appendChild: vi.fn(),
        removeChild: vi.fn()
      },
      createElement: vi.fn(() => ({
        value: '',
        style: {},
        setAttribute: vi.fn(),
        focus: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
        remove: vi.fn()
      })),
      getSelection: vi.fn(() => null),
      execCommand
    })

    const scope = effectScope()
    const state = scope.run(() => useClipboardCopy({ copiedDuring: 1500 }))!

    const firstPromise = state.copy('old-A')
    const secondPromise = state.copy('new-B')

    second.resolve()
    expect(await secondPromise).toBe(true)
    expect(state.copied.value).toBe(true)

    // A 在 B 成功之后异步失败，禁止走 execCommand('copy') 用 old-A 覆盖系统剪贴板中的 new-B。
    first.reject(new Error('late failure'))
    expect(await firstPromise).toBe(false)
    expect(execCommand).not.toHaveBeenCalled()
    expect(state.copied.value).toBe(true)

    scope.stop()
  })
})
