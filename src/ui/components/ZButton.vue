<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import { zButtonVariants, type ZButtonSize, type ZButtonVariant } from '../styles/variants'
import { cn } from '../utils/cn'

export type { ZButtonSize, ZButtonVariant }

const props = withDefaults(
  defineProps<{
    variant?: ZButtonVariant
    size?: ZButtonSize
    type?: 'button' | 'submit' | 'reset'
    active?: boolean
    disabled?: boolean
    loading?: boolean
    class?: HTMLAttributes['class']
  }>(),
  {
    variant: 'default',
    type: 'button',
    active: undefined,
    disabled: false,
    loading: false
  }
)

const classes = computed(() =>
  // 由 CVA 变体与 compoundVariants 统一解析尺寸（含 icon / danger-icon / warning-icon 默认 28x28，link 默认无框行内）与开关按下激活态。
  cn(
    zButtonVariants({ variant: props.variant, size: props.size, active: Boolean(props.active) }),
    props.class
  )
)
</script>

<template>
  <button
    :type="type"
    :disabled="disabled || loading"
    :aria-pressed="active !== undefined ? active : undefined"
    :data-active="active ? '' : undefined"
    :class="classes"
  >
    <Loader2 v-if="loading" class="w-3.5 h-3.5 animate-spin shrink-0" />
    <slot />
  </button>
</template>
