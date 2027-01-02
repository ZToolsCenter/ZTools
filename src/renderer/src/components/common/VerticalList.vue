<template>
  <div
    v-if="apps.length > 0"
    ref="listRootRef"
    class="vertical-list relative w-full"
    :style="{ height: `${totalListHeight}px` }"
  >
    <template v-for="virtualRow in virtualRows" :key="String(virtualRow.key)">
      <div
        v-if="apps[virtualRow.index]"
        class="list-item absolute top-0 left-0 box-border flex h-[52px] w-full shrink-0 cursor-pointer items-center gap-3 rounded-[6px] px-3 py-2 select-none [transition:background-color_0.15s] [&:not(.selected):hover]:bg-(--z-hover) [&.selected]:bg-[var(--z-selection-bg)]"
        :style="{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }"
        :class="{ selected: virtualRow.index === selectedIndex }"
        @click="$emit('select', apps[virtualRow.index])"
        @contextmenu.prevent="$emit('contextmenu', apps[virtualRow.index], $event)"
      >
        <div class="item-icon relative flex size-8 shrink-0 items-center justify-center">
          <ZAppIcon
            :src="apps[virtualRow.index].icon"
            :name="apps[virtualRow.index].name"
            :size="32"
          />
          <span
            v-if="quickLaunchIndices.includes(virtualRow.index)"
            class="quick-launch-badge pointer-events-none absolute -right-1 -bottom-1 z-20 inline-flex size-4 items-center justify-center rounded-[5px] border border-solid border-(--z-canvas) text-[10px] leading-none font-bold tabular-nums select-none"
            aria-hidden="true"
          >
            {{ quickLaunchIndices.indexOf(virtualRow.index) + 1 }}
          </span>
          <span
            v-else-if="
              apps[virtualRow.index].pluginName &&
              isDevelopmentPluginName(apps[virtualRow.index].pluginName!)
            "
            class="item-dev-badge absolute -right-[5px] -bottom-[5px] z-10 inline-flex min-w-[18px] items-center justify-center rounded-[4px] border border-solid border-(--z-canvas) bg-(--z-warning-solid) px-1 py-0.5 text-[9px] leading-none font-bold text-white"
            >DEV</span
          >
        </div>
        <div class="item-content flex min-w-0 flex-1 flex-col gap-0.5">
          <!-- eslint-disable vue/no-v-html -->
          <div
            class="item-title truncate text-[14px] font-medium text-(--z-fg)"
            v-html="getHighlightedName(apps[virtualRow.index])"
          ></div>
          <!-- eslint-enable vue/no-v-html -->
          <div
            v-if="getSubtitle(apps[virtualRow.index])"
            class="item-subtitle truncate text-[12px] text-(--z-fg-secondary)"
          >
            {{ getSubtitle(apps[virtualRow.index]) }}
          </div>
        </div>
        <div
          v-if="
            apps[virtualRow.index].type === 'plugin' &&
            (apps[virtualRow.index].pluginTitle || apps[virtualRow.index].pluginName)
          "
          class="item-badge shrink-0 rounded-[4px] bg-(--z-control) px-2 py-0.5 text-[11px] text-(--z-fg-secondary)"
        >
          {{ apps[virtualRow.index].pluginTitle || apps[virtualRow.index].pluginName }}
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { useVirtualizer } from '@tanstack/vue-virtual'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import ZAppIcon from '@ui/components/ZAppIcon.vue'
import { getVisibleQuickLaunchIndices } from '../../composables/useListQuickLaunch'
import type { Command } from '../../stores/commandDataStore'
import { highlightMatch } from '../../utils/highlight'
import { isDevelopmentPluginName } from '../../../../shared/pluginRuntimeNamespace'

const ITEM_HEIGHT = 52
const ITEM_GAP = 2

interface Props {
  apps: Command[]
  selectedIndex?: number
  searchQuery?: string // 搜索查询（用于高亮）
  scrollElement?: HTMLElement | null
  showQuickLaunchNumbers?: boolean
  reservedDigits?: number[]
}

const props = withDefaults(defineProps<Props>(), {
  selectedIndex: -1,
  searchQuery: '',
  scrollElement: null,
  showQuickLaunchNumbers: false
})

const listRootRef = ref<HTMLElement | null>(null)
const scrollMargin = ref(0)
const viewport = ref<{ top: number; bottom: number } | null>(null)

/**
 * 解析当前虚拟列表绑定的滚动容器，优先使用外部传入元素，否则回退到最近可滚动祖先。
 *
 * @returns 虚拟滚动器监听的滚动容器元素，未挂载时返回 null。
 */
