<script setup lang="ts">
import { computed, ref, type HTMLAttributes } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import type { GlassContextMenuItem } from '@shared/contextMenu'
import { useGlassContextMenu } from '../composables/useGlassContextMenu'
import { useOverlayTriggerGuard } from '../composables/useOverlayTriggerGuard'
import { cn } from '../utils/cn'

defineOptions({ inheritAttrs: false })

export type ZSelectValue = string | number
export type ZSelectSize = 'sm' | 'md' | 'lg'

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

const TRIGGER_SIZE_CLASSES: Record<ZSelectSize, string> = {
  sm: 'h-[30px] min-h-[30px] px-2.5 text-[12.5px]',
  md: 'h-[32px] min-h-[32px] px-3 text-[13px]',
  lg: 'h-[36px] min-h-[36px] px-3.5 text-[13.5px]'
}

const TRIGGER_BASE_CLASSES =
  'group appearance-none font-[inherit] leading-none inline-flex w-full items-center justify-between gap-2 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] cursor-pointer select-none outline-none transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-border-strong)] data-[state=open]:border-[var(--z-accent)] data-[state=open]:shadow-[0_0_0_2.5px_var(--z-accent-ring)] focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-45 disabled:cursor-not-allowed data-[placeholder]:text-[var(--z-fg-placeholder)]'

const emit = defineEmits<{
  'update:modelValue': [value: ZSelectValue]
  change: [value: ZSelectValue]
}>()

const nativeOpen = ref(false)
const { showGlassContextMenu } = useGlassContextMenu({
  isOpen: nativeOpen,
  logTag: 'ZSelect'
})
const triggerGuard = useOverlayTriggerGuard(nativeOpen)

// 查找当前选中项，支持空字符串值并保留 string 与 number 类型区分。
const selectedOption = computed<ZSelectOption | undefined>(() =>
  props.options.find((option) => option.value === props.modelValue)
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

  nativeOpen.value = true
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
    nativeOpen.value = false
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
 * @param event 按钮点击事件。
 * @returns 无返回值。
 */
function handleNativeTriggerClick(event: MouseEvent): void {
  if (triggerGuard.consumeSuppressedClick()) return
  const trigger = event.currentTarget
  if (trigger instanceof HTMLElement) {
    void openNativeMenu(trigger)
  }
}

/**
 * 支持通过回车、空格与上下方向键展开原生玻璃单选菜单窗口。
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
    const trigger = event.currentTarget
    if (trigger instanceof HTMLElement) {
      void openNativeMenu(trigger)
    }
  }
}
</script>

<template>
  <button
    v-bind="$attrs"
    type="button"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="nativeOpen"
    :aria-disabled="disabled ? 'true' : undefined"
    :data-state="nativeOpen ? 'open' : 'closed'"
    :data-placeholder="selectedOption ? undefined : ''"
    :disabled="disabled"
    :class="cn(TRIGGER_BASE_CLASSES, TRIGGER_SIZE_CLASSES[size], props.class)"
    @pointerdown.capture="triggerGuard.handleTriggerPointerDown"
    @pointercancel.capture="triggerGuard.handleTriggerPointerCancel"
    @click="handleNativeTriggerClick"
    @keydown="handleNativeTriggerKeydown"
  >
    <span class="flex-1 min-w-0 truncate text-left">
      {{ selectedOption ? selectedOption.label : placeholder }}
    </span>
    <ChevronDown
      class="size-3.5 text-[var(--z-fg-secondary)] shrink-0 transition-transform duration-150 ease-out group-data-[state=open]:rotate-180"
    />
  </button>
</template>
