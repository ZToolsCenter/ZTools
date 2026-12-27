<script setup lang="ts">
import { computed, nextTick, type HTMLAttributes } from 'vue'
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle
} from 'reka-ui'
import { cn } from '../utils/cn'
import ZButton, { type ZButtonVariant } from './ZButton.vue'

export type ZConfirmTone = 'info' | 'warning' | 'danger' | 'success'

const props = withDefaults(
  defineProps<{
    open?: boolean
    title?: string
    message?: string
    tone?: ZConfirmTone
    confirmText?: string
    cancelText?: string
    loading?: boolean
    showCancel?: boolean
    closeOnEscape?: boolean
    onEscapeKeyDown?: (event: KeyboardEvent) => void
    class?: HTMLAttributes['class']
    overlayClass?: HTMLAttributes['class']
  }>(),
  {
    open: false,
    title: '确认操作',
    message: '',
    tone: 'warning',
    confirmText: '确认',
    cancelText: '取消',
    loading: false,
    showCancel: true,
    closeOnEscape: true
  }
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: []
  cancel: []
}>()

const actionConfig = computed<{
  variant: ZButtonVariant
  buttonClass: string
}>(() => {
  // 按确认语义映射实心主按钮样式与兼容测试选择器的语义类名。
  switch (props.tone) {
    case 'danger':
      return {
        variant: 'danger-solid',
        buttonClass: 'btn-danger'
      }
    case 'warning':
      return {
        variant: 'warning-solid',
        buttonClass: 'btn-warning'
      }
    default:
      return {
        variant: 'solid',
        buttonClass: 'btn-primary'
      }
  }
})

/**
 * 同步 Reka UI AlertDialog 的受控开关状态，取消关闭时派发取消事件。
 *
 * @param next 弹窗新开启状态。
 * @returns 无返回值。
 */
function handleOpenChange(next: boolean): void {
  // 异步提交中禁止外部关闭，避免中断正在执行的确认操作。
  if (!next && props.loading) return
  emit('update:open', next)
  if (!next) emit('cancel')
}

/**
 * 处理确认按钮点击并向调用方派发 confirm 事件。
 *
 * @returns 无返回值。
 */
function handleConfirm(): void {
  // 加载态下忽略重复点击，交由父级决定立即关闭或进入 loading。
  if (props.loading) return
  emit('confirm')
}

/**
 * 响应 ESC 按键事件，支持外部自定义拦截以接入插件 ESC 栈。
 *
 * @param event Reka UI 键盘事件。
 * @returns 无返回值。
 */
function handleEscapeKeyDown(event: KeyboardEvent): void {
  // 优先执行外部拦截逻辑，加载中或禁用 ESC 关闭时阻止默认关闭。
  props.onEscapeKeyDown?.(event)
  if (!props.closeOnEscape || props.loading) {
    event.preventDefault()
  }
}

/**
 * 确认弹窗打开时将初始焦点落到对话框容器本身，避免鼠标触发时取消按钮默认出现焦点环，
 * 同时保持 Tab / Enter / Escape 键盘无障碍导航正常。
 *
 * @param event Reka UI 打开自动聚焦事件。
 * @returns 无返回值。
 */
function handleOpenAutoFocus(event: Event): void {
  // 拦截默认自动聚焦，并在 Reka AlertDialogContent 内部 nextTick 聚焦取消按钮之后将焦点收回容器本身。
  const content = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (!content) return
  event.preventDefault()
  content.focus({ preventScroll: true })
  void nextTick()
    .then(() => nextTick())
    .then(() => {
      if (props.open && content.isConnected) {
        content.focus({ preventScroll: true })
      }
    })
}
</script>

<template>
  <AlertDialogRoot :open="open" @update:open="handleOpenChange">
    <AlertDialogPortal>
      <AlertDialogOverlay
        :class="
          cn(
            'fixed inset-0 z-[30000] bg-[var(--z-dialog-overlay)] motion-safe:data-[state=open]:animate-[z-dialog-overlay-in_0.15s_ease-out_forwards] motion-safe:data-[state=closed]:animate-[z-dialog-overlay-out_0.12s_ease-in_forwards]',
            overlayClass
          )
        "
      />
      <AlertDialogContent
        v-bind="!message ? { 'aria-describedby': undefined } : {}"
        :class="
          cn(
            'fixed left-1/2 top-1/2 z-[30001] -translate-x-1/2 -translate-y-1/2 w-[calc(100vw-2.5rem)] max-w-[420px] max-h-[85vh] overflow-x-hidden overflow-y-auto grid grid-cols-[minmax(0,1fr)] gap-4 rounded-[12px] border border-solid border-[var(--z-dialog-border)] bg-[var(--z-dialog-bg)] z-dialog-glass p-6 font-sans text-[var(--z-fg)] shadow-[var(--z-shadow-dialog)] outline-none will-change-[opacity,transform] motion-safe:data-[state=open]:animate-[z-dialog-in_0.16s_cubic-bezier(0.22,1,0.36,1)_forwards] motion-safe:data-[state=closed]:animate-[z-dialog-out_0.12s_ease-in_forwards]',
            props.class
          )
        "
        @escape-key-down="handleEscapeKeyDown"
        @open-auto-focus="handleOpenAutoFocus"
      >
        <div class="flex min-w-0 flex-col gap-2 text-left">
          <AlertDialogTitle
            class="m-0 min-w-0 text-[16px] font-semibold leading-snug tracking-[-0.015em] text-[var(--z-fg)] [overflow-wrap:anywhere]"
          >
            {{ title }}
          </AlertDialogTitle>
          <AlertDialogDescription
            v-if="message"
            class="dialog-message m-0 min-w-0 text-[13.5px] leading-relaxed text-[var(--z-fg-secondary)] whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {{ message }}
          </AlertDialogDescription>
        </div>

        <div v-if="$slots.default" class="min-w-0 pt-0.5">
          <slot />
        </div>

        <div
          class="dialog-footer min-w-0 flex flex-row flex-wrap items-center justify-end gap-2 mt-1"
        >
          <AlertDialogCancel v-if="showCancel" as-child>
            <ZButton
              variant="default"
              size="md"
              class="btn-secondary min-w-[72px]"
              :disabled="loading"
            >
              {{ cancelText }}
            </ZButton>
          </AlertDialogCancel>
          <ZButton
            :variant="actionConfig.variant"
            size="md"
            :class="[actionConfig.buttonClass, 'min-w-[72px]']"
            data-confirm-action
            :loading="loading"
            @click="handleConfirm"
          >
            {{ confirmText }}
          </ZButton>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
