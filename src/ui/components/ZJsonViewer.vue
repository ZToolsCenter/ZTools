<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, type HTMLAttributes } from 'vue'
import VueJsonPretty from 'vue-json-pretty'
import 'vue-json-pretty/lib/styles.css'
import { useClipboardCopy } from '../composables/useClipboardCopy'
import { useColorScheme } from '../composables/useColorScheme'
import {
  JSON_VIEWER_VIRTUAL_ITEM_HEIGHT,
  normalizeJsonViewerVirtualHeight,
  useJsonViewerState
} from '../composables/useJsonViewerState'
import { cn } from '../utils/cn'
import ZButton from './ZButton.vue'
import ZIcon from './ZIcon.vue'

const props = withDefaults(
  defineProps<{
    /** 待渲染的数据，支持对象、数组、基础值或 JSON 字符串。 */
    data: unknown
    /** 默认展开深度，默认 3 层。 */
    deep?: number
    /** 是否显示左侧行号。 */
    showLineNumber?: boolean
    /** 是否显示容器子节点数量提示。 */
    showLength?: boolean
    /** 是否显示折叠箭头图标。 */
    showIcon?: boolean
    /** 是否显示引导缩进虚线。 */
    showLine?: boolean
    /** 是否显示顶部精简工具栏（展开/收起、复制）。 */
    showToolbar?: boolean
    /** 是否显示全部展开/收起切换按钮。 */
    showToggleExpand?: boolean
    /** 是否显示一键复制原文按钮。 */
    showCopy?: boolean
    /** 紧凑模式（隐藏顶部栏，在右上角提供悬浮轻复制按钮）。 */
    compact?: boolean
    /** 显式控制是否开启虚拟模式；未传时按节点数阈值自动开启。 */
    virtual?: boolean
    /** 虚拟滚动视口高度（像素）。 */
    virtualHeight?: number
    /** 自动开启虚拟模式的估算节点数阈值。 */
    virtualThreshold?: number
    /** 非虚拟模式下的最大内容高度（如 240px）。 */
    maxHeight?: string
    /** 空数据占位提示文本。 */
    emptyText?: string
    /** 容器额外样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    deep: 3,
    showLineNumber: false,
    showLength: true,
    showIcon: true,
    showLine: true,
    showToolbar: true,
    showToggleExpand: true,
    showCopy: true,
    compact: false,
    virtual: undefined,
    virtualHeight: 360,
    virtualThreshold: 200,
    maxHeight: undefined,
    emptyText: '暂无内容'
  }
)

const { isDark: systemDark } = useColorScheme()
const rootThemeClass = ref<'dark' | 'light' | null>(null)
let themeClassObserver: MutationObserver | null = null

/**
 * 读取 documentElement 上显式挂载的主题类，确保手动切换明暗时立即同步。
 *
 * @returns 无返回值。
 */
function syncRootThemeClass(): void {
  if (typeof document === 'undefined') return
  const classList = document.documentElement.classList
  if (classList.contains('dark')) {
    rootThemeClass.value = 'dark'
  } else if (classList.contains('light')) {
    rootThemeClass.value = 'light'
  } else {
    rootThemeClass.value = null
  }
}

onMounted(() => {
  syncRootThemeClass()
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    themeClassObserver = new MutationObserver(syncRootThemeClass)
    themeClassObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class']
    })
  }
})

onUnmounted(() => {
  themeClassObserver?.disconnect()
  themeClassObserver = null
})

const isDarkTheme = computed(() => {
  if (rootThemeClass.value === 'dark') return true
  if (rootThemeClass.value === 'light') return false
  return systemDark.value
})

const {
  resolved,
  hasCollapsibleChildren,
  shouldVirtualize,
  currentDeep,
  isFullyExpanded,
  treeResetKey,
  toggleExpandAll
} = useJsonViewerState({
  getData: () => props.data,
  getDeep: () => props.deep,
  getVirtual: () => props.virtual,
  getVirtualThreshold: () => props.virtualThreshold
})

const { copy, copied } = useClipboardCopy({ copiedDuring: 1500 })

