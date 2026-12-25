<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import { cn } from '../utils/cn'

export type ZSpinnerSize = 'xs' | 'sm' | 'md' | 'lg'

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

const SIZE_CLASSES: Record<ZSpinnerSize, string> = {
  xs: 'size-3.5',
  sm: 'size-4',
  md: 'size-5',
  lg: 'size-6'
}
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
    <Loader2
      :class="
        cn(
          'shrink-0 animate-spin text-[var(--z-accent)] motion-reduce:animate-none',
          SIZE_CLASSES[size],
          iconClass
        )
      "
      aria-hidden="true"
    />
    <span v-if="label" class="text-[13px] leading-snug">{{ label }}</span>
    <span v-else class="sr-only">加载中</span>
  </span>
</template>
