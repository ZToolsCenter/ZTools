<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, type Component } from 'vue'
import { Primitive } from 'reka-ui'
import { Check } from 'lucide-vue-next'
import type { GlassContextMenuItem } from '@shared/contextMenu'
import {
  computeChildPopoverPosition,
  useDialogWindowContext
} from '../composables/useDialogWindowContext'
import { useGlassContextMenu } from '../composables/useGlassContextMenu'
import { useOverlayTriggerGuard } from '../composables/useOverlayTriggerGuard'
import { cn } from '../utils/cn'
import ZIcon from './ZIcon.vue'

export interface ZDropdownItem {
  key: string
  label: string
  type?: 'normal' | 'checkbox'
  checked?: boolean
  icon?: Component | string
  shortcut?: string
  mono?: boolean
  danger?: boolean
  disabled?: boolean
  separatorBefore?: boolean
}

const props = withDefaults(
  defineProps<{
    items: ZDropdownItem[]
    align?: 'start' | 'center' | 'end'
    sideOffset?: number
  }>(),
  {
    align: 'end',
    sideOffset: 4
  }
)

const emit = defineEmits<{
  select: [key: string]
  'update:open': [value: boolean]
}>()

const nativeOpen = ref(false)
const localOpen = ref(false)
const localPanelEl = ref<HTMLElement | null>(null)
const localMenuEl = ref<HTMLElement | null>(null)
const highlightedIndex = ref(-1)
const localPanelStyle = ref<Record<string, string>>({})
const localListMaxHeight = ref(260)
let activeTriggerEl: HTMLElement | null = null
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
  logTag: 'ZDropdown'
})
const triggerGuard = useOverlayTriggerGuard(nativeOpen)

/**
 * 释放子窗内局部菜单的外部点击、滚动与 ESC 监听。
 *
 * @returns 无返回值。
 */
function releaseLocalListeners(): void {
  cleanupLocalListeners?.()
  cleanupLocalListeners = null
}

/**
 * 按触发器在子窗视口中的边界刷新局部菜单定位。
 *
 * @returns 无返回值。
 */
function updateLocalMenuPosition(): void {
  const trigger = activeTriggerEl
  const childWin = dialogContext?.targetWindow.value
  if (!trigger || !childWin) return
  const rect = trigger.getBoundingClientRect()
  const positioned = computeChildPopoverPosition(rect, childWin.innerWidth, childWin.innerHeight, {
    align: props.align,
    sideOffset: props.sideOffset,
    minWidth: 148,
    maxWidth: 280,
    maxHeight: 260
  })
  localPanelStyle.value = positioned.panelStyle
  localListMaxHeight.value = positioned.listMaxHeight
}

/**
 * 查找下一个或上一个可用菜单项下标。
 *
 * @param current 当前高亮下标。
 * @param step 步进方向（1 或 -1）。
 * @returns 可用菜单项下标；无可用项时返回 -1。
 */
function findNextEnabledItemIndex(current: number, step: 1 | -1): number {
  const total = props.items.length
  if (total === 0) return -1
  for (let offset = 1; offset <= total; offset += 1) {
    const candidate =
      current < 0
        ? step === 1
          ? (offset - 1) % total
          : (total - offset) % total
        : (current + step * offset + total) % total
    if (!props.items[candidate]?.disabled) return candidate
  }
  return -1
}

/**
 * 关闭独立子窗内的局部下拉菜单并按需恢复触发器焦点。
 *
 * @param restoreFocus 是否在关闭后恢复触发器焦点。
 * @returns 无返回值。
 */
function closeLocalMenu(restoreFocus = false): void {
  if (!localOpen.value) return
  localOpen.value = false
  highlightedIndex.value = -1
  releaseLocalListeners()
  emit('update:open', false)
  if (restoreFocus) {
    activeTriggerEl?.focus({ preventScroll: true })
  }
}

/**
 * 选中子窗局部菜单项并通知父级。
 *
 * @param item 被激活的菜单项。
 * @returns 无返回值。
 */
function selectLocalItem(item: ZDropdownItem): void {
  if (item.disabled) return
  closeLocalMenu(true)
  emit('select', item.key)
}

/**
 * 在独立子窗内部打开归属该子窗的下拉菜单。
 *
 * @param trigger 触发下拉菜单的宿主元素。
 * @returns 无返回值。
 */
