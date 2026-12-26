<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import { zSpinnerVariants, type ZSpinnerSize } from '../styles/variants'
import { cn } from '../utils/cn'

export type { ZSpinnerSize }

const props = withDefaults(
  defineProps<{
    /** 加载图标尺寸。 */
    size?: ZSpinnerSize
    /** 可选可见文案；未提供时使用仅屏幕阅读器可见的兜底标签。 */
    label?: string
    /** 容器附加样式类。 */
    class?: HTMLAttributes['class']
    /** 图标附加样式类。 */
    iconClass?: HTMLAttributes['class']
  }>(),
  {
    size: 'md'
  }
)
</script>

<template>
  <span
    role="status"
    :class="
      cn(
        'inline-flex items-center justify-center gap-2 text-[var(--z-fg-secondary)] select-none',
        props.class
      )
    "
  >
    <Loader2 :class="cn(zSpinnerVariants({ size }), iconClass)" aria-hidden="true" />
    <span v-if="label" class="text-[13px] leading-snug">{{ label }}</span>
    <span v-else class="sr-only">加载中</span>
  </span>
</template>
