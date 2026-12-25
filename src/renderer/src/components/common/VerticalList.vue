<template>
  <div
    v-if="apps.length > 0"
    class="vertical-list flex flex-col gap-0.5"
    :style="{
      paddingTop: startIndex * 54 + 'px',
      paddingBottom: (apps.length - endIndex) * 54 + 'px'
    }"
  >
    <div
      v-for="(app, index) in visibleApps"
      :key="app.name + '|' + app.path + (app.featureCode || '')"
      class="list-item box-border flex! h-[52px] shrink-0 cursor-pointer items-center gap-3 rounded-[6px] px-3 py-2 select-none [transition:background-color_0.15s] [&:not(.selected):hover]:bg-(--hover-bg) [&.selected]:bg-[var(--z-selection-bg)]"
      :class="{ selected: index + startIndex === selectedIndex }"
      @click="$emit('select', app)"
      @contextmenu.prevent="$emit('contextmenu', app, $event)"
    >
      <div
        class="item-icon relative flex size-8 shrink-0 items-center justify-center [&>img]:size-full [&>img]:object-contain"
      >
        <ZAdaptiveIcon
          v-if="app.icon"
          :src="app.icon"
          class="size-full object-contain"
          alt=""
          draggable="false"
        />
        <span
          v-if="app.pluginName && isDevelopmentPluginName(app.pluginName)"
          class="item-dev-badge absolute -right-[5px] -bottom-[5px] inline-flex min-w-[18px] items-center justify-center rounded-[999px] border border-solid border-(--z-canvas) bg-(--z-success-solid) px-1 py-0.5 font-mono text-[8.5px] leading-none font-bold text-white"
          >DEV</span
        >
      </div>
      <div class="item-content flex min-w-0 flex-1 flex-col gap-0.5">
        <!-- eslint-disable vue/no-v-html -->
        <div
          class="item-title truncate text-[14px] font-medium text-(--text-color)"
          v-html="getHighlightedName(app)"
        ></div>
        <!-- eslint-enable vue/no-v-html -->
        <div
          v-if="getSubtitle(app)"
          class="item-subtitle truncate text-[12px] text-(--text-secondary)"
        >
          {{ getSubtitle(app) }}
        </div>
      </div>
      <div
        v-if="app.type === 'plugin' && (app.pluginTitle || app.pluginName)"
        class="item-badge shrink-0 rounded-[4px] bg-(--control-bg) px-2 py-0.5 text-[11px] text-(--text-secondary)"
      >
        {{ app.pluginTitle || app.pluginName }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import ZAdaptiveIcon from '@ui/components/ZAdaptiveIcon.vue'
import type { Command } from '../../stores/commandDataStore'
import { highlightMatch } from '../../utils/highlight'
import { isDevelopmentPluginName } from '../../../../shared/pluginRuntimeNamespace'

interface Props {
  apps: Command[]
  selectedIndex?: number
  searchQuery?: string // 搜索查询（用于高亮）
  scrollTop?: number
}

const props = withDefaults(defineProps<Props>(), {
  selectedIndex: -1,
  searchQuery: '',
  scrollTop: 0
})

// 只挂载可见区域与预留行，完整结果仍供键盘导航使用。
const startIndex = computed(() =>
  Math.min(Math.max(0, props.apps.length - 24), Math.max(0, Math.floor(props.scrollTop / 54) - 6))
)
const endIndex = computed(() => Math.min(props.apps.length, startIndex.value + 24))
const visibleApps = computed(() => props.apps.slice(startIndex.value, endIndex.value))

defineEmits<{
  (e: 'select', app: Command): void
  (e: 'contextmenu', app: Command, event: MouseEvent): void
}>()

/**
 * 将服务端高亮区间转换为显示名称的安全 HTML。
 * @param app 服务端显示项
 * @returns 高亮后的名称
 */
function getHighlightedName(app: Command): string {
  return highlightMatch(app.name, props.searchQuery, app.highlightRanges)
}

function getSubtitle(app: Command): string {
  if (app.pluginExplain) {
    return app.pluginExplain
  }

  if (app.type === 'direct' && app.subType !== 'system-setting' && app.path) {
    return app.path
  }

  return ''
}
</script>

<style scoped>
/* 高亮样式 */
.item-title :deep(mark.highlight) {
  background-color: transparent;
  color: var(--highlight-color);
  font-weight: 600;
}
</style>
