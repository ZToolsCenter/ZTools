<script setup lang="ts">
import { ZSwitch } from '@ui'
import { computed, useSlots } from 'vue'

export type HeaderServiceToggleStatusTone = 'idle' | 'success' | 'warning' | 'accent' | 'danger'

const props = withDefaults(
  defineProps<{
    /** 开关受控布尔值。 */
    modelValue: boolean
    /** 绑定 label 与 ZSwitch 的唯一控件 ID。 */
    id: string
    /** 胶囊内展示的服务或功能名称。 */
    label: string
    /** 开关无障碍名称；未传时默认复用 label。 */
    ariaLabel?: string
    /** 是否禁用开关切换。 */
    disabled?: boolean
    /** 状态圆点语义色调；未传时开启为 success、关闭为 idle。 */
    statusTone?: HeaderServiceToggleStatusTone
    /** 状态圆点自定义 CSS 颜色（用于数据同步等多态实时色）。 */
    statusColor?: string
  }>(),
  {
    disabled: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean]
}>()

const slots = useSlots()

const TONE_DOT_CLASS: Record<HeaderServiceToggleStatusTone, string> = {
  idle: 'bg-[var(--z-fg-muted)]',
  success: 'bg-[var(--z-success)]',
  warning: 'bg-[var(--z-warning)]',
  accent: 'bg-[var(--z-accent)]',
  danger: 'bg-[var(--z-danger)]'
}

const resolvedDotClass = computed(() => {
  // 调用方传入显式 CSS 色值时由行内 style 接管颜色。
  if (props.statusColor) return ''
  const tone = props.statusTone ?? (props.modelValue ? 'success' : 'idle')
  return TONE_DOT_CLASS[tone]
})

const resolvedDotStyle = computed(() =>
  props.statusColor ? { background: props.statusColor } : undefined
)

/**
 * 转发内部 ZSwitch 的 v-model 更新事件。
 *
 * @param value 开关更新后的布尔状态。
 * @returns 无返回值。
 */
function handleModelUpdate(value: boolean): void {
  // 保持与原生 ZSwitch 相同的事件顺序：先同步受控值，再触发 change。
  emit('update:modelValue', value)
}

/**
 * 转发内部 ZSwitch 的变更回调事件。
 *
 * @param value 开关更新后的布尔状态。
 * @returns 无返回值。
 */
function handleSwitchChange(value: boolean): void {
  emit('change', value)
}
</script>

<template>
  <div
    class="header-toggle inline-flex min-h-[32px] shrink-0 items-center gap-2.5 rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-1 pl-3 shadow-[var(--z-card-shadow)]"
    :class="slots.trailing ? 'pr-1.5' : 'pr-2.5'"
  >
    <label
      :for="id"
      class="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[12.5px] font-medium text-[var(--z-fg)]"
    >
      <span
        class="size-1.5 rounded-full transition-colors duration-150"
        :class="resolvedDotClass"
        :style="resolvedDotStyle"
      />
      {{ label }}
    </label>
    <ZSwitch
      :id="id"
      :model-value="modelValue"
      size="sm"
      :disabled="disabled"
      :aria-label="ariaLabel || label"
      @update:model-value="handleModelUpdate"
      @change="handleSwitchChange"
    />
    <slot name="trailing" />
  </div>
</template>
