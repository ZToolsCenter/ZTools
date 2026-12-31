<script setup lang="ts">
import { useResizeObserver } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, ref, watch, type HTMLAttributes } from 'vue'
import type {
  FloatingPopoverAnchor,
  FloatingPopoverPayload,
  FloatingPopoverPrimitiveValue
} from '@shared/floatingPopover'
import { Check, ChevronDown, X } from 'lucide-vue-next'
import {
  computeChildPopoverPosition,
  useDialogWindowContext
} from '../composables/useDialogWindowContext'
import { useFloatingPopover } from '../composables/useFloatingPopover'
import { zControlSurfaceVariants, type ZControlSize } from '../styles/variants'
import { cn } from '../utils/cn'

export type ZMultiSelectValue = FloatingPopoverPrimitiveValue
export type ZMultiSelectSize = ZControlSize

export interface ZMultiSelectOption {
  label: string
  value: ZMultiSelectValue
  disabled?: boolean
  description?: string
}

const props = withDefaults(
  defineProps<{
    /** 当前选中的值列表。 */
    modelValue?: ZMultiSelectValue[]
    /** 候选选项列表。 */
    options: ZMultiSelectOption[]
    /** 未选中任何项时的占位文案。 */
    placeholder?: string
    /** 无可选项时的空态提示文案。 */
    emptyText?: string
    /** 禁用多选交互。 */
    disabled?: boolean
    /** 触发器内最多展示的标签数量，超出部分折叠为 +N 计数徽标。 */
    maxTagCount?: number
    /** 控件尺寸规格。 */
    size?: ZMultiSelectSize
    /** 选项与标签是否使用等宽字体（适用于 API 名称、标识键等）。 */
    mono?: boolean
    /** 触发器附加样式类。 */
    class?: HTMLAttributes['class']
    /** 弹层面板附加样式类（保留给历史调用方兼容）。 */
    contentClass?: HTMLAttributes['class']
  }>(),
  {
    modelValue: () => [],
    placeholder: '请选择',
    emptyText: '暂无可选项',
    disabled: false,
    size: 'md',
    mono: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: ZMultiSelectValue[]]
  change: [value: ZMultiSelectValue[]]
}>()

const anchorEl = ref<HTMLElement | null>(null)
const localPanelEl = ref<HTMLElement | null>(null)
const localListboxEl = ref<HTMLElement | null>(null)
const localOpen = ref(false)
const highlightedIndex = ref(-1)
const localPanelStyle = ref<Record<string, string>>({})
const localListMaxHeight = ref(240)
let lastAnchor: FloatingPopoverAnchor | undefined
let cleanupLocalListeners: (() => void) | null = null

const dialogContext = useDialogWindowContext()
const isChildWindowMode = computed(() =>
  Boolean(
    dialogContext?.isChildWindow.value &&
      dialogContext.portalContainer.value &&
      dialogContext.targetWindow.value &&
      dialogContext.targetDocument.value
  )
)

/**
 * 为选项值生成稳定且区分 string 与 number 类型的内部键。
 *
 * @param value 原始选项值。
 * @returns 带类型前缀的唯一字符串键。
 */
function toValueKey(value: ZMultiSelectValue): string {
  // 拼接类型前缀，防止数字 1 与字符串 "1" 在映射中碰撞。
  return `${typeof value}:${String(value)}`
}

const optionMap = computed(() => {
  const map = new Map<string, ZMultiSelectOption>()
  for (const option of props.options) {
    map.set(toValueKey(option.value), option)
  }
  return map
})

const selectedValues = computed<ZMultiSelectValue[]>(() =>
  Array.isArray(props.modelValue) ? props.modelValue : []
)

const selectedKeySet = computed<Set<string>>(
  () => new Set(selectedValues.value.map((value) => toValueKey(value)))
)

const selectedItems = computed<ZMultiSelectOption[]>(() =>
  selectedValues.value.map((value) => {
    const matched = optionMap.value.get(toValueKey(value))
    return matched ?? { label: String(value), value }
  })
)

const visibleTags = computed<ZMultiSelectOption[]>(() => {
  // 仅当设置了合法非负上限时折叠多余标签。
  if (typeof props.maxTagCount === 'number' && props.maxTagCount >= 0) {
    return selectedItems.value.slice(0, props.maxTagCount)
  }
  return selectedItems.value
})

