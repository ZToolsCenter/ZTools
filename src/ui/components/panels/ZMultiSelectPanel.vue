<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  FloatingPopoverPrimitiveValue,
  FloatingPopoverSelectOption
} from '@shared/floatingPopover'
import { ListboxContent, ListboxItem, ListboxItemIndicator, ListboxRoot } from 'reka-ui'
import { Check } from 'lucide-vue-next'
import { cn } from '../../utils/cn'

const props = withDefaults(
  defineProps<{
    /** 当前已选值列表。 */
    values: FloatingPopoverPrimitiveValue[]
    /** 候选选项列表。 */
    options: FloatingPopoverSelectOption[]
    /** 无可选项时的空态提示文案。 */
    emptyText?: string
    /** 面板最小宽度（像素）。 */
    minWidth?: number
    /** 面板最大宽度（像素）。 */
    maxWidth?: number
    /** 选项列表区域最大高度（像素）。 */
    maxHeight?: number
    /** 选项标签是否使用等宽字体。 */
    mono?: boolean
  }>(),
  {
    emptyText: '暂无可选项',
    maxHeight: 240,
    mono: false
  }
)

const emit = defineEmits<{
  'update:values': [values: FloatingPopoverPrimitiveValue[]]
}>()

// 本地镜像已选值，避免同帧连点多个选项时读到尚未回流的旧 prop 覆盖前一次勾选。
const currentValues = ref<FloatingPopoverPrimitiveValue[]>([...props.values])

watch(
  () => props.values,
  (nextValues) => {
    currentValues.value = [...nextValues]
  }
)

/**
 * 为选项值生成稳定且区分 string 与 number 类型的内部键。
 *
 * @param value 原始选项值。
 * @returns 带类型前缀的唯一字符串键。
 */
function toValueKey(value: FloatingPopoverPrimitiveValue): string {
  // 拼接类型前缀，防止数字 1 与字符串 "1" 在 Listbox 中碰撞。
  return `${typeof value}:${String(value)}`
}

const optionMap = computed(() => {
  const map = new Map<string, FloatingPopoverSelectOption>()
  for (const option of props.options) {
    map.set(toValueKey(option.value), option)
  }
  return map
})

const selectedKeys = computed<string[]>(() => currentValues.value.map((value) => toValueKey(value)))

const panelStyle = computed(() => {
  // 兜底约束面板最小与最大宽度，确保跨窗浮层与宿主触发器视觉对齐。
  const resolvedMin = props.minWidth ? Math.max(120, Math.round(props.minWidth)) : undefined
  const resolvedMax = props.maxWidth
    ? Math.max(resolvedMin ?? 160, Math.round(props.maxWidth))
    : 360
  return {
    minWidth: resolvedMin ? `${resolvedMin}px` : undefined,
    maxWidth: `${resolvedMax}px`
  }
})

const listStyle = computed(() => ({
  maxHeight: `${Math.max(96, Math.round(props.maxHeight))}px`
}))

/**
 * 判断两份已选值列表是否按顺序完全一致。
 *
 * @param prev 当前本地已选值列表。
 * @param next 即将提交的新已选值列表。
 * @returns 长度与逐项值均一致时返回 true。
 */
function isSameValues(
  prev: FloatingPopoverPrimitiveValue[],
  next: FloatingPopoverPrimitiveValue[]
): boolean {
  return prev.length === next.length && prev.every((item, index) => Object.is(item, next[index]))
}

/**
 * 将 Reka UI Listbox 返回的内部键列表还原为原始选项值数组并通知宿主。
 *
 * @param rawKeys Reka UI Listbox 派发的选中键列表。
 * @returns 无返回值。
 */
function handleListboxUpdate(rawKeys: unknown): void {
  // 仅接受数组结果并按顺序还原原始值，跳过非法或重复键。
  if (!Array.isArray(rawKeys)) return
  const nextValues: FloatingPopoverPrimitiveValue[] = []
  const seen = new Set<string>()

  for (const key of rawKeys) {
    if (typeof key !== 'string' || seen.has(key)) continue
    seen.add(key)
    const option = optionMap.value.get(key)
    if (option && !option.disabled) {
      nextValues.push(option.value)
      continue
    }
    // 保留外部预设但当前不在候选集或已禁用的既有值，避免误删历史数据。
    const fallback = currentValues.value.find((value) => toValueKey(value) === key)
    if (fallback !== undefined) {
      nextValues.push(fallback)
    }
  }

  // 值集合未变化时跳过重复回传，减少无效 IPC。
  if (isSameValues(currentValues.value, nextValues)) return
  currentValues.value = nextValues
  emit('update:values', nextValues)
}
</script>

<template>
  <div :style="panelStyle" class="box-border p-1 font-sans text-[var(--z-fg)] select-none">
    <ListboxRoot
      v-if="options.length > 0"
      :model-value="selectedKeys"
      multiple
      selection-behavior="toggle"
      highlight-on-hover
      class="outline-none"
      @update:model-value="handleListboxUpdate"
    >
      <ListboxContent
        :style="listStyle"
        class="flex flex-col gap-[1px] overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
      >
        <ListboxItem
          v-for="opt in options"
          :key="toValueKey(opt.value)"
          :value="toValueKey(opt.value)"
          :disabled="opt.disabled"
          class="group/item relative flex cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 py-[6px] text-[13px] leading-[1.35] text-[var(--z-fg)] select-none outline-none transition-colors duration-100 motion-reduce:transition-none data-[highlighted]:bg-[var(--z-selection-bg)] data-[state=checked]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-40"
        >
          <span
            class="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-accent-solid-fg)] shadow-[var(--z-control-shadow)] transition-[background-color,border-color] duration-150 group-data-[state=checked]/item:border-[var(--z-accent-solid)] group-data-[state=checked]/item:bg-[var(--z-accent-solid)] group-data-[state=checked]/item:shadow-none"
          >
            <ListboxItemIndicator class="inline-flex items-center justify-center text-current">
              <Check class="size-3" :stroke-width="2.75" />
            </ListboxItemIndicator>
          </span>
          <div class="min-w-0 flex-1">
            <span :class="cn('block truncate text-[12.5px]', mono && 'font-mono')">
              {{ opt.label }}
            </span>
            <p
              v-if="opt.description"
              class="m-0 mt-0.5 truncate text-[11px] font-normal leading-[1.35] text-[var(--z-fg-secondary)]"
            >
              {{ opt.description }}
            </p>
          </div>
        </ListboxItem>
      </ListboxContent>
    </ListboxRoot>

    <div
      v-else
      class="px-3 py-5 text-center text-[12.5px] text-[var(--z-fg-secondary)] select-none"
    >
      {{ emptyText }}
    </div>
  </div>
</template>
