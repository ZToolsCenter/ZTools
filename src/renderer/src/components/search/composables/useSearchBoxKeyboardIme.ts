import { useResizeObserver } from '@vueuse/core'
import { nextTick, onMounted, onScopeDispose, ref, watch, type Ref } from 'vue'
import type { useWindowStore } from '@renderer/stores/windowStore'
import type { NavDirectionKey } from '@renderer/utils/convertKeyboardEvent'
import type { FileItem } from './useSearchBoxPasteDrop'

interface InputProps {
  modelValue: string
  currentView?: string
  pastedImage?: string | null
  pastedFiles?: FileItem[] | null
  pastedText?: string | null
}

interface InputEmit {
  (e: 'update:modelValue', value: string): void
  (e: 'update:pastedText', value: string): void
  (e: 'keydown', event: KeyboardEvent): void
  (e: 'arrow-keydown', event: KeyboardEvent, direction: NavDirectionKey): void
  (e: 'composing', value: boolean): void
}

interface InputElements {
  inputRef: Ref<HTMLInputElement | undefined>
  measureRef: Ref<HTMLSpanElement | undefined>
  searchBoxRef: Ref<HTMLDivElement | null>
  searchActionsRef: Ref<HTMLDivElement | null>
}

interface PasteActions {
  clearPastedImage: () => void
  clearPastedFiles: () => void
  clearPastedText: () => void
}

interface KeyboardIme {
  isComposing: Ref<boolean>
  onCompositionStart: () => void
  onCompositionEnd: (event: Event) => void
  onInput: (event: Event) => void
  onKeydown: (event: KeyboardEvent) => Promise<void>
  keydownEvent: (event: KeyboardEvent, direction: NavDirectionKey) => void
}

/**
 * 管理输入法组合、键盘导航、焦点与输入框测量。
 * @param props 搜索词、当前视图与粘贴状态。
 * @param emit 搜索框的输入和键盘事件派发器。
 * @param windowStore 提供插件状态和紧凑顶部栏设置的窗口状态。
 * @param platform 当前运行平台，用于匹配光标修饰键。
 * @param elements 输入框、测量元素、容器和右侧操作栏的模板引用。
 * @param pasteActions 删除键使用的粘贴清理操作。
 * @returns 模板所需的输入法状态和输入事件处理函数。
 */
