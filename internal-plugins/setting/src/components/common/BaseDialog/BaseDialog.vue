<script setup lang="ts">
import { ZDialog } from '@ui'
import { useEscapeHandler } from '@/composables'

interface Props {
  visible: boolean
  forceInPage?: boolean
  title?: string
  maxWidth?: string
  closeOnOverlay?: boolean
  closeOnEscape?: boolean
  showHeader?: boolean
  showClose?: boolean
  divided?: boolean
  compact?: boolean
  fullBleed?: boolean
  subtitle?: string
}

const props = withDefaults(defineProps<Props>(), {
  title: '',
  closeOnOverlay: true,
  closeOnEscape: true,
  showHeader: true,
  showClose: true,
  divided: false,
  compact: false,
  fullBleed: false,
  subtitle: ''
})

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'close'): void
}>()

/**
 * 关闭弹窗并通知父级更新 visible 状态。
 *
 * @returns 无返回值。
 */
function close(): void {
  // 先派发 close 通知，再同步受控 visible 状态。
  emit('close')
  emit('update:visible', false)
}

/**
 * 拦截 Reka UI 自带 ESC，交由插件统一 ESC 栈按优先级处理。
 *
 * @param event Reka UI 键盘事件。
 * @returns 无返回值。
 */
function handleEscapeKeyDown(event: KeyboardEvent): void {
  // 阻止 Reka UI 直接关闭，确保由插件统一栈决定关闭顺序。
  event.preventDefault()
}

/**
 * 处理弹窗 ESC：关闭可关闭弹窗，否则仅消费事件避免宿主退出插件。
 *
 * @param _event 当前键盘事件。
 * @returns 已消费 ESC 事件。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  // 允许 ESC 关闭时立即收起，否则仍返回 true 消费按键。
  if (props.closeOnEscape) close()
  return true
}

// 弹窗优先级高于详情面板，保证嵌套弹窗先关闭。
useEscapeHandler(handleEscape, { enabled: () => props.visible, priority: 300 })
</script>

<template>
  <ZDialog
    :open="visible"
    :force-in-page="forceInPage"
    :title="title"
    :description="subtitle"
    :width="maxWidth"
    :show-header="showHeader"
    :show-close="showClose && showHeader && !fullBleed"
    :divided="divided"
    :compact="compact"
    :full-bleed="fullBleed"
    :close-on-overlay="closeOnOverlay"
    :close-on-escape="closeOnEscape"
    :on-escape-key-down="handleEscapeKeyDown"
    overlay-class="dialog-overlay"
    class="dialog-container"
    :class="{
      'dialog-container-compact': compact && !fullBleed,
      'dialog-container-full-bleed': fullBleed
    }"
    body-class="dialog-content"
    footer-class="dialog-footer"
    @close="close"
  >
    <template v-if="$slots.icon" #icon>
      <slot name="icon" />
    </template>
    <template v-if="$slots.header" #header>
      <slot name="header" />
    </template>
    <slot />
    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </ZDialog>
</template>
