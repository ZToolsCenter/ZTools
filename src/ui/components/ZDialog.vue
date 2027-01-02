<script setup lang="ts">
import { computed, ref, useId, useSlots, watch, type HTMLAttributes } from 'vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle
} from 'reka-ui'
import { X } from 'lucide-vue-next'
import {
  parseSettingDialogWidth,
  useSettingDialogWindow
} from '../composables/useSettingDialogWindow'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    open?: boolean
    title?: string
    description?: string
    width?: string
    /** 渲染形态：modal 为页内模态浮层，window 为铺满独立无框原生子窗的透明表单容器。 */
    variant?: 'modal' | 'window'
    /** 保持页内模态，不自动提升为设置插件的原生子窗。 */
    forceInPage?: boolean
    placement?: 'center' | 'bottom'
    showHeader?: boolean
    showClose?: boolean
    divided?: boolean
    closeOnOverlay?: boolean
    closeOnEscape?: boolean
    compact?: boolean
    fullBleed?: boolean
    onEscapeKeyDown?: (event: KeyboardEvent) => void
    onOpenAutoFocus?: (event: Event) => void
    class?: HTMLAttributes['class']
    overlayClass?: HTMLAttributes['class']
    bodyClass?: HTMLAttributes['class']
    footerClass?: HTMLAttributes['class']
  }>(),
  {
    open: false,
    variant: 'modal',
    placement: 'center',
    showHeader: true,
    showClose: true,
    divided: false,
    closeOnOverlay: true,
    closeOnEscape: true,
    compact: false,
    fullBleed: false
  }
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  close: []
}>()

const slots = useSlots()
const titleId = useId()
const descriptionId = useId()
const isWindowVariant = computed(() => props.variant === 'window')

const windowDialogRef = ref<HTMLElement | null>(null)
const windowHeaderRef = ref<HTMLElement | null>(null)
const windowBodyRef = ref<HTMLElement | null>(null)
const windowBodyInnerRef = ref<HTMLElement | null>(null)
const windowFooterRef = ref<HTMLElement | null>(null)

const resolvedWidth = computed(() => {
  // 独立子窗变体默认铺满整个窗口，不施加 maxWidth 限制。
  if (isWindowVariant.value) return undefined
  // 显式宽度优先；底部抽屉默认铺满容器全宽，居中弹窗按 compact 回退到 380px / 420px。
  if (props.width) return props.width
  if (props.placement === 'bottom') return undefined
  return props.compact ? '380px' : '420px'
})

const hasHeader = computed(() =>
  Boolean(props.showHeader && (props.title || props.description || slots.header || slots.icon))
)

/**
 * 同步弹窗开关状态，关闭时额外触发 close 钩子。
 *
 * @param next 弹窗新开启状态。
 * @returns 无返回值。
 */
function handleOpenChange(next: boolean): void {
  // 先派发受控状态更新，关闭时补充 close 回调通知调用方。
  emit('update:open', next)
  if (!next) emit('close')
}

/**
 * 独立子窗模式下统一派发关闭请求，避免弹窗已关闭时重复触发事件。
 *
 * @returns 无返回值。
 */
function requestCloseFromWindow(): void {
  // 已关闭状态下忽略迟到的关闭回调。
  if (!props.open) return
  handleOpenChange(false)
}

/**
 * 独立子窗就绪时定位初始焦点：优先支持调用方自定义聚焦，其次落入正文首个可输入控件，否则聚焦容器本身。
 *
 * @returns 无返回值。
 */
