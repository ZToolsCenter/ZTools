<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'
import ZButton from './ZButton.vue'
import ZIcon from './ZIcon.vue'
import ZTooltip from './ZTooltip.vue'

// 将调用方的无障碍属性、样式与事件转发给内部按钮。
defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    active?: boolean
    progress?: number | null
    disabled?: boolean
    title?: string
    activeTitle?: string
    size?: number
    class?: HTMLAttributes['class']
  }>(),
  {
    active: false,
    progress: null,
    disabled: false,
    title: '',
    activeTitle: '',
    size: 28
  }
)

const radius = 10
const circumference = 2 * Math.PI * radius
// 进度环尺寸随按钮外框按固定 3px 四周留白自适应，确保 28px 列表态与 36px 详情头部态均清晰不贴边。
const ringSize = computed(() => Math.max(20, props.size - 6))

const normalizedProgress = computed(() => {
  // 过滤非有限数值并将有效百分比钳制到 0-100 区间。
  if (typeof props.progress !== 'number' || !Number.isFinite(props.progress)) return null
  return Math.min(100, Math.max(0, props.progress))
})

const dashOffset = computed(() => {
  const progress = normalizedProgress.value ?? 0
  return circumference * (1 - progress / 100)
})

const resolvedTitle = computed(() =>
  props.active ? props.activeTitle || props.title : props.title
)

const buttonClass = computed(() =>
  cn(
    'progress-circle-button relative border-0 p-0 text-[var(--z-accent)] hover:enabled:bg-[var(--z-hover)] hover:enabled:text-[var(--z-accent)] active:enabled:bg-[var(--z-active)]',
    {
      active: props.active,
      indeterminate: props.active && normalizedProgress.value === null
    },
    props.class
  )
)
</script>

<template>
  <ZTooltip :content="resolvedTitle" :wrap-trigger="disabled">
    <ZButton
      variant="icon"
      :class="buttonClass"
      :style="{ '--button-size': `${size}px` }"
      :aria-label="resolvedTitle"
      :aria-busy="active"
      :disabled="disabled"
      v-bind="$attrs"
    >
      <svg
        class="progress-ring"
        :width="ringSize"
        :height="ringSize"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <circle class="progress-track" cx="12" cy="12" :r="radius" fill="none" stroke-width="2" />
        <circle
          class="progress-value"
          cx="12"
          cy="12"
          :r="radius"
          fill="none"
          stroke-width="2"
          stroke-linecap="round"
          :stroke-dasharray="circumference"
          :stroke-dashoffset="dashOffset"
        />
      </svg>

      <span v-if="active" class="center-icon cancel-icon" aria-hidden="true">
        <ZIcon name="close" :size="12" :stroke-width="2.25" />
      </span>
      <span v-else class="center-icon">
        <slot />
      </span>
    </ZButton>
  </ZTooltip>
</template>

<style scoped>
.progress-circle-button {
  --button-size: 28px;
  width: var(--button-size);
  height: var(--button-size);
  min-width: var(--button-size);
}

.progress-circle-button:disabled {
  opacity: 0.65;
}

.progress-circle-button:disabled:not(.active) {
  color: var(--z-fg-muted);
  opacity: 0.5;
}

.progress-ring {
  position: absolute;
  inset: 50% auto auto 50%;
  transform: translate(-50%, -50%) rotate(-90deg);
  pointer-events: none;
}

.progress-track,
.progress-value {
  opacity: 0;
  stroke: currentColor;
  transition:
    opacity 0.2s,
    stroke-dashoffset 0.18s ease;
}

.progress-track {
  stroke: var(--z-divider);
}

.progress-circle-button.active .progress-track,
.progress-circle-button.active .progress-value {
  opacity: 1;
}

.progress-circle-button.indeterminate .progress-ring {
  animation: ring-spin 1s linear infinite;
}

.progress-circle-button.indeterminate .progress-value {
  stroke-dasharray: 18 63;
  stroke-dashoffset: 0;
}

.center-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  position: relative;
  z-index: 1;
}

@keyframes ring-spin {
  to {
    transform: translate(-50%, -50%) rotate(270deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .progress-circle-button.indeterminate .progress-ring {
    animation: none;
  }

  .progress-track,
  .progress-value {
    transition: none;
  }
}
</style>
