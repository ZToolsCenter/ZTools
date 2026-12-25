<script setup lang="ts">
import { onBeforeUnmount, type Component, type HTMLAttributes } from 'vue'
import { TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { cn } from '../utils/cn'

export type ZTabBadgeTone = 'default' | 'danger' | 'accent'

export interface ZTabItem {
  value: string
  label: string
  icon?: Component
  badge?: string | number
  badgeTone?: ZTabBadgeTone
  disabled?: boolean
  testId?: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    items: ZTabItem[]
    size?: 'sm' | 'md'
    ariaLabel?: string
    activationMode?: 'automatic' | 'manual'
    class?: HTMLAttributes['class']
  }>(),
  {
    size: 'md',
    activationMode: 'manual'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

let suppressNextClickValue: string | null = null
let clearSuppressTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 清理延迟重置指针/键盘点击抑制状态的定时器。
 *
 * @returns 无返回值。
 */
function clearSuppressResetTimer(): void {
  // 防止重复排队多个清零回调干扰下一次交互。
  if (!clearSuppressTimer) return
  clearTimeout(clearSuppressTimer)
  clearSuppressTimer = null
}

/**
 * 在当前事件循环结束后解除 click 抑制标记，覆盖拖离按钮等无 click 场景。
 *
 * @returns 无返回值。
 */
function scheduleSuppressClear(): void {
  // 留出同一次释放序列中 click 消费标记的窗口，再复位状态。
  clearSuppressResetTimer()
  clearSuppressTimer = setTimeout(() => {
    suppressNextClickValue = null
    clearSuppressTimer = null
  }, 0)
}

/**
 * 同步当前激活的分段标签值。
 *
 * @param val 选中的标签键值。
 * @returns 无返回值。
 */
function handleUpdate(val: string | number): void {
  // 统一转为字符串键值，跳过与当前值相同的重复派发。
  const nextValue = String(val)
  if (nextValue === props.modelValue) return
  emit('update:modelValue', nextValue)
}

/**
 * 记录本次主按钮按下已交由 Reka UI 触发切换，阻止松手后的 click 重复派发。
 *
 * @param item 被按下的标签项配置。
 * @param event 鼠标按下事件。
 * @returns 无返回值。
 */
function handleTabMouseDown(item: ZTabItem, event: MouseEvent): void {
  // 与 Reka UI TabsTrigger 的 mousedown 判定保持一致，仅在有效左键按下时标记抑制。
  if (item.disabled || event.button !== 0 || event.ctrlKey) return
  clearSuppressResetTimer()
  suppressNextClickValue = item.value
  window.addEventListener('mouseup', scheduleSuppressClear, { once: true })
}

/**
 * 记录 Enter 与 Space 键盘激活已由 Reka UI 处理，避免原生按钮随后合成的 click 二次派发。
 *
 * @param item 当前聚焦的标签项配置。
 * @param event 键盘按下事件。
 * @returns 无返回值。
 */
function handleTabKeyDown(item: ZTabItem, event: KeyboardEvent): void {
  // 仅拦截会由 Reka UI 同步激活且触发原生 click 的两个按键。
  if (item.disabled || (event.key !== 'Enter' && event.key !== ' ')) return
  clearSuppressResetTimer()
  suppressNextClickValue = item.value
  window.addEventListener('keyup', scheduleSuppressClear, { once: true })
}

/**
 * 兜底处理纯脚本触发的原生 click 事件，同时屏蔽已被 mousedown 或键盘激活处理过的点击。
 *
 * @param item 被点击的标签项配置。
 * @returns 无返回值。
 */
function handleTabClick(item: ZTabItem): void {
  // 若同一次交互已由 Reka UI 在 mousedown/keydown 中派发，消费标记后直接返回避免重复触发确认弹窗。
  if (suppressNextClickValue === item.value) {
    suppressNextClickValue = null
    clearSuppressResetTimer()
    return
  }
  if (item.disabled || props.modelValue === item.value) return
  emit('update:modelValue', item.value)
}

onBeforeUnmount(() => {
  // 卸载时清理残余监听与定时器，避免悬挂引用。
  clearSuppressResetTimer()
  window.removeEventListener('mouseup', scheduleSuppressClear)
  window.removeEventListener('keyup', scheduleSuppressClear)
})

/**
 * 计算分段标签计数徽标的语义样式。
 *
 * @param item 标签项配置。
 * @returns 徽标对应的样式类字符串。
 */
function getBadgeClasses(item: ZTabItem): string {
  // danger 与 accent 徽标优先保持醒目语义，其余随当前激活态微调对比度。
  if (item.badgeTone === 'danger') {
    return 'bg-[var(--z-danger)] font-semibold text-white'
  }
  if (item.badgeTone === 'accent') {
    return 'bg-[var(--z-accent-solid)] font-semibold text-[var(--z-accent-solid-fg)]'
  }
  return props.modelValue === item.value
    ? 'bg-[color-mix(in_srgb,var(--z-fg)_10%,transparent)] font-medium text-[var(--z-fg)]'
    : 'bg-[color-mix(in_srgb,var(--z-fg)_6%,transparent)] font-medium text-[var(--z-fg-secondary)]'
}
</script>

<template>
  <TabsRoot
    :model-value="modelValue"
    :activation-mode="activationMode"
    @update:model-value="handleUpdate"
  >
    <TabsList
      :aria-label="ariaLabel"
      :class="
        cn(
          'inline-flex items-center gap-[3px] rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] p-[3px] shadow-[inset_0_1px_1px_rgba(0,0,0,0.03)]',
          props.class
        )
      "
    >
      <TabsTrigger
        v-for="item in items"
        :key="item.value"
        :value="item.value"
        :disabled="item.disabled"
        :data-testid="item.testId"
        :class="
          cn(
            'tab-btn appearance-none border border-solid border-transparent bg-transparent font-[inherit] inline-flex items-center justify-center gap-1.5 rounded-[6px] font-medium text-[var(--z-fg-secondary)] select-none cursor-pointer outline-none transition-[background-color,border-color,color,box-shadow] duration-150 hover:text-[var(--z-fg)] hover:bg-[var(--z-hover)] data-[state=active]:bg-[var(--z-selection-bg)] data-[state=active]:text-[var(--z-fg)] data-[state=active]:font-semibold data-[state=active]:shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_1px_2px_rgba(0,0,0,0.06)] dark:data-[state=active]:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_1px_2px_rgba(0,0,0,0.18)] hover:data-[state=active]:bg-[var(--z-selection-bg)] disabled:opacity-45 disabled:pointer-events-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]',
            modelValue === item.value && 'active',
            size === 'sm' ? 'h-[26px] px-2.5 text-[12px]' : 'h-[29px] px-3 text-[12.5px]'
          )
        "
        @mousedown="handleTabMouseDown(item, $event)"
        @keydown="handleTabKeyDown(item, $event)"
        @click="handleTabClick(item)"
      >
        <component :is="item.icon" v-if="item.icon" class="size-3.5 shrink-0" />
        <span>{{ item.label }}</span>
        <span
          v-if="item.badge !== undefined && item.badge !== ''"
          :class="
            cn(
              'tab-count ml-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-px font-mono text-[10.5px] tabular-nums transition-colors duration-150',
              getBadgeClasses(item)
            )
          "
        >
          {{ item.badge }}
        </span>
      </TabsTrigger>
    </TabsList>
  </TabsRoot>
</template>
