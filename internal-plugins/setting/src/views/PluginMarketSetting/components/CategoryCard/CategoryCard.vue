<script setup lang="ts">
import { ZBadge, ZSettingRow } from '@ui'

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
  <ZSettingRow
    clickable
    chevron
    :label="title"
    label-class="category-title text-[13.5px] leading-[1.35] font-semibold truncate"
    class="category-card h-full w-full text-start"
    @click="$emit('click')"
  >
    <template v-if="icon" #leading>
      <img
        :src="icon"
        alt=""
        class="block size-9 shrink-0 rounded-[8px] object-contain"
        draggable="false"
      />
    </template>
    <template v-if="showDescription && description" #description>
      <span
        class="category-description block truncate text-[12px] leading-[1.4] text-[var(--z-fg-secondary)]"
      >
        {{ description }}
      </span>
    </template>
    <ZBadge v-if="pluginCount !== undefined" size="xs" tone="neutral">
      {{ pluginCount }}
    </ZBadge>
  </ZSettingRow>
</template>
