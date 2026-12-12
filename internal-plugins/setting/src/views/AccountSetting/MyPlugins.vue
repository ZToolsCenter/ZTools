<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { AdaptiveIcon, DetailPanel, useToast } from '@/components'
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
let catalogRequest: ReturnType<typeof api.fetchPluginMarket> | undefined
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
  // 历史快照可能仍存在，但下架或当前平台无市场条目时没有可跳转的详情。
  if (row.market) jumpFunctionPluginMarketSetting({ type: 'detail', payload: row.market.name })
}

/**
 * 将本机插件直接合并到当前账号，并刷新已保存的安装记录。
 * @returns 合并及列表刷新完成后结束的 Promise。
 */
async function mergeLocalPlugins(): Promise<void> {
  if (busy.value || !account.loggedIn) return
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
  if (busy.value || !account.loggedIn) return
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
 * 将账号安装记录与当前设备的插件路径、当前平台的商店目录对应起来。
 * @returns 列表加载完成后结束的 Promise。
 */
async function load(): Promise<void> {
  const version = ++loadVersion
  if (!rows.value.length) loading.value = true
  loadError.value = ''
  try {
    const [history, installed] = await Promise.all([
      api.getMarketInstallHistory(),
      api.getPlugins()
    ])
    if (version !== loadVersion) return
    if (!history.length) {
      rows.value = []
      selected.value = []
      return
    }
    // 商店目录已按宿主平台查询；离线时仍可打开有兼容性依据的历史插件。
    // 远端历史变更只需重读账号库及本机状态，共用当前页面的市场目录。
    catalogRequest ??= api.fetchPluginMarket()
    const catalog = await catalogRequest
    if (version !== loadVersion) return
    if (!catalog.success) {
      catalogRequest = undefined
      loadError.value = catalog.error || '暂时无法获取插件市场'
    }
    const market = new Map<string, MarketItem>(
      (catalog.data || []).map((item: MarketItem) => [item.name, item])
    )
    const local = new Map(
      installed.filter((item) => !item.isDevelopment).map((item) => [item.name, item])
    )
    const platform = api.getPlatform()
    rows.value = history.flatMap((record) => {
      const item = market.get(record.name)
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
    selected.value = selected.value.filter((name) =>
      removable.value.some((row) => row.name === name)
    )
  } catch (err) {
    if (version !== loadVersion) return
    catalogRequest = undefined
    loadError.value = err instanceof Error ? err.message : '加载安装记录失败'
  } finally {
    if (version === loadVersion) loading.value = false
  }
}

/**
 * 依次安装选中的兼容插件，保留失败项供单独重试。
 * @param names 用户选择的插件名称。
 * @returns 队列内各项处理完成后结束的 Promise。
 */
async function install(names: string[]): Promise<void> {
  if (busy.value) return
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
    <div class="history">
      <p v-if="loading" class="state">正在读取安装记录…</p>
      <template v-else>
        <p v-if="loadError" role="alert">{{ loadError }} <button @click="load">重试</button></p>
        <p v-if="!rows.length && !loadError" class="state">暂无适用于当前平台的插件安装记录</p>
        <div class="toolbar">
          <label v-if="removable.length">
            <input
              type="checkbox"
              :checked="selected.length === removable.length"
              :indeterminate="selected.length > 0 && selected.length < removable.length"
              :disabled="busy"
              @change="
                selected =
                  selected.length === removable.length ? [] : removable.map((row) => row.name)
              "
            />
            全选未安装插件
          </label>
          <div class="toolbar-actions">
            <button type="button" class="merge-button" :disabled="busy" @click="mergeLocalPlugins">
              {{ merging ? '合并中…' : '合并本机插件' }}
            </button>
            <button
              v-if="downloadable.length"
              type="button"
              class="install-selected-button"
              :disabled="!selectedDownloadable.length || busy"
              @click="install(selectedDownloadable.map((row) => row.name))"
            >
              安装所选{{
                selectedDownloadable.length ? '（' + selectedDownloadable.length + '）' : ''
              }}
            </button>
            <button
              v-if="removable.length"
              type="button"
              class="delete-selected-button"
              :disabled="!selected.length || busy"
              @click="deleteRecords(selected)"
            >
              删除所选{{ selected.length ? '（' + selected.length + '）' : '' }}
            </button>
          </div>
        </div>
        <p v-if="mergeNotice" :role="mergeNotice.error ? 'alert' : 'status'" class="merge-notice">
          {{ mergeNotice.message }}
        </p>
        <ul>
          <li v-for="row in rows" :key="row.name" @click.self="openMarketDetail(row)">
            <input
              v-if="removable.length"
              v-model="selected"
              type="checkbox"
              :value="row.name"
              :aria-label="'选择' + row.title"
              :disabled="busy || !!row.path"
            />
            <button
              class="history-detail"
              type="button"
              :disabled="!row.market"
              :aria-label="'查看' + row.title + '的市场详情'"
              @click="openMarketDetail(row)"
            >
              <span class="logo" aria-hidden="true">
                <span class="i-z-plugin"></span>
                <AdaptiveIcon
                  v-if="row.logo"
                  :src="row.logo"
                  loading="lazy"
                  @error="($event.target as HTMLImageElement).hidden = true"
                />
              </span>
              <span class="info">
                <strong>{{ row.title }}</strong>
                <span v-if="row.source === 'local-merge'" class="record-origin">从本机合并</span>
                <time v-if="!row.localInstallTimeUnknown" :datetime="row.installedAt">
                  {{ row.source === 'local-merge' ? '本机安装于' : '首次安装于' }}
                  {{ dateFormat.format(new Date(row.installedAt)) }}
                </time>
                <span v-if="failures[row.name]" role="alert">{{ failures[row.name] }}</span>
              </span>
            </button>
            <MarketPluginActionButton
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
            <button
              v-if="!row.path"
              type="button"
              class="icon-btn delete-record-button"
              title="删除安装记录"
              :aria-label="'删除' + row.title + '的安装记录'"
              :disabled="busy"
              @click.stop="deleteRecords([row.name])"
            >
              <span class="i-z-trash" aria-hidden="true"></span>
            </button>
          </li>
        </ul>
      </template>
    </div>
  </DetailPanel>
</template>

<style scoped>
.history {
  padding: 12px 20px;
  color: var(--text-color);
  font-size: 13px;
}
.toolbar,
.toolbar-actions,
li,
label {
  display: flex;
  align-items: center;
  gap: 12px;
}
.toolbar {
  flex-wrap: wrap;
  padding: 4px 0 12px;
  border-bottom: 1px solid var(--divider-color);
}
.toolbar-actions {
  margin-inline-start: auto;
  gap: 8px;
}
.merge-notice {
  margin: 8px 0 0;
}
label {
  gap: 6px;
}
input {
  accent-color: var(--primary-color);
  margin: 0;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
li {
  min-height: 64px;
  padding: 8px 0;
  border-bottom: 1px solid var(--divider-color);
}
.history-detail {
  display: flex;
  flex: 1;
  align-self: stretch;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
}
.history-detail:enabled {
  cursor: pointer;
}
.history-detail:enabled:hover strong,
.history-detail:focus-visible strong {
  color: var(--primary-color);
}
.logo {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: 8px;
  overflow: hidden;
  background: var(--control-bg);
  display: grid;
  place-items: center;
}
.logo > * {
  grid-area: 1 / 1;
}
.logo:has(img:not([hidden])) > span {
  visibility: hidden;
}
.logo img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--bg-color);
}
.info {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 4px;
  overflow-wrap: anywhere;
}
.state,
.record-origin,
time {
  color: var(--text-secondary);
}
.state {
  text-align: center;
  margin-top: 48px;
}
time {
  font-size: 12px;
}
.toolbar button,
[role='alert'] button {
  color: var(--primary-color);
  background: var(--control-bg);
  border: 0;
  border-radius: 6px;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
}
.toolbar button:disabled {
  opacity: 0.55;
  cursor: default;
}
.toolbar .delete-selected-button,
.delete-record-button:hover:not(:disabled),
.delete-record-button:focus-visible {
  color: var(--danger-color);
}
.delete-record-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger-color) 10%, transparent);
}
[role='alert'] {
  color: var(--danger-color, #b04444);
}
</style>
