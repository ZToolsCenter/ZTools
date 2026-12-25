<template>
  <div v-if="items.length > 0" class="main-push-section mb-0.5 flex flex-col">
    <div
      class="section-header group flex min-h-[26px] cursor-pointer items-center justify-between rounded-[6px] px-3 py-0.5 select-none [&:hover]:bg-(--hover-bg)"
      @click="$emit('enter-app')"
    >
      <div class="section-title-row flex items-center gap-[5px]">
        <div class="section-icon-wrap relative size-[15px] shrink-0">
          <img
            v-if="icon"
            :src="icon"
            class="section-icon size-[15px] rounded-[3px] object-contain"
            alt=""
            draggable="false"
          />
          <span
            v-if="pluginName && isDevelopmentPluginName(pluginName)"
            class="section-dev-badge absolute -right-2 -bottom-1.5 inline-flex min-w-[18px] items-center justify-center rounded-[999px] border border-solid border-(--z-canvas) bg-(--z-success-solid) px-1 py-0.5 font-mono text-[8.5px] leading-none font-bold text-white"
            >DEV</span
          >
        </div>
        <div class="section-title text-[13px] leading-[22px] font-semibold">{{ title }}</div>
      </div>
      <div
        class="section-action shrink-0 text-[12px] text-(--text-secondary) opacity-0 [transition:opacity_0.15s] group-[&:hover]:opacity-100"
      >
        进入应用 ›
      </div>
    </div>
    <div class="push-list flex flex-col">
      <div
        v-for="(item, index) in items"
        :key="index"
        class="push-item list-item flex! cursor-pointer items-center gap-2.5 rounded-[6px] px-3 py-[5px] select-none [transition:background-color_0.15s] [&:not(.selected):hover]:bg-(--hover-bg) [&.selected]:bg-[var(--z-selection-bg)]"
        :class="{ selected: index === selectedIndex }"
        @click="$emit('select', item, index)"
      >
        <div
          class="item-icon flex size-5 shrink-0 items-center justify-center [&>img]:size-full [&>img]:object-contain"
        >
          <img
            v-if="item._resolvedIcon || item.icon"
            :src="item._resolvedIcon || item.icon"
            alt=""
            draggable="false"
          />
        </div>
        <div class="item-content flex min-w-0 flex-1 flex-col">
          <!-- eslint-disable vue/no-v-html -->
          <div
            class="item-text truncate text-[13px] leading-5 font-medium text-(--text-color)"
            v-html="getHighlightedText(item.text)"
          ></div>
          <div
            v-if="item.title"
            class="item-title truncate text-[11px] leading-4 text-(--text-secondary)"
            v-html="getHighlightedText(item.title)"
          ></div>
          <!-- eslint-enable vue/no-v-html -->
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { MainPushItem } from '../../composables/useMainPushResults'
import { highlightSubstring } from '../../utils/highlight'
import { isDevelopmentPluginName } from '../../../../shared/pluginRuntimeNamespace'

interface Props {
  title: string
  icon?: string // 标题行图标
  pluginName?: string
  items: MainPushItem[]
  selectedIndex?: number
  searchQuery?: string // 搜索查询（用于高亮）
}

const props = withDefaults(defineProps<Props>(), {
  selectedIndex: -1,
  icon: '',
  pluginName: '',
  searchQuery: ''
})

defineEmits<{
  (e: 'select', item: MainPushItem, index: number): void
  (e: 'enter-app'): void
}>()

function getHighlightedText(text: string): string {
  return highlightSubstring(text, props.searchQuery)
}
</script>

<style scoped>
/* 高亮样式 */
.item-text :deep(mark.highlight),
.item-title :deep(mark.highlight) {
  background-color: transparent;
  color: var(--highlight-color);
  font-weight: 600;
}
</style>
