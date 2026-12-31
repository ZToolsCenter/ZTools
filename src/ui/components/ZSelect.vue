<script setup lang="ts">
import { computed, ref, watch, type HTMLAttributes } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import type { GlassContextMenuItem } from '@shared/contextMenu'
import { useGlassContextMenu } from '../composables/useGlassContextMenu'
import { useOverlayTriggerGuard } from '../composables/useOverlayTriggerGuard'
import { zControlSurfaceVariants, type ZControlSize } from '../styles/variants'
import { cn } from '../utils/cn'

defineOptions({ inheritAttrs: false })

export type ZSelectValue = string | number
export type ZSelectSize = ZControlSize

export interface ZSelectOption {
  label: string
  value: ZSelectValue
  description?: string
  disabled?: boolean
}

const props = withDefaults(
  defineProps<{
    modelValue?: ZSelectValue
    options: ZSelectOption[]
    placeholder?: string
    disabled?: boolean
    size?: ZSelectSize
    class?: HTMLAttributes['class']
  }>(),
  {
    placeholder: '请选择',
    disabled: false,
    size: 'md'
  }
)

const TRIGGER_BASE_CLASSES =
  'appearance-none font-[inherit] leading-none inline-flex w-full items-center justify-between gap-2 data-[placeholder]:text-[var(--z-fg-placeholder)]'

const emit = defineEmits<{
  'update:modelValue': [value: ZSelectValue]
  change: [value: ZSelectValue]
}>()

const triggerEl = ref<HTMLButtonElement | null>(null)
const isOpen = ref(false)
const { showGlassContextMenu, closeGlassContextMenu } = useGlassContextMenu({
  logTag: 'ZSelect'
})
const triggerGuard = useOverlayTriggerGuard(isOpen)

// 查找当前选中项，支持空字符串值并保留 string 与 number 类型区分。
const selectedOption = computed<ZSelectOption | undefined>(() =>
  props.options.find((option) => option.value === props.modelValue)
)

watch(
  () => props.disabled,
  /**
   * 禁用控件时关闭仍在测量或显示的单选菜单。
   * @param disabled 控件是否已禁用。
   * @returns 无返回值。
   */
  (disabled) => {
    if (disabled && isOpen.value) void closeGlassContextMenu?.()
  }
)

/**
 * 以触发器边界为锚点打开原生玻璃菜单窗口，并按打开时快照校验后提交用户选择。
 *
 * @param trigger 触发下拉菜单的按钮元素。
 * @returns 菜单关闭并完成选中分发后结束的 Promise。
 */
async function openNativeMenu(trigger: HTMLElement): Promise<void> {
  // 点击原触发器使菜单失焦关闭后，在防重开窗口内阻止同一次点击立即重新展开。
  if (!showGlassContextMenu || props.disabled || !triggerGuard.canOpen() || !props.options.length) {
    return
  }

  // 捕获打开瞬间的不可变选项快照，避免展开期间 options 异步变化导致按索引错选。
  const snapshot = props.options.map((opt) => ({ value: opt.value, disabled: opt.disabled }))

  // 仅向 IPC 传递纯数据条目与触发器几何信息，确保跨窗口宽度与勾选态准确。
  const rect = trigger.getBoundingClientRect()
  const triggerWidth = Math.round(rect.width)
  const items: GlassContextMenuItem[] = props.options.map((opt, index) => ({
    id: String(index),
    label: opt.label,
    description: opt.description,
    type: 'checkbox',
    checked: opt.value === props.modelValue,
    disabled: opt.disabled
  }))

  isOpen.value = true
  let selectedId: string | null = null
  try {
    selectedId = await showGlassContextMenu(items, {
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      align: 'start',
      sideOffset: 4,
      minWidth: triggerWidth,
      maxWidth: Math.max(triggerWidth, 320),
      role: 'listbox'
    })
  } catch (error) {
    console.error('[ZSelect] 打开菜单失败:', error)
  } finally {
    // 先恢复触发器状态再转发选择；仅在失焦/取消关闭时启用防重开窗口，选中后允许立即重开。
    isOpen.value = false
    triggerGuard.markClosed(selectedId === null)
  }

  if (selectedId === null) return

  // 按快照解析目标值，并复核组件未禁用且当前 options 中仍存在对应的可用项。
  const index = selectedId.trim() !== '' ? Number(selectedId) : -1
  const chosen = Number.isInteger(index) ? snapshot[index] : undefined
  if (!chosen || chosen.disabled || props.disabled) return
  const currentOption = props.options.find((opt) => opt.value === chosen.value)
  if (!currentOption || currentOption.disabled || currentOption.value === props.modelValue) return
  emit('update:modelValue', currentOption.value)
  emit('change', currentOption.value)
}

/**
 * 响应原生玻璃触发器点击并展开单选菜单窗口。
 *
 * @returns 无返回值。
 */
function handleNativeTriggerClick(): void {
  // 同一次点击既不重开已失焦的菜单，也可以取消仍在测量的菜单。
  if (triggerGuard.consumeSuppressedClick()) {
    if (isOpen.value) void closeGlassContextMenu?.()
    return
  }
  if (triggerEl.value) void openNativeMenu(triggerEl.value)
}

/**
 * 支持通过回车、空格与上下方向键展开单选下拉列表。
 *
 * @param event 按钮键盘事件。
 * @returns 无返回值。
 */
function handleNativeTriggerKeydown(event: KeyboardEvent): void {
  triggerGuard.handleTriggerPointerCancel()
  // 拦截展开按键并阻止默认滚动或重复触发 click。
  if (
    event.key === 'Enter' ||
    event.key === ' ' ||
    event.key === 'ArrowDown' ||
    event.key === 'ArrowUp'
  ) {
    event.preventDefault()
    if (triggerEl.value) void openNativeMenu(triggerEl.value)
  }
}
</script>

<template>
  <button
    ref="triggerEl"
    v-bind="$attrs"
    type="button"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="isOpen"
    :aria-disabled="disabled ? 'true' : undefined"
    :data-state="isOpen ? 'open' : 'closed'"
    :data-placeholder="selectedOption ? undefined : ''"
    :disabled="disabled"
    :class="
      cn(
        zControlSurfaceVariants({
          size,
          surface: 'control',
          focusMode: 'visible',
          open: isOpen
        }),
        TRIGGER_BASE_CLASSES,
        props.class
      )
    "
    @pointerdown.capture="triggerGuard.handleTriggerPointerDown"
    @pointercancel.capture="triggerGuard.handleTriggerPointerCancel"
    @click="handleNativeTriggerClick"
    @keydown="handleNativeTriggerKeydown"
  >
    <span class="flex-1 min-w-0 truncate text-left">
      {{ selectedOption ? selectedOption.label : placeholder }}
    </span>
    <ChevronDown
      class="size-3.5 text-[var(--z-fg-secondary)] shrink-0 transition-transform duration-150 ease-out"
      :class="isOpen && 'rotate-180'"
    />
  </button>
</template>
