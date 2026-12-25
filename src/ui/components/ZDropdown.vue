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

const nativeOpen = ref(false)
const { showGlassContextMenu } = useGlassContextMenu({
  isOpen: nativeOpen,
  logTag: 'ZDropdown'
})
const triggerGuard = useOverlayTriggerGuard(nativeOpen)

/**
 * 以当前触发器为锚点打开 Electron 原生玻璃菜单并转发选中结果。
 *
 * @param event 触发器的点击事件。
 * @returns 菜单关闭并完成事件转发后结束的 Promise。
 */
async function handleNativeTriggerClick(event: MouseEvent): Promise<void> {
  // 点击原按钮使菜单失焦后，阻止同一次点击立刻重新打开它。
  const wasSuppressed = triggerGuard.consumeSuppressedClick()
  const trigger = event.currentTarget
  if (
    wasSuppressed ||
    !showGlassContextMenu ||
    !(trigger instanceof HTMLElement) ||
    !triggerGuard.canOpen() ||
    !props.items.length
  )
    return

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
</script>

<template>
  <Primitive
    as-child
    aria-haspopup="menu"
    :aria-expanded="nativeOpen"
    :data-state="nativeOpen ? 'open' : 'closed'"
    @pointerdown.capture="triggerGuard.handleTriggerPointerDown"
    @pointercancel.capture="triggerGuard.handleTriggerPointerCancel"
    @keydown.capture="triggerGuard.handleTriggerPointerCancel"
    @click.capture="handleNativeTriggerClick"
  >
    <slot />
  </Primitive>
</template>
