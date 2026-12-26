<script setup lang="ts">
import { ref } from 'vue'
import { ZBackButton } from '@ui'
import { useEscapeHandler } from '@/composables'

withDefaults(
  defineProps<{
    /** 子页面标题。 */
    title: string
    /** 可选的内联副标题说明，紧邻标题展示避免额外双层头部。 */
    subtitle?: string
    /** 返回按钮入场渐显延迟（毫秒）；默认 0 随详情面板整页同帧进入，显式传正数时启用延迟渐显。 */
    backAppearDelay?: number
  }>(),
  {
    backAppearDelay: 0
  }
)

const emit = defineEmits<{
  (e: 'back'): void
}>()

const panelRef = ref<HTMLElement | null>(null)

/**
 * 返回详情面板的上一级，并消费当前 ESC 事件；面板被隐藏或标记 inert 时放行。
 *
 * @param _event 当前键盘事件。
 * @returns 已消费 ESC 事件时返回 true，未激活时返回 false。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  // 多级推拉导航使用 v-show 或 inert 保留上级面板滚动位置时，隐藏态不得拦截下层或全局 ESC。
  if (
    panelRef.value &&
    (panelRef.value.getClientRects().length === 0 || Boolean(panelRef.value.closest('[inert]')))
  ) {
    return false
  }
  emit('back')
  return true
}

// 详情面板作为低优先级兜底，嵌套弹窗和选择器会先处理 ESC。
useEscapeHandler(handleEscape, { priority: 50 })
</script>
<template>
  <!-- 覆盖内容区的详情面板：保持透明 --z-canvas 透出宿主毛玻璃材质，配合 tokens.css / ZNavigationStack 同帧推拉过渡避免底层文字重影 -->
  <div ref="panelRef" class="detail-panel">
    <div class="detail-topbar">
      <ZBackButton
        size="sm"
        :animate="backAppearDelay > 0"
        :appear-delay="backAppearDelay"
        @click="emit('back')"
      />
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

<style scoped>
/* 覆盖内容区的详情面板（水平推拉过渡统一由 tokens.css 与 ZNavigationStack 管理） */
.detail-panel {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  background: var(--z-canvas);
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
