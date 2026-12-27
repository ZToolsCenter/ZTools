<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

const props = defineProps<{
  title?: string
  description?: string
  class?: HTMLAttributes['class']
}>()
</script>

<template>
  <section :class="cn('flex flex-col gap-2', props.class)">
    <div
      v-if="title || $slots.header || $slots.action"
      class="flex items-end justify-between gap-3 px-1"
    >
      <div class="min-w-0">
        <slot name="header">
          <h3
            v-if="title"
            class="m-0 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
          >
            {{ title }}
          </h3>
          <p
            v-if="description"
            class="m-0 text-[11px] text-[var(--z-fg-muted)] mt-0.5 leading-snug"
          >
            {{ description }}
          </p>
        </slot>
      </div>
      <div v-if="$slots.action" class="shrink-0">
        <slot name="action" />
      </div>
    </div>
    <div
      class="z-group-surface rounded-[10px] border border-solid border-[var(--z-group-border)] bg-[var(--z-group-bg)] shadow-[var(--z-card-shadow)] divide-y divide-[var(--z-divider)] [&>*]:border-[var(--z-divider)] overflow-hidden"
    >
      <slot />
    </div>
  </section>
</template>