const overflowCount = computed<number>(() =>
  Math.max(0, selectedItems.value.length - visibleTags.value.length)
)

/**
 * 向上派发新的多选值数组，统一同步 v-model 与 change 事件。
 *
 * @param nextValues 最新的选中值数组。
 * @returns 无返回值。
 */
function commitValues(nextValues: ZMultiSelectValue[]): void {
  // 禁用态下忽略外部或内部变更请求。
  if (props.disabled) return
  emit('update:modelValue', nextValues)
  emit('change', nextValues)
}

/**
 * 读取触发器容器在当前视口中的定位边界。
 *
 * @returns 触发器边界矩形，元素未挂载时返回 undefined。
 */
function readAnchorRect(): FloatingPopoverAnchor | undefined {
  const element = anchorEl.value
  if (!element) return undefined
  const rect = element.getBoundingClientRect()
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom
  }
}

/**
 * 构造发送给独立跨窗浮层的多选面板载荷。
 *
 * @param anchor 可选的已测量锚点矩形，用于避免重复读取布局。
 * @returns 当前组件状态对应的多选浮层载荷。
 */
function buildPopoverPayload(
  anchor?: FloatingPopoverAnchor
): Extract<FloatingPopoverPayload, { kind: 'multi-select' }> {
  // 优先复用本次测量的锚点，确保面板宽度与定位依据一致。
  const rect = anchor ?? readAnchorRect()
  const width = rect ? Math.round(rect.right - rect.left) : 0
  return {
    kind: 'multi-select',
    values: [...selectedValues.value],
    options: props.options.map((option) => ({
      label: option.label,
      value: option.value,
      description: option.description,
      disabled: option.disabled
    })),
    emptyText: props.emptyText,
    mono: props.mono,
    minWidth: width > 0 ? width : undefined,
    maxWidth: Math.max(width, 360),
    maxHeight: 240
  }
}

const popover = useFloatingPopover<FloatingPopoverPrimitiveValue[]>({
  kind: 'multi-select',
  onUpdate: (nextValues) => {
    commitValues(nextValues)
  }
})

const isDropdownOpen = computed(() =>
  isChildWindowMode.value ? localOpen.value : popover.open.value
)

/**
 * 释放子窗内局部下拉浮层的外部点击、滚动与 ESC 注册监听。
 *
 * @returns 无返回值。
 */
function releaseLocalListeners(): void {
  cleanupLocalListeners?.()
  cleanupLocalListeners = null
}

/**
 * 按触发器在子窗视口中的当前边界重新计算局部多选面板的位置与最大高度。
 *
 * @returns 无返回值。
 */
function updateLocalDropdownPosition(): void {
  const trigger = anchorEl.value
  const childWin = dialogContext?.targetWindow.value
  if (!trigger || !childWin) return
  const rect = trigger.getBoundingClientRect()
  const positioned = computeChildPopoverPosition(rect, childWin.innerWidth, childWin.innerHeight, {
    align: 'start',
    sideOffset: 4,
    minWidth: rect.width,
    maxWidth: Math.max(rect.width, 360),
    maxHeight: 240
  })
  localPanelStyle.value = positioned.panelStyle
  localListMaxHeight.value = positioned.listMaxHeight
}

/**
 * 解析独立子窗内下拉框打开时应高亮的首个可用选项下标。
 *
 * @returns 目标选项下标；无可用选项时返回 -1。
 */
function resolveInitialHighlightIndex(): number {
  const selectedIndex = props.options.findIndex(
    (option) => !option.disabled && selectedKeySet.value.has(toValueKey(option.value))
  )
  if (selectedIndex >= 0) return selectedIndex
  return props.options.findIndex((option) => !option.disabled)
}

/**
 * 查找下一个或上一个可用选项的下标，支持循环导航。
 *
 * @param current 当前高亮下标。
 * @param step 步进方向（1 或 -1）。
 * @returns 下一个可用选项下标；不存在可用选项时返回 -1。
 */
