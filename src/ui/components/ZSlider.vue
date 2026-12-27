<script setup lang="ts">
import { computed, ref, type HTMLAttributes } from 'vue'
import { SliderRange, SliderRoot, SliderThumb, SliderTrack } from 'reka-ui'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    id?: string
    modelValue?: number
    min?: number
    max?: number
    step?: number
    disabled?: boolean
    showTooltip?: boolean
    ariaLabel?: string
    formatter?: (value: number) => string
    class?: HTMLAttributes['class']
  }>(),
  {
    modelValue: 0,
    min: 0,
    max: 100,
    step: 1,
    disabled: false,
    showTooltip: false,
    formatter: (value: number) => `${Math.round(value)}`
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: number]
  change: [value: number]
  valueCommit: [value: number]
}>()

const tooltipVisible = ref(false)
const arrayValue = computed(() => [props.modelValue])

/**
 * 计算悬浮数值提示的水平偏移表达式，使用无单位比例兼容 Chromium 133 的 CSS calc 语法。
 *
 * @param modelValue 当前滑块数值。
 * @param min 滑块最小值。
 * @param max 滑块最大值。
 * @returns 与 16px 手柄中心对齐的 CSS left 表达式。
 */
function resolveTooltipPosition(modelValue: number, min: number, max: number): string {
  // 16px 手柄中心在轨道两端各内缩 8px，按无单位比例 [0, 1] 与可移动区间 (100% - 16px) 相乘。
  const range = max - min
  const rawRatio = range > 0 ? (modelValue - min) / range : 0
  const ratio = Number.isFinite(rawRatio) ? Math.min(1, Math.max(0, rawRatio)) : 0
  return `calc(${ratio} * (100% - 16px) + 8px)`
}

const tooltipPosition = computed(() =>
  resolveTooltipPosition(props.modelValue, props.min, props.max)
)

/**
 * 将 Reka UI 滑块数组值解包为单数值并向上抛出。
 *
 * @param values 当前滑块数组值。
 * @returns 无返回值。
 */
function handleUpdate(values: number[] | undefined): void {
  // 忽略空数组，仅在存在有效数值时同步受控值。
  if (!values || values.length === 0) return
  emit('update:modelValue', values[0])
}

/**
 * 拖拽结束提交最终值，同时派发 change 与 valueCommit 以兼容不同调用约定。
 *
 * @param values 最终滑块数组值。
 * @returns 无返回值。
 */
function handleCommit(values: number[]): void {
  // 提交松手后的最终数值给调用方。
  if (values.length === 0) return
  emit('change', values[0])
  emit('valueCommit', values[0])
}

/**
 * 切换悬浮数值提示的显示状态。
 *
 * @param visible 是否显示提示。
 * @returns 无返回值。
 */
function setTooltipVisible(visible: boolean): void {
  // 未开启提示或处于禁用状态时始终保持隐藏。
  if (!props.showTooltip || props.disabled) {
    tooltipVisible.value = false
    return
  }
  tooltipVisible.value = visible
}
</script>

<template>
  <div
    :class="cn('relative flex-1 w-full inline-flex items-center', props.class)"
    @pointerdown="setTooltipVisible(true)"
    @pointerup="setTooltipVisible(false)"
    @pointercancel="setTooltipVisible(false)"
    @pointerleave="setTooltipVisible(false)"
    @focusin="setTooltipVisible(true)"
    @focusout="setTooltipVisible(false)"
  >
    <!-- 显式使用 div 作为原语标签，避免内部 span 干扰宿主容器的 span 后代选择器 -->
    <SliderRoot
      as="div"
      :model-value="arrayValue"
      :min="min"
      :max="max"
      :step="step"
      :disabled="disabled"
      class="group relative inline-flex w-full h-5 items-center touch-none select-none cursor-pointer data-[disabled]:opacity-45 data-[disabled]:pointer-events-none"
      @update:model-value="handleUpdate"
      @value-commit="handleCommit"
    >
      <SliderTrack
        as="div"
        class="relative w-full h-[4px] rounded-full bg-[var(--z-track-bg)] overflow-hidden transition-colors duration-150 group-hover:bg-[color-mix(in_srgb,var(--z-track-bg)_82%,var(--z-fg)_8%)]"
      >
        <SliderRange as="div" class="absolute h-full rounded-full bg-[var(--z-accent-solid)]" />
      </SliderTrack>
      <SliderThumb
        :id="id"
        as="div"
        :aria-label="ariaLabel"
        class="z-slider-thumb block size-[16px] rounded-full border border-solid border-[var(--z-control-border)] shadow-[var(--z-slider-thumb-shadow)] cursor-pointer outline-none transition-[transform,box-shadow,border-color] duration-150 ease-out motion-reduce:transition-none hover:scale-110 hover:border-[var(--z-accent)] active:scale-105 focus-ring:border-[var(--z-accent)] focus-ring:shadow-[0_0_0_2px_var(--z-accent-ring)]"
      />
    </SliderRoot>

    <div
      v-if="showTooltip"
      v-show="tooltipVisible"
      :style="{ left: tooltipPosition }"
      class="pointer-events-none absolute bottom-[calc(100%+6px)] left-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-[6px] bg-[var(--z-accent-solid)] px-2 py-[3px] text-[11.5px] font-semibold tabular-nums text-[var(--z-accent-solid-fg)] shadow-[var(--z-shadow-sm)] after:content-[''] after:absolute after:-bottom-[4px] after:left-1/2 after:-translate-x-1/2 after:w-0 after:h-0 after:border-l-[4px] after:border-l-transparent after:border-r-[4px] after:border-r-transparent after:border-t-[4px] after:border-t-[var(--z-accent-solid)]"
    >
      {{ formatter(modelValue) }}
    </div>
  </div>
</template>

<style>
@layer components {
  /* 滑块双环主题芯手柄：置于 components 层以便悬停与焦点工具类稳定生效。 */
  .z-slider-thumb {
    background-color: var(--z-slider-thumb-ring);
    background-image: radial-gradient(
      circle,
      var(--z-accent-solid) 0 38%,
      var(--z-slider-thumb-ring) 42% 100%
    );
  }
}
</style>
