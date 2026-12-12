import { readModifiers, type CommonKeyboardModifier } from './convertKeyboardEvent'

/**
 * 转发给插件的合成键盘事件。
 */
export interface ForwardedKeyboardEvent {
  type: 'keyDown' | 'keyUp'
  keyCode: string
  modifiers: CommonKeyboardModifier[]
}

/**
 * 修饰键在 Electron sendInputEvent 中使用的 keyCode。
 */
const MODIFIER_KEY_CODES: Record<CommonKeyboardModifier, string> = {
  shift: 'Shift',
  ctrl: 'Control',
  alt: 'Alt',
  meta: 'Meta'
}

/**
 * 从原生键盘事件中读取修饰键名称。
 * @param event 原生键盘事件。
 * @returns 修饰键名称；非修饰键返回 null。
 */
export function readModifierKey(event: KeyboardEvent): CommonKeyboardModifier | null {
  switch (event.key) {
    case 'Shift':
      return 'shift'
    case 'Control':
      return 'ctrl'
    case 'Alt':
      return 'alt'
    case 'Meta':
      return 'meta'
    default:
      return null
  }
}

/**
 * 创建子输入框的修饰键转发器，将修饰键按下与抬起同步给插件。
 * 只有由转发器按下过的修饰键才会发送抬起事件；失焦时只清空记录，避免与插件的焦点切换互相触发。
 * @param send 发送合成键盘事件的函数。
 * @param active 判断当前是否处于需要转发的插件子输入框场景。
 * @returns 包含 keydown、keyup 处理和清空按下记录方法的转发器。
 */
export function createModifierForwarder(
  send: (event: ForwardedKeyboardEvent) => void | Promise<unknown>,
  active: () => boolean
): {
  handleKeydown: (event: KeyboardEvent) => void
  handleKeyup: (event: KeyboardEvent) => void
  clear: () => void
} {
  const pressed = new Set<CommonKeyboardModifier>()

  /**
   * 发送合成事件，发送失败只记录日志而不打断宿主输入。
   * @param event 待发送的键盘事件。
   * @returns 无返回值。
   */
  function dispatch(event: ForwardedKeyboardEvent): void {
    try {
      Promise.resolve(send(event)).catch((error: unknown) => {
        console.error('转发修饰键事件失败:', error)
      })
    } catch (error) {
      console.error('转发修饰键事件失败:', error)
    }
  }

  /**
   * 处理修饰键按下，仅在首次按下时发送事件以忽略自动重复。
   * @param event 原生 keydown 事件。
   * @returns 无返回值。
   */
  function handleKeydown(event: KeyboardEvent): void {
    if (!active()) return
    const modifier = readModifierKey(event)
    if (!modifier || pressed.has(modifier)) return

    // 先记录状态再发送，避免异步发送期间重复处理同一个按键。
    pressed.add(modifier)
    dispatch({
      type: 'keyDown',
      keyCode: MODIFIER_KEY_CODES[modifier],
      modifiers: readModifiers(event)
    })
  }

  /**
   * 处理修饰键抬起，仅释放本转发器按下过的键。
   * @param event 原生 keyup 事件。
   * @returns 无返回值。
   */
  function handleKeyup(event: KeyboardEvent): void {
    const modifier = readModifierKey(event)
    if (!modifier || !pressed.has(modifier)) return

    // keyup 的修饰键标志来自事件本身，反映释放后的真实按键状态。
    pressed.delete(modifier)
    dispatch({
      type: 'keyUp',
      keyCode: MODIFIER_KEY_CODES[modifier],
      modifiers: readModifiers(event)
    })
  }

  /**
   * 清空宿主侧按下记录，不向插件发送事件。
   * 失焦时插件可能主动收回焦点并自行接收原生 keyup；合成 keyup 会触发插件回焦，造成按下/抬起循环。
   * @returns 无返回值。
   */
  function clear(): void {
    pressed.clear()
  }

  return { handleKeydown, handleKeyup, clear }
}
