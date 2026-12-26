<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { zSkeletonVariants, type ZSkeletonRounded } from '../styles/variants'
import { cn } from '../utils/cn'

export type { ZSkeletonRounded }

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
</script>

<template>
  <span aria-hidden="true" :class="cn(zSkeletonVariants({ rounded }), props.class)" />
</template>
