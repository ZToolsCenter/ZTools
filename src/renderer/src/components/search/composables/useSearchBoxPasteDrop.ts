import { useEventListener } from '@vueuse/core'
import { computed, nextTick, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'

// FileItem 接口（从剪贴板管理器返回的格式）
export interface FileItem {
  path: string
  name: string
  isDirectory: boolean
}

interface PasteProps {
  modelValue: string
  pastedText?: string | null
}

interface PasteEmit {
  (e: 'update:modelValue', value: string): void
  (e: 'update:pastedImage', value: string | null): void
  (e: 'update:pastedFiles', value: FileItem[] | null): void
  (e: 'update:pastedText', value: string | null): void
}

interface PasteDrop {
  isDraggingOver: Ref<boolean>
  truncatedPastedText: ComputedRef<string>
  getFirstFileName: (files: FileItem[]) => string
  handlePaste: (event: ClipboardEvent) => Promise<void>
  handlePastedTextClick: () => void
  clearPastedImage: () => void
  clearPastedFiles: () => void
  clearPastedText: () => void
}

/**
 * 管理搜索框的剪贴板输入、粘贴预览与文件拖放。
 * @param props 搜索词与当前粘贴文本。
 * @param emit 搜索框的模型与粘贴状态事件派发器。
 * @param inputRef 搜索输入框。
 * @param searchBoxRef 接收文件拖放的搜索框容器。
 * @returns 模板所需的预览状态和处理函数，以及键盘清理函数。
 */
export function useSearchBoxPasteDrop(
  props: PasteProps,
  emit: PasteEmit,
  inputRef: Ref<HTMLInputElement | undefined>,
  searchBoxRef: Ref<HTMLDivElement | null>
): PasteDrop {
  const isDraggingOver = ref(false)
  const dragCounter = ref(0)
  let disposed = false

  // 截断显示的粘贴文本（从中间截断，显示头尾）
  const truncatedPastedText = computed(() => {
    if (!props.pastedText) return ''
    const maxLength = 30
    if (props.pastedText.length <= maxLength) return props.pastedText

    // 从中间截断，保留前15个字符和后10个字符
    const headLength = 15
    const tailLength = 10
    const head = props.pastedText.substring(0, headLength)
    const tail = props.pastedText.substring(props.pastedText.length - tailLength)
    return `${head}...${tail}`
  })

  /**
   * 按当前选区或光标位置粘贴文本，或更新搜索框的粘贴预览。
   * @param event 输入框的粘贴事件。
   * @returns 剪贴板内容处理完成后结束的 Promise。
   */
  async function handlePaste(event: ClipboardEvent): Promise<void> {
    try {
      // 先阻止默认粘贴行为（因为是异步操作，必须在这里就阻止）
      event.preventDefault()

      // 手动粘贴不需要时间限制
      const copiedContent = await window.ztools.getLastCopiedContent()
      if (disposed) return

      if (copiedContent?.type === 'image') {
        // 粘贴的是图片 -> 作为匹配内容
        emit('update:pastedImage', copiedContent.data as string)
        // 清空输入框文本
        emit('update:modelValue', '')
      } else if (copiedContent?.type === 'file') {
        // 粘贴的是文件 -> 作为匹配内容
        emit('update:pastedFiles', copiedContent.data as FileItem[])
        // 清空输入框文本
        emit('update:modelValue', '')
      } else if (copiedContent?.type === 'text') {
        // 粘贴的是文本 -> 检查输入框状态
        const input = inputRef.value
        const hasSelection =
          input && input.selectionStart !== null && input.selectionStart !== input.selectionEnd
        const hasInputText = props.modelValue && props.modelValue.trim().length > 0

        if (hasSelection || hasInputText) {
          // 有选中文字或输入框有文本 -> 手动插入文本到光标位置
          const text = copiedContent.data as string
          const currentValue = props.modelValue || ''

          if (hasSelection) {
            // 替换选中内容
            const start = input!.selectionStart!
            const end = input!.selectionEnd!
            const newValue = currentValue.substring(0, start) + text + currentValue.substring(end)
            emit('update:modelValue', newValue)

            // 设置光标位置到插入文本的末尾
            nextTick(() => {
              if (!disposed && input) {
                const newCursorPos = start + text.length
                input.setSelectionRange(newCursorPos, newCursorPos)
              }
            })
          } else {
            // 行首的 0 是有效光标位置，只有读不到选区时才追加到末尾。
            const cursorPos = input?.selectionStart ?? currentValue.length
            const newValue =
              currentValue.substring(0, cursorPos) + text + currentValue.substring(cursorPos)
            emit('update:modelValue', newValue)

            // 设置光标位置到插入文本的末尾
            nextTick(() => {
              if (!disposed && input) {
                const newCursorPos = cursorPos + text.length
                input.setSelectionRange(newCursorPos, newCursorPos)
              }
            })
          }
        } else {
          // 输入框为空 -> 作为粘贴内容（用于 over 类型匹配指令）
          emit('update:pastedText', copiedContent.data as string)
          // 清空输入框文本
          emit('update:modelValue', '')
        }
      }
    } catch (error) {
      console.error('处理粘贴失败:', error)
    }
  }

  /**
   * 记录进入搜索框及其子元素的拖放深度。
   * @param event 搜索框的拖入事件。
   * @returns 无返回值。
   */
  function handleDragEnter(event: DragEvent): void {
    event.preventDefault()
    event.stopPropagation()

    dragCounter.value++
    if (dragCounter.value === 1) {
      isDraggingOver.value = true
    }
  }

  /**
   * 允许文件继续在搜索框内拖放。
   * @param event 搜索框的拖动事件。
   * @returns 无返回值。
   */
  function handleDragOver(event: DragEvent): void {
    event.preventDefault()
    event.stopPropagation()
  }

  /**
   * 根据离开的深度更新拖放蒙版。
   * @param event 搜索框的拖离事件。
   * @returns 无返回值。
   */
  function handleDragLeave(event: DragEvent): void {
    event.preventDefault()
    event.stopPropagation()

    // 放置已重置深度时，忽略随后到达的 dragleave。
    if (dragCounter.value === 0) return
    dragCounter.value--
    if (dragCounter.value === 0) {
      isDraggingOver.value = false
    }
  }

  /**
   * 校验拖入的文件路径并发布粘贴文件。
   * @param event 搜索框的放置事件。
   * @returns 路径校验与粘贴状态更新完成后结束的 Promise。
   */
  async function handleDrop(event: DragEvent): Promise<void> {
    event.preventDefault()
    event.stopPropagation()

    // 放置后立即收起蒙版，文件校验继续异步执行。
    resetDragState()

    try {
      // 获取拖放的文件
      const files = event.dataTransfer?.files
      if (!files || files.length === 0) {
        console.log('没有文件被拖放')
        return
      }

      // 提取文件路径
      const paths: string[] = []
      const names: string[] = []
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        // 使用 Electron webUtils 获取文件路径
        try {
          const filePath = window.ztools.getPathForFile(file)
          if (filePath) {
            paths.push(filePath)
            names.push(file.name)
          }
        } catch (error) {
          console.error('获取文件路径失败:', file.name, error)
        }
      }

      if (paths.length === 0) {
        console.log('没有有效的文件路径')
        return
      }

      // 使用主进程提供的异步方法检查文件类型
      const fileStats = await window.ztools.checkFilePaths(paths)
      if (disposed) return

      // 校验结果与拖入顺序一致，跳过失效路径时仍用原下标匹配文件名。
      const fileItems: FileItem[] = []
      for (const [index, stat] of fileStats.entries()) {
        if (!stat.exists) continue
        fileItems.push({ path: stat.path, name: names[index], isDirectory: stat.isDirectory })
      }

      // 触发粘贴文件事件（和粘贴文件一样的处理）
      if (fileItems.length > 0) {
        emit('update:pastedFiles', fileItems)
        // 清空输入框文本
        emit('update:modelValue', '')
      } else {
        console.log('没有有效的文件项')
      }
    } catch (error) {
      console.error('处理拖放文件失败:', error)
    }
  }

  /**
   * 将预览中的文本恢复为搜索词并聚焦输入框。
   * @returns 无返回值。
   */
  function handlePastedTextClick(): void {
    if (props.pastedText) {
      // 将粘贴的文本填充到输入框
      emit('update:modelValue', props.pastedText)
      // 清除粘贴状态
      emit('update:pastedText', null)
      // 聚焦输入框
      nextTick(() => {
        inputRef.value?.focus()
      })
    }
  }

  /**
   * 清除粘贴图片并恢复输入焦点。
   * @returns 无返回值。
   */
  function clearPastedImage(): void {
    emit('update:pastedImage', null)
    nextTick(() => {
      inputRef.value?.focus()
    })
  }

  /**
   * 清除粘贴文件并恢复输入焦点。
   * @returns 无返回值。
   */
  function clearPastedFiles(): void {
    emit('update:pastedFiles', null)
    nextTick(() => {
      inputRef.value?.focus()
    })
  }

  /**
   * 清除粘贴文本并恢复输入焦点。
   * @returns 无返回值。
   */
  function clearPastedText(): void {
    emit('update:pastedText', null)
    nextTick(() => {
      inputRef.value?.focus()
    })
  }

  /**
   * 获取粘贴文件预览中的首个名称。
   * @param files 当前粘贴的文件列表。
   * @returns 首个文件名，列表为空时返回空字符串。
   */
  function getFirstFileName(files: FileItem[]): string {
    if (files.length === 0) return ''
    return files[0].name
  }

  /**
   * 结束拖放会话并清空蒙版状态。
   * @returns 无返回值。
   */
  function resetDragState(): void {
    isDraggingOver.value = false
    dragCounter.value = 0
  }

  // 由 VueUse 随组件作用域移除容器监听。
  useEventListener(searchBoxRef, 'dragenter', handleDragEnter)
  useEventListener(searchBoxRef, 'dragover', handleDragOver)
  useEventListener(searchBoxRef, 'dragleave', handleDragLeave)
  useEventListener(searchBoxRef, 'drop', handleDrop)
  onScopeDispose(() => {
    // 阻止在途的剪贴板或路径查询向已卸载的搜索框发布结果。
    disposed = true
    resetDragState()
  })

  return {
    isDraggingOver,
    truncatedPastedText,
    getFirstFileName,
    handlePaste,
    handlePastedTextClick,
    clearPastedImage,
    clearPastedFiles,
    clearPastedText
  }
}
