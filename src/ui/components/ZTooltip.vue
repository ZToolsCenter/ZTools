<script setup lang="ts">
import { computed, nextTick, ref, type HTMLAttributes } from 'vue'
import {
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipRoot,
  TooltipTrigger,
  injectTooltipProviderContext
} from 'reka-ui'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    /** 悬浮提示文案；为空时自动禁用提示。 */
    content?: string
    /** 浮层相对触发元素的展示方向。 */
    side?: 'top' | 'right' | 'bottom' | 'left'
    /** 浮层相对触发元素的对齐方式。 */
    align?: 'start' | 'center' | 'end'
    /** 浮层与触发元素的间距（像素）。 */
    sideOffset?: number
    /** 单点延迟覆写；未传入时沿用上层 ZTooltipProvider 配置。 */
    delayDuration?: number
    /** 是否禁用提示。 */
    disabled?: boolean
    /** 使用行内 span 包裹触发器，便于禁用态原生按钮也能正常响应悬停提示。 */
    wrapTrigger?: boolean
    /** 浮层内容区附加样式类。 */
    contentClass?: HTMLAttributes['class']
  }>(),
  {
    content: '',
    side: 'top',
    align: 'center',
    sideOffset: 6,
    disabled: false,
    wrapTrigger: false
  }
)

// 检测是否存在外层 ZTooltipProvider，存在时直接复用以共享连续移动 skip-delay。
const hasAncestorProvider = injectTooltipProviderContext(null) !== null

const isTooltipDisabled = computed(() => props.disabled || !props.content.trim())
const fallbackDelayDuration = computed(() => props.delayDuration ?? 320)

const skipExitAnimation = ref(false)

/**
 * 将宿主清理悬停时的 mouseleave 转给依赖 pointerleave 的 Reka UI。
 * @param event 触发器收到的鼠标离开事件。
 * @returns 浮层恢复正常挂载后结束的 Promise。
 */
async function handleMouseLeave(event: MouseEvent): Promise<void> {
  // 仅处理 clearWebContentsHover 约定的窗口外坐标，正常移出由 Reka UI 自行处理。
  const { clientX, clientY, currentTarget } = event
  if (clientX !== -1 || clientY !== -1 || isTooltipDisabled.value) return

  // 让触发器关闭提示、取消延迟并重置再次悬停的标志。
  currentTarget?.dispatchEvent(
    new PointerEvent('pointerleave', { pointerType: 'mouse', clientX, clientY })
  )

  // 本轮更新直接移除浮层，避免快速唤出时仍能看到退场动画。
  skipExitAnimation.value = true
  await nextTick()
  skipExitAnimation.value = false
}

const contentClasses = computed(() =>
  cn(
    'pointer-events-none z-[30020] max-w-[260px] rounded-[7px] border border-solid border-[var(--z-control-border)] bg-[var(--z-tooltip-bg)] px-2.5 py-1 font-sans text-[11.5px] font-medium leading-snug text-[var(--z-fg)] shadow-[var(--z-shadow-popover)] select-none data-[state=delayed-open]:animate-[z-tooltip-in_0.13s_cubic-bezier(0.22,1,0.36,1)] data-[state=instant-open]:animate-[z-tooltip-in_0.1s_cubic-bezier(0.22,1,0.36,1)] data-[state=closed]:animate-[z-tooltip-out_0.09s_ease-in] motion-reduce:animate-none',
    props.contentClass
  )
)
</script>

<template>
  <TooltipRoot
    v-if="hasAncestorProvider"
    :delay-duration="delayDuration"
    :disabled="isTooltipDisabled"
  >
    <TooltipTrigger
      v-if="wrapTrigger"
      as="span"
      class="inline-flex shrink-0"
      @mouseleave="handleMouseLeave"
    >
      <slot />
    </TooltipTrigger>
    <TooltipTrigger v-else as-child @mouseleave="handleMouseLeave">
      <slot />
    </TooltipTrigger>
    <TooltipPortal v-if="!skipExitAnimation">
      <TooltipContent
        :side="side"
        :align="align"
        :side-offset="sideOffset"
        :collision-padding="8"
        :class="contentClasses"
      >
        {{ content }}
      </TooltipContent>
    </TooltipPortal>
  </TooltipRoot>

  <TooltipProvider
    v-else
    :delay-duration="fallbackDelayDuration"
    :skip-delay-duration="150"
    disable-hoverable-content
    ignore-non-keyboard-focus
  >
    <TooltipRoot :disabled="isTooltipDisabled">
      <TooltipTrigger
        v-if="wrapTrigger"
        as="span"
        class="inline-flex shrink-0"
        @mouseleave="handleMouseLeave"
      >
        <slot />
      </TooltipTrigger>
      <TooltipTrigger v-else as-child @mouseleave="handleMouseLeave">
        <slot />
      </TooltipTrigger>
      <TooltipPortal v-if="!skipExitAnimation">
        <TooltipContent
          :side="side"
          :align="align"
          :side-offset="sideOffset"
          :collision-padding="8"
          :class="contentClasses"
        >
          {{ content }}
        </TooltipContent>
      </TooltipPortal>
    </TooltipRoot>
  </TooltipProvider>
</template>
