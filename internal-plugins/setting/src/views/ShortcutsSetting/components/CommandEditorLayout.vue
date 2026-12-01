<script setup lang="ts">
import DetailPanel from '@/components/common/DetailPanel/DetailPanel.vue'

defineProps<{ title: string }>()
const emit = defineEmits<{ (e: 'back'): void }>()
</script>

<template>
  <DetailPanel :title="title" @back="emit('back')">
    <div class="editor-wrapper">
      <div class="editor-main">
        <div class="editor-form"><slot /></div>
        <div class="editor-selector"><slot name="target" /></div>
      </div>
      <div class="editor-footer"><slot name="footer" /></div>
    </div>
  </DetailPanel>
</template>

<style scoped>
.editor-wrapper {
  height: 100%;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}

.editor-main {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) min(48%, 320px);
  gap: 12px;
  padding: 14px 16px;
  min-height: 0;
  overflow: hidden;
}

.editor-form {
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding-inline-end: 12px;
  scrollbar-gutter: stable;
}

.editor-form :deep(.form-item + .form-item) {
  margin-top: 16px;
}

.editor-form :deep(.form-label) {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  margin-bottom: 6px;
}

.editor-form :deep(.form-hint) {
  display: block;
  font-size: 12px;
  color: var(--text-secondary);
  margin: 6px 0 0;
}

.editor-form :deep(.form-toggle-row) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.editor-form :deep(.form-toggle-row .form-label) {
  margin: 0;
}

.editor-selector {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.editor-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid var(--divider-color);
  background: var(--bg-color);
}

/* 分离窗口收窄后让表单和目标列表上下排列，操作按钮仍固定在底部。 */
@container (max-width: 450px) {
  .editor-main {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    scrollbar-gutter: stable;
  }

  .editor-form {
    flex: none;
    overflow: visible;
    padding-inline-end: 0;
  }

  .editor-selector {
    flex: none;
    height: clamp(220px, 50vh, 360px);
  }
}
</style>

<style>
/* 同步移动两页，列表从左侧进出，编辑器从右侧进出。 */
.command-editor-slide-enter-active,
.command-editor-slide-leave-active {
  transition: transform 200ms ease;
}

.command-editor-slide-leave-active {
  pointer-events: none;
}

.command-editor-slide-enter-from,
.command-editor-slide-leave-to {
  transform: translateX(100%);
}

.scrollable-content.command-editor-slide-enter-from,
.scrollable-content.command-editor-slide-leave-to {
  transform: translateX(-100%);
}

@media (prefers-reduced-motion: reduce) {
  .command-editor-slide-enter-active,
  .command-editor-slide-leave-active {
    transition: none;
  }
}
</style>
