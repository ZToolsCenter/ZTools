<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import { ProgressIndicator, ProgressRoot } from 'reka-ui'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    /** 当前进度值；为 null 或开启 indeterminate 时展示不确定流光态。 */
    modelValue?: number | null
    /** 进度最大值，默认 100。 */
    max?: number
    /** 强制以不确定流光动画展示进度条。 */
    indeterminate?: boolean
    /** 供辅助技术朗读的进度名称。 */
    ariaLabel?: string
    /** 轨道容器附加样式类。 */
    class?: HTMLAttributes['class']
    /** 进度指示器附加样式类。 */
    indicatorClass?: HTMLAttributes['class']
  }>(),
  {
    modelValue: null,
    max: 100,
    indeterminate: false
  }
)

const isIndeterminate = computed(
  () => props.indeterminate || props.modelValue === null || props.modelValue === undefined
)

const clampedValue = computed<number | null>(() => {
  // 不确定态直接交由 Reka UI 处理为 null，确定态钳制在 [0, max] 范围内。
  if (isIndeterminate.value) return null
  const upper = props.max > 0 ? props.max : 100
  return Math.min(upper, Math.max(0, props.modelValue ?? 0))
})

const progressPercent = computed<number>(() => {
  // 根据当前进度与最大值计算百分比宽度，避免除零异常。
  if (clampedValue.value === null || props.max <= 0) return 0
  return (clampedValue.value / props.max) * 100
})
</script>

<template>
  <ProgressRoot
    :model-value="clampedValue"
    :max="max"
    :aria-label="ariaLabel"
    :class="
      cn(
        'progress-track relative h-1.5 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.11]',
        props.class
      )
    "
  >
    <ProgressIndicator
      :class="
        cn(
          'progress-bar h-full rounded-full bg-[var(--z-accent)] transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          isIndeterminate && 'indeterminate z-progress-indeterminate',
          indicatorClass
        )
      "
      :style="!isIndeterminate ? { width: `${progressPercent}%` } : undefined"
    />
  </ProgressRoot>
</template>

<style scoped>
.z-progress-indeterminate {
  width: 38%;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--z-accent) 55%, transparent),
    var(--z-accent),
    color-mix(in srgb, var(--z-accent) 55%, transparent)
  );
  animation: z-progress-indeterminate 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

@media (prefers-reduced-motion: reduce) {
  .z-progress-indeterminate {
    width: 100%;
    animation: none;
  }
}
</style>
