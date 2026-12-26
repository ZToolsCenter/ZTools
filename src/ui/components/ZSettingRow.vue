<script setup lang="ts">
import { computed, useAttrs, type HTMLAttributes } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import { zCardVariants } from '../styles/variants'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    label?: string
    labelClass?: HTMLAttributes['class']
    description?: string
    vertical?: boolean
    clickable?: boolean
    chevron?: boolean
    /** 是否以独立 L1 玻璃卡片外观渲染（用于多列呼吸间距网格中的进入子页卡片，如插件市场分类与插件卡片）。 */
    card?: boolean
    class?: HTMLAttributes['class']
  }>(),
  {
    vertical: false,
    clickable: false,
    chevron: false,
    card: false
  }
)

const attrs = useAttrs()

// 保留外部显式传入的 role / tabindex，可点击行默认提供按钮无障碍语义与键盘聚焦入口。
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
 * 判断键盘事件是否源自设置行内部嵌套的可交互控件，避免劫持行内按钮或开关的按键交互。
 *
 * @param target 事件触发目标节点。
 * @param currentTarget 设置行根容器节点。
 * @returns 命中嵌套可交互后代时返回 true。
 */
function isNestedInteractiveTarget(
  target: EventTarget | null,
  currentTarget: HTMLElement
): boolean {
  // 焦点位于设置行自身时允许行级键盘激活。
  if (!(target instanceof Element) || target === currentTarget) return false
  const interactiveAncestor = target.closest(
    'button, a[href], input, select, textarea, summary, [contenteditable="true"], [contenteditable=""], [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"], [role="tab"], [tabindex]:not([tabindex="-1"])'
  )
  return Boolean(interactiveAncestor && interactiveAncestor !== currentTarget)
}

/**
 * 在可点击设置行聚焦时响应 Enter 与 Space 键触发点击，采用内嵌焦点环兼容 ZSettingGroup 圆角裁切且不产生按压缩放。
 *
 * @param event 原生键盘按下事件。
 * @returns 无返回值。
 */
function handleKeydown(event: KeyboardEvent): void {
  // 非可点击行或非激活键直接跳过。
  if (!props.clickable || (event.key !== 'Enter' && event.key !== ' ')) return
  const currentTarget = event.currentTarget
  if (!(currentTarget instanceof HTMLElement)) return
  // 行内嵌套控件聚焦时不拦截。
  if (isNestedInteractiveTarget(event.target, currentTarget)) return
  // 阻止空格滚屏与长按连发，统一走原生 click 触发监听器。
  event.preventDefault()
  if (event.repeat) return
  currentTarget.click()
}
</script>

<template>
  <div
    :role="resolvedRole"
    :tabindex="resolvedTabindex"
    :class="
      cn(
        card
          ? cn(
              zCardVariants({ padding: 'none', clickable }),
              'setting-item min-w-0 px-4 py-3 min-h-[46px]',
              clickable && 'group'
            )
          : cn(
              'setting-item min-w-0 px-4 py-3 min-h-[46px] transition-[background-color,box-shadow] duration-150',
              clickable &&
                'group cursor-pointer select-none outline-none hover:bg-[var(--z-hover)] active:bg-[var(--z-active)] focus-ring:shadow-[inset_0_0_0_2px_var(--z-accent)]'
            ),
        vertical
          ? 'flex flex-col justify-center gap-2'
          : 'flex items-center justify-between gap-3.5',
        props.class
      )
    "
    @keydown="handleKeydown"
  >
    <div :class="cn('min-w-0 flex-1', $slots.leading && 'flex items-center gap-3')">
      <div v-if="$slots.leading" class="shrink-0">
        <slot name="leading" />
      </div>
      <div class="min-w-0 flex-1">
        <div v-if="$slots.title || label || $slots.badge" class="flex min-w-0 items-center gap-2">
          <slot name="title">
            <span
              v-if="label"
              :class="cn('text-[13px] font-medium text-[var(--z-fg)] leading-snug', labelClass)"
            >
              {{ label }}
            </span>
          </slot>
          <slot name="badge" />
        </div>
        <div
          v-if="$slots.description"
          class="mt-0.5 min-w-0 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]"
        >
          <slot name="description" />
        </div>
        <p
          v-else-if="description"
          class="m-0 text-[11.5px] text-[var(--z-fg-secondary)] mt-0.5 leading-[1.4]"
        >
          {{ description }}
        </p>
      </div>
    </div>
    <div
      v-if="$slots.default || chevron"
      :class="cn('shrink-0 flex items-center gap-1.5', vertical && 'w-full')"
    >
      <slot />
      <ChevronRight
        v-if="chevron"
        class="size-4 shrink-0 text-[var(--z-fg-secondary)] transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
        aria-hidden="true"
      />
    </div>
  </div>
</template>
