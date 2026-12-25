<script setup lang="ts">
import {
  ZAdaptiveIcon,
  ZBadge,
  ZButton,
  ZCard,
  ZEmpty,
  ZIcon,
  ZPageShell,
  ZProgressCircleButton,
  ZSettingGroup,
  ZSettingRow,
  ZSpinner,
  ZTooltip
} from '@ui'
import { Database, FileText } from 'lucide-vue-next'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useToast, DetailPanel } from '@/components'
import { weightedSearch } from '@/utils'
import { useEscapeHandler, useZtoolsSubInput } from '@/composables'
import { ACCOUNT_CHANGED_EVENT } from '@/composables/useZToolsAccount'

const { success, error, confirm } = useToast()

interface PluginData {
  pluginName: string
  pluginTitle?: string | null
  isDevelopment: boolean
  docCount: number
  attachmentCount: number
  logo: string | null
}

interface InstalledPlugin {
  name: string
  path: string
  version: string
  description?: string
  logo?: string
  isDevelopment?: boolean
}

interface MarketPlugin {
  name: string
  title?: string
  description?: string
  logo?: string
  version?: string
  [key: string]: unknown
}

interface PluginDownloadState {
  taskId?: string
  status: 'downloading' | 'installing' | 'success' | 'error' | 'cancelled'
  progress: number | null
  receivedBytes?: number
  totalBytes?: number
  error?: string
}

interface DocItem {
  key: string
  type: 'document' | 'attachment'
}

// 页面层级类型
type PageLevel = 'main' | 'docList' | 'docDetail'

const pluginDataList = ref<PluginData[]>([])
const installedPluginNames = ref<Set<string>>(new Set())
const marketPluginMap = ref<Map<string, MarketPlugin>>(new Map())
const installingPlugin = ref<string | null>(null)
const downloadStates = ref<Record<string, PluginDownloadState | undefined>>({})
const isLoaded = ref(false)

// 获取插件显示名称（优先 title，回退到 name）
function getDisplayName(data: Pick<PluginData, 'pluginName' | 'pluginTitle'> | null): string {
  if (!data) return ''
  return data.pluginTitle || marketPluginMap.value.get(data.pluginName)?.title || data.pluginName
}

function getPluginLogo(data: PluginData): string | null {
  return data.logo || marketPluginMap.value.get(data.pluginName)?.logo || null
}

function isPluginInstalled(data: PluginData): boolean {
  return (
    data.pluginName === 'ZTOOLS' ||
    data.isDevelopment ||
    installedPluginNames.value.has(data.pluginName)
  )
}

function canDownloadPlugin(data: PluginData): boolean {
  return (
    !data.isDevelopment &&
    data.pluginName !== 'ZTOOLS' &&
    !isPluginInstalled(data) &&
    marketPluginMap.value.has(data.pluginName)
  )
}

function getDownloadState(pluginName: string): PluginDownloadState | undefined {
  return downloadStates.value[pluginName]
}

function setDownloadState(pluginName: string, state: PluginDownloadState): void {
  downloadStates.value = {
    ...downloadStates.value,
    [pluginName]: state
  }
}

function clearDownloadState(pluginName: string): void {
  const nextStates = { ...downloadStates.value }
  delete nextStates[pluginName]
  downloadStates.value = nextStates
}

// 生成列表 key
function getPluginDataKey(data: PluginData): string {
  return data.pluginName
}

const { value: searchQuery } = useZtoolsSubInput('', '搜索数据...')

const filteredPluginDataList = computed(() =>
  weightedSearch(pluginDataList.value, searchQuery.value || '', [
    { value: (p) => getDisplayName(p), weight: 10 },
    { value: (p) => p.pluginName || '', weight: 3 },
    { value: (p) => (p.isDevelopment ? 'dev development 开发版' : 'installed 安装版'), weight: 1 }
  ])
)

