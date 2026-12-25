<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import { cn } from '../utils/cn'

export type ZButtonVariant =
  | 'default'
  | 'primary'
  | 'solid'
  | 'ghost'
  | 'icon'
  | 'danger'
  | 'danger-solid'
  | 'warning'
  | 'warning-solid'
  | 'success'
  | 'purple'

export type ZButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm'

const props = withDefaults(
  defineProps<{
    variant?: ZButtonVariant
    size?: ZButtonSize
    type?: 'button' | 'submit' | 'reset'
    disabled?: boolean
    loading?: boolean
    class?: HTMLAttributes['class']
  }>(),
  {
    variant: 'default',
    type: 'button',
    disabled: false,
    loading: false
  }
)

const DEFAULT_OUTLINE_CLASSES =
  'border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-border-strong)] active:enabled:bg-[var(--z-control-active)] active:enabled:scale-[0.985]'

const VARIANT_CLASSES: Record<ZButtonVariant, string> = {
  default: DEFAULT_OUTLINE_CLASSES,
  primary: DEFAULT_OUTLINE_CLASSES,
  solid:
    'border border-solid border-transparent bg-[var(--z-accent-solid)] text-[var(--z-accent-solid-fg)] shadow-[0_1px_2px_rgba(0,0,0,0.2),inset_0_1px_0_rgba(255,255,255,0.18)] hover:enabled:bg-[var(--z-accent-solid-hover)] hover:enabled:border-transparent hover:enabled:text-[var(--z-accent-solid-fg)] active:enabled:bg-[var(--z-accent-solid-active)] active:enabled:scale-[0.985]',
  ghost:
    'border border-solid border-transparent bg-transparent text-[var(--z-fg-secondary)] hover:enabled:bg-[var(--z-control-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-control-active)] active:enabled:scale-[0.985]',
  icon: 'border border-solid border-transparent bg-transparent text-[var(--z-fg-secondary)] shrink-0 hover:enabled:bg-[var(--z-control-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-control-active)] active:enabled:scale-[0.96]',
  danger:
    'border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-danger-soft)] hover:enabled:border-[var(--z-danger-border)] hover:enabled:text-[var(--z-danger)] active:enabled:scale-[0.985]',
  'danger-solid':
    'border border-solid border-transparent bg-[var(--z-danger-solid)] text-white shadow-[0_1px_2px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.18)] hover:enabled:bg-[var(--z-danger-solid-hover)] hover:enabled:border-transparent hover:enabled:text-white active:enabled:bg-[var(--z-danger-solid-active)] active:enabled:scale-[0.985]',
  warning:
    'border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-warning-soft)] hover:enabled:border-[var(--z-warning-border)] hover:enabled:text-[var(--z-warning)] active:enabled:scale-[0.985]',
  'warning-solid':
    'border border-solid border-transparent bg-[var(--z-warning-solid)] text-white shadow-[0_1px_2px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.18)] hover:enabled:bg-[var(--z-warning-solid-hover)] hover:enabled:border-transparent hover:enabled:text-white active:enabled:bg-[var(--z-warning-solid-active)] active:enabled:scale-[0.985]',
  success:
    'border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-success-soft)] hover:enabled:border-[var(--z-success-border)] hover:enabled:text-[var(--z-success)] active:enabled:scale-[0.985]',
  purple:
    'border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-purple-soft)] hover:enabled:border-[var(--z-purple-border)] hover:enabled:text-[var(--z-purple)] active:enabled:scale-[0.985]'
}

const SIZE_CLASSES: Record<ZButtonSize, string> = {
  xs: 'h-[24px] px-2 text-[11.5px] gap-1',
  sm: 'h-[28px] px-2.5 text-[12px] gap-1.5',
  md: 'h-[32px] px-3.5 text-[13px] gap-1.5',
  lg: 'h-[36px] px-4 text-[13.5px] gap-2',
  icon: 'size-8 p-0',
  'icon-sm': 'size-7 p-0'
}

const resolvedSize = computed<ZButtonSize>(() => {
  // icon 变体未显式指定尺寸时对齐原 .icon-btn 的 28x28 透明图标按钮规格。
  return props.size ?? (props.variant === 'icon' ? 'icon-sm' : 'md')
})

const classes = computed(() =>
  cn(
    'appearance-none font-[inherit] leading-none inline-flex shrink-0 items-center justify-center rounded-[6px] font-medium whitespace-nowrap cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform,filter] duration-150 ease-out focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-45 disabled:cursor-not-allowed [&_svg]:block [&_svg]:shrink-0',
    VARIANT_CLASSES[props.variant],
    SIZE_CLASSES[resolvedSize.value],
    props.class
  )
)
</script>

<template>
  <button :type="type" :disabled="disabled || loading" :class="classes">
    <Loader2 v-if="loading" class="w-3.5 h-3.5 animate-spin shrink-0" />
    <slot />
  </button>
</template>
