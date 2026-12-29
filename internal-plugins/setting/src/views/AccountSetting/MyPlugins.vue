<script setup lang="ts">
import {
  ZAppIcon,
  ZAlert,
  ZBadge,
  ZButton,
  ZCard,
  ZCheckbox,
  ZEmpty,
  ZIcon,
  ZIconBox,
  ZSpinner,
  ZTooltip
} from '@ui'
import { Package } from 'lucide-vue-next'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { DetailPanel, useToast } from '@/components'
import type { MarketInstallRecord } from '@shared/marketInstallHistory'
import type { Plugin } from '@/views/PluginMarketSetting/components/types'
import MarketPluginActionButton from '@/components/common/MarketPluginActionButton.vue'
import { useMarketPluginActions } from '@/composables/useMarketPluginActions'
import { jumpFunctionPluginMarketSetting } from '@/views/PluginMarketSetting/PluginMarketSetting'
import { useAccountProfile } from '@/composables'

defineEmits<{ back: [] }>()
type MarketItem = Omit<Plugin, 'installed'> & { platform?: string | string[] }
type HistoryRow = MarketInstallRecord & { path?: string; market?: MarketItem }

const api = window.ztools.internal
const { state: account } = useAccountProfile()
const { confirm, success, error } = useToast()
const { installingPlugin, downloadStates, installPlugin, cancelDownload, openPlugin } =
  useMarketPluginActions()
const rows = ref<HistoryRow[]>([])
const selected = ref<string[]>([])
const loading = ref(true)
const loadError = ref('')
const queueRunning = ref(false)
const merging = ref(false)
const deleting = ref(false)
const mergeNotice = ref<{ message: string; error: boolean }>()
const busy = computed(
  () => queueRunning.value || merging.value || deleting.value || !!installingPlugin.value
)
let stopSyncListener: (() => void) | undefined
let disposed = false
let loadVersion = 0
let catalogRequest: Promise<Map<string, MarketItem>> | undefined
const catalogReady = ref(false)
const failures = ref<Record<string, string>>({})
const removable = computed(() => rows.value.filter((row) => !row.path))
const downloadable = computed(() => removable.value.filter((row) => row.market))
const selectedDownloadable = computed(() =>
  downloadable.value.filter((row) => selected.value.includes(row.name))
)
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

/**
 * 按插件标识进入市场并定位对应详情。
 * @param row 用户点击的安装记录。
 * @returns 无返回值。
 */
function openMarketDetail(row: HistoryRow): void {
  // 页面已卸载时忽略滞后的点击事件；下架或当前平台无市场条目时没有可跳转的详情。
  if (disposed || !row.market) return
  jumpFunctionPluginMarketSetting({ type: 'detail', payload: row.market.name })
}

/**
 * 将本机插件直接合并到当前账号，并刷新已保存的安装记录。
 * @returns 合并及列表刷新完成后结束的 Promise。
 */
async function mergeLocalPlugins(): Promise<void> {
  if (disposed || busy.value || !account.loggedIn) return
  const owner = account.uid
  merging.value = true
  mergeNotice.value = undefined
  try {
    const result = await api.mergeLocalMarketInstallHistory(owner)
    // 切换账号或离开页面后，旧任务的结果不会出现在新页面。
    if (disposed || account.uid !== owner) return
    const message = result.added ? `已合并 ${result.added} 个插件` : ''
    const issue = result.error || (result.failed ? `${result.failed} 个插件合并失败，可重试` : '')
    mergeNotice.value = {
      message: [message, issue].filter(Boolean).join('，') || '没有可合并的插件',
      error: Boolean(issue)
    }
  } catch (err) {
    if (!disposed && account.uid === owner) {
      mergeNotice.value = {
        message: err instanceof Error ? err.message : '合并失败，请重试',
        error: true
      }
    }
  } finally {
    // 即使部分写入失败，也刷新这次已经保存的记录。
    if (!disposed && account.uid === owner) await load()
    merging.value = false
  }
}

/**
 * 确认后删除单条或选中的安装历史，并刷新当前账号的列表。
 * @param names 要删除记录的插件名称。
 * @returns 删除和刷新完成后结束的 Promise。
 */
