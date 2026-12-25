<script setup lang="ts">
import { useVirtualizer } from '@tanstack/vue-virtual'
import { useClipboard } from '@vueuse/core'
import ZTooltip from '@ui/components/ZTooltip.vue'
import {
  ZBadge,
  ZButton,
  ZEmpty,
  ZIcon,
  ZInput,
  ZPageShell,
  ZSwitch,
  ZTabs,
  type ZBadgeTone,
  type ZTabItem
} from '@ui'
import { Terminal } from 'lucide-vue-next'
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  watch,
  type ComponentPublicInstance
} from 'vue'
import { useToast } from '@/components'

interface LogEntry {
  id: number
  timestamp: number
  level: string
  source: string
  message: string
}

const MAX_LOGS = 5000
const BOTTOM_SNAP_THRESHOLD = 30

const { success, error } = useToast()
const { copy, copied } = useClipboard({ legacy: true, copiedDuring: 1500 })

const logContainer = ref<HTMLElement | null>(null)
const enabled = ref(false)
const paused = ref(false)
const autoScroll = ref(true)
const searchText = ref('')
const allLogs = ref<LogEntry[]>([])
const activeLevel = ref<'all' | 'error' | 'warn' | 'info' | 'debug' | 'verbose'>('all')
let programmaticScrollToken = 0

const levelOptions = [
  { key: 'all', label: 'ALL' },
  { key: 'error', label: 'ERROR' },
  { key: 'warn', label: 'WARN' },
  { key: 'info', label: 'INFO' },
  { key: 'debug', label: 'DEBUG' },
  { key: 'verbose', label: 'TRACE' }
] as const

const levelTabItems = computed<ZTabItem[]>(() =>
  levelOptions.map((opt) => ({
    value: opt.key,
    label: opt.label,
    badge:
      opt.key === 'error' && counts.value.error > 0
        ? counts.value.error
        : opt.key === 'warn' && counts.value.warn > 0
          ? counts.value.warn
          : undefined,
    badgeTone: opt.key === 'error' ? 'danger' : 'default'
  }))
)

function levelLabel(level: string): string {
  if (level === 'verbose') return 'TRACE'
  return level.toUpperCase()
}

/**
 * 将日志级别映射为设计系统徽章语义色调。
 * @param level 日志级别标识。
 * @returns 对应的 ZBadge 色调名称。
 */
function levelBadgeTone(level: string): ZBadgeTone {
  // 按严重程度区分颜色，方便快速定位异常日志。
  if (level === 'error') return 'danger'
  if (level === 'warn') return 'warning'
  if (level === 'info') return 'success'
  if (level === 'verbose') return 'purple'
  return 'neutral'
}

/**
 * 响应分段标签切换并更新当前日志级别筛选条件。
 *
 * @param value ZTabs 选中的日志级别键值。
 * @returns 无返回值。
 */
function handleLevelChange(value: string): void {
  // 校验键值属于已支持的日志级别枚举后再切换。
  const matched = levelOptions.find((option) => option.key === value)
  if (matched) {
    activeLevel.value = matched.key
  }
}

const filteredLogs = computed(() => {
  let logs =
    activeLevel.value === 'all'
      ? allLogs.value
      : allLogs.value.filter((log) => log.level === activeLevel.value)
  if (searchText.value) {
    const keyword = searchText.value.toLowerCase()
    logs = logs.filter(
      (log) =>
        log.message.toLowerCase().includes(keyword) || log.source.toLowerCase().includes(keyword)
    )
  }
  return logs
})

const counts = computed(() => {
  const c = { error: 0, warn: 0, info: 0, debug: 0, verbose: 0 }
  for (const log of allLogs.value) {
    if (log.level in c) c[log.level as keyof typeof c]++
  }
  return c
})

const virtualizerOptions = computed(() => ({
  count: filteredLogs.value.length,
  getScrollElement: () => logContainer.value,
  estimateSize: () => 28,
  overscan: 16,
  getItemKey: (index: number) => filteredLogs.value[index]?.id ?? index
}))

const rowVirtualizer = useVirtualizer(virtualizerOptions)
const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems())
const totalLogHeight = computed(() => rowVirtualizer.value.getTotalSize())