/**
 * 将格式化后的 JSON 原文或降级纯文本写入系统剪贴板，仅在实际复制成功时显示反馈。
 *
 * @returns 复制流程完成后结束的 Promise。
 */
async function handleCopy(): Promise<void> {
  if (!resolved.value.rawText) return
  // 校验真实复制结果，失败时记录日志且不置位已复制状态。
  const ok = await copy(resolved.value.rawText)
  if (!ok) {
    console.error('[ZJsonViewer] 复制内容失败')
  }
}

const shouldRenderHeader = computed(
  () =>
    !props.compact &&
    props.showToolbar &&
    resolved.value.mode !== 'empty' &&
    (props.showCopy || (props.showToggleExpand && hasCollapsibleChildren.value))
)

const contentScrollStyle = computed(() => {
  if (shouldVirtualize.value || !props.maxHeight) return undefined
  return { maxHeight: props.maxHeight }
})

// 规整虚拟滚动高度为行高整数倍，确保 vue-json-pretty 滚至底部时能够完整挂载最后一行。
const normalizedVirtualHeight = computed(() =>
  normalizeJsonViewerVirtualHeight(props.virtualHeight, JSON_VIEWER_VIRTUAL_ITEM_HEIGHT)
)
</script>

<template>
  <div
    :class="
      cn(
        'z-json-viewer group relative overflow-hidden rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)]',
        isDarkTheme && 'is-dark',
        props.class
      )
    "
  >
    <!-- 标准模式顶部工具栏 -->
    <div
      v-if="shouldRenderHeader"
      class="flex items-center justify-between gap-2 border-b border-solid border-[var(--z-divider)] bg-[var(--z-surface)] px-2.5 py-1"
    >
      <span class="font-mono text-[11px] font-medium tracking-[0.02em] text-[var(--z-fg-muted)]">
        {{ resolved.mode === 'fallback' ? 'TEXT' : 'JSON' }}
      </span>

      <div class="flex items-center gap-1">
        <ZButton
          v-if="showToggleExpand && hasCollapsibleChildren"
          variant="ghost"
          size="xs"
          class="h-[22px] gap-1 px-1.5 text-[11px] text-[var(--z-fg-secondary)]"
          @click="toggleExpandAll"
        >
          <ZIcon :name="isFullyExpanded ? 'chevron-down' : 'chevron-right'" :size="12" />
          <span>{{ isFullyExpanded ? '收起' : '展开全部' }}</span>
        </ZButton>

        <ZButton
          v-if="showCopy"
          variant="ghost"
          size="xs"
          class="h-[22px] gap-1 px-1.5 text-[11px] text-[var(--z-fg-secondary)]"
          @click="handleCopy"
        >
          <ZIcon :name="copied ? 'check' : 'copy'" :size="12" />
          <span>{{ copied ? '已复制' : '复制' }}</span>
        </ZButton>
      </div>
    </div>

    <!-- 紧凑模式右上角轻复制按钮 -->
    <div
      v-else-if="compact && showCopy && resolved.mode !== 'empty'"
      class="absolute top-1.5 right-1.5 z-[2] opacity-80 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100"
    >
      <ZButton
        variant="ghost"
        size="xs"
        class="h-[22px] gap-1 border border-solid border-[var(--z-divider)] bg-[var(--z-surface)] px-1.5 text-[11px] text-[var(--z-fg-secondary)]"
        :aria-label="copied ? '已复制' : '复制'"
        @click="handleCopy"
      >
        <ZIcon :name="copied ? 'check' : 'copy'" :size="11" />
        <span>{{ copied ? '已复制' : '复制' }}</span>
      </ZButton>
    </div>

    <!-- 空状态 -->
    <div v-if="resolved.mode === 'empty'" class="px-3 py-2.5 text-[12px] text-[var(--z-fg-muted)]">
      {{ emptyText }}
    </div>

    <!-- 结构化 JSON 树视图 -->
    <div
      v-else-if="resolved.mode === 'json'"
      class="z-json-body overflow-auto select-text"
      :class="compact ? 'px-3 py-2 pr-16' : 'px-3 py-2.5'"
      :style="contentScrollStyle"
    >
      <VueJsonPretty
        :key="treeResetKey"
        :data="resolved.parsed"
        :deep="currentDeep"
        :theme="isDarkTheme ? 'dark' : 'light'"
        :show-line="showLine"
        :show-line-number="showLineNumber"
        :show-length="showLength"
        :show-icon="showIcon"
        :show-double-quotes="true"
        :show-key-value-space="true"
        :virtual="shouldVirtualize"
        :dynamic-height="false"
        :height="normalizedVirtualHeight"
        :item-height="JSON_VIEWER_VIRTUAL_ITEM_HEIGHT"
      />
    </div>

    <!-- 非法 JSON 降级纯文本视图 -->
    <div
      v-else
      class="overflow-auto select-text"
      :class="compact ? 'px-3 py-2 pr-16' : 'px-3 py-2.5'"
      :style="contentScrollStyle"
    >
      <pre
        class="m-0 break-all whitespace-pre-wrap font-mono text-[12px] leading-[1.6] text-[var(--z-fg)] select-text"
        >{{ resolved.rawText }}</pre
      >
    </div>
  </div>
