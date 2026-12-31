<script setup lang="ts">
import { ref, type Component } from 'vue'
import { Primitive } from 'reka-ui'
import type { GlassContextMenuItem } from '@shared/contextMenu'
import { useGlassContextMenu } from '../composables/useGlassContextMenu'
import { useOverlayTriggerGuard } from '../composables/useOverlayTriggerGuard'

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

const isOpen = ref(false)
const { showGlassContextMenu, closeGlassContextMenu } = useGlassContextMenu({
  logTag: 'ZDropdown'
})
const triggerGuard = useOverlayTriggerGuard(isOpen)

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

  isOpen.value = true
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
    isOpen.value = false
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
 * 响应触发器点击并打开原生下拉菜单。
 *
 * @param event 触发器的点击事件。
 * @returns 无返回值。
 */
function handleNativeTriggerClick(event: MouseEvent): void {
  const trigger = asElementNode(event.currentTarget)
  // 同一次点击既不重开已失焦的菜单，也可以取消仍在测量的菜单。
  if (triggerGuard.consumeSuppressedClick()) {
    if (isOpen.value) void closeGlassContextMenu?.()
    return
  }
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
  if (!isOpen.value) {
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
</template>
