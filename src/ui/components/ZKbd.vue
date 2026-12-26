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
        'inline-flex items-center justify-center min-w-[20px] h-[20px] px-1.5 rounded-[4px] font-mono text-[11px] font-medium leading-none text-[var(--z-fg-secondary)] bg-[var(--z-control)] border border-solid border-[var(--z-control-border)] shadow-[0_1px_2px_var(--z-shadow-color)] select-none',
        props.class
      )
    "
  >
    <slot />
  </kbd>
</template>
