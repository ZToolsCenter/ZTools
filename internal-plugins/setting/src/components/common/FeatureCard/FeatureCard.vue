<script setup lang="ts">
import { useIntersectionObserver } from '@vueuse/core'
import { ref, type ComponentPublicInstance } from 'vue'
import { ZAdaptiveIcon, ZCard } from '@ui'

interface Feature {
  name?: string
  code?: string
  explain?: string
  icon?: string
}

defineProps<{
  feature: Feature
}>()

const hasError = ref(false)
const isVisible = ref(false)
const cardRef = ref<ComponentPublicInstance | HTMLElement | null>(null)

/**
 * 标记功能图标加载失败以展示首字母占位符。
 *
 * @returns 无返回值。
 */
function handleIconError(): void {
  hasError.value = true
}

// 提前 200px 进入视口即触发图标渲染并停止观察，减少长列表渲染开销。
const { stop, isSupported } = useIntersectionObserver(
  cardRef,
  ([entry]) => {
    if (entry?.isIntersecting) {
      isVisible.value = true
      stop()
    }
  },
  { rootMargin: '200px' }
)

// 缺少 IntersectionObserver 的环境下直接展示图标。
if (!isSupported.value) {
  isVisible.value = true
}
</script>
<template>
  <ZCard
    ref="cardRef"
    padding="none"
    class="feature-card flex cursor-default flex-col gap-2 px-3.5 py-3"
  >
    <div class="feature-header">
      <div v-if="feature.icon" class="feature-icon">
        <!-- 未进入可视区域时显示轻量占位符 -->
        <div v-if="!isVisible" class="icon-placeholder icon-lazy-placeholder">
          {{ (feature.explain || feature.name || 'F').charAt(0).toUpperCase() }}
        </div>
        <template v-else>
          <span v-if="feature.icon.length <= 2" class="icon-emoji">{{ feature.icon }}</span>
          <ZAdaptiveIcon
            v-else-if="!hasError"
            :src="feature.icon"
            draggable="false"
            @error="handleIconError"
          />
          <div v-else class="icon-placeholder">
            {{ (feature.explain || feature.name || 'F').charAt(0).toUpperCase() }}
          </div>
        </template>
      </div>
      <div class="feature-title">
        {{ feature.explain || feature.name }}
      </div>
    </div>
    <div class="feature-commands">
      <slot></slot>
    </div>
  </ZCard>
</template>

<style scoped>
.feature-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.feature-icon {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  overflow: hidden;
}

.feature-icon img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.feature-icon .icon-emoji {
  font-size: 16px;
  line-height: 1;
}

.feature-icon .icon-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--z-control);
  color: var(--z-fg-secondary);
  font-size: 12px;
  font-weight: 600;
  border-radius: 6px;
}

.feature-title {
  flex: 1;
  font-size: 13px;
  font-weight: 500;
  color: var(--z-fg);
  line-height: 1.4;
}

.feature-commands {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* 懒加载占位符 */
.icon-lazy-placeholder {
  opacity: 0.4;
}
</style>
