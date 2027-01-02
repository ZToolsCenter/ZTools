<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { FloatingMessageBoxPayload } from '@shared/floatingDialog'
import ZButton from '@ui/components/ZButton.vue'
import ZConfirmDialog from '@ui/components/ZConfirmDialog.vue'

const props = defineProps<{ payload: FloatingMessageBoxPayload }>()
const emit = defineEmits<{ ready: [height: number]; respond: [index: number]; cancel: [] }>()
const root = ref<HTMLElement>()
const primaryId = computed(() =>
  Math.max(
    0,
    props.payload.buttons.findIndex((_, index) => index !== props.payload.cancelId)
  )
)
const showCancel = computed(
  () => props.payload.cancelId >= 0 && props.payload.cancelId !== primaryId.value
)
const secondaryIds = computed(() =>
  [...props.payload.buttons.keys()].filter(
    (index) => index !== primaryId.value && index !== props.payload.cancelId
  )
)

/**
 * 聚焦调用方声明的默认按钮，并测量确认框的自然内容高度。
 * @returns 无返回值。
 */
function prepareDialog(): void {
  const dialog = root.value?.querySelector<HTMLElement>('[role="alertdialog"]')
  const header = dialog?.querySelector('header')
  const body = dialog?.querySelector<HTMLElement>('.dialog-body')
  const footer = dialog?.querySelector('footer')
  if (!dialog || !header || !body || !footer || !body.firstElementChild) return

  // 按原始索引决定键盘焦点，操作区顺序仍沿用共享确认框样式。
  const { defaultId, cancelId } = props.payload
  let selector = `[data-message-box-action="${defaultId}"]`
  if (defaultId === primaryId.value) selector = '[data-confirm-action]'
  else if (defaultId === cancelId) selector = '[data-cancel-action]'
  const action = dialog.querySelector<HTMLElement>(selector) ?? dialog
  action.focus({ preventScroll: true })

  // 正文高度独立于当前窗口的弹性剩余空间，裁剪后仍可滚动。
  const { paddingTop, paddingBottom } = getComputedStyle(body)
  const height =
    header.getBoundingClientRect().height +
    body.firstElementChild.getBoundingClientRect().height +
    parseFloat(paddingTop) +
    parseFloat(paddingBottom) +
    footer.getBoundingClientRect().height
  emit('ready', height)
}

onMounted(prepareDialog)
</script>

<template>
  <div ref="root" class="h-full message-box">
    <ZConfirmDialog
      open
      variant="window"
      :title="payload.title"
      :message="payload.message"
      :tone="payload.tone"
      :confirm-text="payload.buttons[primaryId]"
      :cancel-text="payload.buttons[payload.cancelId]"
      :show-cancel="showCancel"
      @confirm="emit('respond', primaryId)"
      @cancel="emit('cancel')"
    >
      <template v-if="secondaryIds.length" #secondary-actions>
        <ZButton
          v-for="index in secondaryIds"
          :key="index"
          variant="default"
          size="md"
          class="btn-secondary min-w-[72px]"
          :data-message-box-action="index"
          @click="emit('respond', index)"
        >
          {{ payload.buttons[index] }}
        </ZButton>
      </template>
    </ZConfirmDialog>
  </div>
</template>

<style scoped>
:global(.os-linux) .message-box {
  background-color: var(--z-canvas);
}
</style>
