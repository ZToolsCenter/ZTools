<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { CheckboxIndicator, CheckboxRoot } from 'reka-ui'
import { Check } from 'lucide-vue-next'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    disabled?: boolean
    label?: string
    ariaLabel?: string
    id?: string
    name?: string
    value?: string
    class?: HTMLAttributes['class']
  }>(),
  {
    modelValue: false,
    disabled: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean]
}>()

/**
 * 同步 Reka UI 复选框状态并派发受控更新与 change 事件。
 *
 * @param value 复选框最新勾选状态。
 * @returns 无返回值。
 */
function handleUpdate(value: boolean | 'indeterminate'): void {
  // 规范化布尔值并同步通知 v-model 与组件 change 监听方。
  const next = value === true
  emit('update:modelValue', next)
  emit('change', next)
}

/**
 * 点击右侧文本标签时切换复选框状态。
 *
 * @returns 无返回值。
 */
function handleLabelClick(): void {
  // 禁用态阻止切换，避免误改表单值。
  if (props.disabled) return
  handleUpdate(!props.modelValue)
}
</script>

<template>
  <span
    :class="
      cn(
        'inline-flex items-center gap-2 select-none',
        disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer',
        props.class
      )
    "
  >
    <span class="relative inline-flex shrink-0 items-center">
      <CheckboxRoot
        :id="id"
        :name="name"
        :value="value"
        :model-value="modelValue"
        :disabled="disabled"
        :aria-label="ariaLabel || label"
        class="appearance-none p-0 inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-solid border-[var(--z-check-border)] bg-[var(--z-control)] text-[var(--z-accent-solid-fg)] shadow-[var(--z-field-shadow)] outline-none transition-[background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-check-border-hover)] active:enabled:bg-[var(--z-control-active)] data-[state=checked]:border-transparent data-[state=checked]:bg-[var(--z-accent-solid)] data-[state=checked]:[background-image:linear-gradient(180deg,rgba(255,255,255,0.12)_0%,rgba(255,255,255,0)_60%,rgba(0,0,0,0.06)_100%)] data-[state=checked]:shadow-[var(--z-solid-shadow)] data-[state=checked]:hover:enabled:bg-[var(--z-accent-solid-hover)] data-[state=checked]:hover:enabled:border-transparent data-[state=checked]:active:enabled:bg-[var(--z-accent-solid-active)] focus-ring:[outline:1.5px_solid_var(--z-focus-outline)] focus-ring:outline-offset-2 disabled:cursor-not-allowed"
        @update:model-value="handleUpdate"
      >
        <CheckboxIndicator class="inline-flex items-center justify-center text-current">
          <Check class="size-3" :stroke-width="2.75" />
        </CheckboxIndicator>
      </CheckboxRoot>
    </span>
    <span
      v-if="label || $slots.default"
      class="min-w-0 flex-1 text-[13px] leading-[1.4] text-[var(--z-fg)]"
      @click="handleLabelClick"
    >
      <slot>{{ label }}</slot>
    </span>
  </span>
</template>
