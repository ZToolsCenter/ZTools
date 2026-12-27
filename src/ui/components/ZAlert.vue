<script setup lang="ts">
import { computed, useSlots, type HTMLAttributes } from 'vue'
import {
  zAlertIconVariants,
  zAlertTitleVariants,
  zAlertVariants,
  type ZAlertTone
} from '../styles/variants'
import ZIcon from './ZIcon.vue'
import { cn } from '../utils/cn'

export type { ZAlertTone }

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

const TONE_ICON_NAMES: Record<ZAlertTone, string> = {
  info: 'info',
  accent: 'info',
  warning: 'alert-triangle',
  danger: 'alert-circle',
  success: 'check-circle'
}

// 告警与危险提示使用 alert 角色立即播报，信息与成功使用 status 角色静默播报。
const ariaRole = computed(() =>
  props.tone === 'danger' || props.tone === 'warning' ? 'alert' : 'status'
)

const hasBody = computed(() => Boolean(props.description || slots.default))
const iconSize = computed(() => (props.compact ? 15 : 17))
</script>

<template>
  <div :role="ariaRole" :class="cn(zAlertVariants({ tone, compact }), props.class)">
    <span v-if="showIcon || $slots.icon" :class="zAlertIconVariants({ tone })">
      <slot name="icon">
        <ZIcon :name="TONE_ICON_NAMES[tone]" :size="iconSize" :stroke-width="2" />
      </slot>
    </span>

    <div class="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
      <div v-if="title" :class="zAlertTitleVariants({ tone, compact })">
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
                  : tone === 'warning' && !showIcon && !$slots.icon
                    ? 'text-[color:color-mix(in_srgb,var(--z-warning)_74%,var(--z-fg))]'
                    : 'text-inherit'
          )
        "
      >
        <slot>{{ description }}</slot>
      </div>
    </div>
  </div>
</template>
