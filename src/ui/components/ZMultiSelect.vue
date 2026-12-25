<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type HTMLAttributes } from 'vue'
import type {
  FloatingPopoverAnchor,
  FloatingPopoverPayload,
  FloatingPopoverPrimitiveValue
} from '@shared/floatingPopover'
import { ChevronDown, X } from 'lucide-vue-next'
import { useFloatingPopover } from '../composables/useFloatingPopover'
import { cn } from '../utils/cn'

export type ZMultiSelectValue = FloatingPopoverPrimitiveValue
export type ZMultiSelectSize = 'sm' | 'md' | 'lg'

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

const TRIGGER_SIZE_CLASSES: Record<ZMultiSelectSize, string> = {
  sm: 'min-h-[30px] px-2 py-[3px] text-[12.5px]',
  md: 'min-h-[32px] px-2.5 py-[4px] text-[13px]',
  lg: 'min-h-[36px] px-3 py-[5px] text-[13.5px]'
}

const anchorEl = ref<HTMLElement | null>(null)
let anchorResizeObserver: ResizeObserver | null = null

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

/**
 * 停止监听触发器容器尺寸变化，避免收起或卸载后残留观察器。
 *
 * @returns 无返回值。
 */
function stopAnchorObserver(): void {
  anchorResizeObserver?.disconnect()
  anchorResizeObserver = null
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
 * 以触发器容器为锚点打开跨窗多选浮层。
 *
 * @returns 无返回值。
 */
function openFloatingSelect(): void {
  // 禁用态或锚点未挂载时拒绝打开。
  if (props.disabled || !anchorEl.value) return
  const anchor = readAnchorRect()
  void popover.openPopover(anchorEl.value, buildPopoverPayload(anchor), {
    align: 'start',
    sideOffset: 4
  })
}

/**
 * 响应触发器点击，按防重开状态切换跨窗多选浮层。
 *
 * @returns 无返回值。
 */
function handleTriggerClick(): void {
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
      if (!popover.open.value) openFloatingSelect()
      return
    }
    if (popover.open.value) {
      popover.close()
      return
    }
    openFloatingSelect()
  }
}

watch(
  () => popover.open.value,
  (isOpen) => {
    stopAnchorObserver()
    if (!isOpen || !anchorEl.value || typeof ResizeObserver === 'undefined') return

    // 展开期间监测触发器换行或宽度变化，实时重定位跨窗浮层防止遮挡标签。
    let lastAnchor = readAnchorRect()
    anchorResizeObserver = new ResizeObserver(() => {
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
    anchorResizeObserver.observe(anchorEl.value)
  }
)

watch(
  () => [props.modelValue, props.options, props.emptyText] as const,
  () => {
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
    // 禁用态生效时自动收起展开中的跨窗浮层。
    if (isDisabled && popover.open.value) {
      popover.close()
    }
  }
)

onBeforeUnmount(() => {
  // 组件卸载时释放尺寸观察器，避免内存泄漏。
  stopAnchorObserver()
})
</script>

<template>
  <div
    ref="anchorEl"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="popover.open.value"
    :aria-disabled="disabled ? 'true' : undefined"
    :data-state="popover.open.value ? 'open' : 'closed'"
    :data-disabled="disabled ? '' : undefined"
    :tabindex="disabled ? -1 : 0"
    :class="
      cn(
        'group font-[inherit] inline-flex w-full items-center justify-between gap-2 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] select-none outline-none transition-[background-color,border-color,box-shadow] duration-150 ease-out',
        disabled
          ? 'cursor-not-allowed opacity-45'
          : 'cursor-pointer hover:border-[var(--z-border-strong)] hover:bg-[var(--z-control-hover)]',
        popover.open.value && 'border-[var(--z-accent)] shadow-[0_0_0_2.5px_var(--z-accent-ring)]',
        'focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]',
        TRIGGER_SIZE_CLASSES[size],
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
              'inline-flex max-w-full items-center gap-1 rounded-[4px] border border-solid border-[var(--z-card-border)] bg-[var(--z-selection-bg)] px-1.5 py-[1px] text-[11.5px] leading-[1.35] font-medium text-[var(--z-fg)]',
              mono && 'font-mono'
            )
          "
        >
          <span class="truncate">{{ item.label }}</span>
          <button
            v-if="!disabled"
            type="button"
            class="appearance-none inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--z-fg-secondary)] transition-colors duration-100 hover:bg-[var(--z-control-active)] hover:text-[var(--z-fg)]"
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
              'inline-flex shrink-0 items-center rounded-[4px] bg-[var(--z-control-hover)] px-1.5 py-[1px] text-[11px] leading-[1.35] font-medium tabular-nums text-[var(--z-fg-secondary)]',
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
        class="appearance-none inline-flex size-4 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--z-fg-muted)] opacity-75 transition-colors duration-100 hover:bg-[var(--z-control-active)] hover:text-[var(--z-fg)] hover:opacity-100"
        aria-label="清空已选"
        @pointerdown.stop
        @click.stop="clearAll"
      >
        <X class="size-3" :stroke-width="2.2" />
      </button>
      <ChevronDown
        class="size-3.5 shrink-0 text-[var(--z-fg-secondary)] transition-transform duration-150 ease-out"
        :class="popover.open.value && 'rotate-180'"
      />
    </div>
  </div>
</template>
