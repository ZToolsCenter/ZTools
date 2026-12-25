<script setup lang="ts">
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
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'

interface LogEntry {
  id: number
  timestamp: number
  level: string
  source: string
  message: string
}

const MAX_LOGS = 5000

const logContainer = ref<HTMLElement | null>(null)
const enabled = ref(false)
const paused = ref(false)
const autoScroll = ref(true)
const searchText = ref('')
const allLogs = ref<LogEntry[]>([])
const activeLevel = ref<'all' | 'error' | 'warn' | 'info' | 'debug' | 'verbose'>('all')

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

/** 处理新日志条目推送 */
function handleLogEntries(entries: LogEntry[]): void {
  if (paused.value) return

  allLogs.value.push(...entries)

  if (allLogs.value.length > MAX_LOGS) {
    allLogs.value = allLogs.value.slice(-MAX_LOGS)
  }

  if (autoScroll.value) {
    nextTick(() => {
      const el = logContainer.value
      if (el) el.scrollTop = el.scrollHeight
    })
  }
}

/** 用户切换开关 */
async function handleToggle(): Promise<void> {
  if (enabled.value) {
    await window.ztools.internal.logEnable()
    const buffer = await window.ztools.internal.logGetBuffer()
    allLogs.value = buffer
    window.ztools.internal.onLogEntries(handleLogEntries)
    nextTick(() => {
      const el = logContainer.value
      if (el) el.scrollTop = el.scrollHeight
    })
  } else {
    window.ztools.internal.offLogEntries(handleLogEntries)
    await window.ztools.internal.logDisable()
    allLogs.value = []
  }
}

function clearLogs(): void {
  allLogs.value = []
}

function togglePause(): void {
  paused.value = !paused.value
}

function handleScroll(): void {
  const el = logContainer.value
  if (!el) return
  const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30
  autoScroll.value = isAtBottom
}

function scrollToBottom(): void {
  autoScroll.value = true
  nextTick(() => {
    const el = logContainer.value
    if (el) el.scrollTop = el.scrollHeight
  })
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
    nextTick(() => {
      const el = logContainer.value
      if (el) el.scrollTop = el.scrollHeight
    })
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
          class="[&_.tab-btn]:font-mono [&_.tab-btn]:text-[11px]"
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

      <!-- 日志列表 -->
      <div
        ref="logContainer"
        class="flex-1 overflow-y-auto font-mono text-[12px] leading-[1.6] tabular-nums [contain:content]"
        @scroll="handleScroll"
      >
        <div
          v-for="entry in filteredLogs"
          :key="entry.id"
          class="flex items-baseline gap-2.5 border-b border-solid border-[var(--z-divider)] px-3.5 py-1"
          :class="{
            'bg-[var(--z-danger-soft)]/50': entry.level === 'error',
            'bg-[var(--z-warning-soft)]/50': entry.level === 'warn'
          }"
        >
          <span class="min-w-[82px] shrink-0 whitespace-nowrap text-[var(--z-fg-muted)]">
            {{ formatTime(entry.timestamp) }}
          </span>
          <ZBadge
            :tone="levelBadgeTone(entry.level)"
            class="min-w-[46px] shrink-0 justify-center py-0 font-mono text-[10px] font-semibold tracking-[0.03em]"
          >
            {{ levelLabel(entry.level) }}
          </ZBadge>
          <span
            class="min-w-[48px] max-w-[140px] shrink-0 truncate font-medium text-[var(--z-fg-secondary)]"
          >
            {{ entry.source }}
          </span>
          <span class="min-w-0 flex-1 break-all text-[var(--z-fg)] select-text">
            {{ entry.message }}
          </span>
        </div>

        <!-- 空状态 -->
        <ZEmpty
          v-if="filteredLogs.length === 0"
          :icon="Terminal"
          :title="allLogs.length === 0 ? '暂无日志，等待日志输出...' : '没有匹配的日志'"
          class="min-h-full font-sans"
        />
      </div>

      <!-- 底部状态栏 -->
      <div
        class="flex shrink-0 items-center justify-between border-t border-solid border-[var(--z-divider)] px-3.5 py-1.5 font-mono text-[11px] tabular-nums text-[var(--z-fg-secondary)]"
      >
        <div class="flex items-center gap-3">
          <span v-if="counts.error > 0" class="font-medium text-[var(--z-danger)]">
            {{ counts.error }} errors
          </span>
          <span v-if="counts.warn > 0" class="font-medium text-[var(--z-warning)]">
            {{ counts.warn }} warnings
          </span>
          <span class="font-medium">{{ counts.info }} info</span>
        </div>
        <div class="flex items-center gap-2.5">
          <ZTooltip content="自动滚动到底部">
            <ZButton
              :variant="autoScroll ? 'success' : 'default'"
              size="xs"
              @click="scrollToBottom"
            >
              <ZIcon name="arrow-down" :size="12" />
              <span>Scroll</span>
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
