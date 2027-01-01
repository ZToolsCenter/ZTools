<script setup lang="ts">
import { computed, nextTick, ref, useId, watch, type HTMLAttributes } from 'vue'
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle
} from 'reka-ui'
import { X } from 'lucide-vue-next'
import { useSettingDialogWindow } from '../composables/useSettingDialogWindow'
import { cn } from '../utils/cn'
import ZButton, { type ZButtonVariant } from './ZButton.vue'

export type ZConfirmTone = 'info' | 'warning' | 'danger' | 'success'

const props = withDefaults(
  defineProps<{
    open?: boolean
    title?: string
    message?: string
    tone?: ZConfirmTone
    /** 渲染形态：modal 为页内模态浮层，window 为独立无框原生子窗。 */
    variant?: 'modal' | 'window'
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
    variant: 'modal',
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

const titleId = useId()
const descriptionId = useId()
const windowDialogRef = ref<HTMLElement | null>(null)
const windowHeaderRef = ref<HTMLElement | null>(null)
const windowBodyRef = ref<HTMLElement | null>(null)
const windowBodyInnerRef = ref<HTMLElement | null>(null)
const windowFooterRef = ref<HTMLElement | null>(null)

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
 * @param forced 原生窗口已无法继续使用时为 true。
 * @returns 无返回值。
 */
function handleOpenChange(next: boolean, forced = false): void {
  // 异步提交中锁定主动取消，窗口被系统销毁后仍需同步可见状态。
  if (!next && props.loading && !forced) return
  emit('update:open', next)
  if (!next) emit('cancel')
}

/**
 * 处理确认按钮点击并向调用方派发 confirm 事件。
 *
 * @returns 无返回值。
 */
function handleConfirm(): void {
  // 原生窗口销毁或被嵌套弹窗阻塞时，迟到的点击不得结算为授权。
  if (!props.open || props.loading || !dialogWindow.canConfirm()) return
  emit('confirm')
}

/**
 * 处理取消操作并关闭确认框，加载中与已关闭态拒绝重复触发。
 *
 * @returns 无返回值。
 */
function handleCancel(): void {
  // 仅在确认框打开时处理按钮或键盘取消，加载锁由状态更新函数统一校验。
  if (props.open) handleOpenChange(false)
}

// 内置设置环境提供独立子窗桥接时，确认框（含 PluginInstaller 直用）统一走独立无框原生子窗。
const dialogWindow = useSettingDialogWindow({
  isOpen: () => props.open,
  isEligible: () => props.variant !== 'window',
  getTargetWidth: () => 420,
  initialHeight: 200,
  getTitle: () => props.title || '确认操作',
  getMeasureTargets: () => ({
    dialogEl: windowDialogRef.value,
    headerEl: windowHeaderRef.value,
    bodyEl: windowBodyRef.value,
    bodyInnerEl: windowBodyInnerRef.value,
    footerEl: windowFooterRef.value
  }),
  onEscape: () => {
    // 仅在非加载态且允许 ESC 关闭时视作取消操作。
    if (!props.loading && props.closeOnEscape) handleCancel()
  },
  /**
   * 处理原生确认窗关闭，通知调用方更新开关并取消确认。
   * @param forced 原生窗口已无法继续使用时为 true。
   * @returns 无返回值。
   */
  onNativeClose: (forced) => {
    // 仅在当前确认框仍打开时通知；系统关闭请求沿用按钮和加载锁约束。
    if (props.open && (forced || props.showCancel || props.closeOnEscape)) {
      handleOpenChange(false, forced)
    }
  },
  /**
   * 保持确认框无默认操作，原生焦点由主进程管理。
   * @returns 无返回值。
   */
  onInitialFocus: () => {
    // 聚焦容器，避免初始回车触发确认。
    windowDialogRef.value?.focus({ preventScroll: true })
  }
})

// 确认框内容或插槽变化时同步重测高度，支持长文案与附加复选框列表自适应。
watch(
  () =>
    [
      windowHeaderRef.value,
      windowBodyInnerRef.value,
      windowFooterRef.value,
      props.title,
      props.message
    ] as const,
  () => {
    dialogWindow.scheduleResize()
  },
  { flush: 'post' }
)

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
  <template v-if="variant === 'window' || dialogWindow.active.value">
    <Teleport
      v-if="open && (variant === 'window' || dialogWindow.mountTarget.value)"
      :to="dialogWindow.mountTarget.value ?? 'body'"
      :disabled="variant === 'window'"
    >
      <section
        ref="windowDialogRef"
        role="alertdialog"
        aria-modal="true"
        tabindex="-1"
        :aria-labelledby="titleId"
        :aria-describedby="message ? descriptionId : undefined"
        :class="
          cn(
            'relative flex h-full w-full flex-col overflow-hidden bg-transparent font-sans text-[var(--z-fg)] outline-none select-none',
            props.class
          )
        "
      >
        <header
          ref="windowHeaderRef"
          data-z-window-drag-header="true"
          :class="
            cn(
              'flex shrink-0 flex-col px-5 pt-4 pb-1.5 text-left select-none [-webkit-app-region:drag]',
              showCancel && 'pr-12'
            )
          "
        >
          <h2
            :id="titleId"
            class="m-0 min-w-0 text-[16px] font-semibold leading-snug text-[var(--z-fg)] [overflow-wrap:anywhere]"
          >
            {{ title }}
          </h2>
        </header>

        <div
          ref="windowBodyRef"
          class="dialog-body flex-1 min-h-0 overflow-x-hidden overflow-y-auto px-5 pt-1.5 pb-4 [-webkit-app-region:no-drag]"
        >
          <div ref="windowBodyInnerRef" class="flex min-w-0 flex-col gap-3.5">
            <p
              v-if="message"
              :id="descriptionId"
              class="dialog-message m-0 min-w-0 text-[14px] leading-relaxed text-[var(--z-fg-secondary)] whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {{ message }}
            </p>
            <div v-if="$slots.default" class="min-w-0">
              <slot />
            </div>
          </div>
        </div>

        <footer
          ref="windowFooterRef"
          class="dialog-footer flex shrink-0 flex-row flex-wrap items-center justify-end gap-2 px-5 pt-2 pb-4 [-webkit-app-region:no-drag]"
        >
          <slot name="secondary-actions" />
          <ZButton
            v-if="showCancel"
            variant="default"
            size="md"
            class="btn-secondary min-w-[72px]"
            data-cancel-action
            :disabled="loading"
            @click="handleCancel"
          >
            {{ cancelText }}
          </ZButton>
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
        </footer>

        <button
          v-if="showCancel"
          type="button"
          :disabled="loading"
          class="appearance-none absolute top-3 right-3.5 z-[2] [-webkit-app-region:no-drag] border border-solid border-transparent bg-transparent p-0 inline-flex items-center justify-center size-7 rounded-[7px] text-[var(--z-fg-secondary)] opacity-75 hover:enabled:opacity-100 hover:enabled:text-[var(--z-fg)] hover:enabled:bg-[var(--z-hover)] active:enabled:bg-[var(--z-active)] disabled:cursor-not-allowed disabled:opacity-40 transition-[opacity,background-color,border-color,color,box-shadow] duration-150 cursor-pointer outline-none focus-ring:opacity-100 focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)]"
          aria-label="关闭"
          @click="handleCancel"
        >
          <X class="size-4" />
        </button>
      </section>
    </Teleport>
  </template>

  <AlertDialogRoot v-else :open="open" @update:open="handleOpenChange">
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
            'fixed left-1/2 top-1/2 z-[30001] -translate-x-1/2 -translate-y-1/2 w-[calc(100vw-2.5rem)] max-w-[420px] max-h-[85vh] overflow-x-hidden overflow-y-auto grid grid-cols-[minmax(0,1fr)] gap-4 rounded-[12px] border border-solid border-[var(--z-dialog-border)] bg-[var(--z-dialog-bg)] z-dialog-glass p-6 font-sans text-[var(--z-fg)] shadow-[var(--z-shadow-dialog)] outline-none motion-safe:data-[state=open]:animate-[z-dialog-in_0.16s_cubic-bezier(0.22,1,0.36,1)] motion-safe:data-[state=closed]:animate-[z-dialog-out_0.12s_ease-in_forwards]',
            props.class
          )
        "
        @escape-key-down="handleEscapeKeyDown"
        @open-auto-focus="handleOpenAutoFocus"
      >
        <div class="flex min-w-0 flex-col gap-2 text-left">
          <AlertDialogTitle
            class="m-0 min-w-0 text-[16px] font-semibold leading-snug text-[var(--z-fg)] [overflow-wrap:anywhere]"
          >
            {{ title }}
          </AlertDialogTitle>
          <AlertDialogDescription
            v-if="message"
            class="dialog-message m-0 min-w-0 text-[14px] leading-relaxed text-[var(--z-fg-secondary)] whitespace-pre-wrap [overflow-wrap:anywhere]"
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