async function deleteRecords(names: string[]): Promise<void> {
  if (disposed || busy.value || !account.loggedIn) return
  const targets = removable.value.filter((row) => names.includes(row.name))
  if (!targets.length) return
  const owner = account.uid
  deleting.value = true
  try {
    const subject = targets.length === 1 ? `「${targets[0].title}」` : `这 ${targets.length} 个插件`
    const confirmed = await confirm({
      title: '删除安装记录',
      message: `确定删除${subject}的安装记录吗？记录会随账号同步，插件数据会保留。`,
      type: 'danger',
      confirmText: '删除'
    })
    // 确认期间切换账号或离开页面时，丢弃原页面的删除操作。
    if (!confirmed || disposed || !account.loggedIn || account.uid !== owner) return

    loadVersion++
    mergeNotice.value = undefined
    try {
      const result = await api.deleteMarketInstallHistory(
        owner,
        targets.map((row) => row.name)
      )
      if (disposed || account.uid !== owner) return
      const messages = [
        result.removed ? `已删除 ${result.removed} 条记录` : '',
        result.installed ? `${result.installed} 个插件已安装，保留记录` : '',
        result.failed ? `${result.failed} 条记录删除失败，请重试` : '',
        result.error
      ]
      const message = messages.filter(Boolean).join('，') || '安装记录已更新'
      if (result.error || result.failed || result.installed) error(message)
      else success(message)
    } catch (err) {
      if (!disposed && account.uid === owner) {
        error(err instanceof Error ? err.message : '删除安装记录失败，请重试')
      }
    } finally {
      // 即使部分写入失败，也刷新已成功删除的记录和本机安装状态。
      if (!disposed && account.uid === owner) await load()
    }
  } finally {
    deleting.value = false
  }
}

/**
 * 仅将成功返回的市场目录索引为当前页面可复用的查询表。
 * @returns 按插件名索引的当前平台市场目录。
 * @throws 市场请求失败或缺少有效目录时抛出错误，避免将缺失数据误判为下架。
 */
async function fetchCatalog(): Promise<Map<string, MarketItem>> {
  const catalog = await api.fetchPluginMarket()
  // 失败响应即使附带数据，也不能用于确认下载资格。
  if (!catalog.success || !Array.isArray(catalog.data)) {
    throw new Error(catalog.error || '暂时无法获取插件市场')
  }
  return new Map(catalog.data.map((item: MarketItem) => [item.name, item]))
}

/**
 * 按当前平台的兼容性依据更新列表，并保留仍可删除的勾选项。
 * @param history 当前账号的安装记录。
 * @param local 本机非开发版插件索引。
 * @param platform 本机平台标识。
 * @param market 已核实的目录，缺省时只使用历史中的兼容性信息。
 * @returns 无返回值。
 */
function publishRows(
  history: MarketInstallRecord[],
  local: Map<string, { path: string; logo?: string }>,
  platform: string,
  market?: Map<string, MarketItem>
): void {
  rows.value = history.flatMap((record) => {
    const item = market?.get(record.name)
    const restriction = item ? item.platform : record.platform
    const platforms = typeof restriction === 'string' ? [restriction] : restriction
    if (platforms?.length && !platforms.includes(platform)) return []
    // 若目录没有该项，只展示曾在本平台安装或明确支持本平台的历史快照。
    if (!item && record.installedOn !== platform && !platforms?.includes(platform)) return []
    const plugin = local.get(record.name)
    return [
      {
        ...record,
        title: item?.title || record.title,
        logo: item?.logo || record.logo || plugin?.logo,
        path: plugin?.path,
        market: item
      }
    ]
  })
  selected.value = selected.value.filter((name) => removable.value.some((row) => row.name === name))
  // 暂无本地兼容记录时仍需等待目录确认，避免提前显示空态。
  catalogReady.value = !!market
  loading.value = !market && !rows.value.length && !loadError.value
}

/**
 * 读取本机安装状态，先展示可确认的历史，再用页面共享的市场目录补全。
 * @returns 本机数据读取并安排目录更新后结束的 Promise。
 */
async function load(): Promise<void> {
  const version = ++loadVersion
  const owner = account.uid
  /**
   * 校验异步结果是否仍属于当前页面及账号。
   * @returns 当前加载仍有效时返回 true。
   */
  function isCurrent(): boolean {
    return !disposed && version === loadVersion && account.loggedIn && account.uid === owner
  }

  if (!rows.value.length) loading.value = true
  loadError.value = ''
  try {
    // 两项本机读取并行执行，空历史不发起目录请求。
    const [history, installed] = await Promise.all([
      api.getMarketInstallHistory(),
      api.getPlugins()
    ])
    if (!isCurrent()) return
    if (!history.length) {
      rows.value = []
      selected.value = []
      loading.value = false
      return
    }
    const platform = api.getPlatform()
    const local = new Map(
      installed.filter((item) => !item.isDevelopment).map((item) => [item.name, item])
    )

    // 同步、删除和合并共用进行中或已成功的请求。首帧前返回时跳过中间列表。
    const request = (catalogRequest ??= fetchCatalog())
    let frame: number | undefined = requestAnimationFrame(() => {
      frame = undefined
      if (isCurrent()) publishRows(history, local, platform)
    })
    void request.then(
      (market) => {
        if (frame !== undefined) cancelAnimationFrame(frame)
        if (isCurrent()) publishRows(history, local, platform, market)
      },
      (err) => {
        // 失效的加载也要释放失败请求，供后续刷新重试。
        if (catalogRequest === request) catalogRequest = undefined
        if (frame !== undefined) cancelAnimationFrame(frame)
        if (!isCurrent()) return
        loadError.value = err instanceof Error ? err.message : '暂时无法获取插件市场'
        if (frame !== undefined) publishRows(history, local, platform)
        loading.value = false
      }
    )
  } catch (err) {
    // 本机读取失败不影响可复用的市场目录。
    if (!isCurrent()) return
    loadError.value = err instanceof Error ? err.message : '加载安装记录失败'
    loading.value = false
  }
}