function findNextEnabledOptionIndex(current: number, step: 1 | -1): number {
  const total = props.options.length
  if (total === 0) return -1
  for (let offset = 1; offset <= total; offset += 1) {
    const candidate =
      current < 0
        ? step === 1
          ? (offset - 1) % total
          : (total - offset) % total
        : (current + step * offset + total) % total
    if (!props.options[candidate]?.disabled) return candidate
  }
  return -1
}

/**
 * 将当前高亮选项滚入子窗多选列表的可视范围。
 *
 * @param index 目标选项下标。
 * @returns 无返回值。
 */
function scrollHighlightedOptionIntoView(index: number): void {
  if (index < 0) return
  const target = localListboxEl.value?.querySelector<HTMLElement>(
    `[data-option-index="${index}"]`
  )
  target?.scrollIntoView?.({ block: 'nearest' })
}

/**
 * 关闭独立子窗内的局部多选下拉面板，并按需将焦点归还触发器。
 *
 * @param restoreFocus 是否在收起后把焦点交还触发器。
 * @returns 无返回值。
 */
function closeLocalDropdown(restoreFocus = false): void {
  if (!localOpen.value) return
  localOpen.value = false
  highlightedIndex.value = -1
  releaseLocalListeners()
  if (restoreFocus) {
    anchorEl.value?.focus({ preventScroll: true })
  }
}

/**
 * 在独立子窗内部展开归属该子窗的多选下拉面板，避免跨窗 IPC 误锚定到主设置窗口。
 *
 * @returns 无返回值。
 */
function openLocalDropdown(): void {
  const childWin = dialogContext?.targetWindow.value
  const childDoc = dialogContext?.targetDocument.value
  if (props.disabled || !anchorEl.value || !childWin || !childDoc || !dialogContext) return

  updateLocalDropdownPosition()
  highlightedIndex.value = resolveInitialHighlightIndex()
  localOpen.value = true

  // 优先向子窗 ESC 栈注册局部关闭逻辑，确保按下 ESC 先收起下拉框而不直接关掉弹窗。
  const unregisterOverlay = dialogContext.registerOverlay(() => {
    if (!localOpen.value) return false
    closeLocalDropdown(true)
    return true
  })

  const handlePointerDownOutside = (event: PointerEvent): void => {
    const target = event.target as Node | null
    if (!target) return
    if (anchorEl.value?.contains(target) || localPanelEl.value?.contains(target)) return
    closeLocalDropdown(false)
  }

  const handleViewportChange = (event: Event): void => {
    // 列表内部滚动时不重算外层位置，仅在弹窗正文滚动或窗口尺寸改变时实时重定位。
    const target = event.target as Node | null
    if (target && localPanelEl.value?.contains(target)) return
    updateLocalDropdownPosition()
  }

  const handleWindowBlur = (): void => {
    closeLocalDropdown(false)
  }

  childDoc.addEventListener('pointerdown', handlePointerDownOutside, true)
  childDoc.addEventListener('scroll', handleViewportChange, true)
  childWin.addEventListener('resize', handleViewportChange)
  childWin.addEventListener('blur', handleWindowBlur)

  cleanupLocalListeners = () => {
    unregisterOverlay()
    childDoc.removeEventListener('pointerdown', handlePointerDownOutside, true)
    childDoc.removeEventListener('scroll', handleViewportChange, true)
    childWin.removeEventListener('resize', handleViewportChange)
    childWin.removeEventListener('blur', handleWindowBlur)
  }

  void nextTick(() => {
    if (!localOpen.value) return
    updateLocalDropdownPosition()
    localListboxEl.value?.focus({ preventScroll: true })
    scrollHighlightedOptionIntoView(highlightedIndex.value)
  })
}

/**
 * 切换独立子窗内单个候选项的勾选状态。
 *
 * @param option 被点击或回车触发的选项。
 * @returns 无返回值。
 */
function toggleLocalOption(option: ZMultiSelectOption): void {
  if (props.disabled || option.disabled) return
  const targetKey = toValueKey(option.value)
  const exists = selectedKeySet.value.has(targetKey)
  const nextValues = exists
    ? selectedValues.value.filter((item) => toValueKey(item) !== targetKey)
    : [...selectedValues.value, option.value]
  commitValues(nextValues)
}

/**
 * 处理独立子窗多选列表的键盘上下导航、勾选切换与退出收起。
 *
 * @param event 键盘按下事件。
 * @returns 无返回值。
 */
