<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { zCardVariants, type ZCardPadding } from '../styles/variants'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    hoverable?: boolean
    clickable?: boolean
    padding?: ZCardPadding
    class?: HTMLAttributes['class']
  }>(),
  {
    hoverable: true,
    clickable: false,
    padding: 'md'
  }
)
</script>

<template>
  <div :class="cn(zCardVariants({ padding, hoverable, clickable }), props.class)">
    <slot />
  </div>
</template>
