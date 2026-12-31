<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type HTMLAttributes } from 'vue'
import { Check, ChevronDown } from 'lucide-vue-next'
import type { GlassContextMenuItem } from '@shared/contextMenu'
import {
  computeChildPopoverPosition,
  useDialogWindowContext
} from '../composables/useDialogWindowContext'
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
const localPanelEl = ref<HTMLElement | null>(null)
const localListboxEl = ref<HTMLElement | null>(null)
const nativeOpen = ref(false)
const localOpen = ref(false)
const highlightedIndex = ref(-1)
const localPanelStyle = ref<Record<string, string>>({})
const localListMaxHeight = ref(240)
let cleanupLocalListeners: (() => void) | null = null

const dialogContext = useDialogWindowContext()
const isChildWindowMode = computed(() =>
  Boolean(
    dialogContext?.isChildWindow.value &&
    dialogContext.portalContainer.value &&
    dialogContext.targetWindow.value &&
    dialogContext.targetDocument.value
  )
)
const isOpen = computed(() => (isChildWindowMode.value ? localOpen.value : nativeOpen.value))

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
 * 释放子窗内局部单选列表的外部交互与 ESC 监听。
 *
 * @returns 无返回值。
 */
function releaseLocalListeners(): void {
  cleanupLocalListeners?.()
  cleanupLocalListeners = null
}

/**
 * 根据触发按钮在子窗视口中的边界刷新局部下拉列表定位与最大高度。
 *
 * @returns 无返回值。
 */
function updateLocalDropdownPosition(): void {
  const trigger = triggerEl.value
  const childWin = dialogContext?.targetWindow.value
  if (!trigger || !childWin) return
  const rect = trigger.getBoundingClientRect()
  const positioned = computeChildPopoverPosition(rect, childWin.innerWidth, childWin.innerHeight, {
    align: 'start',
    sideOffset: 4,
    minWidth: rect.width,
    maxWidth: Math.max(rect.width, 320),
    maxHeight: 240
  })
  localPanelStyle.value = positioned.panelStyle
  localListMaxHeight.value = positioned.listMaxHeight
}

/**
 * 关闭独立子窗内的局部单选列表并按需回焦至触发按钮。
 *
 * @param restoreFocus 是否在收起后恢复触发按钮焦点。
 * @returns 无返回值。
 */
function closeLocalDropdown(restoreFocus = false): void {
  if (!localOpen.value) return
  localOpen.value = false
  highlightedIndex.value = -1
  releaseLocalListeners()
  if (restoreFocus) {
    triggerEl.value?.focus({ preventScroll: true })
  }
}

/**
 * 在子窗单选列表中选中目标选项并通知父级。
 *
 * @param option 用户选中的选项元数据。
 * @returns 无返回值。
 */
function selectLocalOption(option: ZSelectOption): void {
  if (props.disabled || option.disabled) return
  closeLocalDropdown(true)
  if (option.value === props.modelValue) return
  emit('update:modelValue', option.value)
  emit('change', option.value)
}

/**
 * 查找下一个或上一个可选选项的下标。
 *
 * @param current 当前高亮下标。
 * @param step 步进方向（1 或 -1）。
 * @returns 目标选项下标；无可用选项时返回 -1。
 */
function findNextEnabledIndex(current: number, step: 1 | -1): number {
  const total = props.options.length
  if (total === 0) return -1
  for (let offset = 1; offset <= total; offset += 1) {
    const candidate =
      current < 0
        ? step === 1
          ? (offset - 1) % total
          : (total - offset) % total
        : (current + step * offset + total) % total
    if (!props.options[candidate]?.disabled) return candidate
  }
  return -1
}

/**
 * 在独立子窗内部展开归属该子窗的单选列表。
 *
 * @returns 无返回值。
 */
function openLocalDropdown(): void {
  const childWin = dialogContext?.targetWindow.value
  const childDoc = dialogContext?.targetDocument.value
  if (
    props.disabled ||
    !props.options.length ||
    !triggerEl.value ||
    !childWin ||
    !childDoc ||
    !dialogContext
  ) {
    return
  }

  updateLocalDropdownPosition()
  const selectedIndex = props.options.findIndex(
    (option) => !option.disabled && option.value === props.modelValue
  )
  highlightedIndex.value =
    selectedIndex >= 0 ? selectedIndex : props.options.findIndex((option) => !option.disabled)
  localOpen.value = true

  const unregisterOverlay = dialogContext.registerOverlay(() => {
    if (!localOpen.value) return false
    closeLocalDropdown(true)
    return true
  })

  const handlePointerDownOutside = (event: PointerEvent): void => {
    const target = event.target as Node | null
    if (!target) return
    if (triggerEl.value?.contains(target) || localPanelEl.value?.contains(target)) return
    closeLocalDropdown(false)
  }

  const handleViewportChange = (event: Event): void => {
    const target = event.target as Node | null
    if (target && localPanelEl.value?.contains(target)) return
    updateLocalDropdownPosition()
  }

  const handleWindowBlur = (): void => {
    closeLocalDropdown(false)
  }

  childDoc.addEventListener('pointerdown', handlePointerDownOutside, true)
  childDoc.addEventListener('scroll', handleViewportChange, true)
  childWin.addEventListener('resize', handleViewportChange)
  childWin.addEventListener('blur', handleWindowBlur)

  cleanupLocalListeners = () => {
    unregisterOverlay()
    childDoc.removeEventListener('pointerdown', handlePointerDownOutside, true)
    childDoc.removeEventListener('scroll', handleViewportChange, true)
    childWin.removeEventListener('resize', handleViewportChange)
    childWin.removeEventListener('blur', handleWindowBlur)
  }

  void nextTick(() => {
    if (!localOpen.value) return
    updateLocalDropdownPosition()
    localListboxEl.value?.focus({ preventScroll: true })
    if (highlightedIndex.value >= 0) {
      localListboxEl.value
        ?.querySelector<HTMLElement>(`[data-option-index="${highlightedIndex.value}"]`)
        ?.scrollIntoView?.({ block: 'nearest' })
    }
  })
}

