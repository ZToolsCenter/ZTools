import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { WebContentsCapabilityRegistry } from '../../src/main/core/webContentsCapabilityRegistry'

/**
 * 创建可以模拟 Electron 销毁事件的页面替身。
 * @returns WebContents 替身和销毁操作。
 */
function createContents(): { contents: WebContents; destroy: () => void } {
  const events = new EventEmitter()
  let destroyed = false
  return {
    contents: Object.assign(events, {
      isDestroyed: () => destroyed,
      id: 1
    }) as unknown as WebContents,
    destroy: () => {
      destroyed = true
      events.emit('destroyed')
    }
  }
}

it('按页面和能力名分别登记，同一能力的所有等待者都会收到注册结果', async () => {
  const registry = new WebContentsCapabilityRegistry()
  const { contents } = createContents()
  const other = createContents()
  const waiters = [registry.wait(contents, 'ocr'), registry.wait(contents, 'ocr')]

  registry.register(contents, 'ocr')

  await expect(Promise.all(waiters)).resolves.toEqual([true, true])
  expect(registry.has(contents, 'translation')).toBe(false)
  expect(registry.has(other.contents, 'ocr')).toBe(false)
  await expect(registry.wait(contents, 'ocr')).resolves.toBe(true)
})

it('按等待调用独立计时，页面销毁会立即释放剩余等待者', async () => {
  vi.useFakeTimers()
  try {
    const registry = new WebContentsCapabilityRegistry()
    const { contents, destroy } = createContents()
    registry.register(contents, 'ready')
    const first = registry.wait(contents, 'pending')
    await vi.advanceTimersByTimeAsync(3000)
    const second = registry.wait(contents, 'pending')
    await vi.advanceTimersByTimeAsync(2000)
    await expect(first).resolves.toBe(false)
    expect(vi.getTimerCount()).toBe(1)

    registry.register(contents, 'pending')
    destroy()

    await expect(second).resolves.toBe(false)
    expect(registry.has(contents, 'ready')).toBe(false)
    await expect(registry.wait(contents, 'ready')).resolves.toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
