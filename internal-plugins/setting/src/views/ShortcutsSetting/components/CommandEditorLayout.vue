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
      <div class="editor-footer flex items-center justify-end gap-2 px-5 py-3">
        <slot name="footer" />
      </div>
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

/* 左侧锁定舒适配置区宽度，右侧让出充足空间给目标指令浏览器；保留 CSS Grid 布局契约兼容窄窗与 E2E。 */
.editor-main {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(252px, 312px) minmax(0, 1fr);
  gap: 16px;
  padding: 14px 18px;
  min-height: 0;
  overflow: hidden;
}

.editor-form {
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 4px 12px 8px 4px;
  margin: -4px 0 -4px -4px;
  scrollbar-gutter: stable;
}

.editor-form :deep(.form-item + .form-item) {
  margin-top: 16px;
}

.editor-form :deep(.form-label) {
  display: block;
  font-size: 13px;
  font-weight: 500;
  color: var(--z-fg);
  margin-bottom: 6px;
}

.editor-form :deep(.form-hint) {
  display: block;
  font-size: 12px;
  line-height: 1.45;
  color: var(--z-fg-secondary);
  margin: 6px 0 0;
}

.editor-form :deep(.form-toggle-row) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--z-card-border);
  background: var(--z-surface);
  box-shadow: var(--z-card-shadow);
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
  border-top: 1px solid var(--z-divider);
  background: var(--z-surface);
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
    padding: 0;
    margin: 0;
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