/**
 * 依次安装选中的兼容插件，保留失败项供单独重试。
 * @param names 用户选择的插件名称。
 * @returns 队列内各项处理完成后结束的 Promise。
 */
async function install(names: string[]): Promise<void> {
  if (disposed || busy.value) return
  queueRunning.value = true
  // 防止先前发出的云端刷新用旧的本机路径替换正在处理的行。
  loadVersion++
  const owner = account.uid
  const queue = downloadable.value.filter((row) => names.includes(row.name))
  try {
    for (const row of queue) {
      // 用户切换账号后不再为新账号启动旧队列中的下载。
      if (!account.loggedIn || account.uid !== owner) break
      if (!row.market) continue
      delete failures.value[row.name]
      try {
        const result = await installPlugin(row.market)
        if (!result) continue
        row.path = result.plugin.path
        selected.value = selected.value.filter((name) => name !== row.name)
      } catch (err) {
        failures.value[row.name] = err instanceof Error ? err.message : '安装失败'
      }
    }
  } finally {
    queueRunning.value = false
    // 一并应用安装期间收到的云端记录，重新核对本机注册状态。
    if (!disposed) await load()
  }
}

/**
 * 切换全选或清空当前所有未安装的插件记录。
 *
 * @param checked 是否全选未安装插件。
 * @returns 无返回值。
 */
function toggleSelectAll(checked: boolean): void {
  // 全选时收集所有可操作插件标识，取消时清空勾选列表。
  selected.value = checked ? removable.value.map((row) => row.name) : []
}

/**
 * 切换单条安装记录的勾选状态。
 *
 * @param name 插件唯一名称。
 * @param checked 是否勾选该插件记录。
 * @returns 无返回值。
 */
function toggleRowSelection(name: string, checked: boolean): void {
  // 按目标状态去重写入或移除，避免重复项进入批量队列。
  if (checked) {
    if (!selected.value.includes(name)) selected.value = [...selected.value, name]
  } else {
    selected.value = selected.value.filter((item) => item !== name)
  }
}

onMounted(() => {
  stopSyncListener = api.onSyncStatusChanged?.((payload) => {
    if (payload.marketInstallHistoryChanged && !queueRunning.value) void load()
  })
  void load()
})

onUnmounted(() => {
  stopSyncListener?.()
  loadVersion++
  disposed = true
})
</script>