function handleLocalListboxKeydown(event: KeyboardEvent): void {
  if (!localOpen.value) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    highlightedIndex.value = findNextEnabledOptionIndex(highlightedIndex.value, 1)
    scrollHighlightedOptionIntoView(highlightedIndex.value)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    highlightedIndex.value = findNextEnabledOptionIndex(highlightedIndex.value, -1)
    scrollHighlightedOptionIntoView(highlightedIndex.value)
    return
  }
  if (event.key === 'Home') {
    event.preventDefault()
    highlightedIndex.value = props.options.findIndex((option) => !option.disabled)
    scrollHighlightedOptionIntoView(highlightedIndex.value)
    return
  }
  if (event.key === 'End') {
    event.preventDefault()
    for (let i = props.options.length - 1; i >= 0; i -= 1) {
      if (!props.options[i]?.disabled) {
        highlightedIndex.value = i
        scrollHighlightedOptionIntoView(i)
        break
      }
    }
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const option = props.options[highlightedIndex.value]
    if (option && !option.disabled) {
      toggleLocalOption(option)
    }
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeLocalDropdown(true)
    return
  }
  if (event.key === 'Tab') {
    closeLocalDropdown(false)
  }
}

/**
 * 在跨窗浮层展开期间同步最新载荷与可选的新锚点位置。
 *
 * @param includeAnchor 是否同时重新读取并上报触发器定位边界。
 * @returns 无返回值。
 */
function syncFloatingSelect(includeAnchor = false): void {
  if (!popover.open.value) return
  const anchor = includeAnchor ? readAnchorRect() : undefined
  popover.sync(buildPopoverPayload(anchor), anchor)
}

/**
 * 以触发器容器为锚点打开多选面板：子窗模式使用归属子窗的局部下拉，页内模式使用跨窗浮层。
 *
 * @returns 无返回值。
 */
function openFloatingSelect(): void {
  // 禁用态或锚点未挂载时拒绝打开。
  if (props.disabled || !anchorEl.value) return
  if (isChildWindowMode.value) {
    openLocalDropdown()
    return
  }
  const anchor = readAnchorRect()
  void popover.openPopover(anchorEl.value, buildPopoverPayload(anchor), {
    align: 'start',
    sideOffset: 4
  })
}

/**
 * 响应触发器点击，按当前运行模式切换多选面板。
 *
 * @returns 无返回值。
 */
function handleTriggerClick(): void {
  if (isChildWindowMode.value) {
    if (props.disabled) return
    if (localOpen.value) {
      closeLocalDropdown(false)
      return
    }
    openLocalDropdown()
    return
  }
  // 拦截点击已展开触发器导致的防重开点击，避免失焦收起后立刻重开。
  if (popover.consumeSuppressedClick()) return
  if (props.disabled) return
  if (popover.open.value) {
    popover.close()
    return
  }
  openFloatingSelect()
}

/**
 * 移除触发器内点击的单个已选标签。
 *
 * @param value 要移除的选项值。
 * @returns 无返回值。
 */
function removeTag(value: ZMultiSelectValue): void {
  // 过滤掉目标值并通知父级更新。
  if (props.disabled) return
  const targetKey = toValueKey(value)
  commitValues(selectedValues.value.filter((item) => toValueKey(item) !== targetKey))
}

/**
 * 清空全部已选条目。
 *
 * @returns 无返回值。
 */
function clearAll(): void {
  // 禁用态或本就为空时直接跳过。
  if (props.disabled || selectedValues.value.length === 0) return
  commitValues([])
}