function openLocalMenu(trigger: HTMLElement): void {
  const childWin = dialogContext?.targetWindow.value
  const childDoc = dialogContext?.targetDocument.value
  if (
    !childWin ||
    !childDoc ||
    !dialogContext ||
    trigger.hasAttribute('disabled') ||
    trigger.getAttribute('aria-disabled') === 'true' ||
    !props.items.length
  ) {
    return
  }

  activeTriggerEl = trigger
  updateLocalMenuPosition()
  highlightedIndex.value = props.items.findIndex((item) => !item.disabled)
  localOpen.value = true
  emit('update:open', true)

  const unregisterOverlay = dialogContext.registerOverlay(() => {
    if (!localOpen.value) return false
    closeLocalMenu(true)
    return true
  })

  const handlePointerDownOutside = (event: PointerEvent): void => {
    const target = event.target as Node | null
    if (!target) return
    if (activeTriggerEl?.contains(target) || localPanelEl.value?.contains(target)) return
    closeLocalMenu(false)
  }

  const handleViewportChange = (event: Event): void => {
    const target = event.target as Node | null
    if (target && localPanelEl.value?.contains(target)) return
    updateLocalMenuPosition()
  }

  const handleWindowBlur = (): void => {
    closeLocalMenu(false)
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
    updateLocalMenuPosition()
    localMenuEl.value?.focus({ preventScroll: true })
  })
}

/**
 * 处理子窗局部菜单的键盘上下移动、回车激活与 ESC 关闭。
 *
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function handleLocalMenuKeydown(event: KeyboardEvent): void {
  if (!localOpen.value) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    highlightedIndex.value = findNextEnabledItemIndex(
      highlightedIndex.value,
      event.key === 'ArrowDown' ? 1 : -1
    )
    return
  }
  if (event.key === 'Home') {
    event.preventDefault()
    highlightedIndex.value = props.items.findIndex((item) => !item.disabled)
    return
  }
  if (event.key === 'End') {
    event.preventDefault()
    for (let i = props.items.length - 1; i >= 0; i -= 1) {
      if (!props.items[i]?.disabled) {
        highlightedIndex.value = i
        break
      }
    }
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const item = props.items[highlightedIndex.value]
    if (item && !item.disabled) selectLocalItem(item)
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeLocalMenu(true)
    return
  }
  if (event.key === 'Tab') {
    closeLocalMenu(false)
  }
}

onBeforeUnmount(() => {
  releaseLocalListeners()
})

/**
 * 以指定触发器元素为锚点打开 Electron 原生玻璃菜单并转发选中结果。
 *
 * @param trigger 触发下拉菜单的宿主元素。
 * @returns 菜单关闭并完成事件转发后结束的 Promise。
 */
async function openNativeMenu(trigger: HTMLElement): Promise<void> {
  // 校验菜单桥接可用、触发器未禁用且具备防重开资格。
  if (
    !showGlassContextMenu ||
    trigger.hasAttribute('disabled') ||
    trigger.getAttribute('aria-disabled') === 'true' ||
    !triggerGuard.canOpen() ||
    !props.items.length
  ) {
    return
  }

  // 仅发送纯数据，避免将组件对象或响应式代理交给 IPC。
  const { left, top, right, bottom } = trigger.getBoundingClientRect()
  const items: GlassContextMenuItem[] = props.items.map((item) => ({
    id: item.key,
    label: item.label,
    type: item.type,
    checked: item.checked,
    icon: typeof item.icon === 'string' ? item.icon : undefined,
    shortcut: item.shortcut,
    mono: item.mono,
    danger: item.danger,
    disabled: item.disabled,
    separatorBefore: item.separatorBefore
  }))

  nativeOpen.value = true
  emit('update:open', true)
  let selectedKey: string | null = null
  try {
    selectedKey = await showGlassContextMenu(items, {
      anchor: { left, top, right, bottom },
      align: props.align,
      sideOffset: props.sideOffset
    })
  } catch (error) {
    console.error('[ZDropdown] 打开菜单失败:', error)
  } finally {
    // 先恢复触发器状态，再执行所选操作；仅在失焦/取消关闭时启动防重开窗口，选中条目后可立即重开。
    nativeOpen.value = false
    triggerGuard.markClosed(selectedKey === null)
    emit('update:open', false)
  }
  if (selectedKey) emit('select', selectedKey)
}

/**
 * 跨文档检测事件目标是否为元素节点，避免独立子窗中 instanceof HTMLElement 失效。
 *
 * @param target 事件目标候选值。
 * @returns 为元素节点时返回 HTMLElement，否则返回 null。
 */
