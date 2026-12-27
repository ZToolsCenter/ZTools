import { nextTick, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { FloatingPopoverPayload } from '@shared/floatingPopover'
import { useFloatingPopover } from './useFloatingPopover'

export interface UseSegmentedPickerFieldOptions {
  /** 触发器与分段输入框的共享容器引用。 */
  anchorEl: Ref<HTMLElement | null>
  /** 读取当前受控字符串值。 */
  getModelValue: () => string
  /** 读取是否允许清空。 */
  getClearable: () => boolean
  /** 读取是否处于禁用状态。 */
  getDisabled: () => boolean
  /** 读取区域设置。 */
  getLocale: () => string
  /** 当前受控值是否已解析为有效值。 */
  hasValue: ComputedRef<boolean>
  /** 构造发送给独立跨窗浮层的选择器载荷。 */
  buildPayload: () => FloatingPopoverPayload
  /** 提交合法字符串值或空字符串给父组件。 */
  onCommit: (nextValue: string) => void
}

export interface UseSegmentedPickerFieldReturn {
  /** 是否已进入分段键盘编辑态。 */
  isFieldActive: Ref<boolean>
  /** 失焦重挂载分段组件用的重置键。 */
  fieldResetKey: Ref<number>
  /** 跨窗浮层是否处于打开状态。 */
  open: Ref<boolean>
  /** 跨窗浮层触发器按下防重开处理器。 */
  handleTriggerPointerDown: () => void
  /** 跨窗浮层触发器取消按压处理器。 */
  handleTriggerPointerCancel: () => void
  /** 响应图标触发按钮点击并切换跨窗浮层。 */
  handleTriggerClick: () => void
  /** 响应图标触发按钮键盘事件（支持 ArrowDown 展开）。 */
  handleTriggerKeydown: (event: KeyboardEvent) => void
  /** 响应容器捕获阶段键盘事件（支持 Alt+ArrowDown 切换浮层）。 */
  handleContainerKeydown: (event: KeyboardEvent) => void
  /** 处理分段输入区空白或分隔符上的鼠标按下事件。 */
  handleFieldAreaMouseDown: (event: MouseEvent) => void
  /** 将空态占位按钮切换为分段键盘编辑态并聚焦首个分段。 */
  activateFieldEditing: () => Promise<void>
  /** 记录焦点进入分段编辑区。 */
  handleFieldFocusIn: () => void
  /** 在焦点离开容器时收尾未完成编辑并在空态退回占位提示。 */
  handleContainerFocusOut: (event: FocusEvent) => void
  /** 清空当前已选值并重置分段编辑临时态。 */
  handleClear: () => void
  /** 标记用户处于退格重输单个分段的未完成编辑状态。 */
  markIncompleteEdit: () => void
  /** 清除未完成的分段编辑标记。 */
  clearIncompleteEdit: () => void
}

/**
 * 封装日期时间与时间分段选择器共享的焦点管理、占位态切换、键盘快捷触发与跨窗浮层同步逻辑。
 *
 * @param options 选择器状态读取器、载荷构造器与值提交回调。
 * @returns 供分段选择器模板与脚本直接绑定的状态和事件处理集合。
 */
export function useSegmentedPickerField(
  options: UseSegmentedPickerFieldOptions
): UseSegmentedPickerFieldReturn {
  const { anchorEl } = options
  const isFieldActive = ref(false)
  const hasPendingIncompleteEdit = ref(false)
  const fieldResetKey = ref(0)
  // 标记占位按钮卸载并移交焦点至首个分段期间的过渡态，避免瞬间 focusout 误关编辑态。
  let isTransitioningToField = false

  /**
   * 仅在未禁用且值发生变化时向上提交新的字符串值。
   *
   * @param nextValue 新的格式化时间或日期时间字符串，空字符串表示清空。
   * @returns 无返回值。
   */
  function commitStringValue(nextValue: string): void {
    // 禁用态或值未变化时跳过重复派发。
    if (options.getDisabled() || nextValue === options.getModelValue()) return
    options.onCommit(nextValue)
  }

  const popover = useFloatingPopover({
    onUpdate: (value) => {
      // 浮层清空时同步复位分段编辑临时态，确保触发器回退到占位提示。
      if (value === '') {
        hasPendingIncompleteEdit.value = false
        isFieldActive.value = false
      }
      commitStringValue(value)
    }
  })

  /**
   * 以触发器容器为锚点打开跨窗选择浮层。
   *
   * @returns 无返回值。
   */
  function openFloatingPicker(): void {
    // 禁用态或锚点未挂载时拒绝打开。
    if (options.getDisabled() || !anchorEl.value) return
    void popover.openPopover(anchorEl.value, options.buildPayload(), {
      align: 'start',
      sideOffset: 5
    })
  }

  /**
   * 响应触发按钮点击，按防重开状态切换跨窗选择浮层。
   *
   * @returns 无返回值。
   */
  function handleTriggerClick(): void {
    // 点击已展开触发器导致的失焦关闭后，拦截本次同源 click 避免立刻重开。
    if (popover.consumeSuppressedClick()) return
    if (options.getDisabled()) return
    if (popover.open.value) {
      popover.close()
      return
    }
    openFloatingPicker()
  }

  /**
   * 支持在触发按钮上通过方向下键快捷展开跨窗浮层，并清理残留的指针抑制标记。
   *
   * @param event 按钮键盘事件。
   * @returns 无返回值。
   */
  function handleTriggerKeydown(event: KeyboardEvent): void {
    popover.handleTriggerPointerCancel()
    if (event.key === 'ArrowDown' && !popover.open.value) {
      event.preventDefault()
      openFloatingPicker()
    }
  }

  /**
   * 聚焦当前容器内首个可编辑的分段元素。
   *
   * @returns 成功定位并调用聚焦时返回 true，否则返回 false。
   */
  function focusFirstEditableSegment(): boolean {
    const firstSegment = anchorEl.value?.querySelector<HTMLElement>('[role="spinbutton"]')
    if (!firstSegment) return false
    firstSegment.focus()
    return true
  }

  /**
   * 将空态占位触发器切换为分段键盘编辑态，并在挂载后聚焦首个可编辑分段。
   *
   * @returns 焦点迁移完成后结束的 Promise。
   */
  async function activateFieldEditing(): Promise<void> {
    // 禁用态或正在迁移焦点时忽略重复激活。
    if (options.getDisabled() || isTransitioningToField) return

    // 占位按钮卸载时可能同步触发 focusout，先置位过渡锁防止误退出编辑态。
    isTransitioningToField = true
    isFieldActive.value = true

    try {
      await nextTick()
      // 等待挂载期间若组件被销毁或切换为禁用，回收编辑态并放弃聚焦。
      if (!anchorEl.value || options.getDisabled()) {
        isFieldActive.value = false
        return
      }
      // 未找到可聚焦分段且当前仍无合法值时回退到占位态，避免停留在无焦点的空分段。
      if (!focusFirstEditableSegment() && !options.hasValue.value) {
        isFieldActive.value = false
      }
    } finally {
      isTransitioningToField = false
    }
  }

  /**
   * 支持在组件内任意焦点位置通过 Alt+ArrowDown 切换跨窗选择浮层。
   *
   * @param event 容器捕获阶段键盘事件。
   * @returns 无返回值。
   */
  function handleContainerKeydown(event: KeyboardEvent): void {
    // 禁用态忽略快捷键。
    if (options.getDisabled()) return
    if (event.altKey && event.key === 'ArrowDown') {
      // 在捕获阶段拦截，避免 Reka UI 分段输入框将 Alt+ArrowDown 误处理为数值递减。
      event.preventDefault()
      event.stopPropagation()
      popover.handleTriggerPointerCancel()
      if (popover.open.value) {
        popover.close()
        return
      }
      openFloatingPicker()
    }
  }

  /**
   * 处理分段输入区空白处或分隔符上的按下事件，避免空态编辑意外失焦并引导聚焦首个分段。
   *
   * @param event 鼠标按下事件。
   * @returns 无返回值。
   */
  function handleFieldAreaMouseDown(event: MouseEvent): void {
    // 禁用态、焦点过渡中或处于空态占位按钮时交由占位按钮自身处理。
    if (
      options.getDisabled() ||
      isTransitioningToField ||
      !(options.hasValue.value || isFieldActive.value)
    ) {
      return
    }
    const target = event.target
    // 点击具体分段时保留浏览器与 Reka UI 原生聚焦行为。
    if (target instanceof Element && target.closest('[role="spinbutton"]')) {
      return
    }

    // 阻止点击空白处或分隔符导致的失焦折叠；若焦点尚不在分段内则聚焦首个分段。
    event.preventDefault()
    const activeElement = document.activeElement
    const isSegmentFocused =
      activeElement instanceof Element &&
      Boolean(anchorEl.value?.contains(activeElement)) &&
      activeElement.matches('[role="spinbutton"]')
    if (!isSegmentFocused) {
      focusFirstEditableSegment()
    }
  }

  /**
   * 记录焦点进入分段编辑区，防止编辑过程中输入框意外折叠为占位态。
   *
   * @returns 无返回值。
   */
  function handleFieldFocusIn(): void {
    // 保持分段组件在编辑期间不被占位按钮替换。
    isFieldActive.value = true
  }

  /**
   * 在焦点离开输入框容器时收尾未完成的分段编辑，并在空态时退回占位提示。
   *
   * @param event 原生失焦事件。
   * @returns 无返回值。
   */
  function handleContainerFocusOut(event: FocusEvent): void {
    // 占位按钮切换至分段输入框的过渡期间忽略卸载引发的短暂失焦。
    if (isTransitioningToField) return

    // 焦点仍在当前触发器内部各分段或按钮间移动时不触发重置。
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && anchorEl.value?.contains(nextTarget)) {
      return
    }

    isFieldActive.value = false
    // 若用户中途删空部分数字后离开，重新挂载分段组件以恢复为最近一次合法值。
    if (hasPendingIncompleteEdit.value) {
      hasPendingIncompleteEdit.value = false
      fieldResetKey.value += 1
    }
  }

  /**
   * 清空已选值并重置分段编辑临时态。
   *
   * @returns 无返回值。
   */
  function handleClear(): void {
    // 仅在允许清空且未禁用时清零值，防止绕过 clearable 约束。
    if (!options.getClearable() || options.getDisabled()) return
    hasPendingIncompleteEdit.value = false
    isFieldActive.value = false
    commitStringValue('')
  }

  /**
   * 标记分段输入框出现未完成的退格编辑状态。
   *
   * @returns 无返回值。
   */
  function markIncompleteEdit(): void {
    // 记录暂态，待失焦时决定是否重建分段恢复合法值。
    hasPendingIncompleteEdit.value = true
  }

  /**
   * 清除未完成的分段编辑标记。
   *
   * @returns 无返回值。
   */
  function clearIncompleteEdit(): void {
    // 收到完整有效值后复位未完成标记。
    hasPendingIncompleteEdit.value = false
  }

  watch(options.getDisabled, (isDisabled) => {
    // 外部动态切换为禁用态时收起跨窗浮层，并清理残留的分段编辑临时态。
    if (!isDisabled) return
    isFieldActive.value = false
    if (hasPendingIncompleteEdit.value) {
      hasPendingIncompleteEdit.value = false
      fieldResetKey.value += 1
    }
    if (popover.open.value) {
      popover.close()
    }
  })

  watch(
    () => [options.getModelValue(), options.getClearable(), options.getLocale()] as const,
    () => {
      // 展开期间若键盘分段编辑或外部状态变化，实时同步到跨窗浮层。
      if (popover.open.value) {
        popover.sync(options.buildPayload())
      }
    }
  )

  return {
    isFieldActive,
    fieldResetKey,
    open: popover.open,
    handleTriggerPointerDown: popover.handleTriggerPointerDown,
    handleTriggerPointerCancel: popover.handleTriggerPointerCancel,
    handleTriggerClick,
    handleTriggerKeydown,
    handleContainerKeydown,
    handleFieldAreaMouseDown,
    activateFieldEditing,
    handleFieldFocusIn,
    handleContainerFocusOut,
    handleClear,
    markIncompleteEdit,
    clearIncompleteEdit
  }
}
