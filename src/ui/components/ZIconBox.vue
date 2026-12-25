<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

export type ZIconBoxSize = 'xs' | 'sm' | 'md' | 'lg'
export type ZIconBoxTone = 'default' | 'subtle' | 'accent' | 'warning' | 'danger'

const props = withDefaults(
  defineProps<{
    /** 图标容器尺寸档位（28 / 32 / 36 / 40px）。 */
    size?: ZIconBoxSize
    /** 图标容器表面色调。 */
    tone?: ZIconBoxTone
    /** 是否贴边裁切内部图像（用于插件图标等全幅图片）。 */
    flush?: boolean
    /** 容器附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    size: 'md',
    tone: 'default',
    flush: false
  }
)

const SIZE_CLASSES: Record<ZIconBoxSize, string> = {
  xs: 'size-7 rounded-[6px]',
  sm: 'size-8 rounded-[8px]',
  md: 'size-9 rounded-[8px]',
  lg: 'size-10 rounded-[9px]'
}

const TONE_CLASSES: Record<ZIconBoxTone, string> = {
  default:
    'border-[var(--z-card-border)] bg-[var(--z-control)] text-[var(--z-fg-secondary)] shadow-[var(--z-control-shadow)]',
  subtle: 'border-[var(--z-card-border)] bg-[var(--z-surface)] text-[var(--z-fg-secondary)]',
  accent: 'border-[var(--z-card-border)] bg-[var(--z-selection-bg)] text-[var(--z-accent)]',
  warning: 'border-[var(--z-warning-border)] bg-[var(--z-warning-soft)] text-[var(--z-warning)]',
  danger: 'border-[var(--z-danger-border)] bg-[var(--z-danger-soft)] text-[var(--z-danger)]'
}
</script>

<template>
  <div
    :class="
      cn(
        'inline-flex shrink-0 items-center justify-center border border-solid select-none',
        SIZE_CLASSES[size],
        TONE_CLASSES[tone],
        flush && 'overflow-hidden',
        props.class
      )
    "
  >
    <slot />
  </div>
</template>