function resolveScrollElement(): HTMLElement | null {
  if (props.scrollElement) return props.scrollElement
  const root = listRootRef.value
  if (!root) return null
  return (root.closest('.scrollable-content') as HTMLElement | null) ?? root.parentElement
}

const scrollContainer = computed(resolveScrollElement)

/**
 * 更新列表在滚动内容中的起点及容器当前的可视区间。
 * @returns 无返回值。
 */
function updateViewport(): void {
  const root = listRootRef.value
  const container = scrollContainer.value
  if (!root || !container) {
    viewport.value = null
    scrollMargin.value = 0
    return
  }

  // 以滚动容器内边缘为原点，让虚拟行和视口使用同一套坐标。
  const top = container.scrollTop
  scrollMargin.value =
    root.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    container.clientTop +
    top
  viewport.value = { top, bottom: top + container.clientHeight }
}

// 即使虚拟行范围保持不变，滚动和尺寸变化也可能让边缘行跨过半行阈值。
useEventListener(scrollContainer, 'scroll', updateViewport, { passive: true })
useResizeObserver([scrollContainer, listRootRef], updateViewport)
watch([scrollContainer, listRootRef], updateViewport, { flush: 'post' })

/**
 * 为列表项生成稳定的虚拟滚动键值，避免结果集更新时复用错误节点。
 *
 * @param index 结果数组中的下标。
 * @returns 稳定唯一的字符串键值。
 */
function getItemKey(index: number): string {
  const app = props.apps[index]
  if (!app) return String(index)
  return `${app.name}|${app.path}|${app.featureCode || ''}|${index}`
}

const virtualizerOptions = computed(() => ({
  count: props.apps.length,
  getScrollElement: resolveScrollElement,
  estimateSize: () => ITEM_HEIGHT,
  gap: ITEM_GAP,
  scrollMargin: scrollMargin.value,
  overscan: 8,
  getItemKey
}))

const rowVirtualizer = useVirtualizer(virtualizerOptions)
const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems())
const totalListHeight = computed(() => rowVirtualizer.value.getTotalSize())
const quickLaunchIndices = computed(() =>
  props.showQuickLaunchNumbers && viewport.value
    ? getVisibleQuickLaunchIndices(virtualRows.value, viewport.value, props.reservedDigits)
    : []
)

/**
 * 将指定索引的结果项滚入可见视口，兼容键盘上下导航定位未挂载节点。
 *
 * @param index 目标结果下标。
 * @returns 无返回值。
 */
function scrollToIndex(index: number): void {
  if (index < 0 || index >= props.apps.length) return
  rowVirtualizer.value.scrollToIndex(index, { align: 'auto' })
}

// 键盘上下切换选中项时自动将其滚入视野。
watch(
  () => props.selectedIndex,
  (nextIndex) => {
    scrollToIndex(nextIndex)
  },
  { flush: 'post' }
)

defineEmits<{
  (e: 'select', app: Command): void
  (e: 'contextmenu', app: Command, event: MouseEvent): void
}>()

defineExpose({
  scrollToIndex,
  quickLaunchIndices
})

/**
 * 将服务端高亮区间转换为显示名称的安全 HTML。
 * @param app 服务端显示项
 * @returns 高亮后的名称
 */
function getHighlightedName(app: Command): string {
  return highlightMatch(app.name, props.searchQuery, app.highlightRanges)
}

/**
 * 提取结果项副标题文案（优先插件功能说明，其次本地应用路径）。
 *
 * @param app 搜索结果指令对象。
 * @returns 副标题文本；无可展示信息时返回空字符串。
 */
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
  color: var(--z-highlight);
  font-weight: 600;
}

/* 列表模式数字快捷启动角标：锚定于 32x32 图标右下角，保留图标主体并遵循主题实色对比度令牌。 */
.quick-launch-badge {
  font-family: var(--z-font-sans);
  color: var(--z-accent-solid-fg);
  background-color: var(--z-accent-solid);
  box-shadow: var(--z-solid-shadow);
}

/* 保留入场动效，重新编号时立即移除旧角标，避免残留相同数字。 */
@keyframes quick-launch-badge-enter {
  from {
    opacity: 0;
    transform: scale(0.85);
  }
}

@media (prefers-reduced-motion: no-preference) {
  .quick-launch-badge {
    animation: quick-launch-badge-enter 120ms cubic-bezier(0.22, 1, 0.36, 1);
  }
}
</style>
