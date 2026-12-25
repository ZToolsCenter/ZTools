<script setup lang="ts">
import { computed, useSlots, type HTMLAttributes } from 'vue'
import ZIcon from './ZIcon.vue'
import { cn } from '../utils/cn'

export type ZAlertTone = 'info' | 'warning' | 'danger' | 'success'

const props = withDefaults(
  defineProps<{
    /** 提示语义色调。 */
    tone?: ZAlertTone
    /** 可选标题文案。 */
    title?: string
    /** 可选正文说明；也可通过默认插槽传入富文本。 */
    description?: string
    /** 紧凑模式，适合弹窗和状态条等受限空间。 */
    compact?: boolean
    /** 是否展示左侧语义图标。 */
    showIcon?: boolean
    /** 根容器附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    tone: 'info',
    compact: false,
    showIcon: true
  }
)

const slots = useSlots()

const TONE_SURFACE_CLASSES: Record<ZAlertTone, string> = {
  info: 'border-[var(--z-divider)] bg-[var(--z-control)] text-[var(--z-fg-secondary)]',
  warning: 'border-[var(--z-warning-border)] bg-[var(--z-warning-soft)] text-[var(--z-fg)]',
  danger: 'border-[var(--z-danger-border)] bg-[var(--z-danger-soft)] text-[var(--z-danger)]',
  success: 'border-[var(--z-success-border)] bg-[var(--z-success-soft)] text-[var(--z-fg)]'
}

const TONE_ICON_NAMES: Record<ZAlertTone, string> = {
  info: 'info',
  warning: 'alert-triangle',
  danger: 'alert-circle',
  success: 'check-circle'
}

const TONE_ICON_CLASSES: Record<ZAlertTone, string> = {
  info: 'text-[var(--z-fg-secondary)]',
  warning: 'text-[var(--z-warning)]',
  danger: 'text-[var(--z-danger)]',
  success: 'text-[var(--z-success)]'
}

const TONE_TITLE_CLASSES: Record<ZAlertTone, string> = {
  info: 'text-[var(--z-fg)]',
  warning: 'text-[var(--z-warning)]',
  danger: 'text-[var(--z-danger)]',
  success: 'text-[var(--z-success)]'
}

// 告警与危险提示使用 alert 角色立即播报，信息与成功使用 status 角色静默播报。
const ariaRole = computed(() =>
  props.tone === 'danger' || props.tone === 'warning' ? 'alert' : 'status'
)

const hasBody = computed(() => Boolean(props.description || slots.default))
const iconSize = computed(() => (props.compact ? 15 : 17))
</script>

<template>
  <div
    :role="ariaRole"
    :class="
      cn(
        'flex items-start border border-solid transition-colors duration-150',
        compact
          ? 'gap-2 rounded-[8px] px-3 py-2.5 text-[12px] leading-[1.5]'
          : 'gap-3 rounded-[10px] px-4 py-3 text-[12.5px] leading-[1.55]',
        TONE_SURFACE_CLASSES[tone],
        props.class
      )
    "
  >
    <span
      v-if="showIcon || $slots.icon"
      :class="
        cn('mt-[2px] inline-flex shrink-0 items-center justify-center', TONE_ICON_CLASSES[tone])
      "
    >
      <slot name="icon">
        <ZIcon :name="TONE_ICON_NAMES[tone]" :size="iconSize" :stroke-width="2" />
      </slot>
    </span>

    <div class="min-w-0 flex-1 space-y-0.5 break-words">
      <div
        v-if="title"
        :class="
          cn(
            'font-semibold leading-snug',
            compact ? 'text-[12.5px]' : 'text-[13.5px]',
            TONE_TITLE_CLASSES[tone]
          )
        "
      >
        {{ title }}
      </div>
      <div
        v-if="hasBody"
        :class="
          cn(
            title
              ? 'text-[var(--z-fg-secondary)]'
              : tone === 'danger'
                ? 'font-medium text-[var(--z-danger)]'
                : tone === 'success'
                  ? 'font-medium text-[var(--z-success)]'
                  : 'text-inherit'
          )
        "
      >
        <slot>{{ description }}</slot>
      </div>
    </div>
  </div>
</template>
