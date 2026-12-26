<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { zBadgeVariants, type ZBadgeSize, type ZBadgeTone } from '../styles/variants'
import { cn } from '../utils/cn'

export type { ZBadgeSize, ZBadgeTone }

const props = withDefaults(
  defineProps<{
    tone?: ZBadgeTone
    size?: ZBadgeSize
    class?: HTMLAttributes['class']
  }>(),
  {
    tone: 'neutral',
    size: 'sm'
  }
)
</script>

<template>
  <span :class="cn(zBadgeVariants({ tone, size }), props.class)">
    <slot />
  </span>
</template>
