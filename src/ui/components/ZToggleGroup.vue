<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import { ToggleGroupItem, ToggleGroupRoot } from 'reka-ui'
import { cn } from '../utils/cn'

export type ZToggleGroupValue = string | number
export type ZToggleGroupSize = 'sm' | 'md'

export interface ZToggleGroupOption {
  value: ZToggleGroupValue
  label: string
  disabled?: boolean
  ariaLabel?: string
}

const props = withDefaults(
  defineProps<{
    type?: 'single' | 'multiple'
    modelValue?: ZToggleGroupValue | ZToggleGroupValue[]
    options: ZToggleGroupOption[]
    size?: ZToggleGroupSize
    disabled?: boolean
    ariaLabel?: string
    class?: HTMLAttributes['class']
    itemClass?: HTMLAttributes['class']
  }>(),
  {
    type: 'multiple',
    size: 'md',
    disabled: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: ZToggleGroupValue | ZToggleGroupValue[] | undefined]
  change: [value: ZToggleGroupValue | ZToggleGroupValue[] | undefined]
}>()

const SIZE_CLASSES: Record<ZToggleGroupSize, string> = {
  sm: 'h-[28px] min-w-[36px] px-2 text-[12.5px]',
  md: 'h-[32px] min-w-[40px] px-3 text-[13px]'
}

// 使用选项索引作为 Reka UI 内部键，保证 string 与 number 值无损往返。
const selectedKeys = computed<string | string[] | undefined>(() => {
  if (props.type === 'multiple') {
    const selected = Array.isArray(props.modelValue) ? props.modelValue : []
    return props.options.reduce<string[]>((keys, option, index) => {
      if (selected.includes(option.value)) {
        keys.push(String(index))
      }
      return keys
    }, [])
  }

  const index = props.options.findIndex((option) => option.value === props.modelValue)
  return index < 0 ? undefined : String(index)
})

const rootClass = computed(() => cn('inline-flex flex-wrap items-center gap-1.5', props.class))

/**
 * 判断指定选项值当前是否处于选中状态。
 *
 * @param value 待判断的选项原始值。
 * @returns 已选中时返回 true，否则返回 false。
 */
function isOptionPressed(value: ZToggleGroupValue): boolean {
  // 按单选或多选模式分别检查受控值集合。
  if (props.type === 'multiple') {
    return Array.isArray(props.modelValue) && props.modelValue.includes(value)
  }
  return props.modelValue === value
}

/**
 * 将 Reka UI 返回的索引键还原为原始选项值并派发更新。
 *
 * @param payload Reka UI 回传的选中索引键或索引键数组。
 * @returns 无返回值。
 */
function handleUpdate(payload: unknown): void {
  // 整体禁用时忽略外部状态变更。
  if (props.disabled) return

  if (props.type === 'multiple') {
    // 校验数组项均落在当前选项范围内，过滤掉异步变更产生的无效键。
    const keys = Array.isArray(payload) ? payload : []
    const nextValues: ZToggleGroupValue[] = []
    for (const key of keys) {
      const index = typeof key === 'string' ? Number(key) : -1
      const option = Number.isInteger(index) ? props.options[index] : undefined
      if (option && !nextValues.includes(option.value)) {
        nextValues.push(option.value)
      }
    }
    emit('update:modelValue', nextValues)
    emit('change', nextValues)
    return
  }

  // 单选模式允许取消选中，空值直接回传 undefined。
  if (payload === undefined || payload === null || payload === '') {
    emit('update:modelValue', undefined)
    emit('change', undefined)
    return
  }

  const index = typeof payload === 'string' ? Number(payload) : -1
  const option = Number.isInteger(index) ? props.options[index] : undefined
  if (!option || option.disabled) return
  emit('update:modelValue', option.value)
  emit('change', option.value)
}
</script>

<template>
  <ToggleGroupRoot
    :type="type"
    :model-value="selectedKeys"
    :disabled="disabled"
    :aria-label="ariaLabel"
    :class="rootClass"
    @update:model-value="handleUpdate"
  >
    <ToggleGroupItem
      v-for="(option, index) in options"
      :key="`${typeof option.value}-${String(option.value)}`"
      :value="String(index)"
      :disabled="disabled || option.disabled"
      :aria-label="option.ariaLabel"
      :class="
        cn(
          'appearance-none font-[inherit] leading-none inline-flex shrink-0 items-center justify-center rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] font-medium text-[var(--z-fg-secondary)] shadow-[var(--z-control-shadow)] cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-border-strong)] hover:enabled:text-[var(--z-fg)] active:enabled:scale-[0.985] data-[state=on]:border-[var(--z-selection-border)] data-[state=on]:bg-[var(--z-selection-bg)] data-[state=on]:font-semibold data-[state=on]:text-[var(--z-fg)] data-[state=on]:shadow-none hover:enabled:data-[state=on]:border-[var(--z-selection-border)] hover:enabled:data-[state=on]:bg-[var(--z-selection-bg)] focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-45 disabled:cursor-not-allowed motion-reduce:transition-none',
          SIZE_CLASSES[size],
          itemClass
        )
      "
    >
      <slot name="item" :option="option" :pressed="isOptionPressed(option.value)">
        {{ option.label }}
      </slot>
    </ToggleGroupItem>
  </ToggleGroupRoot>
</template>