function handleWindowInitialFocus(): void {
  const content = windowDialogRef.value
  if (!content) return

  // 透传可取消事件，保留与 Reka UI onOpenAutoFocus 一致的自定义聚焦契约。
  if (props.onOpenAutoFocus) {
    const focusEvent = new Event('openAutoFocus', { cancelable: true })
    Object.defineProperty(focusEvent, 'currentTarget', { value: content })
    props.onOpenAutoFocus(focusEvent)
    if (focusEvent.defaultPrevented) return
  }

  // 在正文区寻找首个可用输入或组合框控件，否则聚焦弹窗容器以避免右上角关闭按钮出现默认焦点环。
  const bodyInput = content.querySelector<HTMLElement>(
    '.dialog-body input:not([type="hidden"]):not(:disabled):not([tabindex="-1"]):not([aria-hidden="true"]), .dialog-body textarea:not(:disabled), .dialog-body [role="combobox"]:not([aria-disabled="true"])'
  )
  // 只设置文档内焦点，由主进程按宿主的实际可见性激活原生栈顶。
  if (bodyInput) {
    bodyInput.focus({ preventScroll: true })
  } else {
    content.focus({ preventScroll: true })
  }
}

// 仅自动提升允许使用原生子窗的居中模态弹窗，保留显式页内模式和底部抽屉。
const dialogWindow = useSettingDialogWindow({
  isOpen: () => props.open,
  /**
   * 判断当前弹窗是否允许由原生子窗承载。
   * @returns 仅未指定页内模式的居中模态弹窗返回 true。
   */
  isEligible: () => !props.forceInPage && !isWindowVariant.value && props.placement !== 'bottom',
  getTargetWidth: () => parseSettingDialogWidth(props.width, props.compact),
  initialHeight: props.compact ? 260 : 320,
  getTitle: () => props.title || 'ZTools',
  getMeasureTargets: () => ({
    dialogEl: windowDialogRef.value,
    headerEl: windowHeaderRef.value,
    bodyEl: windowBodyRef.value,
    bodyInnerEl: windowBodyInnerRef.value,
    footerEl: windowFooterRef.value
  }),
  onEscape: () => {
    // 仅在允许 ESC 关闭时触发取消逻辑，提交中保持锁定。
    if (props.closeOnEscape) requestCloseFromWindow()
  },
  /**
   * 按原生窗口的关闭状态同步组件的受控开关。
   * @param forced 原生窗口已无法继续使用时为 true。
   * @returns 无返回值。
   */
  onNativeClose: (forced) => {
    // 系统关闭请求受组件约束，已销毁的窗口必须同步受控状态。
    if (forced || props.closeOnEscape || props.showClose) requestCloseFromWindow()
  },
  onInitialFocus: handleWindowInitialFocus
})

// 头部、正文或底部插槽在打开期间动态增删时，同步刷新高度监听目标与子窗尺寸。
watch(
  () => [windowHeaderRef.value, windowBodyInnerRef.value, windowFooterRef.value] as const,
  () => {
    dialogWindow.scheduleResize()
  },
  { flush: 'post' }
)

/**
 * 拦截独立子窗或禁止点击蒙层关闭时的外部交互，并放行传送至 body 的浮层交互。
 *
 * @param event Reka UI 外部交互事件。
 * @returns 无返回值。
 */
function handleInteractOutside(event: Event): void {
  // 独立子窗无外围蒙层，始终阻止外部交互误关闭弹窗。
  if (isWindowVariant.value) {
    event.preventDefault()
    return
  }

  // 禁止点击蒙层关闭时拦截 Reka UI 默认外部关闭行为。
  if (!props.closeOnOverlay) {
    event.preventDefault()
    return
  }

  // 点击或聚焦落在传送至 body 的 Reka UI 浮层内时，阻止触发模态弹窗的外部关闭。
  const originalTarget = (event as CustomEvent<{ originalEvent?: Event }>)?.detail?.originalEvent
    ?.target
  const rawTarget = originalTarget ?? event.target
  const targetElement =
    rawTarget instanceof Element
      ? rawTarget
      : rawTarget instanceof Node
        ? rawTarget.parentElement
        : null
  if (targetElement?.closest('[data-z-popover-content], [data-reka-popper-content-wrapper]')) {
    event.preventDefault()
  }
}

/**
 * 响应 ESC 按键事件，支持外部自定义拦截以兼容插件 ESC 栈。
 *
 * @param event Reka UI 键盘事件。
 * @returns 无返回值。
 */
