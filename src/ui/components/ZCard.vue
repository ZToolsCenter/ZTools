<script setup lang="ts">
import { computed, useAttrs, type HTMLAttributes } from 'vue'
import { zCardVariants, type ZCardPadding } from '../styles/variants'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    hoverable?: boolean
    clickable?: boolean
    padding?: ZCardPadding
    class?: HTMLAttributes['class']
  }>(),
  {
    hoverable: false,
    clickable: false,
    padding: 'md'
  }
)

const attrs = useAttrs()

// 保留调用方显式传入的 role / tabindex（如 role="article"），未传时为 clickable 卡片自动补齐无障碍按钮语义。
const resolvedRole = computed(() =>
  attrs.role !== undefined ? (attrs.role as string) : props.clickable ? 'button' : undefined
)
const resolvedTabindex = computed(() =>
  attrs.tabindex !== undefined
    ? (attrs.tabindex as number | string)
    : props.clickable
      ? 0
      : undefined
)

/**
 * 判断键盘事件是否源自卡片内部嵌套的可交互子元素，避免劫持子按钮或输入框的原生按键行为。
 *
 * @param target 事件触发目标节点。
 * @param currentTarget 卡片根容器节点。
 * @returns 命中嵌套可交互后代时返回 true。
 */
function isNestedInteractiveTarget(
  target: EventTarget | null,
  currentTarget: HTMLElement
): boolean {
  // 焦点直接落在卡片根节点自身时放行卡片级激活。
  if (!(target instanceof Element) || target === currentTarget) return false
  const interactiveAncestor = target.closest(
    'button, a[href], input, select, textarea, summary, [contenteditable="true"], [contenteditable=""], [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"], [role="tab"], [tabindex]:not([tabindex="-1"])'
  )
  return Boolean(interactiveAncestor && interactiveAncestor !== currentTarget)
}

/**
 * 在可点击卡片自身聚焦时响应 Enter 与 Space 键激活，同时保持根元素为 div 以避免嵌套 button 非法结构。
 *
 * @param event 原生键盘按下事件。
 * @returns 无返回值。
 */
function handleKeydown(event: KeyboardEvent): void {
  // 非可点击卡片或非激活键直接放行。
  if (!props.clickable || (event.key !== 'Enter' && event.key !== ' ')) return
  const currentTarget = event.currentTarget
  if (!(currentTarget instanceof HTMLElement)) return
  // 子按钮或输入控件聚焦时不拦截，防止重复触发或阻断子操作。
  if (isNestedInteractiveTarget(event.target, currentTarget)) return
  // 阻止空格滚屏与长按连发，统一委托原生 click 派发给绑定的点击监听器。
  event.preventDefault()
  if (event.repeat) return
  currentTarget.click()
}
</script>

<template>
  <div
    :role="resolvedRole"
    :tabindex="resolvedTabindex"
    :class="cn(zCardVariants({ padding, hoverable, clickable }), props.class)"
    @keydown="handleKeydown"
  >
    <slot />
  </div>
</template>
