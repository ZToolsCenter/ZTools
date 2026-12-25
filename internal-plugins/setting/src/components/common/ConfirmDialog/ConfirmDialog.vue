<template>
  <ZConfirmDialog
    :open="visible"
    :title="title"
    :message="message"
    :tone="type"
    :confirm-text="confirmText"
    :cancel-text="cancelText"
    :on-escape-key-down="handleEscapeKeyDown"
    overlay-class="dialog-overlay"
    @confirm="handleConfirm"
    @cancel="handleCancel"
  >
    <div v-if="extraItems.length > 0" class="flex flex-col gap-2.5">
      <ZCheckbox
        v-for="item in extraItems"
        :key="item.id"
        :model-value="currentExtraValues[item.id] ?? false"
        :label="item.message"
        @update:model-value="handleExtraChange(item.id, $event)"
      />
    </div>
  </ZConfirmDialog>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ZCheckbox, ZConfirmDialog } from '@ui'
import { useEscapeHandler } from '@/composables'
import type { ConfirmExtraItem } from '../Toast'

interface Props {
  visible: boolean
  title?: string
  message: string
  type?: 'info' | 'warning' | 'danger'
  confirmText?: string
  cancelText?: string
  extra?: ConfirmExtraItem[]
  extraValues?: Record<string, boolean>
}

const props = withDefaults(defineProps<Props>(), {
  title: '确认操作',
  type: 'info',
  confirmText: '确定',
  cancelText: '取消'
})

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'update:extraValues', value: Record<string, boolean>): void
  (e: 'confirm'): void
  (e: 'cancel'): void
}>()

const extraItems = computed(() => props.extra ?? [])
const currentExtraValues = computed(() => props.extraValues ?? {})

/**
 * 确认操作并关闭确认框。
 *
 * @returns 无返回值。
 */
function handleConfirm(): void {
  // 先发出确认信号再收起弹窗，保持与调用方 Promise 结算顺序一致。
  emit('confirm')
  emit('update:visible', false)
}

/**
 * 取消操作并关闭确认框。
 *
 * @returns 无返回值。
 */
function handleCancel(): void {
  // 派发取消事件并更新可见状态。
  emit('cancel')
  emit('update:visible', false)
}

/**
 * 拦截 Reka UI 自带 ESC 关闭，统一交由设置插件 ESC 栈按优先级处理。
 *
 * @param event Reka UI 键盘事件。
 * @returns 无返回值。
 */
function handleEscapeKeyDown(event: KeyboardEvent): void {
  // 阻止 Reka UI 直接关闭，避免与插件全局 ESC 栈重复触发取消。
  event.preventDefault()
}

/**
 * 响应设置插件 ESC 栈，关闭确认框并消费事件防止宿主退出设置页。
 *
 * @param _event 当前键盘事件。
 * @returns 已消费 ESC 事件。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  // 按下 ESC 视作取消当前确认操作。
  handleCancel()
  return true
}

/**
 * 更新附加复选项状态。
 *
 * @param id 附加项 ID。
 * @param checked 复选框新的勾选状态。
 * @returns 无返回值。
 */
function handleExtraChange(id: string, checked: boolean): void {
  // 基于当前勾选集合构造新映射，避免直接修改 props 对象。
  emit('update:extraValues', {
    ...currentExtraValues.value,
    [id]: checked
  })
}

// 确认框优先级与通用弹窗一致，优先于详情面板响应 ESC。
useEscapeHandler(handleEscape, { enabled: () => props.visible, priority: 300 })
</script>