</template>

<style scoped>
.z-json-viewer {
  --z-json-key: var(--z-fg);
  --z-json-string: #047857;
  --z-json-number: #0369a1;
  --z-json-boolean: #b45309;
  --z-json-null: var(--z-purple);
  --z-json-punct: var(--z-fg-secondary);
}

.z-json-viewer.is-dark {
  --z-json-string: #6ee7b7;
  --z-json-number: #7dd3fc;
  --z-json-boolean: #fcd34d;
}

.z-json-body :deep(.vjs-tree) {
  font-family: var(--z-font-mono);
  font-size: 12px;
  line-height: 1.6;
  color: var(--z-fg);
  background: transparent;
}

.z-json-body :deep(.vjs-tree-node) {
  line-height: 22px;
  border-radius: 4px;
  transition: background-color 0.12s ease;
}

.z-json-body :deep(.vjs-tree.is-virtual .vjs-tree-node) {
  height: 22px;
  line-height: 22px;
  flex-wrap: nowrap;
  white-space: nowrap;
}

.z-json-body :deep(.vjs-tree.is-virtual .vjs-tree-node > span),
.z-json-body :deep(.vjs-tree.is-virtual .vjs-value) {
  white-space: nowrap;
  word-break: normal;
}

.z-json-body :deep(.vjs-tree-node:hover),
.z-json-body :deep(.vjs-tree-node.dark:hover) {
  background-color: var(--z-hover);
}

.z-json-body :deep(.vjs-tree-node.is-highlight),
.z-json-body :deep(.vjs-tree-node.dark.is-highlight) {
  background-color: var(--z-selection-bg);
}

.z-json-body :deep(.vjs-tree-brackets) {
  color: var(--z-json-punct);
}

.z-json-body :deep(.vjs-tree-brackets:hover),
.z-json-body :deep(.vjs-carets:hover) {
  color: var(--z-accent);
}

.z-json-body :deep(.vjs-carets) {
  color: var(--z-fg-muted);
}

.z-json-body :deep(.vjs-indent-unit.has-line) {
  border-left: 1px dashed var(--z-divider);
}

.z-json-body :deep(.vjs-node-index) {
  color: var(--z-fg-muted);
  font-variant-numeric: tabular-nums;
}

.z-json-body :deep(.vjs-key) {
  color: var(--z-json-key);
  font-weight: 500;
}

.z-json-body :deep(.vjs-colon) {
  color: var(--z-json-punct);
}

.z-json-body :deep(.vjs-comment) {
  color: var(--z-fg-muted);
}

.z-json-body :deep(.vjs-value-string) {
  color: var(--z-json-string);
}

.z-json-body :deep(.vjs-value-number) {
  color: var(--z-json-number);
}

.z-json-body :deep(.vjs-value-boolean) {
  color: var(--z-json-boolean);
}

.z-json-body :deep(.vjs-value-null),
.z-json-body :deep(.vjs-value-undefined) {
  color: var(--z-json-null);
}
</style>
