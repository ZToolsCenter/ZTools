<script setup lang="ts">
import { useClipboard } from '@vueuse/core'
import { computed, onMounted, onUnmounted, ref, watch, type HTMLAttributes } from 'vue'
import VueJsonPretty from 'vue-json-pretty'
import 'vue-json-pretty/lib/styles.css'
import { useColorScheme } from '../composables/useColorScheme'
import { cn } from '../utils/cn'
import ZButton from './ZButton.vue'
import ZIcon from './ZIcon.vue'

type JsonPrimitive = string | number | boolean | null
type JsonTreeValue = JsonPrimitive | JsonTreeValue[] | { [key: string]: JsonTreeValue }

interface ResolvedJsonContent {
  mode: 'empty' | 'json' | 'fallback'
  parsed: JsonTreeValue | null
  rawText: string
}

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

const EXPANDED_DEEP = 99
const COLLAPSED_DEEP = 1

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

/**
 * 将输入数据规范化为 JSON 树数据或纯文本降级结果。
 *
 * @param raw 外部传入的原始数据。
 * @returns 解析模式、JSON 树数据及用于复制/降级展示的格式化文本。
 */
function resolveJsonContent(raw: unknown): ResolvedJsonContent {
  if (raw === undefined) {
    return { mode: 'empty', parsed: null, rawText: '' }
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) {
      return { mode: 'empty', parsed: null, rawText: '' }
    }
    // 尝试将 JSON 字符串解析为结构化树；非合法 JSON 时优雅回退为等宽纯文本。
    try {
      const parsed = JSON.parse(trimmed) as JsonTreeValue
      return {
        mode: 'json',
        parsed,
        rawText: JSON.stringify(parsed, null, 2) ?? trimmed
      }
    } catch {
      return { mode: 'fallback', parsed: null, rawText: raw }
    }
  }

  try {
    const serialized = JSON.stringify(raw, null, 2)
    if (serialized === undefined) {
      return { mode: 'fallback', parsed: null, rawText: String(raw) }
    }
    return {
      mode: 'json',
      parsed: raw as JsonTreeValue,
      rawText: serialized
    }
  } catch {
    return { mode: 'fallback', parsed: null, rawText: String(raw) }
  }
}

/**
 * 有界估算 JSON 数据的节点总数，用于决定是否自动开启虚拟滚动。
 *
 * @param value 已解析的 JSON 节点值。
 * @param limit 提前终止遍历的节点数上限。
 * @returns 估算节点数（超过上限时返回 limit）。
 */
function estimateNodeCount(value: unknown, limit: number): number {
  if (value === null || typeof value !== 'object') return 1

  const stack: unknown[] = [value]
  const seen = new WeakSet<object>()
  let count = 0

  while (stack.length > 0) {
    const current = stack.pop()
    count += 1
    if (count >= limit) return limit

    if (current !== null && typeof current === 'object') {
      if (seen.has(current)) continue
      seen.add(current)
      if (Array.isArray(current)) {
        for (let i = 0; i < current.length; i += 1) {
          stack.push(current[i])
        }
      } else {
        for (const child of Object.values(current as Record<string, unknown>)) {
          stack.push(child)
        }
      }
    }
  }

  return count
}

const resolved = computed(() => resolveJsonContent(props.data))

const hasCollapsibleChildren = computed(() => {
  if (resolved.value.mode !== 'json') return false
  const value = resolved.value.parsed
  if (value === null || typeof value !== 'object') return false
  return Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0
})

const shouldVirtualize = computed(() => {
  if (resolved.value.mode !== 'json') return false
  if (props.virtual !== undefined) return props.virtual
  return estimateNodeCount(resolved.value.parsed, props.virtualThreshold) >= props.virtualThreshold
})

const currentDeep = ref(props.deep)
const isFullyExpanded = computed(() => currentDeep.value >= EXPANDED_DEEP)

watch(
  () => props.deep,
  (nextDeep) => {
    currentDeep.value = nextDeep
  }
)

/**
 * 在全部展开与收起至首层之间切换树节点展开深度。
 *
 * @returns 无返回值。
 */
function toggleExpandAll(): void {
  // vue-json-pretty 依赖 truthy deep 值触发重新计算，收起态使用 1 而非 0。
  currentDeep.value = isFullyExpanded.value ? COLLAPSED_DEEP : EXPANDED_DEEP
}

const { copy, copied } = useClipboard({ legacy: true, copiedDuring: 1500 })

/**
 * 将格式化后的 JSON 原文或降级纯文本写入系统剪贴板。
 *
 * @returns 复制流程完成后结束的 Promise。
 */
async function handleCopy(): Promise<void> {
  if (!resolved.value.rawText) return
  try {
    await copy(resolved.value.rawText)
  } catch (err) {
    console.error('[ZJsonViewer] 复制内容失败:', err)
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
</script>

<template>
  <div
    :class="
      cn(
        'z-json-viewer group relative overflow-hidden rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)]',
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
        :height="virtualHeight"
        :item-height="22"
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

@media (prefers-color-scheme: dark) {
  :global(:root:where(:not(.light))) .z-json-viewer {
    --z-json-string: #6ee7b7;
    --z-json-number: #7dd3fc;
    --z-json-boolean: #fcd34d;
  }
}

:global(:root:where(.dark)) .z-json-viewer {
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