export function useSearchBoxKeyboardIme(
  props: InputProps,
  emit: InputEmit,
  windowStore: Pick<ReturnType<typeof useWindowStore>, 'currentPlugin' | 'compactMainWindowHeader'>,
  platform: string,
  { inputRef, measureRef, searchBoxRef, searchActionsRef }: InputElements,
  pasteActions: PasteActions
): KeyboardIme {
  const caretSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const isComposing = ref(false) // 是否正在输入法组合
  const composingText = ref('') // 正在组合的文本
  let disposed = false

  /**
   * 进入输入法组合状态并通知父组件。
   * @returns 无返回值。
   */
  function onCompositionStart(): void {
    // 先切换本地状态，后续 input 与 keydown 才能识别组合事件。
    isComposing.value = true
    emit('composing', true)
  }

  /**
   * 结束输入法组合并发布最终输入值。
   * @param event 输入框的组合结束事件。
   * @returns 无返回值。
   */
  function onCompositionEnd(event: Event): void {
    isComposing.value = false
    emit('composing', false)
    // 组合结束后触发一次输入事件
    const value = (event.target as HTMLInputElement).value
    emit('update:modelValue', value)
  }

  /**
   * 更新组合文本或发布普通输入。
   * @param event 输入框的原生输入事件。
   * @returns 无返回值。
   */
  function onInput(event: Event): void {
    // 如果正在输入法组合中,不触发更新
    if (isComposing.value) {
      composingText.value = (event.target as HTMLInputElement).value
      return
    }
    const value = (event.target as HTMLInputElement).value
    emit('update:modelValue', value)
  }

  /**
   * 处理输入框的快捷键和粘贴态删除，再转发普通按键。
   * @param event 输入框的原生键盘事件。
   * @returns 快捷键处理或事件转发完成后结束的 Promise。
   */
  async function onKeydown(event: KeyboardEvent): Promise<void> {
    // 如果正在输入法组合中,不触发键盘事件
    if (isComposing.value && event.key === 'Enter') {
      return
    }

    // 检测 Command+, (Mac) 或 Ctrl+, (Windows/Linux) 快捷键 - 打开设置
    if (event.key === ',' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault()
      // 如果不在插件模式，直接打开设置
      if (props.currentView !== 'plugin' || !windowStore.currentPlugin) {
        window.ztools.openSettings()
      }
      return
    }

    // 检测 Command+F (Mac) 或 Ctrl+F (Windows/Linux) 快捷键
    if (event.key === 'f' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
      const settings = (await window.ztools.dbGet('settings-general')) || {}
      if (disposed) return
      const isEnabled = settings?.builtinAppShortcutsEnabled?.search !== false
      if (!isEnabled) {
        return
      }
      // 如果输入框有文本内容，将其转为二次筛选状态
      const inputText = props.modelValue?.trim()
      if (inputText && inputText.length > 0) {
        event.preventDefault()
        // 将当前输入框的文本转为粘贴文本（触发二次筛选）
        emit('update:pastedText', inputText)
        // 清空输入框
        emit('update:modelValue', '')
        return
      }
    }

    // 如果有粘贴的图片、文件或文本，按 Backspace 或 Delete 键清除
    if (
      (props.pastedImage || props.pastedFiles || props.pastedText) &&
      (event.key === 'Backspace' || event.key === 'Delete')
    ) {
      // 如果输入框为空且不在输入法组合中，清除图片、文件或文本
      if (!props.modelValue && !isComposing.value) {
        event.preventDefault()
        if (props.pastedImage) {
          pasteActions.clearPastedImage()
        } else if (props.pastedFiles) {
          pasteActions.clearPastedFiles()
        } else if (props.pastedText) {
          // 文本类型：填充到输入框并全选
          const textContent = props.pastedText
          pasteActions.clearPastedText()
          nextTick(() => {
            if (disposed) return
            emit('update:modelValue', textContent)
            nextTick(() => {
              // 全选文本
              inputRef.value?.select()
            })
          })
        }
        return
      }
    }

    emit('keydown', event)
  }

  /**
   * 在主搜索框中折叠选区，或把光标移动一个可见字符。
   * @param input 主搜索输入框。
   * @param direction 光标移动方向。
   * @returns 无返回值。
   */
  function moveSearchCaret(input: HTMLInputElement, direction: 'left' | 'right'): void {
    const { selectionStart, selectionEnd, value } = input
    if (selectionStart === null || selectionEnd === null) return

    // 有选区时先收起选区，连续按键才继续移动。
    let position = direction === 'left' ? selectionStart : selectionEnd
    if (selectionStart === selectionEnd) {
      // 按字素边界移动，避免把 Emoji 或组合字符从中间拆开。
      const segments = caretSegmenter.segment(value)
      if (direction === 'left') {
        position = segments.containing(position - 1)?.index ?? 0
      } else {
        const segment = segments.containing(position)
        position = segment ? segment.index + segment.segment.length : value.length
      }
    }

    input.setSelectionRange(position, position)
  }

  /**
   * 处理主搜索框的原生扩选和光标快捷键，并向上层派发其他导航按键。
   * @param event 键盘事件对象。
   * @param direction 按键动作类型（'left' | 'right' | 'up' | 'down' | 'enter' | 'tab'）。
   * @returns 无返回值。
   */
  function keydownEvent(event: KeyboardEvent, direction: NavDirectionKey): void {
    // 处于输入法组合态时，忽略导航与按键转发，避免打断拼音选词
    if (isComposing.value) {
      return
    }

    const input = inputRef.value
    if (props.currentView !== 'plugin' && input) {
      // 首次扩选时还没有选区，只拦截结果导航，让浏览器按系统习惯选择文本。
      if (input.value && event.shiftKey && event.key.startsWith('Arrow')) {
        event.stopPropagation()
        return
      }

      // 组合键由输入框处理，避免 Chromium 跳到行首行尾或按词移动，也避免切换选中的结果。
      const caretModifier =
        (platform === 'darwin' && event.metaKey && !event.ctrlKey) ||
        (platform === 'win32' && event.ctrlKey && !event.metaKey)
      if (
        (direction === 'left' || direction === 'right') &&
        caretModifier &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault()
        event.stopPropagation()
        moveSearchCaret(input, direction)
        return
      }

      // 已有文本选区时允许浏览器处理原生编辑行为，避免列表响应同一个按键。
      if (input.selectionStart !== input.selectionEnd) {
        event.stopPropagation()
        return
      }
    }

    // 向父组件派发按键动作，供上层决定列表导航或转发给插件
    emit('arrow-keydown', event, direction)
  }

  /**
   * 按已渲染的文本和操作栏宽度更新输入框尺寸。
   * @returns 无返回值。
   */
  function updateInputWidth(): void {
    // 等待 Vue 更新输入框和操作栏后，再读取最新的布局尺寸。
    nextTick(() => {
      if (disposed) return
      if (measureRef.value && inputRef.value && searchBoxRef.value && searchActionsRef.value) {
        let width: number
        const minWidth = 2 // 最小宽度，确保光标可见

        if (props.modelValue && props.modelValue.length > 0) {
          // 有内容时，根据内容计算宽度
          measureRef.value.textContent = props.modelValue
          width = measureRef.value.offsetWidth + 10 // 添加光标和边距

          // 动态计算最大宽度 = 父容器宽度 - 右侧操作栏宽度 - gap - padding
          const searchBoxWidth = searchBoxRef.value.offsetWidth
          const searchActionsWidth = searchActionsRef.value.offsetWidth
          const gap = 8 // .search-box 的 gap
          const padding = 30 // .search-box 的左右 padding (15 * 2)
          const maxWidth = searchBoxWidth - searchActionsWidth - gap - padding

          // 限制最大宽度
          width = Math.min(width, maxWidth)
        } else {
          // 无内容时，使用最小宽度（确保光标可见）
          width = minWidth
        }

        // 设置输入框宽度
        inputRef.value.style.width = `${width}px`
      }
    })
  }

  watch(
    () => composingText.value,
    (newValue) => {
      // 输入法组合中的文本也应该影响宽度
      if (
        newValue &&
        measureRef.value &&
        inputRef.value &&
        searchBoxRef.value &&
        searchActionsRef.value
      ) {
        measureRef.value.textContent = newValue
        const width = measureRef.value.offsetWidth + 10

        // 动态计算最大宽度
        const searchBoxWidth = searchBoxRef.value.offsetWidth
        const searchActionsWidth = searchActionsRef.value.offsetWidth
        const gap = 8
        const padding = 30
        const maxWidth = searchBoxWidth - searchActionsWidth - gap - padding

        inputRef.value.style.width = `${Math.min(width, maxWidth)}px`
      } else {
        // 组合文本为空时，使用正常的更新逻辑
        updateInputWidth()
      }
    }
  )

  // 子输入框重新挂载时搜索词可能仍为空，必须按新元素重算宽度。
  watch(inputRef, updateInputWidth, { flush: 'post' })
  watch(() => props.modelValue, updateInputWidth)
  // 切换视图、插件或紧凑顶部栏会改变字体或右侧操作栏的宽度。
  watch(() => [props.currentView, windowStore.compactMainWindowHeader], updateInputWidth)
  watch(() => windowStore.currentPlugin, updateInputWidth)
  useResizeObserver(searchBoxRef, updateInputWidth)

  onMounted(() => {
    inputRef.value?.focus()
  })
  onScopeDispose(() => {
    // 让在途快捷键和已排队的测量跳过卸载后的更新。
    disposed = true
  })

  return {
    isComposing,
    onCompositionStart,
    onCompositionEnd,
    onInput,
    onKeydown,
    keydownEvent
  }
}
