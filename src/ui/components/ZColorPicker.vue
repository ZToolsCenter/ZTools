<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, type HTMLAttributes } from 'vue'
import type { FloatingPopoverAlign, FloatingPopoverPayload } from '@shared/floatingPopover'
import { useFloatingPopover } from '../composables/useFloatingPopover'
import { zControlSurfaceVariants, type ZControlSize } from '../styles/variants'
import { cn } from '../utils/cn'

export type ZColorPickerSize = ZControlSize

const HEX6_RE = /^#[0-9a-f]{6}$/i
const HEX3_RE = /^#[0-9a-f]{3}$/i

const TRIGGER_SIZE_CLASSES: Record<ZColorPickerSize, string> = {
  sm: 'h-[28px] min-h-[28px] px-2 text-[11.5px]',
  md: 'h-[32px] min-h-[32px] px-2.5 text-[12px]',
  lg: 'h-[36px] min-h-[36px] px-3 text-[12.5px]'
}

const props = withDefaults(
  defineProps<{
    /** 当前 6 位十六进制颜色值（#rrggbb）。 */
    modelValue?: string
    /** 关联外部 label 的触发按钮 ID。 */
    id?: string
    /** 无障碍名称。 */
    ariaLabel?: string
    /** 触发胶囊内展示的文本，未提供时展示规范化后的 6 位十六进制色值。 */
    displayText?: string
    /** 触发器色块不透明度（0–1），用于透传外部独立透明度预览。 */
    swatchOpacity?: number
    /** 跨窗面板展示的快捷预设色值列表。 */
    presets?: string[]
    /** 跨窗面板顶部标题。 */
    title?: string
    /** 控件尺寸档位。 */
    size?: ZColorPickerSize
    /** 是否禁用取色交互。 */
    disabled?: boolean
    /** 跨窗浮层与锚点的水平对齐方式。 */
    align?: FloatingPopoverAlign
    /** 触发按钮附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    modelValue: '#000000',
    swatchOpacity: 1,
    size: 'md',
    disabled: false,
    align: 'start'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
  commit: [value: string]
}>()

const triggerEl = ref<HTMLElement | null>(null)
// 记录当前浮层会话内是否发生过颜色变更，确保仅在变更后派发 commit 持久化。
let sessionDirty = false
let latestSessionHex = '#000000'

/**
 * 将输入色值规范化为小写 6 位十六进制字符串（#rrggbb）。
 *
 * @param raw 原始颜色字符串。
 * @returns 规范化后的 6 位小写十六进制色值。
 */
function normalizeHexColor(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? ''
  if (HEX6_RE.test(trimmed)) return trimmed.toLowerCase()
  if (HEX3_RE.test(trimmed)) {
    const expanded = trimmed
      .slice(1)
      .split('')
      .map((char) => char + char)
      .join('')
    return `#${expanded.toLowerCase()}`
  }
  return '#000000'
}

const normalizedHex = computed<string>(() => normalizeHexColor(props.modelValue))

const clampedSwatchOpacity = computed<number>(() =>
  Math.min(1, Math.max(0, Number.isFinite(props.swatchOpacity) ? props.swatchOpacity : 1))
)

const resolvedDisplayText = computed<string>(() => props.displayText ?? normalizedHex.value)

/**
 * 若本次取色会话期间发生过颜色变更，向父级派发最终 commit 事件。
 *
 * @returns 无返回值。
 */
function flushPendingCommit(): void {
  if (!sessionDirty) return
  sessionDirty = false
  emit('commit', latestSessionHex)
}

/**
 * 构造发送给独立跨窗浮层的取色器载荷。
 *
 * @returns 当前组件状态对应的取色器载荷。
 */
function buildPopoverPayload(): Extract<FloatingPopoverPayload, { kind: 'color-picker' }> {
  return {
    kind: 'color-picker',
    value: normalizedHex.value,
    presets: props.presets ? [...props.presets] : undefined,
    title: props.title
  }
}

const popover = useFloatingPopover({
  onUpdate: (value) => {
    // 禁用态忽略迟到的浮层回传事件。
    if (props.disabled) return
    const nextHex = normalizeHexColor(value)
    latestSessionHex = nextHex
    sessionDirty = true
    if (nextHex !== normalizedHex.value) {
      emit('update:modelValue', nextHex)
      emit('change', nextHex)
    }
  },
  onClose: () => {
    // 无论确认、失焦还是按键关闭，只要本轮会话编辑过颜色即提交最终值。
    flushPendingCommit()
  }
})

/**
 * 以指定 DOM 元素为锚点打开跨窗取色器。
 *
 * @param anchorEl 用作跨窗浮层定位基准的元素。
 * @param openAlign 可选水平对齐覆盖值。
 * @returns 无返回值。
 */
function openFrom(anchorEl: HTMLElement | null, openAlign?: FloatingPopoverAlign): void {
  // 拦截点击已展开触发器导致的防重开点击，避免失焦收起后瞬间再次弹出。
  if (popover.consumeSuppressedClick()) return
  if (props.disabled || !anchorEl) return
  if (popover.open.value) {
    close()
    return
  }

  // 开启新会话前重置脏标记，仅追踪本次打开期间的编辑。
  sessionDirty = false
  latestSessionHex = normalizedHex.value
  void popover.openPopover(anchorEl, buildPopoverPayload(), {
    align: openAlign ?? props.align,
    sideOffset: 5
  })
}

/**
 * 主动关闭当前取色浮层，并在有未提交预览变更时先派发 commit。
 *
 * @returns 无返回值。
 */
function close(): void {
  flushPendingCommit()
  popover.close()
}

/**
 * 响应默认胶囊触发器点击，打开或收起跨窗取色器。
 *
 * @returns 无返回值。
 */
function handleDefaultTriggerClick(): void {
  openFrom(triggerEl.value)
}

/**
 * 支持在默认触发器上通过方向下键展开跨窗取色器并清除指针抑制标记。
 *
 * @param event 按钮键盘事件。
 * @returns 无返回值。
 */
function handleDefaultTriggerKeydown(event: KeyboardEvent): void {
  popover.handleTriggerPointerCancel()
  if (event.key === 'ArrowDown' && !popover.open.value && !props.disabled) {
    event.preventDefault()
    openFrom(triggerEl.value)
  }
}

watch(
  () => props.disabled,
  (isDisabled) => {
    // 切换为禁用态时自动收起浮层并结算未提交变更。
    if (isDisabled && popover.open.value) {
      close()
    }
  }
)

watch(
  () => [normalizedHex.value, props.presets, props.title] as const,
  () => {
    // 展开期间若外部受控色值或预设列表变化，同步刷新跨窗取色面板。
    if (popover.open.value) {
      popover.sync(buildPopoverPayload())
    }
  },
  { deep: true }
)

onBeforeUnmount(() => {
  // 组件卸载前提交尚未落盘的取色结果，避免快速切页丢失修改。
  flushPendingCommit()
})

defineExpose({
  open: popover.open,
  openFrom,
  close,
  handleTriggerPointerDown: popover.handleTriggerPointerDown,
  handleTriggerPointerCancel: popover.handleTriggerPointerCancel
})
</script>

<template>
  <slot
    v-if="$slots.trigger"
    name="trigger"
    :open="popover.open.value"
    :hex="normalizedHex"
    :open-from="openFrom"
    :close="close"
    :handle-trigger-pointer-down="popover.handleTriggerPointerDown"
    :handle-trigger-pointer-cancel="popover.handleTriggerPointerCancel"
  />
  <button
    v-else
    :id="id"
    ref="triggerEl"
    type="button"
    :disabled="disabled"
    :aria-label="ariaLabel || title || '选择颜色'"
    aria-haspopup="dialog"
    :aria-expanded="popover.open.value"
    :data-state="popover.open.value ? 'open' : 'closed'"
    :data-color-value="normalizedHex"
    :class="
      cn(
        zControlSurfaceVariants({
          size: 'none',
          surface: 'control',
          focusMode: 'visible',
          open: popover.open.value
        }),
        'inline-flex items-center gap-2 font-sans',
        TRIGGER_SIZE_CLASSES[size],
        props.class
      )
    "
    @pointerdown.capture="popover.handleTriggerPointerDown"
    @pointercancel.capture="popover.handleTriggerPointerCancel"
    @click="handleDefaultTriggerClick"
    @keydown="handleDefaultTriggerKeydown"
  >
    <span
      :class="cn('z-color-picker-swatch', size === 'sm' ? 'size-[14px]' : 'size-4')"
      aria-hidden="true"
    >
      <span
        class="absolute inset-0"
        :style="{
          backgroundColor: normalizedHex,
          opacity: clampedSwatchOpacity
        }"
      />
    </span>
    <span
      class="min-w-[8.5ch] text-left font-mono text-[inherit] tracking-[0.01em] tabular-nums text-[var(--z-fg)]"
    >
      {{ resolvedDisplayText }}
    </span>
  </button>
</template>

<style scoped>
.z-color-picker-swatch {
  position: relative;
  flex-shrink: 0;
  overflow: hidden;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--z-fg) 18%, transparent);
  background-image:
    linear-gradient(45deg, color-mix(in srgb, var(--z-fg) 12%, transparent) 25%, transparent 25%),
    linear-gradient(-45deg, color-mix(in srgb, var(--z-fg) 12%, transparent) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, color-mix(in srgb, var(--z-fg) 12%, transparent) 75%),
    linear-gradient(-45deg, transparent 75%, color-mix(in srgb, var(--z-fg) 12%, transparent) 75%);
  background-size: 8px 8px;
  background-position:
    0 0,
    0 4px,
    4px -4px,
    -4px 0;
}
</style>
