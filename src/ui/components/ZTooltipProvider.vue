<script setup lang="ts">
import { TooltipProvider } from 'reka-ui'

withDefaults(
  defineProps<{
    /** 首次悬停出现提示的延迟时间（毫秒）。 */
    delayDuration?: number
    /** 连续在多个带提示的控件间移动时跳过延迟的时间窗口（毫秒）。 */
    skipDelayDuration?: number
    /** 禁止指针移入浮层保持常显，确保提示移开即收起。 */
    disableHoverableContent?: boolean
    /** 仅键盘焦点（:focus-visible）触发提示，避免程序回焦时误弹。 */
    ignoreNonKeyboardFocus?: boolean
  }>(),
  {
    delayDuration: 320,
    skipDelayDuration: 150,
    disableHoverableContent: true,
    ignoreNonKeyboardFocus: true
  }
)
</script>

<template>
  <TooltipProvider
    :delay-duration="delayDuration"
    :skip-delay-duration="skipDelayDuration"
    :disable-hoverable-content="disableHoverableContent"
    :ignore-non-keyboard-focus="ignoreNonKeyboardFocus"
  >
    <slot />
  </TooltipProvider>
</template>
