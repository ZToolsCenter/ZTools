<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

export type ZSkeletonRounded = 'sm' | 'md' | 'lg' | 'full'

const props = withDefaults(
  defineProps<{
    /** 骨架占位块圆角规格。 */
    rounded?: ZSkeletonRounded
    /** 根元素附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    rounded: 'sm'
  }
)

const ROUNDED_CLASSES: Record<ZSkeletonRounded, string> = {
  sm: 'rounded-[4px]',
  md: 'rounded-[8px]',
  lg: 'rounded-[12px]',
  full: 'rounded-full'
}
</script>

<template>
  <span aria-hidden="true" :class="cn('z-skeleton block', ROUNDED_CLASSES[rounded], props.class)" />
</template>
