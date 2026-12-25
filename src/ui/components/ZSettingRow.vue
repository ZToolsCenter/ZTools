<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    label: string
    description?: string
    vertical?: boolean
    class?: HTMLAttributes['class']
  }>(),
  {
    vertical: false
  }
)
</script>

<template>
  <div
    :class="
      cn(
        'setting-item px-3.5 py-2.5 min-h-[46px] transition-[background-color] duration-150',
        vertical
          ? 'flex flex-col justify-center gap-2'
          : 'flex items-center justify-between gap-3.5',
        props.class
      )
    "
  >
    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-2">
        <span class="text-[13px] font-medium text-[var(--z-fg)] leading-snug">{{ label }}</span>
        <slot name="badge" />
      </div>
      <p
        v-if="description"
        class="m-0 text-[11.5px] text-[var(--z-fg-secondary)] mt-0.5 leading-[1.4]"
      >
        {{ description }}
      </p>
    </div>
    <div v-if="$slots.default" :class="cn('shrink-0 flex items-center', vertical && 'w-full')">
      <slot />
    </div>
  </div>
</template>