const currentLevel = ref<PageLevel>('main') // 当前页面层级
const currentPluginData = ref<PluginData | null>(null)
const docKeys = ref<DocItem[]>([])
const selectedDocKey = ref('')
const currentDocContent = ref<any>(null)
const currentDocType = ref<'document' | 'attachment'>('document')
const docListAnimation = ref('slide') // 二级页面的动画名称，完全手动控制
let removeAccountStorageListener: (() => void) | undefined
let removeDownloadProgressListener: (() => void) | undefined
let loadRequestId = 0

// 二级页面的动画类
const docListAnimationClass = computed(() => {
  return `detail-animate-${docListAnimation.value}`
})

// 格式化文档内容
const formattedDocContent = computed(() => {
  if (!currentDocContent.value) return ''
  return JSON.stringify(currentDocContent.value, null, 2)
})

const currentPluginDetailTitle = computed(() => {
  if (!currentPluginData.value) return '文档列表'
  return `${getDisplayName(currentPluginData.value)}${currentPluginData.value.isDevelopment ? ' [DEV]' : ''} - 文档列表`
})

// 加载插件数据统计
async function loadPluginData(): Promise<void> {
  const requestId = ++loadRequestId
  if (pluginDataList.value.length === 0) {
    isLoaded.value = false
  }

  void loadPluginMetadata(requestId)

  try {
    const result = await window.ztools.internal.getPluginDataStats()
    if (requestId !== loadRequestId) return
    if (result.success) {
      pluginDataList.value = result.data || []
    }
  } catch (error) {
    console.error('加载插件数据失败:', error)
  } finally {
    if (requestId === loadRequestId) {
      isLoaded.value = true
    }
  }
}

async function loadPluginMetadata(requestId = loadRequestId): Promise<void> {
  try {
    const installedPlugins = await window.ztools.internal
      .getPlugins()
      .catch(() => [] as InstalledPlugin[])
    if (requestId !== loadRequestId) return
    installedPluginNames.value = new Set(
      (installedPlugins as InstalledPlugin[])
        .filter((plugin) => plugin?.name && !plugin.isDevelopment)
        .map((plugin) => plugin.name)
    )

    const marketResult = await window.ztools.internal.fetchPluginMarket().catch((err: unknown) => {
      console.warn('加载插件市场失败:', err)
      return null
    })
    if (requestId !== loadRequestId) return

    const nextMarketMap = new Map<string, MarketPlugin>()
    const marketPlugins = Array.isArray((marketResult as any)?.data)
      ? (marketResult as any).data
      : []
    for (const plugin of marketPlugins as MarketPlugin[]) {
      if (plugin?.name) {
        nextMarketMap.set(plugin.name, plugin)
      }
    }
    marketPluginMap.value = nextMarketMap
  } catch (err) {
    console.warn('加载插件元数据失败:', err)
  }
}

function handleDownloadProgress(payload: PluginDownloadState & { pluginName: string }): void {
  setDownloadState(payload.pluginName, {
    taskId: payload.taskId,
    status: payload.status,
    progress: payload.progress,
    receivedBytes: payload.receivedBytes,
    totalBytes: payload.totalBytes,
    error: payload.error
  })

  if (
    payload.status === 'success' ||
    payload.status === 'error' ||
    payload.status === 'cancelled'
  ) {
    window.setTimeout(() => clearDownloadState(payload.pluginName), 500)
  }
}

