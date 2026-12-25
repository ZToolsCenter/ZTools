<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import ZIcon from './ZIcon.vue'
import ZTooltip from './ZTooltip.vue'
import { cn } from '../utils/cn'

export type ZBackButtonSize = 'xs' | 'sm' | 'md'

defineOptions({
  inheritAttrs: false
})

const props = withDefaults(
  defineProps<{
    /** 悬浮提示文案。 */
    tooltip?: string
    /** 无障碍标签；未传入时沿用 tooltip 文案。 */
    ariaLabel?: string
    /** 按钮尺寸档位。 */
    size?: ZBackButtonSize
    /** 图标像素尺寸覆写。 */
    iconSize?: number
    /** 悬浮提示方向。 */
    side?: 'top' | 'right' | 'bottom' | 'left'
    /** 是否禁用返回按钮。 */
    disabled?: boolean
    /** 挂载时是否播放渐显并从左侧滑入的入场动画。 */
    animate?: boolean
    /** 入场动画延迟毫秒数，用于等待子页面滑入视口后再触发返回按钮出现动画。 */
    appearDelay?: number
    /** 按钮节点附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    tooltip: '返回',
    size: 'sm',
    side: 'bottom',
    disabled: false,
    animate: true,
    appearDelay: 0
  }
)

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const SLOT_SIZE_CLASSES: Record<ZBackButtonSize, string> = {
  xs: 'size-6',
  sm: 'size-7',
  md: 'size-8'
}

const DEFAULT_ICON_SIZE: Record<ZBackButtonSize, number> = {
  xs: 14,
  sm: 15,
  md: 16
}

const resolvedIconSize = computed(() => props.iconSize ?? DEFAULT_ICON_SIZE[props.size])
const resolvedAriaLabel = computed(() => props.ariaLabel || props.tooltip || '返回')
const slotStyle = computed(() => ({
  '--z-back-delay': `${Math.max(0, props.appearDelay)}ms`
}))

/**
 * 向上派发返回按钮点击事件。
 *
 * @param event 原生鼠标点击事件。
 * @returns 无返回值。
 */
function handleClick(event: MouseEvent): void {
  // 禁用态直接忽略交互。
  if (props.disabled) return
  emit('click', event)
}
</script>

<template>
  <!-- 单一实 DOM 容器保证在 Vue Transition 中平滑完成宽度与左滑过渡。 -->
  <span
    :style="slotStyle"
    :class="
      cn(
        'z-back-btn-slot inline-flex shrink-0 items-center justify-center',
        SLOT_SIZE_CLASSES[size],
        animate && 'z-back-btn-enter'
      )
    "
    v-bind="$attrs"
  >
    <ZTooltip :content="tooltip" :side="side" :disabled="disabled">
      <button
        type="button"
        :disabled="disabled"
        :aria-label="resolvedAriaLabel"
        :class="
          cn(
            'back-btn group appearance-none border border-solid border-transparent bg-transparent p-0 font-[inherit] inline-flex size-full shrink-0 items-center justify-center rounded-[6px] text-[var(--z-fg-secondary)] cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out hover:enabled:bg-[var(--z-control-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-control-active)] active:enabled:scale-[0.95] focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-45 disabled:cursor-not-allowed',
            props.class
          )
        "
        @click="handleClick"
      >
        <ZIcon
          name="back"
          :size="resolvedIconSize"
          class="transition-transform duration-150 ease-out group-hover:enabled:-translate-x-[1.5px] motion-reduce:transition-none"
        />
      </button>
    </ZTooltip>
  </span>
</template>
