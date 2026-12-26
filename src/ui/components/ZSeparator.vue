<script setup lang="ts">
import { computed, useSlots, type HTMLAttributes } from 'vue'
import { Separator } from 'reka-ui'
import { cn } from '../utils/cn'

export type ZSeparatorOrientation = 'horizontal' | 'vertical'

const props = withDefaults(
  defineProps<{
    /** 分割线方向：水平或垂直。 */
    orientation?: ZSeparatorOrientation
    /** 是否仅作视觉装饰，不暴露给辅助技术。 */
    decorative?: boolean
    /** 水平分割线中间的可选文案。 */
    label?: string
    /** 根容器或分割线附加样式类。 */
    class?: HTMLAttributes['class']
    /** 带文案模式下左右线段的附加样式类。 */
    lineClass?: HTMLAttributes['class']
  }>(),
  {
    orientation: 'horizontal',
    decorative: true
  }
)

const slots = useSlots()

// 仅水平分割线提供文案或默认插槽时渲染居中标签布局。
const hasCenteredLabel = computed(
  () => props.orientation === 'horizontal' && Boolean(props.label || slots.default)
)
</script>

<template>
  <div
    v-if="hasCenteredLabel"
    :role="decorative ? undefined : 'separator'"
    :aria-orientation="decorative ? undefined : 'horizontal'"
    :class="cn('flex w-full items-center gap-3', props.class)"
  >
    <Separator
      orientation="horizontal"
      decorative
      :class="cn('h-px flex-1 bg-[var(--z-divider)]', lineClass)"
    />
    <span class="shrink-0 text-[11.5px] leading-none text-[var(--z-fg-muted)] select-none">
      <slot>{{ label }}</slot>
    </span>
    <Separator
      orientation="horizontal"
      decorative
      :class="cn('h-px flex-1 bg-[var(--z-divider)]', lineClass)"
    />
  </div>

  <Separator
    v-else
    :orientation="orientation"
    :decorative="decorative"
    :class="
      cn(
        'shrink-0 bg-[var(--z-divider)]',
        orientation === 'vertical' ? 'h-full w-px' : 'h-px w-full',
        props.class
      )
    "
  />
</template>
