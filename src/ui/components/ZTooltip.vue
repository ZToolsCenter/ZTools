<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type HTMLAttributes } from 'vue'
import {
  Primitive,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipRoot,
  TooltipTrigger,
  injectTooltipProviderContext
} from 'reka-ui'
import { useDialogWindowContext } from '../composables/useDialogWindowContext'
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

const dialogContext = useDialogWindowContext()
const isChildWindowMode = computed(() =>
  Boolean(
    dialogContext?.isChildWindow.value &&
    dialogContext.portalContainer.value &&
    dialogContext.targetWindow.value &&
    dialogContext.targetDocument.value
  )
)

const isTooltipDisabled = computed(() => props.disabled || !props.content.trim())
const fallbackDelayDuration = computed(() => props.delayDuration ?? 320)

const skipExitAnimation = ref(false)
const localOpen = ref(false)
const localTooltipRef = ref<HTMLElement | null>(null)
const localTooltipStyle = ref<Record<string, string>>({ visibility: 'hidden' })
let activeTriggerEl: HTMLElement | null = null
let openTimer: ReturnType<typeof setTimeout> | null = null
let cleanupLocalListeners: (() => void) | null = null

/**
 * 取消挂起的子窗悬停提示延迟定时器。
 *
 * @returns 无返回值。
 */
function clearOpenTimer(): void {
  if (openTimer !== null) {
    clearTimeout(openTimer)
    openTimer = null
  }
}

/**
 * 释放子窗提示打开期间绑定的滚动与 ESC 清理监听。
 *
 * @returns 无返回值。
 */
function releaseLocalListeners(): void {
  cleanupLocalListeners?.()
  cleanupLocalListeners = null
}

/**
 * 立即关闭子窗内的局部提示气泡。
 *
 * @returns 无返回值。
 */
function closeLocalTooltip(): void {
  clearOpenTimer()
  releaseLocalListeners()
  localOpen.value = false
  localTooltipStyle.value = { visibility: 'hidden' }
}

/**
 * 按触发元素在子窗视口中的边界计算提示气泡位置，并在贴边溢出时自动翻转与限位。
 *
 * @returns 无返回值。
 */
function updateLocalTooltipPosition(): void {
  const trigger = activeTriggerEl
  const tip = localTooltipRef.value
  const childWin = dialogContext?.targetWindow.value
  if (!trigger || !tip || !childWin) return

  const rect = trigger.getBoundingClientRect()
  const tipRect = tip.getBoundingClientRect()
  const vw = childWin.innerWidth
  const vh = childWin.innerHeight
  const pad = 8
  const offset = props.sideOffset

  // 按首选方向判断可用空间，不足时翻转到对侧。
  let side = props.side
  if (
    side === 'top' &&
    rect.top - offset - tipRect.height < pad &&
    rect.bottom + offset + tipRect.height <= vh - pad
  ) {
    side = 'bottom'
  } else if (
    side === 'bottom' &&
    rect.bottom + offset + tipRect.height > vh - pad &&
    rect.top - offset - tipRect.height >= pad
  ) {
    side = 'top'
  } else if (
    side === 'left' &&
    rect.left - offset - tipRect.width < pad &&
    rect.right + offset + tipRect.width <= vw - pad
  ) {
    side = 'right'
  } else if (
    side === 'right' &&
    rect.right + offset + tipRect.width > vw - pad &&
    rect.left - offset - tipRect.width >= pad
  ) {
    side = 'left'
  }

  let left = rect.left + (rect.width - tipRect.width) / 2
  let top = rect.top - tipRect.height - offset

  if (side === 'top' || side === 'bottom') {
    top = side === 'top' ? rect.top - tipRect.height - offset : rect.bottom + offset
    if (props.align === 'start') left = rect.left
    else if (props.align === 'end') left = rect.right - tipRect.width
    else left = rect.left + (rect.width - tipRect.width) / 2
  } else {
    left = side === 'left' ? rect.left - tipRect.width - offset : rect.right + offset
    if (props.align === 'start') top = rect.top
    else if (props.align === 'end') top = rect.bottom - tipRect.height
    else top = rect.top + (rect.height - tipRect.height) / 2
  }

  const clampedLeft = Math.max(
    pad,
    Math.min(Math.round(left), Math.max(pad, Math.floor(vw - pad - tipRect.width)))
  )
  const clampedTop = Math.max(
    pad,
    Math.min(Math.round(top), Math.max(pad, Math.floor(vh - pad - tipRect.height)))
  )
  localTooltipStyle.value = {
    left: `${clampedLeft}px`,
    top: `${clampedTop}px`,
    visibility: 'visible'
  }
}

/**
 * 立即在独立子窗内显示局部提示气泡并绑定滚动/失焦/ESC 自动收起监听。
 *
 * @param trigger 触发提示的 DOM 元素。
 * @returns 无返回值。
 */