async function downloadPlugin(pluginData: PluginData): Promise<void> {
  const marketPlugin = marketPluginMap.value.get(pluginData.pluginName)
  if (!marketPlugin || !canDownloadPlugin(pluginData)) return

  const currentState = getDownloadState(pluginData.pluginName)
  if (currentState?.status === 'downloading') {
    const cancelResult = await window.ztools.internal.cancelPluginMarketDownload(
      currentState.taskId || pluginData.pluginName
    )
    if (!cancelResult.success) {
      error(`取消下载失败: ${cancelResult.error || '未知错误'}`)
    }
    return
  }

  if (installingPlugin.value) return

  installingPlugin.value = pluginData.pluginName
  setDownloadState(pluginData.pluginName, {
    status: 'downloading',
    progress: null
  })

  try {
    const result = await window.ztools.internal.installPluginFromMarket(
      JSON.parse(JSON.stringify(marketPlugin))
    )
    if (result.success) {
      success(`${getDisplayName(pluginData)} 安装成功`)
      installedPluginNames.value = new Set([...installedPluginNames.value, pluginData.pluginName])
      await loadPluginData()
    } else if (result.cancelled) {
      clearDownloadState(pluginData.pluginName)
    } else {
      error(`安装失败: ${result.error || '未知错误'}`)
    }
  } catch (err) {
    console.error('安装插件失败:', err)
    error(`安装失败: ${err instanceof Error ? err.message : '未知错误'}`)
  } finally {
    installingPlugin.value = null
    clearDownloadState(pluginData.pluginName)
  }
}

async function handleAccountStorageChanged(): Promise<void> {
  closeDocDetailModal()
  closeDocListModal()
  isLoaded.value = false
  await loadPluginData()
}

// 查看插件文档
async function viewPluginDocs(pluginData: PluginData): Promise<void> {
  currentPluginData.value = pluginData
  docListAnimation.value = 'slide' // 从一级进入二级，用 slide（从右进入）
  currentLevel.value = 'docList'

  try {
    const result = await window.ztools.internal.getPluginDocKeys(pluginData.pluginName)
    if (result.success) {
      docKeys.value = result.data || []
    }
  } catch (error) {
    console.error('加载文档列表失败:', error)
  }
}

// 删除文档
async function deleteDocContent(docItem: DocItem): Promise<void> {
  if (!currentPluginData.value) return

  const confirmed = await confirm({
    title: '删除文档',
    message: `确定要删除文档“${docItem.key}”吗？\n\n此操作不可恢复。`,
    type: 'danger',
    confirmText: '删除',
    cancelText: '取消'
  })
  if (!confirmed) return

  try {
    const result = await window.ztools.internal.deletePluginDoc(
      currentPluginData.value.pluginName,
      docItem.key
    )
    if (result.success) {
      success('文档删除成功')
      if (selectedDocKey.value === docItem.key) {
        closeDocDetailModal()
      }
      await viewPluginDocs(currentPluginData.value)
      await loadPluginData()
    } else {
      error(`删除失败: ${result.error || '未知错误'}`)
    }
  } catch (err) {
    console.error('删除文档失败:', err)
    error('删除文档失败')
  }
}

// 导出文档
async function exportDocContent(docItem: DocItem): Promise<void> {
  if (!currentPluginData.value) return

  try {
    const result = await window.ztools.internal.exportPluginDoc(
      currentPluginData.value.pluginName,
      docItem.key
    )
    if (result.success) {
      success('文档导出成功')
    } else if (!result.canceled) {
      error(`导出失败: ${result.error || '未知错误'}`)
    }
  } catch (err) {
    console.error('导出文档失败:', err)
    error('导出文档失败')
  }
}

// 查看文档内容
async function viewDocContent(key: string): Promise<void> {
  if (!currentPluginData.value) return

  selectedDocKey.value = key
  docListAnimation.value = 'slide-reverse' // 进入三级，二级要向左离开
  currentLevel.value = 'docDetail'

  try {
    const result = await window.ztools.internal.getPluginDoc(
      currentPluginData.value.pluginName,
      key
    )
    if (result.success) {
      currentDocContent.value = result.data
      currentDocType.value = result.type || 'document'
    }
  } catch (error) {
    console.error('加载文档内容失败:', error)
  }
}

// 关闭文档列表弹窗
function closeDocListModal(): void {
  docListAnimation.value = 'slide' // 返回一级，用 slide（向右离开）
  currentLevel.value = 'main'
  currentPluginData.value = null
  docKeys.value = []
  selectedDocKey.value = ''
}

