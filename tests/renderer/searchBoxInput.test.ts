import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, reactive, shallowRef } from 'vue'
import { useSearchBoxKeyboardIme } from '../../src/renderer/src/components/search/composables/useSearchBoxKeyboardIme'
import {
  useSearchBoxPasteDrop,
  type FileItem
} from '../../src/renderer/src/components/search/composables/useSearchBoxPasteDrop'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

interface InputProps {
  modelValue: string
  currentView?: string
  pastedImage?: string | null
  pastedFiles?: FileItem[] | null
  pastedText?: string | null
}

interface SearchInputFixture {
  keyboard: ReturnType<typeof useSearchBoxKeyboardIme>
  pasteDrop: ReturnType<typeof useSearchBoxPasteDrop>
  input: HTMLInputElement
  searchBox: EventTarget
  emit: ReturnType<typeof vi.fn>
  unmount: () => void
}

/**
 * 在现有内存渲染器中挂载搜索输入与粘贴拖放逻辑。
 * @param props 模拟由父组件管理的输入值和粘贴状态。
 * @param searchMode 搜索结果的展示模式。
 * @returns 输入处理函数、测试元素和卸载句柄。
 */
function mountSearchInput(
  props: InputProps,
  searchMode: 'aggregate' | 'list' = 'aggregate'
): SearchInputFixture {
  const input = {
    value: props.modelValue,
    selectionStart: 0,
    selectionEnd: 0,
    style: {},
    focus: vi.fn(),
    select: vi.fn(),
    setSelectionRange: vi.fn()
  } as unknown as HTMLInputElement
  const searchBox = Object.assign(new EventTarget(), { offsetWidth: 500 })
  const emit = vi.fn()
  let keyboard!: SearchInputFixture['keyboard']
  let pasteDrop!: SearchInputFixture['pasteDrop']

  // 两个 composable 共享真实的 Vue 作用域及模板引用。
  const component = defineComponent({
    /**
     * 为两个 composable 提供与搜索框相同的 Vue 生命周期。
     * @returns 用于挂载测试组件的渲染函数。
     */
    setup() {
      const inputRef = shallowRef(input)
      const searchBoxRef = shallowRef(searchBox as unknown as HTMLDivElement)
      pasteDrop = useSearchBoxPasteDrop(props, emit, inputRef, searchBoxRef)
      keyboard = useSearchBoxKeyboardIme(
        props,
        emit,
        { currentPlugin: null, compactMainWindowHeader: false, searchMode },
        {
          inputRef,
          searchBoxRef,
          measureRef: shallowRef({ offsetWidth: 30 } as HTMLSpanElement),
          searchActionsRef: shallowRef({ offsetWidth: 80 } as HTMLDivElement)
        },
        pasteDrop
      )
      return () => h('div')
    }
  })
  const { unmount } = mountInVirtualDom(component)
  return { keyboard, pasteDrop, input, searchBox, emit, unmount }
}

/**
 * 构造输入框监听器使用的可取消键盘事件。
 * @param key 按键名称。
 * @param modifiers 可覆盖的修饰键状态。
 * @returns 原生 Event 和被测键盘属性。
 */