function showLocalTooltip(trigger: HTMLElement): void {
  const childWin = dialogContext?.targetWindow.value
  const childDoc = dialogContext?.targetDocument.value
  if (isTooltipDisabled.value || !childWin || !childDoc || !dialogContext) return

  activeTriggerEl = trigger
  localTooltipStyle.value = { visibility: 'hidden', left: '0px', top: '0px' }
  localOpen.value = true

  releaseLocalListeners()
  const unregisterOverlay = dialogContext.registerOverlay(() => {
    if (!localOpen.value) return false
    closeLocalTooltip()
    return true
  })
  const handleDismiss = (): void => {
    closeLocalTooltip()
  }
  childDoc.addEventListener('scroll', handleDismiss, true)
  childWin.addEventListener('blur', handleDismiss)
  cleanupLocalListeners = () => {
    unregisterOverlay()
    childDoc.removeEventListener('scroll', handleDismiss, true)
    childWin.removeEventListener('blur', handleDismiss)
  }

  void nextTick(() => {
    if (!localOpen.value) return
    updateLocalTooltipPosition()
  })
}

/**
 * 跨文档检测目标是否为元素节点，避免跨 window 的 instanceof HTMLElement 误判为 false。
 *
 * @param target 事件目标候选值。
 * @returns 为元素节点时返回 HTMLElement，否则返回 null。
 */
function asElementNode(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== 'object') return null
  return (target as Partial<Node>).nodeType === 1 ? (target as HTMLElement) : null
}

/**
 * 子窗内指针移入触发器时按延迟时间排程显示提示。
 *
 * @param event 指针移入事件。
 * @returns 无返回值。
 */
function handleLocalPointerEnter(event: PointerEvent): void {
  if (isTooltipDisabled.value || event.pointerType === 'touch') return
  const trigger = asElementNode(event.currentTarget)
  if (!trigger) return
  clearOpenTimer()
  openTimer = setTimeout(() => {
    openTimer = null
    showLocalTooltip(trigger)
  }, fallbackDelayDuration.value)
}

/**
 * 子窗内仅响应键盘聚焦（:focus-visible）显示提示，避免程序回焦误弹。
 *
 * @param event 聚焦事件。
 * @returns 无返回值。
 */
function handleLocalFocusIn(event: FocusEvent): void {
  if (isTooltipDisabled.value) return
  const trigger = asElementNode(event.currentTarget)
  if (!trigger) return
  try {
    if (!trigger.matches(':focus-visible')) return
  } catch {
    return
  }
  clearOpenTimer()
  showLocalTooltip(trigger)
}

watch(isTooltipDisabled, (disabled) => {
  if (disabled && localOpen.value) closeLocalTooltip()
})

onBeforeUnmount(() => {
  closeLocalTooltip()
})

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
    'pointer-events-none z-[30020] max-w-[260px] rounded-[7px] border border-solid border-[var(--z-control-border)] bg-[var(--z-tooltip-bg)] px-2.5 py-1 font-sans text-[12px] font-medium leading-snug text-[var(--z-fg)] shadow-[var(--z-shadow-popover)] select-none data-[state=delayed-open]:animate-[z-tooltip-in_0.13s_cubic-bezier(0.22,1,0.36,1)] data-[state=instant-open]:animate-[z-tooltip-in_0.1s_cubic-bezier(0.22,1,0.36,1)] data-[state=closed]:animate-[z-tooltip-out_0.09s_ease-in] motion-reduce:animate-none',
    props.contentClass
  )
)
</script>

<template>
  <template v-if="isChildWindowMode">
    <span
      v-if="wrapTrigger"
      class="inline-flex shrink-0"
      @pointerenter="handleLocalPointerEnter"
      @pointerleave="closeLocalTooltip"
      @pointerdown="closeLocalTooltip"
      @focusin="handleLocalFocusIn"
      @focusout="closeLocalTooltip"
    >
      <slot />
    </span>
    <Primitive
      v-else
      as-child
      @pointerenter="handleLocalPointerEnter"
      @pointerleave="closeLocalTooltip"
      @pointerdown="closeLocalTooltip"
      @focusin="handleLocalFocusIn"
      @focusout="closeLocalTooltip"
    >
      <slot />
    </Primitive>
    <Teleport
      v-if="localOpen && dialogContext?.portalContainer.value"
      :to="dialogContext.portalContainer.value"
    >
      <div
        ref="localTooltipRef"
        role="tooltip"
        data-state="instant-open"
        :style="localTooltipStyle"
        :class="cn('fixed', contentClasses)"
      >
        {{ content }}
      </div>
    </Teleport>
  </template>

  <TooltipRoot
    v-else-if="hasAncestorProvider"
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