/**
 * 处理独立子窗单选列表的键盘上下导航、回车选择与 ESC 关闭。
 *
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function handleLocalListboxKeydown(event: KeyboardEvent): void {
  if (!localOpen.value) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    highlightedIndex.value = findNextEnabledIndex(
      highlightedIndex.value,
      event.key === 'ArrowDown' ? 1 : -1
    )
    if (highlightedIndex.value >= 0) {
      localListboxEl.value
        ?.querySelector<HTMLElement>(`[data-option-index="${highlightedIndex.value}"]`)
        ?.scrollIntoView?.({ block: 'nearest' })
    }
    return
  }
  if (event.key === 'Home') {
    event.preventDefault()
    highlightedIndex.value = props.options.findIndex((option) => !option.disabled)
    return
  }
  if (event.key === 'End') {
    event.preventDefault()
    for (let i = props.options.length - 1; i >= 0; i -= 1) {
      if (!props.options[i]?.disabled) {
        highlightedIndex.value = i
        break
      }
    }
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const option = props.options[highlightedIndex.value]
    if (option && !option.disabled) selectLocalOption(option)
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeLocalDropdown(true)
    return
  }
  if (event.key === 'Tab') {
    closeLocalDropdown(false)
  }
}

watch(
  () => props.disabled,
  (isDisabled) => {
    if (isDisabled && localOpen.value) closeLocalDropdown(false)
  }
)

onBeforeUnmount(() => {
  releaseLocalListeners()
})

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
  if (isChildWindowMode.value) {
    if (props.disabled) return
    if (localOpen.value) {
      closeLocalDropdown(false)
    } else {
      openLocalDropdown()
    }
    return
  }
  if (triggerGuard.consumeSuppressedClick()) return
  const trigger = event.currentTarget
  if (trigger instanceof HTMLElement) {
    void openNativeMenu(trigger)
  }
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
    if (isChildWindowMode.value) {
      if (localOpen.value && (event.key === 'Enter' || event.key === ' ')) {
        closeLocalDropdown(false)
      } else {
        openLocalDropdown()
      }
      return
    }
    const trigger = event.currentTarget
    if (trigger instanceof HTMLElement) {
      void openNativeMenu(trigger)
    }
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

  <Teleport
    v-if="isChildWindowMode && localOpen && dialogContext?.portalContainer.value"
    :to="dialogContext.portalContainer.value"
  >
    <div
      ref="localPanelEl"
      data-z-popover-content
      :style="localPanelStyle"
      class="pointer-events-auto fixed z-[30050] box-border rounded-[10px] border border-solid border-[var(--z-dialog-border)] bg-[var(--z-popover)] p-1 font-sans text-[var(--z-fg)] shadow-[var(--z-shadow-popover)] select-none"
    >
      <div
        ref="localListboxEl"
        role="listbox"
        tabindex="-1"
        :style="{ maxHeight: `${localListMaxHeight}px` }"
        class="flex flex-col gap-[1px] overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
        @keydown="handleLocalListboxKeydown"
      >
        <div
          v-for="(opt, index) in options"
          :key="`${typeof opt.value}-${String(opt.value)}`"
          role="option"
          :aria-selected="opt.value === modelValue"
          :aria-disabled="opt.disabled ? 'true' : undefined"
          :data-option-index="index"
          :data-state="opt.value === modelValue ? 'checked' : 'unchecked'"
          :data-highlighted="index === highlightedIndex ? '' : undefined"
          :data-disabled="opt.disabled ? '' : undefined"
          class="relative flex cursor-pointer items-center justify-between gap-2 rounded-[6px] px-2.5 py-[6px] text-[13px] leading-[1.35] text-[var(--z-fg)] select-none outline-none transition-colors duration-100 motion-reduce:transition-none data-[highlighted]:bg-[var(--z-selection-bg)] data-[state=checked]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-40"
          @pointermove="!opt.disabled && (highlightedIndex = index)"
          @mousedown.prevent
          @click="selectLocalOption(opt)"
        >
          <div class="min-w-0 flex-1">
            <span class="block truncate">{{ opt.label }}</span>
            <p
              v-if="opt.description"
              class="m-0 mt-0.5 truncate text-[11px] font-normal leading-[1.35] text-[var(--z-fg-secondary)]"
            >
              {{ opt.description }}
            </p>
          </div>
          <Check
            v-if="opt.value === modelValue"
            class="size-3.5 shrink-0 text-[var(--z-accent)]"
            :stroke-width="2.5"
          />
        </div>
      </div>
    </div>
  </Teleport>
</template>
