<template>
  <div v-if="apps.length > 0" class="collapsible-section mb-1 flex flex-col">
    <div
      class="section-header group m-0 flex min-h-[30px] items-center justify-between rounded-[6px] px-3 py-0.5 outline-none"
      :class="{
        'clickable cursor-pointer [&:hover]:bg-(--hover-bg) focus-visible:shadow-[inset_0_0_0_2px_var(--z-accent)]':
          canExpand
      }"
      :role="canExpand ? 'button' : undefined"
      :tabindex="canExpand ? 0 : undefined"
      :aria-expanded="canExpand ? isExpanded : undefined"
      @click="canExpand ? toggleExpand() : undefined"
      @keydown.enter.prevent="canExpand ? toggleExpand() : undefined"
      @keydown.space.prevent="canExpand ? toggleExpand() : undefined"
    >
      <div class="section-title p-0 text-[14px] leading-6 font-bold">{{ title }}</div>
      <div
        v-if="canExpand"
        class="expand-btn-text text-[13px] font-normal whitespace-nowrap select-none"
      >
        {{ isExpanded ? '收起' : `展开 (${apps.length})` }}
      </div>
    </div>
    <!-- 统一使用 CommandList，通过 draggable prop 控制 -->
    <div class="list-content mt-1">
      <AppList
        :apps="visibleApps"
        :selected-index="selectedIndex"
        :empty-text="emptyText"
        :draggable="draggable"
        :search-query="searchQuery"
        :show-pinned-indicator="showPinnedIndicator"
        @select="$emit('select', $event)"
        @contextmenu="(app, event) => $emit('contextmenu', app, event)"
        @update:apps="handleAppsUpdate"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import type { Command } from '../../stores/commandDataStore'
import { GRID_COLUMNS } from '../search/navigationGrid'
import AppList from './CommandList.vue'

interface Props {
  title: string // 标题
  apps: Command[] // 应用列表
  selectedIndex?: number // 选中索引
  emptyText?: string // 空状态文本
  draggable?: boolean // 是否支持拖拽
  expanded?: MaybeRefOrGetter<boolean> // 是否展开（v-model）
  itemsPerRow?: number // 每行显示数量
  defaultVisibleRows?: number // 默认显示的行数（折叠时）
  searchQuery?: string // 搜索查询（用于 acronym 高亮）
  showPinnedIndicator?: boolean // 是否显示推荐项的置顶图标
}

const props = withDefaults(defineProps<Props>(), {
  selectedIndex: -1,
  emptyText: '',
  draggable: false,
  expanded: false,
  itemsPerRow: GRID_COLUMNS,
  defaultVisibleRows: 1, // 默认显示1行
  searchQuery: '',
  showPinnedIndicator: false
})

const emit = defineEmits<{
  (e: 'select', app: Command): void
  (e: 'contextmenu', app: Command, event: MouseEvent): void
  (e: 'update:apps', apps: Command[]): void
  (e: 'update:expanded', expanded: boolean): void
}>()

// 默认可见的项目数量
const defaultVisibleCount = computed(() => {
  return props.itemsPerRow * props.defaultVisibleRows
})

// 是否可以展开（列表项数量超过默认可见数量）
const canExpand = computed(() => {
  return props.apps.length > defaultVisibleCount.value
})

// 是否展开
const isExpanded = computed({
  get: () => toValue(props.expanded),
  set: (value) => emit('update:expanded', value)
})

// 可见的应用列表
const visibleApps = computed(() => {
  let result
  if (!canExpand.value) {
    // 不可展开时，显示所有项目
    result = props.apps
  } else if (isExpanded.value) {
    result = props.apps
  } else {
    // 折叠时显示默认行数的项目
    result = props.apps.slice(0, defaultVisibleCount.value)
  }

  return result
})

// 切换展开/收起
function toggleExpand(): void {
  isExpanded.value = !isExpanded.value
}

// 处理拖拽更新
function handleAppsUpdate(newOrder: Command[]): void {
  if (props.expanded) {
    // 展开状态下，直接更新
    emit('update:apps', newOrder)
  } else {
    // 折叠状态下，需要保留隐藏的项目
    const hiddenApps = props.apps.slice(defaultVisibleCount.value)
    const fullList = [...newOrder, ...hiddenApps]
    emit('update:apps', fullList)
  }
}
</script>

<style scoped>
.section-title {
  font-family: var(--z-font-sans);
  color: rgba(0, 0, 0, 0.72);
}

.expand-btn-text {
  font-family: var(--z-font-sans);
  color: rgba(0, 0, 0, 0.55);
  transition: color 0.15s ease;
}

.section-header.clickable:hover .expand-btn-text {
  color: rgba(0, 0, 0, 0.85);
}

@media (prefers-color-scheme: dark) {
  .section-title {
    color: rgba(255, 255, 255, 0.8);
  }

  .expand-btn-text {
    color: rgba(255, 255, 255, 0.65);
  }

  .section-header.clickable:hover .expand-btn-text {
    color: rgba(255, 255, 255, 0.9);
  }
}
</style>
