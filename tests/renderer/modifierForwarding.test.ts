import { describe, expect, it, vi } from 'vitest'
import {
  createModifierForwarder,
  readModifierKey,
  type ForwardedKeyboardEvent
} from '../../src/renderer/src/utils/modifierForwarding'

/**
 * 构造供转发器读取的键盘事件替身。
 * @param key 事件键名。
 * @param modifiers 当前按下的修饰键标志。
 * @returns 键盘事件替身。
 */
function makeEvent(
  key: string,
  modifiers: Partial<Record<'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey', boolean>> = {}
): KeyboardEvent {
  return {
    key,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...modifiers
  } as KeyboardEvent
}

describe('modifier forwarding', () => {
  it('识别四种修饰键', () => {
    expect(readModifierKey(makeEvent('Shift'))).toBe('shift')
    expect(readModifierKey(makeEvent('Control'))).toBe('ctrl')
    expect(readModifierKey(makeEvent('Alt'))).toBe('alt')
    expect(readModifierKey(makeEvent('Meta'))).toBe('meta')
    expect(readModifierKey(makeEvent('ArrowDown'))).toBeNull()
  })

  it('转发修饰键按下和抬起，并使用 Electron 的 keyCode', () => {
    const sent: ForwardedKeyboardEvent[] = []
    const forwarder = createModifierForwarder(
      (event) => void sent.push(event),
      () => true
    )

    forwarder.handleKeydown(makeEvent('Shift', { shiftKey: true }))
    forwarder.handleKeyup(makeEvent('Shift'))

    expect(sent).toEqual([
      { type: 'keyDown', keyCode: 'Shift', modifiers: ['shift'] },
      { type: 'keyUp', keyCode: 'Shift', modifiers: [] }
    ])
  })

  it('忽略自动重复按下和未记录过的抬起', () => {
    const sent: ForwardedKeyboardEvent[] = []
    const forwarder = createModifierForwarder(
      (event) => void sent.push(event),
      () => true
    )

    forwarder.handleKeydown(makeEvent('Control', { ctrlKey: true }))
    forwarder.handleKeydown(makeEvent('Control', { ctrlKey: true }))
    forwarder.handleKeyup(makeEvent('Alt'))

    expect(sent).toEqual([{ type: 'keyDown', keyCode: 'Control', modifiers: ['ctrl'] }])
  })

  it('仅在转发器启用时发送按下事件', () => {
    const send = vi.fn()
    const forwarder = createModifierForwarder(send, () => false)

    forwarder.handleKeydown(makeEvent('Alt', { altKey: true }))

    expect(send).not.toHaveBeenCalled()
  })

  it('清空按下记录时不发送事件，且允许下一轮按下重新转发', () => {
    const sent: ForwardedKeyboardEvent[] = []
    const forwarder = createModifierForwarder(
      (event) => void sent.push(event),
      () => true
    )

    forwarder.handleKeydown(makeEvent('Shift', { shiftKey: true }))
    forwarder.clear()
    expect(sent).toHaveLength(1)

    // 清空后同一按键可再次按下并转发，避免失焦后状态卡住。
    forwarder.handleKeydown(makeEvent('Shift', { shiftKey: true }))
    expect(sent).toEqual([
      { type: 'keyDown', keyCode: 'Shift', modifiers: ['shift'] },
      { type: 'keyDown', keyCode: 'Shift', modifiers: ['shift'] }
    ])

    // 清空后没有对应按下记录的抬起不应发送。
    forwarder.clear()
    forwarder.handleKeyup(makeEvent('Shift'))
    expect(sent).toHaveLength(2)
  })
})
