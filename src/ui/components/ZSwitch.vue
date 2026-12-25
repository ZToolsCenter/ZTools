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
        'group peer appearance-none p-0 px-[2px] inline-flex shrink-0 cursor-pointer items-center rounded-full border border-solid border-[var(--z-control-border)] bg-[color-mix(in_srgb,var(--z-fg)_11%,transparent)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.1)] dark:border-[rgba(255,255,255,0.14)] dark:bg-[rgba(255,255,255,0.09)] dark:shadow-[inset_0_1px_2.5px_rgba(0,0,0,0.38)] outline-none transition-[background-color,border-color,box-shadow] duration-200 ease-out motion-reduce:transition-none hover:enabled:bg-[color-mix(in_srgb,var(--z-fg)_16%,transparent)] dark:hover:enabled:bg-[rgba(255,255,255,0.14)] hover:enabled:border-[var(--z-border-strong)] data-[state=checked]:bg-[var(--z-accent-solid)] data-[state=checked]:border-[color-mix(in_srgb,var(--z-accent-solid),black_12%)] dark:data-[state=checked]:border-[color-mix(in_srgb,var(--z-accent-solid),white_14%)] data-[state=checked]:shadow-[inset_0_1px_1px_rgba(0,0,0,0.12)] data-[state=checked]:hover:enabled:bg-[var(--z-accent-solid-hover)] focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'w-[32px] h-[18px]' : 'w-[38px] h-[21px]',
        props.class
      )
    "
    @update:model-value="handleUpdate"
  >
    <SwitchThumb
      :class="
        cn(
          'pointer-events-none block rounded-full bg-white dark:bg-white/75 group-hover:dark:bg-white/88 shadow-[0_1px_2.5px_rgba(0,0,0,0.22),0_0_0_0.5px_rgba(0,0,0,0.08)] dark:shadow-[0_1px_2.5px_rgba(0,0,0,0.45),inset_0_0.5px_0_rgba(255,255,255,0.28)] transition-[transform,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none data-[state=checked]:bg-white dark:data-[state=checked]:bg-white group-hover:data-[state=checked]:dark:bg-white data-[state=checked]:shadow-[0_1px_2.5px_rgba(0,0,0,0.28)]',
          size === 'sm'
            ? 'size-[12px] data-[state=checked]:translate-x-[14px]'
            : 'size-[15px] data-[state=checked]:translate-x-[17px]'
        )
      "
    />
  </SwitchRoot>
</template>