function handleEscapeKeyDown(event: KeyboardEvent): void {
  // 优先执行外部覆盖钩子，再依据 closeOnEscape 决定是否阻止默认关闭。
  props.onEscapeKeyDown?.(event)
  if (!props.closeOnEscape) {
    event.preventDefault()
  }
}

/**
 * 弹窗打开时优先允许调用方自定义初始焦点，否则落到正文首个可输入控件，避免右上角关闭按钮默认出现焦点环。
 *
 * @param event Reka UI 打开自动聚焦事件。
 * @returns 无返回值。
 */
function handleOpenAutoFocus(event: Event): void {
  // 优先执行调用方传入的聚焦钩子；若调用方已拦截默认聚焦，直接结束。
  props.onOpenAutoFocus?.(event)
  if (event.defaultPrevented) return

  // 在正文区寻找首个可用控件，跳过隐藏的原生输入镜像。
  const content = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const bodyInput = content?.querySelector<HTMLElement>(
    '.dialog-body input:not([type="hidden"]):not(:disabled):not([tabindex="-1"]):not([aria-hidden="true"]), .dialog-body textarea:not(:disabled), .dialog-body [role="combobox"]:not([aria-disabled="true"])'
  )
  if (bodyInput) {
    event.preventDefault()
    bodyInput.focus()
  }
}
</script>

