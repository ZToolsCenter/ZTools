import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ClipboardWritebackGuard,
  computeBufferHash,
  computeFilePathsHash,
  computeTextHash
} from '../../src/main/managers/clipboard/writebackGuard'

describe('clipboard writeback guard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('consumes a delayed matching notification only once', () => {
    const guard = new ClipboardWritebackGuard()
    guard.suppressHash('plugin')
    vi.advanceTimersByTime(420)

    expect(guard.isWatchPaused()).toBe(false)
    expect(guard.consumeIfSuppressed('plugin')).toBe(true)
    expect(guard.consumeIfSuppressed('plugin')).toBe(false)
  })

  it.each(['observed', 'fallback'])('accepts %s as a match for the same writeback', (hash) => {
    const guard = new ClipboardWritebackGuard()
    guard.suppressHashes(['observed', 'fallback', 'observed'])

    expect(guard.consumeIfSuppressed(hash)).toBe(true)
    expect(guard.consumeIfSuppressed('observed')).toBe(false)
    expect(guard.consumeIfSuppressed('fallback')).toBe(false)
  })

  it('allows only the latest writeback to match', () => {
    const guard = new ClipboardWritebackGuard()
    guard.suppressHash('oldest')
    guard.suppressHash('latest')
    expect(guard.consumeIfSuppressed('latest')).toBe(true)
    expect(guard.consumeIfSuppressed('oldest')).toBe(false)
  })

  it('discards a coalesced writeback when the monitor observes different content', () => {
    const guard = new ClipboardWritebackGuard()
    guard.suppressHash('A')
    expect(guard.consumeIfSuppressed('B')).toBe(false)
    expect(guard.consumeIfSuppressed('A')).toBe(false)
  })

  it('expires the active writeback and supports an explicit reset', () => {
    const guard = new ClipboardWritebackGuard()
    guard.suppressHash('expired', 10)
    vi.advanceTimersByTime(10)
    expect(guard.consumeIfSuppressed('expired')).toBe(false)

    guard.suppressHash('oldest')
    guard.clearSuppressedHashes()
    expect(guard.consumeIfSuppressed('oldest')).toBe(false)
  })

  it('preserves the legacy pause length without consuming hash entries', () => {
    const guard = new ClipboardWritebackGuard()
    guard.suppressHash('plugin')
    guard.pauseWatch()
    vi.advanceTimersByTime(299)
    expect(guard.isWatchPaused()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(guard.isWatchPaused()).toBe(false)
    expect(guard.consumeIfSuppressed('plugin')).toBe(true)
  })

  it('hashes PNG bytes and normalized ordered file lists consistently', () => {
    const first = path.resolve('source-a.txt')
    const second = path.resolve('source-b.txt')
    const relative = ['folder', '..', 'source-a.txt'].join(path.sep)
    expect(computeTextHash('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(computeBufferHash(Buffer.from('abc'))).toBe(computeTextHash('abc'))
    expect(computeFilePathsHash([relative, second])).toBe(computeTextHash(`${first}|${second}`))
    expect(computeFilePathsHash([first, second])).not.toBe(computeFilePathsHash([second, first]))
  })
})