function keyEvent(key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
  return Object.assign(new Event('keydown', { cancelable: true }), {
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers
  }) as KeyboardEvent
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('搜索框键盘与输入法', () => {
  it('组合时拦截导航，确认候选词后恢复转发', async () => {
    const { keyboard, emit, input, unmount } = mountSearchInput({ modelValue: '' })
    try {
      input.value = 'ni'
      keyboard.onCompositionStart()
      keyboard.onInput({ target: input } as unknown as Event)
      const enter = keyEvent('Enter')
      const down = keyEvent('ArrowDown')
      await keyboard.onKeydown(enter)
      keyboard.keydownEvent(enter, 'enter')
      keyboard.keydownEvent(down, 'down')
      expect(keyboard.isComposing.value).toBe(true)
      expect(emit.mock.calls).toEqual([['composing', true]])
      expect(input.style.width).toBe('40px')

      // 确认候选词后，接下来的 Enter 和方向键恢复原有派发。
      input.value = '你'
      keyboard.onCompositionEnd({ target: input } as unknown as Event)
      await keyboard.onKeydown(enter)
      keyboard.keydownEvent(enter, 'enter')
      keyboard.keydownEvent(down, 'down')
      expect(emit.mock.calls).toEqual([
        ['composing', true],
        ['composing', false],
        ['update:modelValue', '你'],
        ['keydown', enter],
        ['arrow-keydown', enter, 'enter'],
        ['arrow-keydown', down, 'down']
      ])
    } finally {
      unmount()
    }
  })

  it('仅原生组合标记生效时也保留候选操作', async () => {
    const { keyboard, emit, unmount } = mountSearchInput({ modelValue: '拼' })
    try {
      const tab = keyEvent('Tab', { isComposing: true })
      await keyboard.onKeydown(tab)
      keyboard.keydownEvent(tab, 'tab')
      expect(emit).not.toHaveBeenCalled()
      expect(tab.defaultPrevented).toBe(false)
    } finally {
      unmount()
    }
  })

  it('边界连发保持编辑，聚合导航后左右选结果，重新输入或定位恢复编辑', async () => {
    const props = reactive({ modelValue: 'a👍🏽b', currentView: 'search' })
    const { keyboard, emit, input, unmount } = mountSearchInput(props)
    try {
      const left = keyEvent('ArrowLeft', { repeat: true })
      const stop = vi.spyOn(left, 'stopPropagation')
      keyboard.keydownEvent(left, 'left')
      expect(stop).toHaveBeenCalledOnce()
      expect(left.defaultPrevented).toBe(false)
      expect(emit).not.toHaveBeenCalled()

      // 只有结果组件确认移动，才接管下一次左右键。
      keyboard.startResultNavigation()
      keyboard.keydownEvent(left, 'left')
      expect(emit).toHaveBeenCalledWith('arrow-keydown', left, 'left')
      keyboard.onInput({ target: input } as unknown as Event)
      keyboard.keydownEvent(left, 'left')
      expect(stop).toHaveBeenCalledTimes(2)

      // 边界删除和定位即使没有改变文本也表达编辑意图。
      for (const key of ['Backspace', 'Delete', 'Home', 'End']) {
        keyboard.startResultNavigation()
        await keyboard.onKeydown(keyEvent(key))
        const arrow = keyEvent('ArrowRight')
        keyboard.keydownEvent(arrow, 'right')
        expect(arrow.cancelBubble).toBe(true)
      }

      keyboard.startResultNavigation()
      props.modelValue = '粘贴'
      await nextTick()
      keyboard.keydownEvent(left, 'left')
      expect(stop).toHaveBeenCalledTimes(3)
      keyboard.startResultNavigation()
      props.currentView = 'plugin'
      await nextTick()
      props.currentView = 'search'
      await nextTick()
      keyboard.keydownEvent(left, 'left')
      expect(stop).toHaveBeenCalledTimes(4)
    } finally {
      unmount()
    }
  })

  it.each(['metaKey', 'ctrlKey', 'altKey', 'shiftKey'])('%s 方向键按原生规则编辑', (modifier) => {
    const { keyboard, emit, input, unmount } = mountSearchInput({ modelValue: 'a👍🏽b' })
    try {
      for (const direction of ['right', 'up'] as const) {
        keyboard.startResultNavigation()
        const arrow = keyEvent(direction === 'right' ? 'ArrowRight' : 'ArrowUp', {
          [modifier]: true
        })
        keyboard.keydownEvent(arrow, direction)
        expect(arrow.defaultPrevented).toBe(false)
        expect(arrow.cancelBubble).toBe(true)
        keyboard.keydownEvent(keyEvent('ArrowLeft'), 'left')
      }
      expect(input.setSelectionRange).not.toHaveBeenCalled()
      expect(emit).not.toHaveBeenCalled()
    } finally {
      unmount()
    }
  })

  it('选区保留原生左右编辑，仍允许 Tab、回车、上下选择和插件按键转发', () => {
    const props = { modelValue: 'abc', currentView: 'search' }
    const { keyboard, emit, input, unmount } = mountSearchInput(props)
    try {
      keyboard.startResultNavigation()
      input.selectionEnd = 2
      // 模拟输入框创建新选区时派发的 select 事件。
      keyboard.resumeEditing()
      keyboard.keydownEvent(keyEvent('ArrowRight'), 'right')
      expect(emit).not.toHaveBeenCalled()
      keyboard.keydownEvent(keyEvent('Tab', { shiftKey: true }), 'tab')
      keyboard.keydownEvent(keyEvent('Enter'), 'enter')
      keyboard.keydownEvent(keyEvent('ArrowDown'), 'down')
      props.currentView = 'plugin'
      keyboard.keydownEvent(keyEvent('ArrowLeft', { ctrlKey: true }), 'left')
      expect(emit.mock.calls.map((call) => call[2])).toEqual(['tab', 'enter', 'down', 'left'])
    } finally {
      unmount()
    }
  })

  it('列表有文本时始终编辑，空输入仍传递方向键', () => {
    const { keyboard, emit, input, unmount } = mountSearchInput({ modelValue: 'abc' }, 'list')
    try {
      keyboard.startResultNavigation()
      keyboard.keydownEvent(keyEvent('ArrowLeft'), 'left')
      expect(emit).not.toHaveBeenCalled()
      input.value = ''
      const right = keyEvent('ArrowRight')
      keyboard.keydownEvent(right, 'right')
      expect(emit).toHaveBeenCalledWith('arrow-keydown', right, 'right')
    } finally {
      unmount()
    }
  })

  it('空输入的 Backspace 恢复并全选粘贴文本，组合时保留粘贴状态', async () => {
    const { keyboard, emit, input, unmount } = mountSearchInput({
      modelValue: '',
      pastedText: '粘贴文本'
    })
    try {
      keyboard.onCompositionStart()
      const backspace = keyEvent('Backspace')
      await keyboard.onKeydown(backspace)
      expect(backspace.defaultPrevented).toBe(false)
      expect(emit.mock.calls).toEqual([['composing', true]])

      keyboard.onCompositionEnd({ target: input } as unknown as Event)
      emit.mockClear()
      await keyboard.onKeydown(backspace)
      await nextTick()
      expect(backspace.defaultPrevented).toBe(true)
      expect(emit.mock.calls).toEqual([
        ['update:pastedText', null],
        ['update:modelValue', '粘贴文本']
      ])
      expect(input.select).toHaveBeenCalledOnce()
    } finally {
      unmount()
    }
  })
})

describe('搜索框剪贴板与文件拖放', () => {
  it('区分空输入的文本预览、选区替换、行首插入和图片粘贴', async () => {
    const getLastCopiedContent = vi
      .fn()
      .mockResolvedValueOnce({ type: 'text', data: '文本' })
      .mockResolvedValueOnce({ type: 'text', data: '新' })
      .mockResolvedValueOnce({ type: 'text', data: '前缀' })
      .mockResolvedValueOnce({ type: 'image', data: 'data:image/png;base64,test' })
    vi.stubGlobal('window', { ztools: { getLastCopiedContent } })
    const props = reactive({ modelValue: '' })
    const { pasteDrop, emit, input, unmount } = mountSearchInput(props)
    try {
      const event = new Event('paste', { cancelable: true }) as ClipboardEvent
      await pasteDrop.handlePaste(event)
      expect(event.defaultPrevented).toBe(true)
      expect(emit).toHaveBeenCalledWith('update:pastedText', '文本')

      props.modelValue = 'abc'
      input.selectionStart = 1
      input.selectionEnd = 2
      await pasteDrop.handlePaste(event)
      expect(emit).toHaveBeenCalledWith('update:modelValue', 'a新c')
      expect(input.setSelectionRange).toHaveBeenCalledWith(2, 2)

      // Home 或左移到行首后，粘贴位置应保留为 0。
      input.selectionStart = input.selectionEnd = 0
      await pasteDrop.handlePaste(event)
      expect(emit).toHaveBeenCalledWith('update:modelValue', '前缀abc')

      emit.mockClear()
      await pasteDrop.handlePaste(event)
      expect(emit.mock.calls).toEqual([
        ['update:pastedImage', 'data:image/png;base64,test'],
        ['update:modelValue', '']
      ])
      expect(getLastCopiedContent).toHaveBeenLastCalledWith()
    } finally {
      unmount()
    }
  })

  it('拖放跳过失效文件时保留后续图片的原文件名和路径', async () => {
    const files = [{ name: 'missing.txt' }, { name: '截图 #1.png' }]
    const stats = files.map(({ name }, index) => ({
      path: `/tmp/${name}`,
      exists: index !== 0,
      isDirectory: false
    }))
    vi.stubGlobal('window', {
      ztools: {
        checkFilePaths: vi.fn().mockResolvedValue(stats),
        getPathForFile: (file: File) => `/tmp/${file.name}`
      }
    })
    const { searchBox, emit, unmount } = mountSearchInput({ modelValue: '' })
    try {
      await nextTick()
      searchBox.dispatchEvent(Object.assign(new Event('drop'), { dataTransfer: { files } }))
      await nextTick()
      expect(emit).toHaveBeenCalledWith('update:pastedFiles', [
        { path: '/tmp/截图 #1.png', name: '截图 #1.png', isDirectory: false }
      ])
    } finally {
      unmount()
    }
  })

  it('跟踪嵌套拖放深度，放置重置蒙版，卸载移除监听并忽略在途结果', async () => {
    const path = 'C:\\Users\\test\\demo.txt'
    const stats = [{ path, exists: true, isDirectory: false }]
    const pendingStats = Promise.withResolvers<typeof stats>()
    const checkFilePaths = vi
      .fn()
      .mockResolvedValueOnce(stats)
      .mockReturnValueOnce(pendingStats.promise)
    vi.stubGlobal('window', { ztools: { checkFilePaths, getPathForFile: () => path } })
    const { pasteDrop, searchBox, emit, unmount } = mountSearchInput({ modelValue: '' })
    const removeListener = vi.spyOn(searchBox, 'removeEventListener')
    const drop = Object.assign(new Event('drop', { cancelable: true }), {
      dataTransfer: { files: [{ name: 'demo.txt' }] }
    })

    try {
      await nextTick()
      searchBox.dispatchEvent(new Event('dragenter'))
      searchBox.dispatchEvent(new Event('dragenter'))
      searchBox.dispatchEvent(new Event('dragleave'))
      expect(pasteDrop.isDraggingOver.value).toBe(true)

      searchBox.dispatchEvent(drop)
      expect(pasteDrop.isDraggingOver.value).toBe(false)
      await nextTick()
      expect(emit.mock.calls).toEqual([
        ['update:pastedFiles', [{ path, name: 'demo.txt', isDirectory: false }]],
        ['update:modelValue', '']
      ])

      // 放置后延迟到达的离开事件不能影响下一次拖入。
      searchBox.dispatchEvent(new Event('dragleave'))
      searchBox.dispatchEvent(new Event('dragenter'))
      expect(pasteDrop.isDraggingOver.value).toBe(true)
      searchBox.dispatchEvent(drop)
      searchBox.dispatchEvent(new Event('dragenter'))
      expect(checkFilePaths).toHaveBeenCalledTimes(2)
    } finally {
      unmount()
    }

    expect(removeListener.mock.calls.map(([name]) => name)).toEqual([
      'dragenter',
      'dragover',
      'dragleave',
      'drop'
    ])
    expect(pasteDrop.isDraggingOver.value).toBe(false)
    searchBox.dispatchEvent(new Event('dragenter'))
    pendingStats.resolve(stats)
    await nextTick()
    expect(pasteDrop.isDraggingOver.value).toBe(false)
    expect(emit).toHaveBeenCalledTimes(2)
  })
})