<template>
  <template v-if="dialogWindow.active.value">
    <Teleport v-if="open && dialogWindow.mountTarget.value" :to="dialogWindow.mountTarget.value">
      <section
        ref="windowDialogRef"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        :aria-labelledby="hasHeader && title && !$slots.header ? titleId : undefined"
        :aria-describedby="hasHeader && description && !$slots.header ? descriptionId : undefined"
        :aria-label="!(hasHeader && title && !$slots.header) ? title || undefined : undefined"
        :class="
          cn(
            'relative flex h-full w-full flex-col overflow-hidden bg-transparent font-sans text-[var(--z-fg)] outline-none select-none',
            props.class
          )
        "
      >
        <h2 v-if="!hasHeader && title" :id="titleId" class="sr-only">
          {{ title }}
        </h2>
        <p v-if="!hasHeader && description" :id="descriptionId" class="sr-only">
          {{ description }}
        </p>

        <header
          v-if="hasHeader"
          ref="windowHeaderRef"
          data-z-window-drag-header="true"
          :class="
            cn(
              'flex shrink-0 flex-col gap-1 px-5 pt-4 pb-2 text-left select-none [-webkit-app-region:drag]',
              showClose && 'pr-12',
              divided && 'border-b border-solid border-[var(--z-divider)] pb-3'
            )
          "
        >
          <div v-if="$slots.icon" class="flex min-w-0 items-center gap-3">
            <slot name="icon" />
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <slot name="header">
                <h2
                  v-if="title"
                  :id="titleId"
                  class="m-0 text-[16px] font-semibold leading-snug text-[var(--z-fg)]"
                >
                  {{ title }}
                </h2>
                <p
                  v-if="description"
                  :id="descriptionId"
                  class="m-0 text-[13px] leading-relaxed text-[var(--z-fg-secondary)]"
                >
                  {{ description }}
                </p>
              </slot>
            </div>
          </div>
          <template v-else>
            <slot name="header">
              <h2
                v-if="title"
                :id="titleId"
                class="m-0 text-[16px] font-semibold leading-snug text-[var(--z-fg)]"
              >
                {{ title }}
              </h2>
              <p
                v-if="description"
                :id="descriptionId"
                class="m-0 text-[13px] leading-relaxed text-[var(--z-fg-secondary)]"
              >
                {{ description }}
              </p>
            </slot>
          </template>
        </header>

        <div
          ref="windowBodyRef"
          :data-z-window-drag-body="!hasHeader ? 'true' : undefined"
          :class="
            cn(
              'dialog-body flex-1 min-h-0 overflow-y-auto',
              hasHeader && '[-webkit-app-region:no-drag]',
              fullBleed
                ? 'p-0'
                : cn('px-5', hasHeader ? 'pt-2.5' : 'pt-5', $slots.footer ? 'pb-4' : 'pb-5'),
              bodyClass
            )
          "
        >
          <div ref="windowBodyInnerRef" class="flow-root min-w-0">
            <slot />
          </div>
        </div>

        <footer
          v-if="$slots.footer"
          ref="windowFooterRef"
          :class="
            cn(
              'flex shrink-0 items-center justify-end gap-2 px-5 pb-3.5 [-webkit-app-region:no-drag]',
              divided ? 'border-t border-solid border-[var(--z-divider)] pt-3.5' : 'pt-2',
              footerClass
            )
          "
        >
          <slot name="footer" />
        </footer>

        <button
          v-if="showClose"
          type="button"
          class="appearance-none absolute top-3 right-3.5 z-[2] [-webkit-app-region:no-drag] border border-solid border-transparent bg-transparent p-0 inline-flex items-center justify-center size-7 rounded-[7px] text-[var(--z-fg-secondary)] opacity-75 hover:opacity-100 hover:text-[var(--z-fg)] hover:bg-[var(--z-hover)] active:bg-[var(--z-active)] transition-[opacity,background-color,border-color,color,box-shadow] duration-150 cursor-pointer outline-none focus-ring:opacity-100 focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)]"
          aria-label="关闭"
          @click="requestCloseFromWindow"
        >
          <X class="size-4" />
        </button>
      </section>
    </Teleport>
  </template>

  <DialogRoot v-else :open="open" @update:open="handleOpenChange">
    <DialogPortal :disabled="isWindowVariant">
      <DialogOverlay
        v-if="!isWindowVariant"
        :class="
          cn(
            'fixed inset-0 z-[30000] bg-[var(--z-dialog-overlay)] motion-safe:data-[state=open]:animate-[z-dialog-overlay-in_0.15s_ease-out_forwards] motion-safe:data-[state=closed]:animate-[z-dialog-overlay-out_0.12s_ease-in_forwards]',
            overlayClass
          )
        "
      />
      <DialogContent
        as="section"
        v-bind="!description && !$slots.header ? { 'aria-describedby': undefined } : {}"
        :style="resolvedWidth ? { maxWidth: resolvedWidth } : undefined"
        :aria-label="title || undefined"
        :class="
          cn(
            'fixed flex flex-col overflow-hidden font-sans text-[var(--z-fg)] outline-none',
            isWindowVariant
              ? 'inset-0 z-[2] h-full w-full bg-transparent select-none'
              : cn(
                  'z-[30001] bg-[var(--z-dialog-bg)] z-dialog-glass',
                  placement === 'bottom'
                    ? 'inset-x-0 bottom-0 w-full rounded-t-[12px] rounded-b-none border-t border-solid border-[var(--z-dialog-border)] shadow-[var(--z-shadow-drawer)] motion-safe:data-[state=open]:animate-[z-dialog-bottom-in_0.2s_cubic-bezier(0.22,1,0.36,1)] motion-safe:data-[state=closed]:animate-[z-dialog-bottom-out_0.15s_ease-in_forwards]'
                    : 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100vw-2.5rem)] rounded-[12px] border border-solid border-[var(--z-dialog-border)] shadow-[var(--z-shadow-dialog)] motion-safe:data-[state=open]:animate-[z-dialog-in_0.16s_cubic-bezier(0.22,1,0.36,1)] motion-safe:data-[state=closed]:animate-[z-dialog-out_0.12s_ease-in_forwards]',
                  fullBleed ? 'max-h-[90vh]' : 'max-h-[85vh]'
                ),
            props.class
          )
        "
        @interact-outside="handleInteractOutside"
        @escape-key-down="handleEscapeKeyDown"
        @open-auto-focus="handleOpenAutoFocus"
      >
        <DialogTitle v-if="!hasHeader && title" class="sr-only">
          {{ title }}
        </DialogTitle>
        <DialogDescription v-if="!hasHeader && description" class="sr-only">
          {{ description }}
        </DialogDescription>

        <header
          v-if="hasHeader"
          :class="
            cn(
              'flex flex-col text-left shrink-0',
              isWindowVariant
                ? 'gap-1 px-5 pt-4 pb-2 select-none [-webkit-app-region:drag]'
                : 'gap-1.5 px-6 pt-6',
              showClose && 'pr-12',
              divided &&
                cn(
                  'border-b border-solid border-[var(--z-divider)]',
                  isWindowVariant ? 'pb-3' : 'pb-4'
                )
            )
          "
        >
          <div v-if="$slots.icon" class="flex items-center gap-3 min-w-0">
            <slot name="icon" />
            <div class="min-w-0 flex-1 flex flex-col gap-1">
              <slot name="header">
                <DialogTitle
                  v-if="title"
                  as="h2"
                  class="m-0 text-[16px] font-semibold leading-snug text-[var(--z-fg)]"
                >
                  {{ title }}
                </DialogTitle>
                <DialogDescription
                  v-if="description"
                  as="p"
                  class="m-0 text-[13px] leading-relaxed text-[var(--z-fg-secondary)]"
                >
                  {{ description }}
                </DialogDescription>
              </slot>
            </div>
          </div>
          <template v-else>
            <slot name="header">
              <DialogTitle
                v-if="title"
                as="h2"
                class="m-0 text-[16px] font-semibold leading-snug text-[var(--z-fg)]"
              >
                {{ title }}
              </DialogTitle>
              <DialogDescription
                v-if="description"
                as="p"
                class="m-0 text-[13px] leading-relaxed text-[var(--z-fg-secondary)]"
              >
                {{ description }}
              </DialogDescription>
            </slot>
          </template>
        </header>

        <div
          :class="
            cn(
              'dialog-body flex-1 min-h-0 overflow-y-auto',
              isWindowVariant && '[-webkit-app-region:no-drag]',
              fullBleed
                ? 'p-0'
                : isWindowVariant
                  ? cn('px-5', hasHeader ? 'pt-2.5' : 'pt-5', $slots.footer ? 'pb-4' : 'pb-5')
                  : cn('px-6', hasHeader ? 'pt-4' : 'pt-6', $slots.footer ? 'pb-4' : 'pb-6'),
              bodyClass
            )
          "
        >
          <slot />
        </div>

        <footer
          v-if="$slots.footer"
          :class="
            cn(
              'flex items-center justify-end gap-2 shrink-0',
              isWindowVariant
                ? cn(
                    'px-5 pb-3.5 [-webkit-app-region:no-drag]',
                    divided ? 'border-t border-solid border-[var(--z-divider)] pt-3.5' : 'pt-2'
                  )
                : cn(
                    'px-6 pb-6',
                    divided ? 'border-t border-solid border-[var(--z-divider)] pt-4' : 'pt-2'
                  ),
              footerClass
            )
          "
        >
          <slot name="footer" />
        </footer>

        <DialogClose
          v-if="showClose"
          :class="
            cn(
              'appearance-none absolute z-[2] border border-solid border-transparent bg-transparent p-0 inline-flex items-center justify-center size-7 rounded-[7px] text-[var(--z-fg-secondary)] opacity-75 hover:opacity-100 hover:text-[var(--z-fg)] hover:bg-[var(--z-hover)] active:bg-[var(--z-active)] transition-[opacity,background-color,border-color,color,box-shadow] duration-150 cursor-pointer outline-none focus-ring:opacity-100 focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)]',
              isWindowVariant ? 'top-3 right-3.5 [-webkit-app-region:no-drag]' : 'top-4 right-4'
            )
          "
          aria-label="关闭"
        >
          <X class="size-4" />
        </DialogClose>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
