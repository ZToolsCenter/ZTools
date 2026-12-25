<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

export type ZBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'purple'

const props = withDefaults(
  defineProps<{
    tone?: ZBadgeTone
    class?: HTMLAttributes['class']
  }>(),
  {
    tone: 'neutral'
  }
)

const TONE_CLASSES: Record<ZBadgeTone, string> = {
  neutral: 'bg-[var(--z-control)] text-[var(--z-fg-secondary)] border-[var(--z-control-border)]',
  accent:
    'bg-[var(--z-accent-soft)] text-[var(--z-accent)] border-[color-mix(in_srgb,var(--z-accent),transparent_65%)]',
  success: 'bg-[var(--z-success-soft)] text-[var(--z-success)] border-[var(--z-success-border)]',
  warning: 'bg-[var(--z-warning-soft)] text-[var(--z-warning)] border-[var(--z-warning-border)]',
  danger: 'bg-[var(--z-danger-soft)] text-[var(--z-danger)] border-[var(--z-danger-border)]',
  purple: 'bg-[var(--z-purple-soft)] text-[var(--z-purple)] border-[var(--z-purple-border)]'
}
</script>

<template>
  <span
    :class="
      cn(
        'inline-flex items-center gap-1 rounded-[5px] border border-solid px-1.5 py-0.5 text-[11px] font-medium leading-tight select-none whitespace-nowrap',
        TONE_CLASSES[tone],
        props.class
      )
    "
  >
    <slot />
  </span>
</template>