/**
 * 将已挂载的日志行 DOM 节点交给虚拟滚动器做动态测高，支持长日志自动换行。
 *
 * @param el Vue 模板 ref 回调传入的节点或组件实例。
 * @returns 无返回值。
 */
function measureLogRow(el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLElement) {
    rowVirtualizer.value.measureElement(el)
  }
}

/**
 * 将虚拟日志列表平滑定位到底部，并在动态测高完成后修正最终滚动偏移。
 *
 * @returns 完成底端定位后结束的 Promise。
 */
async function snapToBottom(): Promise<void> {
  const count = filteredLogs.value.length
  if (count === 0) return

  // 使用递增令牌标记程序触发的滚动，防止中途测高抖动误判为用户手动上滑。
  const token = ++programmaticScrollToken
  await nextTick()
  if (token !== programmaticScrollToken) return

  rowVirtualizer.value.scrollToIndex(count - 1, { align: 'end' })

  // 末行若发生多行折行，需要在测高回写后的下一帧再次贴底。
  requestAnimationFrame(() => {
    if (token !== programmaticScrollToken) return
    const el = logContainer.value
    if (el) {
      el.scrollTop = el.scrollHeight
    }
    requestAnimationFrame(() => {
      if (token === programmaticScrollToken) {
        programmaticScrollToken = 0
      }
    })
  })
}

/**
 * 处理主进程推送的新日志条目，裁剪至容量上限并在吸底开启时自动滚至底部。
 *
 * @param entries 新到达的日志条目数组。
 * @returns 无返回值。
 */
function handleLogEntries(entries: LogEntry[]): void {
  if (paused.value || entries.length === 0) return

  // 追加新日志并保留最近 MAX_LOGS 条，控制内存与过滤耗时。
  const nextLogs = allLogs.value.concat(entries)
  allLogs.value = nextLogs.length > MAX_LOGS ? nextLogs.slice(-MAX_LOGS) : nextLogs

  if (autoScroll.value) {
    void snapToBottom()
  }
}

/**
 * 响应右上角实时日志开关切换，启停后端日志缓冲并同步订阅状态。
 *
 * @returns 启停操作与初始日志加载完成后结束的 Promise。
 */
async function handleToggle(): Promise<void> {
  if (enabled.value) {
    await window.ztools.internal.logEnable()
    const buffer = await window.ztools.internal.logGetBuffer()
    allLogs.value = buffer
    window.ztools.internal.onLogEntries(handleLogEntries)
    autoScroll.value = true
    await snapToBottom()
  } else {
    window.ztools.internal.offLogEntries(handleLogEntries)
    await window.ztools.internal.logDisable()
    allLogs.value = []
  }
}

/**
 * 清空当前缓冲日志列表。
 *
 * @returns 无返回值。
 */
function clearLogs(): void {
  allLogs.value = []
}

/**
 * 切换实时日志接收暂停状态。
 *
 * @returns 无返回值。
 */
function togglePause(): void {
  paused.value = !paused.value
}

/**
 * 将当前筛选后的日志按标准文本行格式复制到系统剪贴板。
 *
 * @returns 复制操作完成后结束的 Promise。
 */
async function copyFilteredLogs(): Promise<void> {
  if (filteredLogs.value.length === 0) return
  // 按时间戳、级别、来源、正文拼接，便于粘贴到 issue 或排查文档中。
  const content = filteredLogs.value
    .map(
      (entry) =>
        `[${formatTime(entry.timestamp)}] [${levelLabel(entry.level)}] [${entry.source}] ${entry.message}`
    )
    .join('\n')

  try {
    await copy(content)
    if (copied.value) {
      success(`已复制 ${filteredLogs.value.length} 条日志`)
    } else {
      error('复制日志失败')
    }
  } catch {
    error('复制日志失败')
  }
}

/**
 * 监听容器滚动位置，用户手动上滑时暂停吸底，回到底部时自动恢复吸底。
 *
 * @returns 无返回值。
 */
function handleScroll(): void {
  // 忽略程序自动滚底期间触发的中间滚动事件。
  if (programmaticScrollToken !== 0) return
  const el = logContainer.value
  if (!el) return
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  autoScroll.value = distanceToBottom < BOTTOM_SNAP_THRESHOLD
}

