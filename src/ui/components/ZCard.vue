<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    hoverable?: boolean
    clickable?: boolean
    padding?: 'none' | 'sm' | 'md' | 'lg'
    class?: HTMLAttributes['class']
  }>(),
  {
    hoverable: true,
    clickable: false,
    padding: 'md'
  }
)

const PADDING_MAP = {
  none: 'p-0',
  sm: 'p-2.5',
  md: 'p-3.5',
  lg: 'p-4'
}
</script>

<template>
  <div
    :class="
      cn(
        'rounded-[10px] bg-[var(--z-surface)] border border-solid border-[var(--z-card-border)] shadow-[var(--z-card-shadow)] transition-[background-color,border-color,box-shadow] duration-150 ease-out select-none',
        PADDING_MAP[padding],
        hoverable && 'hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-control-border)]',
        clickable && 'cursor-pointer',
        props.class
      )
    "
  >
    <slot />
  </div>
</template>