// 关闭文档详情弹窗
function closeDocDetailModal(): void {
  docListAnimation.value = 'slide-reverse' // 从三级返回二级，二级从左进入
  currentLevel.value = 'docList'
  selectedDocKey.value = ''
  currentDocContent.value = null
}

// 清空插件数据
async function handleClearData(): Promise<void> {
  if (!currentPluginData.value) return

  // 禁止清空主程序数据
  if (currentPluginData.value.pluginName === 'ZTOOLS') {
    error('无法清空主程序数据，这可能导致应用异常')
    return
  }

  // 确认操作
  const confirmed = await confirm({
    title: '清空数据',
    message: `确定要清空插件"${getDisplayName(currentPluginData.value)}"${currentPluginData.value.isDevelopment ? '（DEV）' : ''}的所有数据吗？\n\n此操作将删除该插件变体的所有文档，无法恢复。`,
    type: 'danger',
    confirmText: '清空',
    cancelText: '取消'
  })
  if (!confirmed) return

  try {
    const result = await window.ztools.internal.clearPluginData(currentPluginData.value.pluginName)
    if (result.success) {
      success(`已成功清空 ${result.deletedCount} 个文档`)
      // 关闭弹窗
      closeDocListModal()
      // 重新加载插件数据统计
      await loadPluginData()
    } else {
      error(`清空数据失败: ${result.error}`)
    }
  } catch (err) {
    console.error('清空数据失败:', err)
    error('清空数据失败')
  }
}

