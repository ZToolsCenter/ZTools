<template>
  <div ref="listRef" class="app-list flex-1 overflow-y-auto px-3">
    <!-- 单一 8 列网格模板，通过 useDraggable 的 disabled 选项按需切换拖拽排序能力 -->
    <div ref="gridRef" class="app-grid grid grid-cols-[repeat(8,1fr)] gap-0">
      <div
        v-for="(app, index) in localApps"
        :key="`${app.name}|${app.path}|${app.featureCode || ''}`"
        :ref="(el) => setItemRef(el, index)"
        class="app-item flex w-full cursor-pointer flex-col items-center overflow-hidden rounded-[8px] select-none [&:not(.selected):hover]:bg-(--z-hover) [&.selected]:bg-[var(--z-selection-bg)]"
        :class="{ selected: index === selectedIndex }"
        :draggable="props.draggable ? undefined : false"
        @click="$emit('select', app)"
        @contextmenu.prevent="$emit('contextmenu', app, $event)"
      >
        <!-- Sortable 需要直接操作 .app-item 根节点。 -->
        <ZTooltip
          :content="getTitleText(app)"
          :delay-duration="450"
          content-class="whitespace-pre-line"
        >
          <div class="flex w-full flex-col items-center px-1.5 pt-2 pb-1.5">
            <div class="app-icon-wrap relative mb-2">
              <!-- 展开时直接加载首屏，远处的选中项仍待进入视口附近再优先请求。 -->
              <ZAdaptiveIcon
                v-if="app.icon && !hasIconError(app)"
                :src="app.icon"
                :loading="index < eagerIconCount ? 'eager' : 'lazy'"
                :fetchpriority="index < GRID_COLUMNS || index === selectedIndex ? 'high' : 'auto'"
                decoding="async"
                class="app-icon size-9 shrink-0 rounded-[8px]"
                draggable="false"
                @error="(e) => onIconError(e, app)"
              />
              <!-- 占位图标（无图标或加载失败时显示） -->
              <div
                v-else
                class="app-icon-placeholder flex size-9 shrink-0 items-center justify-center rounded-[8px] border border-solid border-[var(--z-accent-border)] bg-[var(--z-accent-soft)] text-[14px] font-bold text-[var(--z-accent)]"
              >
                {{ app.name.charAt(0).toUpperCase() }}
              </div>
              <span
                v-if="app.pluginName && isDevelopmentPluginName(app.pluginName)"
                class="app-dev-badge absolute -right-1 -bottom-1 inline-flex min-w-[18px] items-center justify-center rounded-[4px] border border-solid border-(--z-canvas) bg-(--z-warning-solid) px-1 py-0.5 text-[8.5px] leading-none font-bold text-white"
                >DEV</span
              >
              <ZTooltip v-if="props.showPinnedIndicator && app.isPinnedInSearch" content="已置顶">
                <span
                  class="app-pin-badge absolute -top-1 -right-1 inline-flex size-4 items-center justify-center rounded-[50%] border border-solid border-(--z-canvas) bg-[var(--z-accent-solid)] text-[var(--z-accent-solid-fg)] shadow-[var(--z-shadow-xs)]"
                  @pointermove.stop
                >
                  <ZIcon name="pin" :size="12" />
                </span>
              </ZTooltip>
            </div>
            <!-- eslint-disable vue/no-v-html -->
            <span
              class="app-name line-clamp-2 h-[34px] w-full px-1 text-center text-[13px] leading-[17px] font-normal break-all [line-clamp:2]"
              v-html="getHighlightedName(app)"
            ></span>
            <!-- eslint-enable vue/no-v-html -->
          </div>
        </ZTooltip>
      </div>
    </div>
    <ZEmpty
      v-if="apps.length === 0"
      compact
      :icon="Search"
      :title="emptyText || '未找到应用'"
      class="empty-state py-10"
    />
  </div>
</template>

<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import ZEmpty from '@ui/components/ZEmpty.vue'
import { Search } from 'lucide-vue-next'
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from 'vue'
import { useDraggable, type UseDraggableOptions } from 'vue-draggable-plus'
import type { Command } from '../../stores/commandDataStore'
import { highlightMatch } from '../../utils/highlight'
import { GRID_COLUMNS } from '../search/navigationGrid'
import ZAdaptiveIcon from '@ui/components/ZAdaptiveIcon.vue'
import ZIcon from '@ui/components/ZIcon.vue'

import { isDevelopmentPluginName } from '../../../../shared/pluginRuntimeNamespace'

type CommandListItem = Command & { isPinnedInSearch?: boolean }

const props = withDefaults(
  defineProps<{
    apps: CommandListItem[]
    expanded?: boolean
    selectedIndex: number
    emptyText?: string
    draggable?: boolean
    searchQuery?: string // 搜索查询（用于 acronym 高亮）
    showPinnedIndicator?: boolean // 是否显示置顶图标
  }>(),
  {
    expanded: false,
    emptyText: '',
    draggable: false,
    searchQuery: '',
    showPinnedIndicator: false
  }
)

const emit = defineEmits<{
  (e: 'select', app: CommandListItem): void
  (e: 'contextmenu', app: CommandListItem, event: MouseEvent): void
  (e: 'update:apps', apps: CommandListItem[]): void
}>()

const listRef = ref<HTMLElement>()
const gridRef = ref<HTMLElement | null>(null)
const itemRefs = ref<(HTMLElement | null)[]>([])

// 541px 的结果区最多露出 6 行（每行 92px），折叠时仅提前请求首行，避免各组争抢带宽。
const eagerIconCount = computed(() => GRID_COLUMNS * (props.expanded ? 6 : 1))

