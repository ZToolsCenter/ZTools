<script setup lang="ts">
import { SwitchRoot, SwitchThumb } from 'reka-ui'
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

export type ZSwitchSize = 'sm' | 'md'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    disabled?: boolean
    size?: ZSwitchSize
    id?: string
    ariaLabel?: string
    class?: HTMLAttributes['class']
  }>(),
  {
    modelValue: false,
    disabled: false,
    size: 'md'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean]
}>()

/**
 * 转发 Reka UI 开关状态更新并同步 change 事件。
 *
 * @param value 新的布尔状态。
 * @returns 无返回值。
 */
function handleUpdate(value: boolean): void {
  // 同时派发 v-model 更新和 change 事件，供受控状态与副作用监听使用。
  emit('update:modelValue', value)
  emit('change', value)
}
</script>

<template>
  <SwitchRoot
    :id="id"
    :model-value="modelValue"
    :disabled="disabled"
    :aria-label="ariaLabel"
    :class="
      cn(
        'group peer appearance-none p-0 px-[2px] inline-flex shrink-0 cursor-pointer items-center rounded-full border border-solid outline-none transition-[background-color,border-color,box-shadow] duration-200 ease-out motion-reduce:transition-none aria-[checked=false]:border-[var(--z-control-border)] aria-[checked=false]:bg-[color-mix(in_srgb,var(--z-fg)_11%,transparent)] aria-[checked=false]:shadow-[inset_0_1px_2px_rgba(0,0,0,0.1)] dark:aria-[checked=false]:border-[rgba(255,255,255,0.14)] dark:aria-[checked=false]:bg-[rgba(255,255,255,0.09)] dark:aria-[checked=false]:shadow-[inset_0_1px_2.5px_rgba(0,0,0,0.38)] aria-[checked=false]:hover:enabled:border-[var(--z-border-strong)] aria-[checked=false]:hover:enabled:bg-[color-mix(in_srgb,var(--z-fg)_16%,transparent)] dark:aria-[checked=false]:hover:enabled:bg-[rgba(255,255,255,0.14)] aria-checked:border-[color-mix(in_srgb,var(--z-accent-solid),black_12%)] aria-checked:bg-[var(--z-accent-solid)] aria-checked:shadow-[inset_0_1px_1px_rgba(0,0,0,0.12)] dark:aria-checked:border-[color-mix(in_srgb,var(--z-accent-solid),white_14%)] dark:aria-checked:bg-[var(--z-accent-solid)] dark:aria-checked:shadow-[inset_0_1px_1px_rgba(0,0,0,0.18)] aria-checked:hover:enabled:bg-[var(--z-accent-solid-hover)] dark:aria-checked:hover:enabled:bg-[var(--z-accent-solid-hover)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'w-[32px] h-[18px]' : 'w-[38px] h-[21px]',
        props.class
      )
    "
    @update:model-value="handleUpdate"
  >
    <SwitchThumb
      :class="
        cn(
          'pointer-events-none block rounded-full transition-[transform,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none data-[state=unchecked]:bg-white dark:data-[state=unchecked]:bg-white/75 dark:group-hover:data-[state=unchecked]:bg-white/88 data-[state=unchecked]:shadow-[0_1px_2.5px_rgba(0,0,0,0.22),0_0_0_0.5px_rgba(0,0,0,0.08)] dark:data-[state=unchecked]:shadow-[0_1px_2.5px_rgba(0,0,0,0.45),inset_0_0.5px_0_rgba(255,255,255,0.28)] data-[state=checked]:bg-[var(--z-accent-solid-fg)] dark:data-[state=checked]:bg-[var(--z-accent-solid-fg)] data-[state=checked]:shadow-[0_1px_2.5px_rgba(0,0,0,0.28)] dark:data-[state=checked]:shadow-[0_1px_2.5px_rgba(0,0,0,0.35)]',
          size === 'sm'
            ? 'size-[12px] data-[state=checked]:translate-x-[14px]'
            : 'size-[15px] data-[state=checked]:translate-x-[17px]'
        )
      "
    />
  </SwitchRoot>
</template>
