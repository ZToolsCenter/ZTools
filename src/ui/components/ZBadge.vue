<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import {
  zBadgeVariants,
  type ZBadgeShape,
  type ZBadgeSize,
  type ZBadgeTone
} from '../styles/variants'
import { cn } from '../utils/cn'

export type { ZBadgeShape, ZBadgeSize, ZBadgeTone }

const props = withDefaults(
  defineProps<{
    tone?: ZBadgeTone
    size?: ZBadgeSize
    shape?: ZBadgeShape
    class?: HTMLAttributes['class']
  }>(),
  {
    tone: 'neutral',
    size: 'sm',
    shape: 'pill'
  }
)
</script>

<template>
  <span :class="cn(zBadgeVariants({ tone, size, shape }), props.class)">
    <slot />
  </span>
</template>
