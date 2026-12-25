<script setup lang="ts">
import { ZCard } from '@ui'
import { ChevronRight } from 'lucide-vue-next'

defineProps<{
  title: string
  description?: string
  icon?: string
  showDescription: boolean
  pluginCount?: number
}>()

defineEmits<{
  (e: 'click'): void
}>()
</script>
<template>
  <ZCard
    padding="none"
    clickable
    role="button"
    tabindex="0"
    class="group card category-card flex h-full w-full items-center justify-between px-[15px] py-[13px] text-start outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
    @click="$emit('click')"
    @keydown.enter.prevent="$emit('click')"
    @keydown.space.prevent="$emit('click')"
  >
    <span class="flex min-w-0 flex-1 items-center gap-3">
      <img
        v-if="icon"
        :src="icon"
        alt=""
        class="size-9 shrink-0 rounded-[8px] object-cover"
        draggable="false"
      />
      <span class="flex min-w-0 flex-col gap-0.5">
        <span class="category-title text-[13.5px] leading-[1.35] font-semibold text-[var(--z-fg)]">
          {{ title }}
        </span>
        <span
          v-if="showDescription && description"
          class="category-description block truncate text-[12px] leading-[1.4] text-[var(--z-fg-secondary)]"
        >
          {{ description }}
        </span>
      </span>
    </span>
    <span class="ml-3 flex shrink-0 items-center gap-1.5">
      <span
        v-if="pluginCount !== undefined"
        class="inline-flex min-w-[22px] items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--z-fg)_6%,transparent)] px-[7px] py-0.5 font-mono text-[11px] leading-[1.2] font-medium tabular-nums text-[var(--z-fg-secondary)]"
      >
        {{ pluginCount }}
      </span>
      <ChevronRight
        :size="15"
        :stroke-width="1.75"
        class="text-[var(--z-fg-secondary)] opacity-65 transition-[transform,opacity] duration-150 group-hover:translate-x-0.5 group-hover:opacity-100 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
        aria-hidden="true"
      />
    </span>
  </ZCard>
</template>
