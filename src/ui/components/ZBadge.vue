<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { zBadgeVariants, type ZBadgeTone } from '../styles/variants'
import { cn } from '../utils/cn'

export type { ZBadgeTone }

const props = withDefaults(
  defineProps<{
    tone?: ZBadgeTone
    class?: HTMLAttributes['class']
  }>(),
  {
    tone: 'neutral'
  }
)
</script>

<template>
  <span :class="cn(zBadgeVariants({ tone }), props.class)">
    <slot />
  </span>
</template>