/**
 * 主动恢复吸底自动滚动并立即滚至最新日志处。
 *
 * @returns 无返回值。
 */
function scrollToBottom(): void {
  autoScroll.value = true
  void snapToBottom()
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  return (
    `${d.getHours().toString().padStart(2, '0')}:` +
    `${d.getMinutes().toString().padStart(2, '0')}:` +
    `${d.getSeconds().toString().padStart(2, '0')}.` +
    `${d.getMilliseconds().toString().padStart(3, '0')}`
  )
}

// 筛选条件变化时，如仍处于吸底模式则自动对齐到过滤结果底部。
watch([activeLevel, searchText], () => {
  if (autoScroll.value) {
    void snapToBottom()
  }
})

// 组件挂载时：查询后端状态，恢复 UI
onMounted(async () => {
  const isEnabled = await window.ztools.internal.logIsEnabled()
  if (isEnabled) {
    enabled.value = true
    // 重新订阅推送（WebContents 可能是同一个，但 preload 回调列表已重置或保留）
    await window.ztools.internal.logSubscribe()
    const buffer = await window.ztools.internal.logGetBuffer()
    allLogs.value = buffer
    window.ztools.internal.onLogEntries(handleLogEntries)
    await snapToBottom()
  }
})

// 组件卸载时：解绑前端回调，但不关闭后端日志收集
onUnmounted(() => {
  window.ztools.internal.offLogEntries(handleLogEntries)
})
</script>

