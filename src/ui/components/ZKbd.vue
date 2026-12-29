<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

const props = defineProps<{
  class?: HTMLAttributes['class']
}>()
</script>

<template>
  <kbd
    :class="
      cn(
        'inline-flex items-center justify-center min-w-[20px] h-[20px] px-1.5 rounded-[5px] font-mono text-[11px] font-medium leading-none text-[var(--z-fg-secondary)] bg-[var(--z-kbd-bg)] border border-solid border-[var(--z-control-border)] border-b-[var(--z-kbd-lip)] shadow-[var(--z-kbd-shadow)] select-none',
        props.class
      )
    "
  >
    <slot />
  </kbd>
</template>