/**
 * 按文档详情优先于文档列表的顺序消费 ESC 并逐级返回。
 *
 * @param _event 当前键盘事件。
 * @returns 已关闭当前子层级时返回 true。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  // 三级详情页先退回二级文档列表，二级再退回主列表。
  if (currentLevel.value === 'docDetail') {
    closeDocDetailModal()
    return true
  }
  if (currentLevel.value === 'docList') {
    closeDocListModal()
    return true
  }
  return false
}

// 低于确认框（300）且高于 DetailPanel（50），保证删除/清空确认框优先关闭。
useEscapeHandler(handleEscape, {
  enabled: () => currentLevel.value !== 'main',
  priority: 100
})

onMounted(() => {
  loadPluginData()
  window.addEventListener(ACCOUNT_CHANGED_EVENT, handleAccountStorageChanged)
  removeAccountStorageListener = window.ztools.internal.onSyncAccountStorageChanged?.(() => {
    handleAccountStorageChanged()
  })
  removeDownloadProgressListener =
    window.ztools.internal.onPluginMarketDownloadProgress?.(handleDownloadProgress)
})

onUnmounted(() => {
  window.removeEventListener(ACCOUNT_CHANGED_EVENT, handleAccountStorageChanged)
  removeAccountStorageListener?.()
  removeDownloadProgressListener?.()
})
</script>

<template>
  <div class="relative flex h-full flex-col overflow-hidden bg-[var(--bg-color)]">
    <!-- 主内容：插件列表 -->
    <Transition name="list-slide">
      <ZPageShell
        v-show="currentLevel === 'main'"
        title="数据管理"
        description="查看、导出或清理各插件存储的文档与附件数据"
        class="absolute inset-0"
      >
        <div
          v-if="!isLoaded"
          class="flex min-h-[300px] flex-1 flex-col items-center justify-center py-12"
        >
          <ZSpinner size="md" label="正在加载数据..." class="flex-col gap-3" />
        </div>

        <ZEmpty
          v-else-if="filteredPluginDataList.length === 0"
          :icon="Database"
          title="暂无插件数据"
          description="插件保存文档或附件后将展示在此列表中"
          class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
        />

        <div v-else class="flex flex-col gap-2">
          <ZCard
            v-for="pluginData in filteredPluginDataList"
            :key="getPluginDataKey(pluginData)"
            padding="none"
            clickable
            tabindex="0"
            class="flex items-center gap-3.5 px-4 py-3 outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
            @click="viewPluginDocs(pluginData)"
            @keydown.enter.self="viewPluginDocs(pluginData)"
          >
            <!-- 图标区域（含 DEV 角标） -->
            <div class="relative size-10 shrink-0">
              <!-- 主程序特殊图标 -->
              <div
                v-if="pluginData.pluginName === 'ZTOOLS'"
                class="flex size-10 items-center justify-center rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-selection-bg)] text-[var(--z-accent)]"
              >
                <ZIcon name="database" :size="20" />
              </div>
              <!-- 插件图标 -->
              <ZAdaptiveIcon
                v-else-if="getPluginLogo(pluginData)"
                :src="getPluginLogo(pluginData)!"
                class="size-10 rounded-[8px] object-cover"
                alt="插件图标"
                draggable="false"
              />
              <div
                v-else
                class="flex size-10 items-center justify-center rounded-[8px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg-secondary)]"
              >
                <ZIcon name="plugin" :size="20" />
              </div>
              <span
                v-if="pluginData.isDevelopment"
                class="absolute -right-1 -bottom-1 inline-flex min-w-[18px] items-center justify-center rounded-full border border-solid border-[var(--z-surface)] bg-[var(--z-success-solid)] px-1 py-0.5 font-mono text-[8.5px] leading-none font-bold text-white"
              >
                DEV
              </span>
            </div>

            <div class="min-w-0 flex-1">
              <h3
                class="m-0 flex items-center gap-2 text-[13.5px] leading-snug text-[var(--z-fg)]"
                :class="pluginData.pluginName === 'ZTOOLS' ? 'font-semibold' : 'font-medium'"
              >
                <span class="truncate">{{ getDisplayName(pluginData) }}</span>
                <ZBadge v-if="pluginData.pluginName === 'ZTOOLS'" tone="accent">内置</ZBadge>
                <ZBadge v-else-if="!isPluginInstalled(pluginData)" tone="warning">未安装</ZBadge>
              </h3>
              <span
                class="mt-0.5 block font-mono text-[12px] tabular-nums text-[var(--z-fg-secondary)]"
              >
                {{ pluginData.docCount }} 个文档 / {{ pluginData.attachmentCount }} 个附件
              </span>
            </div>

            <ZProgressCircleButton
              v-if="canDownloadPlugin(pluginData)"
              class="shrink-0"
              title="从官方市场下载安装"
              :active-title="
                getDownloadState(pluginData.pluginName)?.status === 'installing'
                  ? '安装中'
                  : '取消下载'
              "
              :active="!!getDownloadState(pluginData.pluginName)"
              :progress="getDownloadState(pluginData.pluginName)?.progress ?? null"
              :disabled="
                getDownloadState(pluginData.pluginName)?.status === 'installing' ||
                (!!installingPlugin &&
                  installingPlugin !== pluginData.pluginName &&
                  getDownloadState(pluginData.pluginName)?.status !== 'downloading')
              "
              @click.stop="downloadPlugin(pluginData)"
            >
              <ZIcon name="download" :size="16" />
            </ZProgressCircleButton>
            <ZTooltip content="查看文档" side="top">
              <ZButton variant="icon" aria-label="查看文档">
                <ZIcon name="search" :size="16" />
              </ZButton>
            </ZTooltip>
          </ZCard>
        </div>
      </ZPageShell>
    </Transition>

    <!-- 二级页面：文档列表 -->
    <DetailPanel
      v-show="currentLevel === 'docList'"
      :title="currentPluginDetailTitle"
      :subtitle="`共 ${docKeys.length} 项记录`"
      :class="docListAnimationClass"
      @back="closeDocListModal"
    >
      <template v-if="currentPluginData?.pluginName !== 'ZTOOLS'" #header-right>
        <ZButton variant="danger" size="xs" @click="handleClearData">
          <ZIcon name="trash" :size="13" />
          <span>清空所有数据</span>
        </ZButton>
      </template>

      <div class="mx-auto flex min-h-full w-full max-w-[840px] flex-col gap-3 px-5 py-3.5">
        <ZEmpty
          v-if="docKeys.length === 0"
          :icon="FileText"
          title="暂无文档"
          class="min-h-[260px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
        />

        <div v-else class="flex flex-col gap-1.5">
          <ZCard
            v-for="docItem in docKeys"
            :key="docItem.key"
            padding="none"
            clickable
            tabindex="0"
            class="flex items-center gap-2 px-3.5 py-2.5 outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
            :class="
              selectedDocKey === docItem.key && 'border-transparent bg-[var(--z-selection-bg)]'
            "
            @click="viewDocContent(docItem.key)"
            @keydown.enter.self="viewDocContent(docItem.key)"
          >
            <span class="min-w-0 flex-1 truncate font-mono text-[12.5px] text-[var(--z-fg)]">
              {{ docItem.key }}
            </span>
            <ZBadge :tone="docItem.type === 'document' ? 'accent' : 'purple'">
              {{ docItem.type === 'document' ? '文档' : '附件' }}
            </ZBadge>
            <ZTooltip content="导出文档" side="top">
              <ZButton
                variant="icon"
                class="hover:enabled:bg-[var(--primary-light-bg)] hover:enabled:text-[var(--z-accent)]"
                aria-label="导出文档"
                @click.stop="exportDocContent(docItem)"
              >
                <ZIcon name="download" :size="15" />
              </ZButton>
            </ZTooltip>
            <ZTooltip content="删除文档" side="top">
              <ZButton
                variant="icon"
                class="hover:enabled:bg-[var(--z-danger-soft)] hover:enabled:text-[var(--z-danger)]"
                aria-label="删除文档"
                @click.stop="deleteDocContent(docItem)"
              >
                <ZIcon name="trash" :size="15" />
              </ZButton>
            </ZTooltip>
          </ZCard>
        </div>
      </div>
    </DetailPanel>

    <!-- 三级页面：文档详情 -->
    <Transition name="slide">
      <DetailPanel v-if="currentLevel === 'docDetail'" title="文档详情" @back="closeDocDetailModal">
        <div class="mx-auto flex w-full max-w-[840px] flex-col gap-4 px-5 py-3.5">
          <ZSettingGroup title="文档元信息">
            <ZSettingRow label="文档标识 (Key)">
              <code class="break-all font-mono text-[12.5px] text-[var(--z-fg)] select-text">
                {{ selectedDocKey }}
              </code>
            </ZSettingRow>
            <ZSettingRow label="类型">
              <ZBadge :tone="currentDocType === 'document' ? 'accent' : 'purple'">
                {{ currentDocType === 'document' ? '文档' : '附件' }}
              </ZBadge>
            </ZSettingRow>
          </ZSettingGroup>

          <ZSettingGroup title="内容预览">
            <div class="cursor-text overflow-x-auto p-3.5 select-text">
              <pre
                class="m-0 font-mono text-[12px] leading-[1.6] break-all whitespace-pre-wrap text-[var(--z-fg)] select-text"
                >{{ formattedDocContent }}</pre
              >
            </div>
          </ZSettingGroup>
        </div>
      </DetailPanel>
    </Transition>
  </div>
</template>

<style scoped>
.list-slide-enter-active {
  transition:
    transform 0.2s ease-out,
    opacity 0.15s ease;
}

.list-slide-leave-active {
  transition:
    transform 0.2s ease-in,
    opacity 0.15s ease;
}

.list-slide-enter-from,
.list-slide-leave-to {
  transform: translateX(-100%);
  opacity: 0;
}

.detail-animate-slide {
  animation: slideInFromRight 0.2s ease-out;
}

.detail-animate-slide-reverse {
  animation: slideInFromLeft 0.2s ease-out;
}

@keyframes slideInFromRight {
  from {
    transform: translateX(100%);
    opacity: 0;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}

@keyframes slideInFromLeft {
  from {
    transform: translateX(-100%);
    opacity: 0;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .list-slide-enter-active,
  .list-slide-leave-active,
  .detail-animate-slide,
  .detail-animate-slide-reverse {
    transition: none;
    animation: none;
  }
}
</style>
