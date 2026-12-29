import { describe, expect, it } from 'vitest'
import {
  parseToolCallArguments,
  ToolCallStream
} from '../../../src/main/api/plugin/aiProtocol/toolCallStream'

describe('ToolCallStream', () => {
  it('starts, accumulates, and finalizes interleaved tools in first-seen order', () => {
    const calls = new ToolCallStream()
    calls.start(4, { fallbackId: 'item-4' })
    expect(calls.delta(4, '{"city":')).toEqual({
      index: 4,
      id: 'item-4',
      name: '',
      argumentsDelta: '{"city":'
    })
    calls.start(1, { id: 'call-1', name: 'read' })
    calls.delta(1, '{"path":"a.txt"}')
    calls.start(4, { id: 'call-4', name: 'weather' })
    calls.start(4, { fallbackId: 'item-4' })
    expect(calls.delta(4, '"London"}')).toEqual({
      index: 4,
      id: 'call-4',
      name: 'weather',
      argumentsDelta: '"London"}'
    })
    expect(calls.finalizeAll()).toEqual([
      { id: 'call-4', name: 'weather', arguments: '{"city":"London"}' },
      { id: 'call-1', name: 'read', arguments: '{"path":"a.txt"}' }
    ])
    expect(calls.finalizeAll()).toEqual([])
  })

  it('ignores deltas for unknown or finalized indexes and preserves partial text', () => {
    const calls = new ToolCallStream()
    expect(calls.delta(0, 'ignored')).toBeUndefined()
    calls.start(0, { id: 'call-0', name: 'partial' })
    calls.delta(0, '{"path":')
    const finished = calls.finalize(0)!

    expect(finished.arguments).toBe('{"path":')
    expect(parseToolCallArguments(finished.arguments)).toEqual({})
    expect(calls.delta(0, 'ignored')).toBeUndefined()
    expect(calls.finalize(0)).toBeUndefined()
  })

  it('retains empty raw arguments and parses JSON only for protocols that need it', () => {
    const calls = new ToolCallStream()
    calls.start(2, { id: 'call-2', name: 'empty' })
    expect(calls.delta(2, '')?.argumentsDelta).toBe('')
    expect(calls.finalize(2)?.arguments).toBe('')
    expect(parseToolCallArguments('')).toEqual({})
    expect(parseToolCallArguments('{bad}')).toEqual({})
    expect(parseToolCallArguments('{"count":2}')).toEqual({ count: 2 })
  })
})
