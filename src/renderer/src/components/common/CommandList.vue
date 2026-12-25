<template>
  <div ref="listRef" class="app-list flex-1 overflow-y-auto px-3">
    <!-- 可拖拽列表 -->
    <Draggable
      v-if="props.draggable"
      v-model="localApps"
      class="app-grid grid grid-cols-[repeat(8,1fr)] gap-0"
      :item-key="(item: any) => `${item.name}|${item.path}|${item.featureCode || ''}`"
      :animation="200"
      ghost-class="ghost"
      chosen-class="chosen"
      @end="onDragEnd"
    >
      <template #item="{ element: app, index }">
        <div
          :ref="(el) => setItemRef(el, index)"
          class="app-item flex w-full cursor-pointer flex-col items-center overflow-hidden rounded-[8px] select-none [&:not(.selected):hover]:bg-(--hover-bg) [&.selected]:bg-[var(--z-selection-bg)]"
          :class="{ selected: index === selectedIndex }"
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
                <!-- 图片图标 (base64) -->
                <ZAdaptiveIcon
                  v-if="app.icon && !hasIconError(app)"
                  :src="app.icon"
                  loading="lazy"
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
                  class="app-dev-badge absolute -right-1 -bottom-1 inline-flex min-w-[18px] items-center justify-center rounded-[999px] border border-solid border-(--z-canvas) bg-(--z-success-solid) px-1 py-0.5 font-mono text-[8.5px] leading-none font-bold text-white"
                  >DEV</span
                >
                <ZTooltip v-if="props.showPinnedIndicator && app.isPinnedInSearch" content="已置顶">
                  <span
                    class="app-pin-badge absolute -top-1 -right-1 inline-flex size-4 items-center justify-center rounded-[50%] border border-solid border-(--bg-color) bg-[var(--z-accent-solid)] text-[var(--z-accent-solid-fg)] shadow-[0_1px_3px_rgb(0_0_0/18%)]"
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
      </template>
    </Draggable>
    <!-- 普通列表 -->
    <div v-if="!props.draggable" class="app-grid grid grid-cols-[repeat(8,1fr)] gap-0">
      <ZTooltip
        v-for="(app, index) in apps"
        :key="`${app.path}-${app.featureCode || ''}-${app.name}`"
        :content="getTitleText(app)"
        :delay-duration="450"
        content-class="whitespace-pre-line"
      >
        <div
          :ref="(el) => setItemRef(el, index)"
          class="app-item flex w-full cursor-pointer flex-col items-center overflow-hidden rounded-[8px] px-1.5 pt-2 pb-1.5 select-none [&:not(.selected):hover]:bg-(--hover-bg) [&.selected]:bg-[var(--z-selection-bg)]"
          :class="{ selected: index === selectedIndex }"
          draggable="false"
          @click="$emit('select', app)"
          @contextmenu.prevent="$emit('contextmenu', app, $event)"
        >
          <div class="app-icon-wrap relative mb-2">
            <!-- 图片图标 (base64) -->
            <ZAdaptiveIcon
              v-if="app.icon && !hasIconError(app)"
              :src="app.icon"
              loading="lazy"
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
              class="app-dev-badge absolute -right-1 -bottom-1 inline-flex min-w-[18px] items-center justify-center rounded-[999px] border border-solid border-(--z-canvas) bg-(--z-success-solid) px-1 py-0.5 font-mono text-[8.5px] leading-none font-bold text-white"
              >DEV</span
            >
            <ZTooltip v-if="props.showPinnedIndicator && app.isPinnedInSearch" content="已置顶">
              <span
                class="app-pin-badge absolute -top-1 -right-1 inline-flex size-4 items-center justify-center rounded-[50%] border border-solid border-(--bg-color) bg-[var(--z-accent-solid)] text-[var(--z-accent-solid-fg)] shadow-[0_1px_3px_rgb(0_0_0/18%)]"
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
    <div
      v-if="apps.length === 0"
      class="empty-state p-10 text-center text-[14px] text-(--text-secondary)"
    >
      {{ emptyText || '未找到应用' }}
    </div>
  </div>
</template>

<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from 'vue'
import Draggable from 'vuedraggable'
import type { Command } from '../../stores/commandDataStore'
import { highlightMatch } from '../../utils/highlight'
import ZAdaptiveIcon from '@ui/components/ZAdaptiveIcon.vue'
import ZIcon from '@ui/components/ZIcon.vue'

import { isDevelopmentPluginName } from '../../../../shared/pluginRuntimeNamespace'

type CommandListItem = Command & { isPinnedInSearch?: boolean }

const props = withDefaults(
  defineProps<{
    apps: CommandListItem[]
    selectedIndex: number
    emptyText?: string
    draggable?: boolean
    searchQuery?: string // 搜索查询（用于 acronym 高亮）
    showPinnedIndicator?: boolean // 是否显示置顶图标
  }>(),
  {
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

// 可拖拽列表的数据绑定
const localApps = computed({
  get: () => props.apps,
  set: (value) => emit('update:apps', value)
})

function onDragEnd(): void {
  // 拖动结束后自动通过 v-model 更新
}

const listRef = ref<HTMLElement>()
const itemRefs = ref<(HTMLElement | null)[]>([])

function setItemRef(el: Element | ComponentPublicInstance | null, index: number): void {
  if (el instanceof HTMLElement) {
    itemRefs.value[index] = el
  }
}

// 滚动到指定索引的项目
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
 * @param app 服务端显示项
 * @returns 高亮后的名称
 */
function getHighlightedName(app: Command): string {
  return highlightMatch(app.name, props.searchQuery, app.highlightRanges)
}

// 获取 title 文本（悬浮提示）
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

function onIconError(_event: Event, app: Command): void {
  // 图标加载失败，标记该应用
  const key = `${app.path}-${app.featureCode || ''}-${app.name}`
  iconErrors.value.add(key)
}

// 检查图标是否加载失败
function hasIconError(app: Command): boolean {
  const key = `${app.path}-${app.featureCode || ''}-${app.name}`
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
  background: var(--border-color);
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

/* 应用名称排版（对齐 uTools 清晰度与亮暗层次） */
.app-name {
  font-family: var(--z-font-sans);
  color: rgba(0, 0, 0, 0.88);
}

@media (prefers-color-scheme: dark) {
  .app-name {
    color: rgba(255, 255, 255, 0.94);
  }
}

/* 高亮样式 */
.app-name :deep(mark.highlight) {
  background-color: transparent; /* 不使用背景色 */
  color: var(--highlight-color); /* 橙色文字 */
  font-weight: 600;
}
</style>
