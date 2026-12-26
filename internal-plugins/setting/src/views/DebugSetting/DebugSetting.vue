<script setup lang="ts">
import { useVirtualizer } from '@tanstack/vue-virtual'
import ZTooltip from '@ui/components/ZTooltip.vue'
import {
  useClipboardCopy,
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
// 滚动淘汰旧日志累计达到该阈值后触发一次全量重测，清理 itemSizeCache 中已淘汰键防止无界增长。
const EVICTED_REMEASURE_THRESHOLD = 500

const { success, error } = useToast()
const { copy, copied } = useClipboardCopy({ copiedDuring: 1500 })

const logContainer = ref<HTMLElement | null>(null)
const enabled = ref(false)
const paused = ref(false)
const autoScroll = ref(true)
const searchText = ref('')
const allLogs = ref<LogEntry[]>([])
const activeLevel = ref<'all' | 'error' | 'warn' | 'info' | 'debug' | 'verbose'>('all')
let snapGeneration = 0
let programmaticScrollActive = false
let snapRafId1: number | null = null
let snapRafId2: number | null = null
let evictedSinceLastMeasure = 0
// 记录上一次观测到的滚动纵坐标，用于区分用户主动上滚与下滚回底。
let lastScrollTop = 0
// 记录用户通过上滚手势/按键/滚动条主动暂停吸底，在真正向下滚动前阻止同帧残余事件误恢复。
let userPausedUpward = false

const levelOptions = [
  { key: 'all', label: '全部' },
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
  // 按日志语义严重度映射独立状态色，避免将普通信息日志误标为成功态。
  if (level === 'error') return 'danger'
  if (level === 'warn') return 'warning'
  if (level === 'info') return 'info'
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
 * 清理虚拟滚动器的行高测量缓存并归零淘汰计数，防止长期运行产生已淘汰日志 ID 的缓存泄漏。
 *
 * @returns 无返回值。
 */
function resetVirtualizerCache(): void {
  // 清空 itemSizeCache 与车道缓存并重新测量当前可见条目。
  evictedSinceLastMeasure = 0
  rowVirtualizer.value.measure()
}

/**
 * 同步记录日志容器当前的滚动偏移，确保程序滚底或中断后方向判定基线准确。
 *
 * @returns 无返回值。
 */
function syncLastScrollTop(): void {
  lastScrollTop = logContainer.value?.scrollTop ?? 0
}

/**
 * 判断日志容器是否确实存在可向上滚动的空间，避免内容不足一屏或已到顶时误暂停吸底。
 *
 * @param el 日志滚动容器元素。
 * @returns 容器内容溢出且当前 scrollTop 大于 0 时返回 true。
 */
function canScrollUp(el: HTMLElement | null): boolean {
  return Boolean(el && el.scrollHeight > el.clientHeight + 1 && el.scrollTop > 0)
}

/**
 * 立即取消在途的程序自动滚底动作与定时帧，归还滚动控制权给用户。
 *
 * @returns 无返回值。
 */
function cancelPendingSnap(): void {
  // 递增世代使尚未恢复的 nextTick / rAF 回调全部失效，并立刻关闭程序滚动忽略标记。
  snapGeneration += 1
  programmaticScrollActive = false
  if (snapRafId1 !== null) {
    cancelAnimationFrame(snapRafId1)
    snapRafId1 = null
  }
  if (snapRafId2 !== null) {
    cancelAnimationFrame(snapRafId2)
    snapRafId2 = null
  }
  syncLastScrollTop()
}

/**
 * 响应用户主动向上浏览意图，立刻中断自动吸底避免被高频日志强行拉回底部。
 *
 * @returns 无返回值。
 */
function pauseAutoScrollByUser(): void {
  cancelPendingSnap()
  userPausedUpward = true
  if (autoScroll.value) {
    autoScroll.value = false
  }
}

/**
 * 将虚拟日志列表平滑定位到底部，并在动态测高完成后修正最终滚动偏移。
 *
 * @returns 完成底端定位后结束的 Promise。
 */
async function snapToBottom(): Promise<void> {
  const count = filteredLogs.value.length
  if (count === 0 || !autoScroll.value) return

  // 合并在途滚底任务，避免高频日志堆积多条并行 rAF 链。
  cancelPendingSnap()
  const generation = snapGeneration
  programmaticScrollActive = true
  await nextTick()
  if (!autoScroll.value || generation !== snapGeneration) return

  rowVirtualizer.value.scrollToIndex(count - 1, { align: 'end' })
  syncLastScrollTop()

  // 末行若发生多行折行，需要在测高回写后的下一帧再次贴底。
  snapRafId1 = requestAnimationFrame(() => {
    snapRafId1 = null
    if (!autoScroll.value || generation !== snapGeneration) return
    const el = logContainer.value
    if (el) {
      el.scrollTop = el.scrollHeight
      lastScrollTop = el.scrollTop
    }
    snapRafId2 = requestAnimationFrame(() => {
      snapRafId2 = null
      if (generation === snapGeneration) {
        syncLastScrollTop()
        programmaticScrollActive = false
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

  // 追加新日志并保留最近 MAX_LOGS 条，超限时累计淘汰量并在达到阈值后重建测量缓存。
  const nextLogs = allLogs.value.concat(entries)
  if (nextLogs.length > MAX_LOGS) {
    const evictedCount = nextLogs.length - MAX_LOGS
    allLogs.value = nextLogs.slice(-MAX_LOGS)
    evictedSinceLastMeasure += evictedCount
    if (evictedSinceLastMeasure >= EVICTED_REMEASURE_THRESHOLD) {
      resetVirtualizerCache()
    }
  } else {
    allLogs.value = nextLogs
  }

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
    evictedSinceLastMeasure = 0
    allLogs.value = buffer
    window.ztools.internal.onLogEntries(handleLogEntries)
    autoScroll.value = true
    await snapToBottom()
  } else {
    cancelPendingSnap()
    window.ztools.internal.offLogEntries(handleLogEntries)
    await window.ztools.internal.logDisable()
    allLogs.value = []
    resetVirtualizerCache()
  }
}

/**
 * 清空当前缓冲日志列表并释放历史虚拟行高缓存。
 *
 * @returns 无返回值。
 */
function clearLogs(): void {
  cancelPendingSnap()
  allLogs.value = []
  resetVirtualizerCache()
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

  // 仅当剪贴板 API 或 execCommand('copy') 明确返回 true 时提示复制成功。
  const ok = await copy(content)
  if (ok) {
    success(`已复制 ${filteredLogs.value.length} 条日志`)
  } else {
    error('复制日志失败')
  }
}

/**
 * 响应用户鼠标滚轮上滚手势，仅在容器确有向上滚动空间时暂停吸底。
 *
 * @param event 原生滚轮事件。
 * @returns 无返回值。
 */
function handleUserWheel(event: WheelEvent): void {
  // 内容不足一屏或已处于顶部时忽略上滚手势，防止误暂停自动吸底。
  if (event.deltaY < 0 && canScrollUp(logContainer.value)) {
    pauseAutoScrollByUser()
  }
}

/**
 * 响应用户在日志滚动条区域按下指针，立即释放程序吸底以便自由拖动滚动条。
 *
 * @param event 原生指针按下事件。
 * @returns 无返回值。
 */
function handleUserPointerDown(event: PointerEvent): void {
  const el = logContainer.value
  if (!el || el.scrollHeight <= el.clientHeight + 1) return
  // 命中容器右侧垂直滚动条轨道或滑块时立即暂停吸底，防止拖动期间被拉回底部。
  const rect = el.getBoundingClientRect()
  if (el.clientWidth > 0 && event.clientX >= rect.left + el.clientWidth) {
    pauseAutoScrollByUser()
  }
}

/**
 * 响应日志容器内的向上翻页或上移按键，在存在向上滚动空间时立即取消程序吸底。
 *
 * @param event 原生键盘事件。
 * @returns 无返回值。
 */
function handleContainerKeydown(event: KeyboardEvent): void {
  if (
    (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home') &&
    canScrollUp(logContainer.value)
  ) {
    pauseAutoScrollByUser()
  }
}

/**
 * 监听容器滚动位置与方向：用户向上滚离底部时保持暂停，仅在向下滚回阈值内或非上滚贴底时恢复吸底。
 *
 * @returns 无返回值。
 */
function handleScroll(): void {
  const el = logContainer.value
  if (!el) return
  const currentScrollTop = el.scrollTop

  // 程序自动滚底期间仅同步最新滚动基线，不触发用户滚动状态切换。
  if (programmaticScrollActive) {
    lastScrollTop = currentScrollTop
    return
  }

  const previousScrollTop = lastScrollTop
  lastScrollTop = currentScrollTop

  const isScrollingUp = currentScrollTop < previousScrollTop
  const isScrollingDown = currentScrollTop > previousScrollTop
  const distanceToBottom = Math.max(0, el.scrollHeight - currentScrollTop - el.clientHeight)

  // 用户主动向上滚动时绝不立即恢复吸底，即使离底距离尚小于 30px 也保持暂停。
  if (isScrollingUp) {
    userPausedUpward = true
    if (autoScroll.value && distanceToBottom > 2) {
      autoScroll.value = false
    }
    return
  }

  if (isScrollingDown) {
    userPausedUpward = false
  }

  // 处于暂停态时，仅当向下滚动回到阈值内，或非主动上滚状态下已紧贴底部（<= 2px）才恢复吸底。
  if (!autoScroll.value) {
    if (
      (isScrollingDown && distanceToBottom < BOTTOM_SNAP_THRESHOLD) ||
      (!userPausedUpward && distanceToBottom <= 2)
    ) {
      autoScroll.value = true
    }
    return
  }

  // 当前处于吸底态但因非上滚方式离开底部阈值外时同步暂停。
  if (distanceToBottom >= BOTTOM_SNAP_THRESHOLD) {
    autoScroll.value = false
  }
}

/**
 * 主动恢复吸底自动滚动并立即滚至最新日志处。
 *
 * @returns 无返回值。
 */
function scrollToBottom(): void {
  userPausedUpward = false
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

// 筛选条件变化时，若结果归零则清理缓存，否则在吸底模式下自动对齐底部。
watch([activeLevel, searchText], () => {
  if (filteredLogs.value.length === 0) {
    resetVirtualizerCache()
    return
  }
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
    evictedSinceLastMeasure = 0
    allLogs.value = buffer
    window.ztools.internal.onLogEntries(handleLogEntries)
    await snapToBottom()
  }
})

// 组件卸载时：取消挂起的自动滚底帧并解绑前端回调，但不关闭后端日志收集
onUnmounted(() => {
  cancelPendingSnap()
  window.ztools.internal.offLogEntries(handleLogEntries)
})
</script>

<template>
  <ZPageShell
    title="调试控制台"
    description="实时查看应用运行日志"
    max-width="full"
    class="flex flex-col overflow-hidden"
    content-class="min-h-0 flex-1 gap-3"
  >
    <template #actions>
      <div
        class="header-toggle inline-flex min-h-[32px] shrink-0 items-center gap-2.5 rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-1 pr-2.5 pl-3 shadow-[var(--z-card-shadow)]"
      >
        <label
          for="debug-live-log"
          class="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[12.5px] font-medium text-[var(--z-fg)]"
        >
          <span
            class="size-1.5 rounded-full transition-colors duration-150"
            :class="enabled ? 'bg-[var(--z-success)]' : 'bg-[var(--z-fg-muted)]'"
          />
          实时日志
        </label>
        <ZSwitch
          id="debug-live-log"
          v-model="enabled"
          size="sm"
          aria-label="实时日志"
          @change="handleToggle"
        />
      </div>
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
            input-class="search-input text-[12px]"
            placeholder="筛选日志..."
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
        tabindex="0"
        class="flex-1 overflow-y-auto font-mono text-[12px] leading-[1.6] tabular-nums outline-none [contain:strict]"
        @scroll="handleScroll"
        @wheel.passive="handleUserWheel"
        @pointerdown="handleUserPointerDown"
        @keydown="handleContainerKeydown"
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
                size="xs"
                shape="tag"
                class="min-w-[46px] shrink-0 font-mono font-semibold tracking-[0.03em]"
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
            错误 {{ counts.error }}
          </span>
          <span v-if="counts.warn > 0" class="font-medium text-[var(--z-warning)]">
            警告 {{ counts.warn }}
          </span>
          <span class="font-medium">信息 {{ counts.info }}</span>
          <span v-if="filteredLogs.length !== allLogs.length" class="text-[var(--z-fg-muted)]">
            显示 {{ filteredLogs.length }} / {{ allLogs.length }}
          </span>
        </div>
        <div class="flex items-center gap-2.5">
          <ZTooltip :content="autoScroll ? '正在自动吸底' : '回到底部并恢复自动滚动'">
            <ZButton :active="autoScroll" size="xs" @click="scrollToBottom">
              <ZIcon name="arrow-down" :size="12" />
              <span>{{ autoScroll ? '自动滚动' : '回到底部' }}</span>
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
            {{ paused ? '已暂停' : '实时' }}
          </span>
        </div>
      </div>
    </div>

    <!-- 未启用状态 -->
    <ZEmpty
      v-else
      framed
      :icon="Terminal"
      title="实时日志未开启"
      description="开启右上角「实时日志」开关以查看应用运行日志"
      class="min-h-0 flex-1"
    />
  </ZPageShell>
</template>