<template>
  <DetailPanel title="我的插件" @back="$emit('back')">
    <div
      class="history mx-auto flex min-h-full w-full max-w-[840px] flex-col gap-3 px-5 py-4 text-[13px] text-[var(--z-fg)]"
    >
      <div
        v-if="loading"
        class="flex min-h-[280px] flex-1 flex-col items-center justify-center gap-3 py-12 text-[var(--z-fg-secondary)]"
      >
        <ZSpinner size="md" />
        <p class="m-0">正在读取安装记录…</p>
      </div>

      <template v-else>
        <ZAlert v-if="loadError" tone="danger" compact class="items-center">
          <div class="flex items-center justify-between gap-3">
            <span>{{ loadError }}</span>
            <ZButton size="xs" class="shrink-0" @click="load">重试</ZButton>
          </div>
        </ZAlert>

        <ZCard
          padding="none"
          :hoverable="false"
          class="toolbar flex flex-wrap items-center gap-3 px-4 py-3"
        >
          <ZCheckbox
            v-if="removable.length"
            :model-value="selected.length === removable.length"
            :disabled="busy"
            label="全选未安装插件"
            class="text-[12.5px] font-medium"
            @change="toggleSelectAll"
          />
          <div class="ml-auto flex flex-wrap items-center gap-2">
            <ZButton
              size="sm"
              type="button"
              class="merge-button"
              :disabled="busy"
              @click="mergeLocalPlugins"
            >
              {{ merging ? '合并中…' : '合并本机插件' }}
            </ZButton>
            <ZButton
              v-if="downloadable.length"
              variant="solid"
              size="sm"
              type="button"
              class="install-selected-button"
              :disabled="!selectedDownloadable.length || busy"
              @click="install(selectedDownloadable.map((row) => row.name))"
            >
              安装所选{{
                selectedDownloadable.length ? '（' + selectedDownloadable.length + '）' : ''
              }}
            </ZButton>
            <ZButton
              v-if="removable.length"
              variant="danger"
              size="sm"
              type="button"
              class="delete-selected-button"
              :disabled="!selected.length || busy"
              @click="deleteRecords(selected)"
            >
              删除所选{{ selected.length ? '（' + selected.length + '）' : '' }}
            </ZButton>
          </div>
        </ZCard>

        <ZAlert
          v-if="mergeNotice"
          :tone="mergeNotice.error ? 'danger' : 'info'"
          compact
          class="merge-notice"
          :description="mergeNotice.message"
        />

        <ZEmpty
          v-if="!rows.length && !loadError"
          framed
          :icon="Package"
          title="暂无适用于当前平台的插件安装记录"
          class="min-h-[280px] flex-1"
        />

        <ul
          v-else-if="rows.length"
          class="m-0 list-none divide-y divide-[var(--z-divider)] overflow-hidden rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] p-0 shadow-[var(--z-card-shadow)]"
        >
          <li
            v-for="row in rows"
            :key="row.name"
            class="flex min-h-[64px] items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-[var(--z-surface-hover)]"
            @click.self="openMarketDetail(row)"
          >
            <ZCheckbox
              v-if="removable.length"
              :model-value="selected.includes(row.name)"
              :value="row.name"
              :aria-label="'选择' + row.title"
              :disabled="busy || !!row.path"
              class="shrink-0"
              @change="toggleRowSelection(row.name, $event)"
            />
            <button
              type="button"
              class="history-detail group inline-flex min-w-0 flex-1 cursor-pointer items-center justify-start gap-3 self-stretch rounded-[6px] border-0 bg-transparent px-1 py-0.5 text-left font-[inherit] font-normal whitespace-normal text-inherit outline-none focus-ring:shadow-[inset_0_0_0_2px_var(--z-accent)] disabled:cursor-default"
              :class="{ 'opacity-45': catalogReady && !row.market }"
              :disabled="!row.market"
              :aria-label="'查看' + row.title + '的市场详情'"
              @click="openMarketDetail(row)"
            >
              <ZAppIcon
                :src="row.logo"
                :name="row.title"
                :size="36"
                loading="lazy"
                class="logo"
                aria-hidden="true"
              >
                <template #fallback>
                  <ZIconBox size="md">
                    <ZIcon name="plugin" :size="18" />
                  </ZIconBox>
                </template>
              </ZAppIcon>
              <span class="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
                <span class="flex flex-wrap items-center gap-1.5">
                  <strong
                    class="text-[13.5px] font-medium text-[var(--z-fg)] transition-colors group-enabled:group-hover:text-[var(--z-accent)]"
                  >
                    {{ row.title }}
                  </strong>
                  <ZBadge v-if="row.source === 'local-merge'" tone="neutral" class="record-origin">
                    从本机合并
                  </ZBadge>
                </span>
                <time
                  v-if="!row.localInstallTimeUnknown"
                  :datetime="row.installedAt"
                  class="text-[11.5px] tabular-nums text-[var(--z-fg-secondary)]"
                >
                  {{ row.source === 'local-merge' ? '本机安装于' : '首次安装于' }}
                  {{ dateFormat.format(new Date(row.installedAt)) }}
                </time>
                <span
                  v-if="failures[row.name]"
                  role="alert"
                  class="text-[12px] text-[var(--z-danger)]"
                >
                  {{ failures[row.name] }}
                </span>
              </span>
            </button>
            <MarketPluginActionButton
              v-if="row.path || catalogReady"
              :installed="!!row.path"
              :unavailable="!row.market"
              :disabled="busy && installingPlugin !== row.name"
              :download-state="downloadStates[row.name]"
              @open="openPlugin(row)"
              @download="
                downloadStates[row.name]?.status === 'downloading'
                  ? cancelDownload(row.name)
                  : install([row.name])
              "
            />
            <ZTooltip v-if="!row.path" content="删除安装记录" :wrap-trigger="busy">
              <ZButton
                variant="danger-icon"
                type="button"
                class="delete-record-button"
                :aria-label="'删除' + row.title + '的安装记录'"
                :disabled="busy"
                @click.stop="deleteRecords([row.name])"
              >
                <ZIcon name="trash" :size="15" />
              </ZButton>
            </ZTooltip>
          </li>
        </ul>
      </template>
    </div>
  </DetailPanel>
</template>

<style scoped>
.logo:has(img.is-loaded:not([hidden])) > svg {
  visibility: hidden;
}
</style>