<template>
  <ZPageShell
    title="调试控制台"
    description="实时查看应用日志，用于调试和问题排查"
    max-width="full"
    class="flex flex-col overflow-hidden"
    content-class="min-h-0 flex-1 gap-3"
  >
    <template #actions>
      <ZBadge :tone="enabled ? 'success' : 'neutral'">
        <span
          class="size-1.5 rounded-full"
          :class="enabled ? 'bg-[var(--z-success)]' : 'bg-[var(--z-fg-muted)]'"
        />
        {{ enabled ? '已启用' : '已禁用' }}
      </ZBadge>
      <ZSwitch v-model="enabled" aria-label="实时日志" @change="handleToggle" />
    </template>

    <!-- 已启用：磨砂控制台容器 -->
    <div
      v-if="enabled"
      class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
    >
      <!-- 工具栏 -->
      <div
        class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-solid border-[var(--z-divider)] px-3.5 py-2"
      >
        <ZTabs
          :model-value="activeLevel"
          :items="levelTabItems"
          size="sm"
          aria-label="日志级别筛选"
          class="[&_.tab-btn]:text-[11px]"
          @update:model-value="handleLevelChange"
        />

        <div class="flex items-center gap-1.5">
          <ZInput
            v-model="searchText"
            size="md"
            icon="search"
            clearable
            class="w-[180px]"
            input-class="search-input font-mono text-[12px]"
            placeholder="Filter logs..."
          />
          <ZTooltip :content="copied ? '已复制' : '复制当前日志'">
            <ZButton
              variant="icon"
              size="icon"
              :disabled="filteredLogs.length === 0"
              aria-label="复制当前日志"
              @click="copyFilteredLogs"
            >
              <ZIcon :name="copied ? 'check' : 'copy'" :size="15" />
            </ZButton>
          </ZTooltip>
          <ZTooltip :content="paused ? '恢复实时' : '暂停'">
            <ZButton
              variant="icon"
              size="icon"
              :aria-label="paused ? '恢复实时' : '暂停'"
              @click="togglePause"
            >
              <ZIcon v-if="paused" name="play" :size="15" />
              <ZIcon v-else name="pause" :size="15" />
            </ZButton>
          </ZTooltip>
          <ZTooltip content="清空日志">
            <ZButton variant="icon" size="icon" aria-label="清空日志" @click="clearLogs">
              <ZIcon name="trash" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
      </div>

      <!-- 虚拟化日志列表 -->
      <div
        ref="logContainer"
        class="flex-1 overflow-y-auto font-mono text-[12px] leading-[1.6] tabular-nums [contain:strict]"
        @scroll="handleScroll"
      >
        <div
          v-if="filteredLogs.length > 0"
          class="relative w-full"
          :style="{ height: `${totalLogHeight}px` }"
        >
          <template v-for="virtualRow in virtualRows" :key="String(virtualRow.key)">
            <div
              v-if="filteredLogs[virtualRow.index]"
              :ref="measureLogRow"
              :data-index="virtualRow.index"
              class="absolute top-0 left-0 flex w-full items-baseline gap-2.5 border-b border-solid border-[var(--z-divider)] px-3.5 py-1"
              :style="{ transform: `translateY(${virtualRow.start}px)` }"
              :class="{
                'bg-[var(--z-danger-soft)]/50': filteredLogs[virtualRow.index].level === 'error',
                'bg-[var(--z-warning-soft)]/50': filteredLogs[virtualRow.index].level === 'warn'
              }"
            >
              <span class="min-w-[82px] shrink-0 whitespace-nowrap text-[var(--z-fg-muted)]">
                {{ formatTime(filteredLogs[virtualRow.index].timestamp) }}
              </span>
              <ZBadge
                :tone="levelBadgeTone(filteredLogs[virtualRow.index].level)"
                class="min-w-[46px] shrink-0 justify-center py-0 font-mono text-[10px] font-semibold tracking-[0.03em]"
              >
                {{ levelLabel(filteredLogs[virtualRow.index].level) }}
              </ZBadge>
              <span
                class="min-w-[48px] max-w-[140px] shrink-0 truncate font-medium text-[var(--z-fg-secondary)]"
              >
                {{ filteredLogs[virtualRow.index].source }}
              </span>
              <span
                class="min-w-0 flex-1 break-all whitespace-pre-wrap text-[var(--z-fg)] select-text"
              >
                {{ filteredLogs[virtualRow.index].message }}
              </span>
            </div>
          </template>
        </div>

        <!-- 空状态 -->
        <ZEmpty
          v-else
          :icon="Terminal"
          :title="allLogs.length === 0 ? '暂无日志，等待日志输出...' : '没有匹配的日志'"
          class="min-h-full font-sans"
        />
      </div>

      <!-- 底部状态栏 -->
      <div
        class="flex shrink-0 items-center justify-between border-t border-solid border-[var(--z-divider)] px-3.5 py-1.5 text-[11px] tabular-nums text-[var(--z-fg-secondary)]"
      >
        <div class="flex items-center gap-3">
          <span v-if="counts.error > 0" class="font-medium text-[var(--z-danger)]">
            {{ counts.error }} errors
          </span>
          <span v-if="counts.warn > 0" class="font-medium text-[var(--z-warning)]">
            {{ counts.warn }} warnings
          </span>
          <span class="font-medium">{{ counts.info }} info</span>
          <span v-if="filteredLogs.length !== allLogs.length" class="text-[var(--z-fg-muted)]">
            显示 {{ filteredLogs.length }} / {{ allLogs.length }}
          </span>
        </div>
        <div class="flex items-center gap-2.5">
          <ZTooltip :content="autoScroll ? '正在自动吸底' : '回到底部并恢复自动滚动'">
            <ZButton
              :variant="autoScroll ? 'success' : 'default'"
              size="xs"
              @click="scrollToBottom"
            >
              <ZIcon name="arrow-down" :size="12" />
              <span>{{ autoScroll ? 'Scroll' : '回到底部' }}</span>
            </ZButton>
          </ZTooltip>
          <span class="inline-flex items-center gap-1.5 font-medium">
            <span
              class="size-1.5 rounded-full transition-colors duration-200"
              :class="
                !paused
                  ? 'bg-[var(--z-success)] animate-pulse motion-reduce:animate-none'
                  : 'bg-[var(--z-fg-muted)]'
              "
            />
            Live
          </span>
        </div>
      </div>
    </div>

    <!-- 未启用状态 -->
    <div
      v-else
      class="flex min-h-0 flex-1 items-center justify-center rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
    >
      <ZEmpty
        :icon="Terminal"
        title="实时日志未开启"
        description="开启右上角开关以查看应用实时日志"
      />
    </div>
  </ZPageShell>
</template>