// 可拖拽列表的受控数据镜像，拖拽重排后经由 update:apps 通知父组件持久化。
const localApps = computed({
  get: () => props.apps,
  set: (value) => emit('update:apps', value)
})

// 将响应式选项整体包裹在 computed 中，保证 props.draggable 变化时自动同步 Sortable disabled 状态。
const draggableOptions = computed<UseDraggableOptions<CommandListItem>>(() => ({
  disabled: !props.draggable,
  animation: 200,
  ghostClass: 'ghost',
  chosenClass: 'chosen'
}))

useDraggable(gridRef, localApps, draggableOptions)

/**
 * 收集列表项对应的根 DOM 元素，供键盘导航滚动定位使用。
 *
 * @param el 模板 ref 传入的元素或组件实例。
 * @param index 当前项在列表中的索引。
 * @returns 无返回值。
 */
function setItemRef(el: Element | ComponentPublicInstance | null, index: number): void {
  // 卸载时清空旧引用，防止列表缩减后残留已脱离文档树的节点。
  itemRefs.value[index] = el instanceof HTMLElement ? el : null
}

/**
 * 将列表容器滚动至指定索引的项目处于可视区域内。
 *
 * @param index 目标列表项索引。
 * @returns 无返回值。
 */
function scrollToIndex(index: number): void {
  if (!listRef.value || index < 0 || index >= itemRefs.value.length) {
    return
  }

  const targetElement = itemRefs.value[index]
  if (!targetElement) {
    return
  }

  const container = listRef.value
  const containerRect = container.getBoundingClientRect()
  const targetRect = targetElement.getBoundingClientRect()

  // 检查是否在可见区域内
  const isAbove = targetRect.top < containerRect.top
  const isBelow = targetRect.bottom > containerRect.bottom

  if (isAbove) {
    // 项目在上方，滚动到顶部对齐
    container.scrollTop = targetElement.offsetTop - container.offsetTop
  } else if (isBelow) {
    // 项目在下方，滚动到底部对齐
    container.scrollTop =
      targetElement.offsetTop -
      container.offsetTop -
      container.clientHeight +
      targetElement.offsetHeight
  }
}

// 监听选中索引变化，自动滚动
watch(
  () => props.selectedIndex,
  (newIndex) => {
    if (newIndex >= 0) {
      nextTick(() => {
        scrollToIndex(newIndex)
      })
    }
  }
)

/**
 * 将服务端高亮区间转换为显示名称的安全 HTML。
 *
 * @param app 服务端显示项。
 * @returns 高亮后的名称 HTML。
 */
function getHighlightedName(app: Command): string {
  return highlightMatch(app.name, props.searchQuery, app.highlightRanges)
}

/**
 * 获取列表项悬浮提示文案。
 *
 * @param app 当前指令条目。
 * @returns 用于 ZTooltip 展示的提示文本。
 */
function getTitleText(app: Command): string {
  // 插件类型：显示功能说明和插件标题
  if (app.type === 'plugin' && app.pluginExplain) {
    const title = app.pluginTitle || app.pluginName || ''
    return title ? `${app.pluginExplain}\n插件应用【${title}】` : app.pluginExplain
  }

  // 其他类型：显示名称
  return app.name
}

// 记录图标加载失败的应用
const iconErrors = ref<Set<string>>(new Set())

/**
 * 记录加载失败的图标键，回退至首字母占位图标。
 *
 * @param _event 图片错误事件。
 * @param app 对应的指令条目。
 * @returns 无返回值。
 */
function onIconError(_event: Event, app: Command): void {
  // 图标键纳入 icon URL，确保后台修复并更新图标路径后能够立即重新加载新图标。
  const key = `${app.path}-${app.featureCode || ''}-${app.name}-${app.icon || ''}`
  iconErrors.value.add(key)
}

/**
 * 检查指定指令的图标是否已加载失败。
 *
 * @param app 待检查的指令条目。
 * @returns 图标加载失败时返回 true，否则返回 false。
 */
function hasIconError(app: Command): boolean {
  const key = `${app.path}-${app.featureCode || ''}-${app.name}-${app.icon || ''}`
  return iconErrors.value.has(key)
}

// 暴露方法供父组件调用
defineExpose({
  scrollToIndex
})
</script>

<style scoped>
/* 拖动时的样式 */
.ghost {
  opacity: 0.5;
}

.ghost:not(.selected):not(:hover) {
  background: var(--z-border);
}

.chosen {
  opacity: 0.8;
}

/* 拖拽模式下，图标和文本防止阻止拖动 */
:deep(.ghost .app-icon),
:deep(.ghost .app-icon-emoji),
:deep(.ghost .app-icon-placeholder),
:deep(.ghost .app-name),
:deep(.chosen .app-icon),
:deep(.chosen .app-icon-emoji),
:deep(.chosen .app-icon-placeholder),
:deep(.chosen .app-name) {
  pointer-events: none;
}

/* 拖拽模式下，图标和文本防止阻止拖动 */
:deep(.app-item[draggable] .app-icon),
:deep(.app-item[draggable] .app-icon-emoji),
:deep(.app-item[draggable] .app-icon-placeholder),
:deep(.app-item[draggable] .app-name) {
  pointer-events: none;
}

/* 应用名称排版：消费双轨 --z-fg 语义令牌，保持亮暗高可读性对比度 */
.app-name {
  font-family: var(--z-font-sans);
  color: var(--z-fg);
}

/* 高亮样式 */
.app-name :deep(mark.highlight) {
  background-color: transparent; /* 不使用背景色 */
  color: var(--z-highlight); /* 橙色文字 */
  font-weight: 600;
}
</style>
