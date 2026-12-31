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
        :style="{ transform: `translateY(${virtualRow.start}px)` }"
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
            v-if="
              apps[virtualRow.index].pluginName &&
              isDevelopmentPluginName(apps[virtualRow.index].pluginName!)
            "
            class="item-dev-badge absolute -right-[5px] -bottom-[5px] inline-flex min-w-[18px] items-center justify-center rounded-[4px] border border-solid border-(--z-canvas) bg-(--z-warning-solid) px-1 py-0.5 text-[9px] leading-none font-bold text-white"
            >DEV</span
          >
          <Transition name="quick-launch-mask">
            <span
              v-if="getQuickLaunchNumber(virtualRow.index) !== null"
              class="quick-launch-overlay pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[7px] text-[15px] leading-none font-bold tabular-nums select-none"
              :data-quick-launch-number="getQuickLaunchNumber(virtualRow.index)"
              aria-hidden="true"
            >
              {{ getQuickLaunchNumber(virtualRow.index) }}
            </span>
          </Transition>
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
import { getActivePinia } from 'pinia'
import { computed, ref, watch } from 'vue'
import ZAppIcon from '@ui/components/ZAppIcon.vue'
import type { Command } from '../../stores/commandDataStore'
import { useWindowStore } from '../../stores/windowStore'
import { highlightMatch } from '../../utils/highlight'
import { isDevelopmentPluginName } from '../../../../shared/pluginRuntimeNamespace'

const ITEM_HEIGHT = 52
const ITEM_GAP = 2
const QUICK_LAUNCH_MAX_ITEMS = 9

interface Props {
  apps: Command[]
  selectedIndex?: number
  searchQuery?: string // 搜索查询（用于高亮）
  scrollElement?: HTMLElement | null
  showQuickLaunchNumbers?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  selectedIndex: -1,
  searchQuery: '',
  scrollElement: null,
  showQuickLaunchNumbers: undefined
})

// 在存在活跃 Pinia 实例时直连窗口状态，响应列表数字快捷启动修饰键按住状态。
const windowStore = getActivePinia() ? useWindowStore() : null

const showQuickLaunchOverlay = computed(() => {
  if (props.showQuickLaunchNumbers !== undefined) {
    return props.showQuickLaunchNumbers
  }
  return Boolean(windowStore?.listQuickLaunchActive)
})

const listRootRef = ref<HTMLElement | null>(null)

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
  overscan: 8,
  getItemKey
}))

const rowVirtualizer = useVirtualizer(virtualizerOptions)
const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems())
const totalListHeight = computed(() => rowVirtualizer.value.getTotalSize())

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
  scrollToIndex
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
 * 计算指定结果下标在列表模式数字快捷启动激活时应显示的 1-9 序号。
 *
 * @param index 当前结果项在列表中的 0 基下标。
 * @returns 处于激活态且位于前 9 项内时返回 1 至 9 的序号，否则返回 null。
 */
function getQuickLaunchNumber(index: number): number | null {
  // 仅在修饰键按住且结果位于前 9 项（下标 0-8）时覆盖图标显示序号。
  if (!showQuickLaunchOverlay.value || index < 0 || index >= QUICK_LAUNCH_MAX_ITEMS) {
    return null
  }
  return index + 1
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

/* 列表模式数字快捷启动主题遮罩：严格覆于 32x32 图标盒内，不改变行布局并遵循主题对比度令牌。 */
.quick-launch-overlay {
  font-family: var(--z-font-sans);
  color: var(--z-accent-solid-fg);
  background-color: color-mix(in srgb, var(--z-accent-solid) 88%, transparent);
  backdrop-filter: blur(2px);
  box-shadow: var(--z-solid-shadow);
}

.quick-launch-mask-enter-active {
  transition:
    opacity 120ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 120ms cubic-bezier(0.22, 1, 0.36, 1);
}

.quick-launch-mask-leave-active {
  transition:
    opacity 90ms ease-out,
    transform 90ms ease-out;
}

.quick-launch-mask-enter-from,
.quick-launch-mask-leave-to {
  opacity: 0;
  transform: scale(0.92);
}

@media (prefers-reduced-motion: reduce) {
  .quick-launch-mask-enter-active,
  .quick-launch-mask-leave-active {
    transition: none;
  }

  .quick-launch-mask-enter-from,
  .quick-launch-mask-leave-to {
    transform: none;
  }
}
</style>