function asElementNode(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== 'object') return null
  return (target as Partial<Node>).nodeType === 1 ? (target as HTMLElement) : null
}

/**
 * 响应触发器点击并打开下拉菜单（子窗走局部菜单，页内走原生玻璃菜单）。
 *
 * @param event 触发器的点击事件。
 * @returns 无返回值。
 */
function handleNativeTriggerClick(event: MouseEvent): void {
  const trigger = asElementNode(event.currentTarget)
  if (isChildWindowMode.value) {
    if (!trigger) return
    if (localOpen.value) {
      closeLocalMenu(false)
    } else {
      openLocalMenu(trigger)
    }
    return
  }
  // 点击原按钮使菜单失焦后，阻止同一次点击立刻重新打开它。
  if (triggerGuard.consumeSuppressedClick()) return
  if (trigger) {
    void openNativeMenu(trigger)
  }
}

/**
 * 支持通过上下方向键在聚焦触发器上展开菜单，并阻止页面默认滚动。
 *
 * @param event 触发器的键盘按下事件。
 * @returns 无返回值。
 */
function handleNativeTriggerKeydown(event: KeyboardEvent): void {
  triggerGuard.handleTriggerPointerCancel()
  // 与 ZSelect 保持一致，拦截上下方向键展开菜单而不触发外层滚动。
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const trigger = asElementNode(event.currentTarget)
  if (
    !trigger ||
    trigger.hasAttribute('disabled') ||
    trigger.getAttribute('aria-disabled') === 'true'
  ) {
    return
  }
  event.preventDefault()
  if (isChildWindowMode.value) {
    if (!localOpen.value) openLocalMenu(trigger)
    return
  }
  if (!nativeOpen.value) {
    void openNativeMenu(trigger)
  }
}
</script>

<template>
  <Primitive
    as-child
    aria-haspopup="menu"
    :aria-expanded="isOpen"
    :data-state="isOpen ? 'open' : 'closed'"
    @pointerdown.capture="triggerGuard.handleTriggerPointerDown"
    @pointercancel.capture="triggerGuard.handleTriggerPointerCancel"
    @keydown.capture="handleNativeTriggerKeydown"
    @click.capture="handleNativeTriggerClick"
  >
    <slot />
  </Primitive>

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
        ref="localMenuEl"
        role="menu"
        tabindex="-1"
        :style="{ maxHeight: `${localListMaxHeight}px` }"
        class="flex flex-col gap-[1px] overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
        @keydown="handleLocalMenuKeydown"
      >
        <template v-for="(item, index) in items" :key="item.key">
          <div
            v-if="item.separatorBefore && index > 0"
            role="separator"
            class="my-1 h-[1px] bg-[var(--z-divider)]"
          />
          <div
            :role="item.type === 'checkbox' ? 'menuitemcheckbox' : 'menuitem'"
            :aria-checked="item.type === 'checkbox' ? Boolean(item.checked) : undefined"
            :aria-disabled="item.disabled ? 'true' : undefined"
            :data-highlighted="index === highlightedIndex ? '' : undefined"
            :data-disabled="item.disabled ? '' : undefined"
            :class="
              cn(
                'relative flex cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-[6px] text-[13px] leading-[1.35] select-none outline-none transition-colors duration-100 motion-reduce:transition-none data-[highlighted]:bg-[var(--z-selection-bg)] data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
                item.danger ? 'text-[var(--z-danger)]' : 'text-[var(--z-fg)]'
              )
            "
            @pointermove="!item.disabled && (highlightedIndex = index)"
            @mousedown.prevent
            @click="selectLocalItem(item)"
          >
            <span
              v-if="item.type === 'checkbox'"
              class="inline-flex size-3.5 shrink-0 items-center justify-center text-[var(--z-accent)]"
            >
              <Check v-if="item.checked" class="size-3.5" :stroke-width="2.5" />
            </span>
            <ZIcon
              v-else-if="typeof item.icon === 'string'"
              :name="item.icon"
              :size="14"
              class="shrink-0 opacity-85"
            />
            <component
              :is="item.icon"
              v-else-if="item.icon"
              class="size-3.5 shrink-0 opacity-85"
            />
            <span :class="cn('min-w-0 flex-1 truncate', item.mono && 'font-mono')">
              {{ item.label }}
            </span>
            <span
              v-if="item.shortcut"
              class="shrink-0 font-mono text-[11px] text-[var(--z-fg-muted)]"
            >
              {{ item.shortcut }}
            </span>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>
