<script setup lang="ts">
import { ZBackButton } from '@ui'
import { useEscapeHandler } from '@/composables'

withDefaults(
  defineProps<{
    /** 子页面标题。 */
    title: string
    /** 可选的内联副标题说明，紧邻标题展示避免额外双层头部。 */
    subtitle?: string
    /** 返回按钮入场动画延迟（毫秒）；无滑入过渡的直出页面可传 0 立即显示。 */
    backAppearDelay?: number
  }>(),
  {
    backAppearDelay: 130
  }
)

const emit = defineEmits<{
  (e: 'back'): void
}>()

/**
 * 返回详情面板的上一级，并消费当前 ESC 事件。
 *
 * @param _event 当前键盘事件。
 * @returns 已消费 ESC 事件。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  emit('back')
  return true
}

// 详情面板作为低优先级兜底，嵌套弹窗和选择器会先处理 ESC。
useEscapeHandler(handleEscape, { priority: 50 })
</script>
<template>
  <!-- 覆盖内容区的详情面板（无遮罩） -->
  <div class="detail-panel">
    <div class="detail-topbar">
      <ZBackButton size="sm" :appear-delay="backAppearDelay" @click="emit('back')" />
      <slot name="header-prefix" />
      <div class="topbar-heading">
        <div class="topbar-title">{{ title }}</div>
        <template v-if="subtitle">
          <span class="topbar-divider" aria-hidden="true"></span>
          <div class="topbar-subtitle">{{ subtitle }}</div>
        </template>
      </div>
      <div class="topbar-spacer"></div>
      <slot name="header-right" />
    </div>

    <div class="detail-scrollable">
      <slot />
    </div>
  </div>
</template>

<style>
/* 全局过渡动画类（供 Transition 组件使用） */

/* slide: 从右进入，向右离开（用于一级↔二级） */
.slide-enter-active {
  transition:
    transform 0.2s ease-out,
    opacity 0.15s ease;
}

.slide-leave-active {
  transition:
    transform 0.18s ease-in,
    opacity 0s;
}

.slide-enter-from {
  transform: translateX(100%);
  opacity: 0;
}

.slide-enter-to {
  transform: translateX(0);
  opacity: 1;
}

.slide-leave-from {
  transform: translateX(0);
  opacity: 1;
}

.slide-leave-to {
  transform: translateX(100%);
  opacity: 1;
}

/* slide-reverse: 从左进入，向左离开（用于二级↔三级） */
.slide-reverse-enter-active {
  transition:
    transform 0.2s ease-out,
    opacity 0.15s ease;
}

.slide-reverse-leave-active {
  transition:
    transform 0.18s ease-in,
    opacity 0s;
}

.slide-reverse-enter-from {
  transform: translateX(-100%);
  opacity: 0;
}

.slide-reverse-enter-to {
  transform: translateX(0);
  opacity: 1;
}

.slide-reverse-leave-from {
  transform: translateX(0);
  opacity: 1;
}

.slide-reverse-leave-to {
  transform: translateX(-100%);
  opacity: 1;
}
</style>

<style scoped>
/* 覆盖内容区的详情面板 */
.detail-panel {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  background: var(--bg-color);
}

.detail-topbar {
  height: 40px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
  border-bottom: 1px solid var(--z-divider);
  flex-shrink: 0;
}

.topbar-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 0 1 auto;
}

.topbar-title {
  flex-shrink: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--z-fg);
}

.topbar-divider {
  width: 1px;
  height: 12px;
  flex-shrink: 0;
  background: var(--z-divider);
}

.topbar-subtitle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--z-fg-secondary);
}

.topbar-spacer {
  flex: 1;
  min-width: 8px;
}

.detail-scrollable {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
</style>