/**
 * 支持通过键盘回车、空格与下方向键在触发器上展开或收起跨窗多选面板。
 *
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function handleTriggerKeydown(event: KeyboardEvent): void {
  // 禁用态或事件冒泡自内部移除/清空按钮时不接管键盘激活，避免阻断子按钮原生触发。
  if (props.disabled || event.target !== event.currentTarget) return
  popover.handleTriggerPointerCancel()
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
    event.preventDefault()
    if (event.key === 'ArrowDown') {
      if (!isDropdownOpen.value) openFloatingSelect()
      return
    }
    if (isDropdownOpen.value) {
      if (isChildWindowMode.value) closeLocalDropdown(false)
      else popover.close()
      return
    }
    openFloatingSelect()
  }
}

// 仅在浮层展开期间监测触发器换行或宽度变化，实时重定位浮层并随关闭/卸载自动停止观察。
const observedAnchor = computed(() => (isDropdownOpen.value ? anchorEl.value : null))

watch(
  () => isDropdownOpen.value,
  (isOpen) => {
    lastAnchor = isOpen ? readAnchorRect() : undefined
  }
)

useResizeObserver(observedAnchor, () => {
  if (isChildWindowMode.value) {
    if (localOpen.value) updateLocalDropdownPosition()
    return
  }
  const nextAnchor = readAnchorRect()
  if (!nextAnchor) return
  if (
    lastAnchor &&
    Math.round(lastAnchor.left) === Math.round(nextAnchor.left) &&
    Math.round(lastAnchor.top) === Math.round(nextAnchor.top) &&
    Math.round(lastAnchor.right) === Math.round(nextAnchor.right) &&
    Math.round(lastAnchor.bottom) === Math.round(nextAnchor.bottom)
  ) {
    return
  }
  lastAnchor = nextAnchor
  syncFloatingSelect(true)
})

watch(
  () => [props.modelValue, props.options, props.emptyText, props.mono] as const,
  () => {
    if (isChildWindowMode.value) {
      if (!localOpen.value) return
      void nextTick(() => {
        updateLocalDropdownPosition()
      })
      return
    }
    if (!popover.open.value) return
    // 等待已选标签重新排版后再同步载荷与锚点，确保换行高度变化一并生效。
    void nextTick(() => {
      syncFloatingSelect(true)
    })
  },
  { deep: true }
)

watch(
  () => props.disabled,
  (isDisabled) => {
    // 禁用态生效时自动收起展开中的浮层。
    if (!isDisabled) return
    if (localOpen.value) closeLocalDropdown(false)
    if (popover.open.value) popover.close()
  }
)

watch(isChildWindowMode, (inChildWindow) => {
  // 切换宿主窗口模式时回收旧态局部下拉监听。
  if (!inChildWindow && localOpen.value) {
    closeLocalDropdown(false)
  }
})

onBeforeUnmount(() => {
  releaseLocalListeners()
})
</script>

<template>
  <div
    ref="anchorEl"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="isDropdownOpen"
    :aria-disabled="disabled ? 'true' : undefined"
    :data-state="isDropdownOpen ? 'open' : 'closed'"
    :data-disabled="disabled ? '' : undefined"
    :tabindex="disabled ? -1 : 0"
    :class="
      cn(
        zControlSurfaceVariants({
          size: `multi-${size}`,
          surface: 'control',
          focusMode: 'interactive',
          open: isDropdownOpen,
          disabled
        }),
        'font-[inherit] inline-flex w-full items-center justify-between gap-2',
        props.class
      )
    "
    @pointerdown="popover.handleTriggerPointerDown"
    @pointercancel="popover.handleTriggerPointerCancel"
    @click="handleTriggerClick"
    @keydown="handleTriggerKeydown"
  >
    <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
      <template v-if="selectedItems.length > 0">
        <span
          v-for="item in visibleTags"
          :key="toValueKey(item.value)"
          :class="
            cn(
              'inline-flex max-w-full items-center gap-1 rounded-[4px] border border-solid border-[var(--z-divider)] bg-[var(--z-chip-bg)] px-1.5 py-[1px] text-[12px] leading-[1.35] font-medium text-[var(--z-fg)]',
              mono && 'font-mono'
            )
          "
        >
          <span class="truncate">{{ item.label }}</span>
          <button
            v-if="!disabled"
            type="button"
            class="appearance-none inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--z-fg-secondary)] transition-colors duration-100 hover:bg-[var(--z-active)] hover:text-[var(--z-fg)]"
            :aria-label="`移除 ${item.label}`"
            @pointerdown.stop
            @click.stop="removeTag(item.value)"
          >
            <X class="size-2.5" :stroke-width="2.5" />
          </button>
        </span>
        <span
          v-if="overflowCount > 0"
          :class="
            cn(
              'inline-flex shrink-0 items-center rounded-[4px] border border-solid border-[var(--z-divider)] bg-[var(--z-chip-bg)] px-1.5 py-[1px] text-[11px] leading-[1.35] font-medium tabular-nums text-[var(--z-fg-secondary)]',
              mono && 'font-mono'
            )
          "
        >
          +{{ overflowCount }}
        </span>
      </template>
      <span v-else class="truncate text-left text-[var(--z-fg-placeholder)]">
        {{ placeholder }}
      </span>
    </div>

    <div class="flex shrink-0 items-center gap-1">
      <button
        v-if="selectedItems.length > 0 && !disabled"
        type="button"
        class="appearance-none inline-flex size-4 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--z-fg-muted)] opacity-75 transition-colors duration-100 hover:bg-[var(--z-active)] hover:text-[var(--z-fg)] hover:opacity-100"
        aria-label="清空已选"
        @pointerdown.stop
        @click.stop="clearAll"
      >
        <X class="size-3" :stroke-width="2.2" />
      </button>
      <ChevronDown
        class="size-3.5 shrink-0 text-[var(--z-fg-secondary)] transition-transform duration-150 ease-out"
        :class="isDropdownOpen && 'rotate-180'"
      />
    </div>
  </div>

  <Teleport
    v-if="isChildWindowMode && localOpen && dialogContext?.portalContainer.value"
    :to="dialogContext.portalContainer.value"
  >
    <div
      ref="localPanelEl"
      data-z-popover-content
      :style="localPanelStyle"
      :class="
        cn(
          'pointer-events-auto fixed z-[30050] box-border rounded-[10px] border border-solid border-[var(--z-dialog-border)] bg-[var(--z-popover)] p-1 font-sans text-[var(--z-fg)] shadow-[var(--z-shadow-popover)] select-none',
          contentClass
        )
      "
    >
      <div
        v-if="options.length > 0"
        ref="localListboxEl"
        role="listbox"
        aria-multiselectable="true"
        tabindex="-1"
        :style="{ maxHeight: `${localListMaxHeight}px` }"
        class="flex flex-col gap-[1px] overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
        @keydown="handleLocalListboxKeydown"
      >
        <div
          v-for="(opt, index) in options"
          :key="toValueKey(opt.value)"
          role="option"
          :aria-selected="selectedKeySet.has(toValueKey(opt.value))"
          :aria-disabled="opt.disabled ? 'true' : undefined"
          :data-option-index="index"
          :data-option-key="toValueKey(opt.value)"
          :data-state="selectedKeySet.has(toValueKey(opt.value)) ? 'checked' : 'unchecked'"
          :data-highlighted="index === highlightedIndex ? '' : undefined"
          :data-disabled="opt.disabled ? '' : undefined"
          class="group/item relative flex cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 py-[6px] text-[13px] leading-[1.35] text-[var(--z-fg)] select-none outline-none transition-colors duration-100 motion-reduce:transition-none data-[highlighted]:bg-[var(--z-selection-bg)] data-[state=checked]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-40"
          @pointermove="!opt.disabled && (highlightedIndex = index)"
          @mousedown.prevent
          @click="toggleLocalOption(opt)"
        >
          <span
            class="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-solid border-[var(--z-check-border)] bg-[var(--z-control)] text-[var(--z-accent-solid-fg)] shadow-[var(--z-field-shadow)] transition-[background-color,border-color] duration-150 group-data-[state=checked]/item:border-[var(--z-accent-solid)] group-data-[state=checked]/item:bg-[var(--z-accent-solid)] group-data-[state=checked]/item:shadow-none"
          >
            <Check
              v-if="selectedKeySet.has(toValueKey(opt.value))"
              class="size-3"
              :stroke-width="2.75"
            />
          </span>
          <div class="min-w-0 flex-1">
            <span :class="cn('block truncate text-[13px]', mono && 'font-mono')">
              {{ opt.label }}
            </span>
            <p
              v-if="opt.description"
              class="m-0 mt-0.5 truncate text-[11px] font-normal leading-[1.35] text-[var(--z-fg-secondary)]"
            >
              {{ opt.description }}
            </p>
          </div>
        </div>
      </div>
      <div
        v-else
        class="px-3 py-5 text-center text-[13px] text-[var(--z-fg-secondary)] select-none"
      >
        {{ emptyText }}
      </div>
    </div>
  </Teleport>
</template>
