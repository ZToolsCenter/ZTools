<script setup lang="ts">
import {
  ZAdaptiveIcon,
  ZBadge,
  ZButton,
  ZCard,
  ZDropdown,
  ZEmpty,
  ZIcon,
  ZIconBox,
  ZPageShell,
  ZSpinner,
  ZTabs,
  ZTooltip,
  type ZDropdownItem,
  type ZTabItem
} from '@ui'
import { Puzzle, Search } from 'lucide-vue-next'
import { computed, onMounted, ref, watch } from 'vue'
import { useToast } from '@/components'
import type { PluginUninstallOptions } from '@/components'
import { PluginDetail, NpmInstallPanel } from './components'
import { compareVersions, weightedSearch } from '@/utils'
import { useEscapeHandler, useJumpFunction, useZtoolsSubInput } from '@/composables'
import { jumpFunctionPluginMarketSetting } from '@/views/PluginMarketSetting/PluginMarketSetting'
import { useRouter } from 'vue-router'
import PluginUpgradeButton from '@/components/common/PluginUpgradeButton.vue'
import { useMarketPluginActions } from '@/composables/useMarketPluginActions'
import type { UpgradeResult } from '@/utils/pluginUpgrade'

// const emit = defineEmits<{
//   (e: 'add-dev-consumed'): void
// }>()

const { success, error, warning, info, confirm } = useToast()

// 插件相关状态
const plugins = ref<any[]>([])
const disabledPluginPaths = ref<string[]>([])
const runningPlugins = ref<string[]>([])
const isLoading = ref(true)
const isImporting = ref(false)
const isImportingNpm = ref(false)
const isDeleting = ref(false)
const isKilling = ref(false)
const isKillingAll = ref(false)
const isExportingAll = ref(false)
const isCheckingMarketUpdates = ref(false)
// 是否正在执行“全部更新”
const isUpgradingAll = ref(false)
// 单个插件升级期间串行处理升级请求，避免与批量更新重复安装。
const upgradingPluginPath = ref<string | null>(null)
const {
  installingPlugin,
  downloadStates,
  cancelling: isCancellingUpgrade,
  cancelDownload,
  upgradePlugin,
  openPlugin
} = useMarketPluginActions()
// “全部更新”当前完成数（用于进度展示）
const upgradeProgressDone = ref(0)
// “全部更新”总任务数（用于进度展示）
const upgradeProgressTotal = ref(0)

// npm 安装相关状态
const showNpmPanel = ref(false)
const showMoreMenu = ref(false)

// 详情弹窗状态
const isDetailVisible = ref(false)
const selectedPlugin = ref<any | null>(null)
const npmInstallPanelRef = ref<InstanceType<typeof NpmInstallPanel>>()
// 记录加载失败的插件图标地址，便于回退到默认图标占位盒。
const failedPluginIcons = ref<Set<string>>(new Set())

/**
 * 判断指定插件图标是否已加载失败。
 *
 * @param src 插件图标地址。
 * @returns 已记录为加载失败时返回 true，否则返回 false。
 */
function isPluginIconFailed(src?: string): boolean {
  return Boolean(src && failedPluginIcons.value.has(src))
}

/**
 * 将加载失败的插件图标地址加入失败集合，触发回退占位展示。
 *
 * @param src 加载失败的插件图标地址。
 * @returns 无返回值。
 */
function markPluginIconFailed(src?: string): void {
  if (!src || failedPluginIcons.value.has(src)) return
  // 通过替换 Set 实例触发 Vue 响应式更新，避免原地 mutate 漏刷视图。
  const next = new Set(failedPluginIcons.value)
  next.add(src)
  failedPluginIcons.value = next
}

// 过滤状态
const filterStatus = ref<'all' | 'running' | 'upgradable'>('all')

// 置顶列表（插件 path 有序数组，持久化到 db）
const PINNED_PLUGINS_KEY = 'plugin-center-pinned'
const pinnedPluginPaths = ref<string[]>([])

// 路由
const router = useRouter()

const { value: searchQuery } = useZtoolsSubInput('', '搜索已安装插件...')
// 先进行搜索过滤（不考虑运行状态）
const searchFilteredPlugins = computed(() => {
  return weightedSearch(plugins.value, searchQuery.value || '', [
    { value: (p) => p.title || p.name || '', weight: 10 },
    { value: (p) => p.description || '', weight: 5 }
  ])
})

// 全部插件数量（经过搜索过滤）
const allPluginsCount = computed(() => searchFilteredPlugins.value.length)

// 运行中插件列表（经过搜索过滤）
const runningFilteredPlugins = computed(() => {
  return searchFilteredPlugins.value.filter((p) => isPluginRunning(p.path))
})

// 运行中插件数量（经过搜索过滤）
const runningPluginsCount = computed(() => {
  return runningFilteredPlugins.value.length
})

// 可升级插件（以已安装插件与插件市场版本比对）
const upgradablePlugins = computed(() => {
  return plugins.value.filter((p) => p.hasUpdate && p.marketPlugin)
})

// 可更新插件列表（经过搜索过滤，用于「更新」栏目）
const upgradableFilteredPlugins = computed(() => {
  return searchFilteredPlugins.value.filter((p) => p.hasUpdate && p.marketPlugin)
})

// 「更新」栏目显示的数量（经过搜索过滤）
const upgradableTabCount = computed(() => upgradableFilteredPlugins.value.length)

// 可升级插件数量（用于菜单显示与批量更新）
const upgradablePluginsCount = computed(() => upgradablePlugins.value.length)

const moreMenuItems = computed<ZDropdownItem[]>(() => [
  {
    key: 'import-local',
    label: isImporting.value ? '导入中...' : '导入本地插件',
    icon: 'folder',
    disabled: isImporting.value
  },
  {
    key: 'install-npm',
    label: isImportingNpm.value ? '安装中...' : '从 npm 安装',
    icon: 'package',
    disabled: isImportingNpm.value
  },
  {
    key: 'update-all',
    label: isCheckingMarketUpdates.value
      ? '检测更新中...'
      : isUpgradingAll.value
        ? `更新中... ${upgradeProgressDone.value}/${upgradeProgressTotal.value}`
        : upgradablePluginsCount.value > 0
          ? `全部更新 (${upgradablePluginsCount.value})`
          : '暂无可更新',
    icon: 'refresh',
    disabled:
      isUpgradingAll.value ||
      Boolean(upgradingPluginPath.value || installingPlugin.value) ||
      isCheckingMarketUpdates.value ||
      upgradablePluginsCount.value === 0
  },
  {
    key: 'export-all',
    label: isExportingAll.value ? '导出中...' : '导出全部插件',
    icon: 'upload',
    disabled: isExportingAll.value
  },
  {
    key: 'stop-all',
    label: isKillingAll.value ? '停止中...' : '停止所有插件',
    icon: 'stop',
    disabled: isKillingAll.value || runningPluginsCount.value === 0,
    separatorBefore: true,
    danger: true
  }
])

// 顶部筛选分段标签配置，复用 ZTabs 并保留 .tab-btn / .tab-count 契约。
const filterTabItems = computed<ZTabItem[]>(() => [
  { value: 'all', label: '全部', badge: allPluginsCount.value },
  { value: 'running', label: '运行中', badge: runningPluginsCount.value },
  {
    value: 'upgradable',
    label: '更新',
    badge: upgradableTabCount.value,
    badgeTone: upgradableTabCount.value > 0 ? 'danger' : 'default'
  }
])

/**
 * 切换已安装插件列表的筛选标签。
 *
 * @param value ZTabs 选中的筛选键值。
 * @returns 无返回值。
 */
function handleFilterStatusChange(value: string): void {
  // 收敛到受支持的筛选状态枚举，避免非法值落入状态。
  if (value === 'running' || value === 'upgradable') {
    filterStatus.value = value
    return
  }
  filterStatus.value = 'all'
}

/**
 * 手动刷新插件市场更新状态，正在检测或批量更新时忽略重复触发。
 *
 * @returns 更新检测完成后结束的 Promise。
 */
async function handleRefreshMarketUpdates(): Promise<void> {
  // 避免与进行中的检测或批量更新流程并发。
  if (isCheckingMarketUpdates.value || isUpgradingAll.value) return
  await checkMarketUpdates()
}

// 最终显示的插件列表（根据状态过滤，置顶的排在最前）
const filteredPlugins = computed(() => {
  let list = searchFilteredPlugins.value
  if (filterStatus.value === 'running') {
    list = list.filter((p) => isPluginRunning(p.path))
  } else if (filterStatus.value === 'upgradable') {
    list = upgradableFilteredPlugins.value
  }
  const pinnedOrder = pinnedPluginPaths.value
  if (pinnedOrder.length === 0) return list
  const pinnedSet = new Set(pinnedOrder)
  const pinnedItems = pinnedOrder
    .map((path) => list.find((p) => p.path === path))
    .filter(Boolean) as typeof list
  const unpinnedItems = list.filter((p) => !pinnedSet.has(p.path))
  return [...pinnedItems, ...unpinnedItems]
})

function isPluginPinned(pluginPath: string): boolean {
  return pinnedPluginPaths.value.includes(pluginPath)
}

function isPluginDisabled(pluginPath: string): boolean {
  return disabledPluginPaths.value.includes(pluginPath)
}

async function togglePin(plugin: any): Promise<void> {
  const path = plugin.path
  const idx = pinnedPluginPaths.value.indexOf(path)
  if (idx >= 0) {
    pinnedPluginPaths.value = pinnedPluginPaths.value.filter((p) => p !== path)
  } else {
    pinnedPluginPaths.value = [path, ...pinnedPluginPaths.value]
  }
  try {
    // 将 Vue 响应式数组转换为普通数组，避免 IPC 克隆错误
    const plainArray = [...pinnedPluginPaths.value]
    await window.ztools.internal.dbPut(PINNED_PLUGINS_KEY, plainArray)
  } catch (e) {
    console.error('保存置顶列表失败:', e)
  }
}

// 加载插件列表
async function loadPlugins(): Promise<void> {
  isLoading.value = true
  try {
    const [installedPlugins, disabledPlugins] = await Promise.all([
      window.ztools.internal.getPlugins(),
      window.ztools.internal.getDisabledPlugins()
    ])
    disabledPluginPaths.value = disabledPlugins
    plugins.value = buildPluginList(installedPlugins)
    await loadRunningPlugins()
  } catch (err) {
    console.error('加载插件列表失败:', err)
  } finally {
    isLoading.value = false
  }

  // 异步获取市场数据，补充更新信息（不阻塞列表展示）
  void checkMarketUpdates()
}

// 将已安装插件列表按安装时间排序并设置初始字段
function buildPluginList(installedPlugins: any[], marketPluginMap?: Map<string, any>): any[] {
  return installedPlugins
    .map((plugin: any) => {
      const market = marketPluginMap?.get(plugin.name)
      return {
        ...plugin,
        installed: true,
        localVersion: plugin.version,
        latestVersion: market?.version,
        marketPlugin: market,
        hasUpdate:
          !plugin.isDevelopment &&
          !!market?.version &&
          compareVersions(plugin.version, market.version) < 0
      }
    })
    .sort((a: any, b: any) => {
      const timeA = a.installedAt ? new Date(a.installedAt).getTime() : 0
      const timeB = b.installedAt ? new Date(b.installedAt).getTime() : 0
      return timeB - timeA
    })
}

// 市场更新检查序列号，防止并发请求导致过时数据覆盖
let marketCheckSeq = 0

// 异步检查市场更新，补充 hasUpdate / marketPlugin 等字段
async function checkMarketUpdates(): Promise<void> {
  const seq = ++marketCheckSeq
  isCheckingMarketUpdates.value = true
  try {
    const marketResult = await window.ztools.internal.fetchPluginMarket()
    if (seq !== marketCheckSeq) return // 已被新调用取代，丢弃结果
    if (!marketResult.success || !Array.isArray(marketResult.data)) return

    const currentPlatform = window.ztools.internal.getPlatform()
    const marketPluginMap = new Map<string, any>()
    for (const marketPlugin of marketResult.data) {
      if (!marketPlugin?.name) continue
      if (
        Array.isArray(marketPlugin.platform) &&
        !marketPlugin.platform.includes(currentPlatform)
      ) {
        continue
      }
      marketPluginMap.set(marketPlugin.name, marketPlugin)
    }

    // 用市场信息重新构建列表（剥离旧的市场字段后重新赋值）
    plugins.value = buildPluginList(
      plugins.value.map((p: any) => {
        const { latestVersion: _lv, marketPlugin: _mp, hasUpdate: _hu, ...rest } = p
        return rest
      }),
      marketPluginMap
    )
    if (selectedPlugin.value) {
      const updated = plugins.value.find((p: any) => p.path === selectedPlugin.value?.path)
      if (updated) {
        selectedPlugin.value = updated
      }
    }
  } catch (err) {
    console.error('检查市场更新失败:', err)
  } finally {
    if (seq === marketCheckSeq) {
      isCheckingMarketUpdates.value = false
    }
  }
}

/**
 * 复用公共流程将已安装插件升级到市场最新版本。
 * @param plugin 包含安装路径和市场版本信息的插件。
 * @returns 升级结果及失败原因。
 */
async function upgradePluginToLatest(plugin: any): Promise<UpgradeResult> {
  // 路径用于定位具体行；进度和取消统一由共享市场任务处理。
  upgradingPluginPath.value = plugin.path
  return upgradePlugin({ name: plugin.name, path: plugin.path }, plugin.marketPlugin)
}

/**
 * 从更新列表直接升级单个插件，并刷新版本与更新数量。
 * @param plugin 当前待升级的已安装插件。
 * @returns 升级和列表刷新完成后结束的 Promise。
 */
async function handleUpgradePlugin(plugin: any): Promise<void> {
  // 当前行再次点击用于取消下载；安装阶段不允许中断资源发布。
  if (
    upgradingPluginPath.value === plugin.path &&
    downloadStates.value[plugin.name]?.status === 'downloading'
  ) {
    await cancelDownload(plugin.name)
    return
  }
  // 只允许有效的市场升级，并阻止重复点击或与批量更新并发。
  if (
    upgradingPluginPath.value ||
    installingPlugin.value ||
    isUpgradingAll.value ||
    !plugin.hasUpdate ||
    !plugin.marketPlugin
  ) {
    return
  }

  upgradingPluginPath.value = plugin.path
  const displayName = plugin.title || plugin.name
  try {
    const result = await upgradePluginToLatest(plugin)
    if (result.cancelled) return
    if (!result.success) {
      error(`插件 "${displayName}" 升级失败: ${result.error || '未知错误'}`)
      return
    }

    // 重新读取安装信息，让已升级插件退出更新列表并同步更新徽标数量。
    await loadPlugins()
    success(`插件 "${displayName}" 升级成功`)
  } catch (err: any) {
    console.error('升级插件失败:', err)
    error(`插件 "${displayName}" 升级失败: ${err.message || '未知错误'}`)
  } finally {
    // 失败也释放升级状态，允许用户重试。
    upgradingPluginPath.value = null
  }
}

/**
 * 批量升级可更新插件
 * 逐个更新并实时反馈进度，完成后统一刷新列表与提示结果
 * @returns 批量升级和列表刷新完成后结束的 Promise。
 */
async function handleUpgradeAllPlugins(): Promise<void> {
  const targets = upgradablePlugins.value
  // 单个升级未结束时不能再次覆盖安装同一批插件。
  if (
    isUpgradingAll.value ||
    upgradingPluginPath.value ||
    installingPlugin.value ||
    targets.length === 0
  )
    return

  const confirmed = await confirm({
    title: '全部更新插件',
    message: `检测到 ${targets.length} 个可更新插件，是否立即全部更新？`,
    type: 'warning',
    confirmText: '全部更新',
    cancelText: '取消'
  })
  // 确认框等待期间可能已触发单个升级，需要再次校验互斥状态。
  if (!confirmed || isUpgradingAll.value || upgradingPluginPath.value || installingPlugin.value)
    return

  isUpgradingAll.value = true
  upgradeProgressDone.value = 0
  upgradeProgressTotal.value = targets.length

  let successCount = 0
  let failCount = 0
  let cancelledCount = 0
  const failedNames: string[] = []

  try {
    console.log('开始批量更新插件:', {
      total: targets.length,
      names: targets.map((p) => p.name)
    })
    for (let i = 0; i < targets.length; i++) {
      const plugin = targets[i]
      const displayName = plugin.title || plugin.name
      console.log(`批量更新进度 ${i + 1}/${targets.length}:`, displayName)
      info(`正在更新 ${i + 1}/${targets.length}: ${displayName}`, 1400)

      const result = await upgradePluginToLatest(plugin)
      if (result.success) {
        successCount++
      } else if (result.cancelled) {
        cancelledCount++
      } else {
        failCount++
        failedNames.push(displayName)
        console.error(`[批量更新] 更新失败: ${displayName}`, result.error)
      }
      upgradeProgressDone.value = i + 1
    }

    await loadPlugins()

    if (cancelledCount > 0) {
      info(`批量更新完成：成功 ${successCount} 个，失败 ${failCount} 个，取消 ${cancelledCount} 个`)
    } else if (failCount === 0) {
      console.log('批量更新完成，全部成功:', successCount)
      success(`全部更新完成（共 ${successCount} 个）`)
    } else if (successCount === 0) {
      console.warn('批量更新完成，全部失败:', failCount)
      error(`全部更新失败（共 ${failCount} 个）`)
    } else {
      console.warn('批量更新完成，部分失败:', { successCount, failCount })
      warning(`部分更新失败：成功 ${successCount} 个，失败 ${failCount} 个`)
      console.warn('[批量更新] 失败插件:', failedNames.join(', '))
    }
  } catch (err: any) {
    console.error('批量更新插件失败:', err)
    error(`批量更新失败: ${err.message || '未知错误'}`)
  } finally {
    isUpgradingAll.value = false
    upgradingPluginPath.value = null
    upgradeProgressDone.value = 0
    upgradeProgressTotal.value = 0
  }
}

// 加载运行中的插件
async function loadRunningPlugins(): Promise<void> {
  try {
    const result = await window.ztools.internal.getRunningPlugins()
    runningPlugins.value = result
  } catch (error) {
    console.error('加载运行中插件失败:', error)
  }
}

// 检查插件是否运行中
function isPluginRunning(pluginPath: string): boolean {
  return runningPlugins.value.includes(pluginPath)
}

/**
 * 选择本地插件文件并跳转到安装预览。
 * @returns 文件选择和路由切换请求完成后的 Promise。
 */
async function importPlugin(): Promise<void> {
  if (isImporting.value) return

  // 文件选择完成前保持导入入口禁用，避免重复打开对话框。
  isImporting.value = true
  try {
    // 仅选择文件，不直接安装
    const result = await window.ztools.internal.selectPluginFile()
    if (result.success && result.filePath) {
      void router.replace({
        name: 'PluginInstaller',
        query: { _t: Date.now() },
        state: { installFilePath: result.filePath }
      })
    } else if (result.error && result.error !== '未选择文件') {
      error(`选择插件文件失败: ${result.error}`)
    }
  } catch (err: any) {
    console.error('选择插件文件失败:', err)
    error(`选择插件文件失败: ${err.message || '未知错误'}`)
  } finally {
    isImporting.value = false
  }
}

// 从详情页面卸载插件（确认弹窗在 PluginDetail 中已展示，此处直接执行删除）
async function handleUninstallFromDetail(
  plugin: any,
  options: PluginUninstallOptions
): Promise<void> {
  if (isDeleting.value) return

  isDeleting.value = true
  try {
    const result = await window.ztools.internal.deletePlugin(plugin.path, options)
    if (result.success) {
      success(options.deleteData ? '插件已卸载，插件数据已删除' : '插件已卸载，插件数据已保留')
      // 关闭详情面板
      closePluginDetail()
      // 重新加载插件列表
      await loadPlugins()
    } else {
      error(`插件卸载失败: ${result.error}`)
    }
  } catch (err: any) {
    console.error('卸载插件失败:', err)
    error(`卸载插件失败: ${err.message || '未知错误'}`)
  } finally {
    isDeleting.value = false
  }
}

// 终止插件
async function handleKillPlugin(plugin: any): Promise<void> {
  if (isKilling.value) return

  isKilling.value = true
  try {
    const result = await window.ztools.internal.killPlugin(plugin.path)
    if (result.success) {
      // 重新加载运行状态
      await loadRunningPlugins()
    } else {
      error(`终止插件失败: ${result.error}`)
    }
  } catch (err: any) {
    console.error('终止插件失败:', err)
    error(`终止插件失败: ${err.message || '未知错误'}`)
  } finally {
    isKilling.value = false
  }
}

/**
 * 经用户确认后逐个停止当前列表中的运行中插件。
 * @returns 停止操作和运行状态刷新完成后的 Promise。
 */
async function handleKillAllPlugins(): Promise<void> {
  const pluginsToKill = runningFilteredPlugins.value
  if (isKillingAll.value || pluginsToKill.length === 0) return

  // 确认停止
  const confirmed = await confirm({
    title: '停止所有插件',
    message: `确定要停止所有运行中的插件吗？\n\n共有 ${pluginsToKill.length} 个插件正在运行。`,
    type: 'warning',
    confirmText: '停止',
    cancelText: '取消'
  })
  if (!confirmed) return

  isKillingAll.value = true
  try {
    // 获取要停止的插件路径列表
    const pluginPaths = pluginsToKill.map((p) => p.path)
    let successCount = 0
    let failCount = 0

    // 逐个停止插件
    for (const pluginPath of pluginPaths) {
      try {
        const result = await window.ztools.internal.killPlugin(pluginPath)
        if (result.success) {
          successCount++
        } else {
          failCount++
          console.error(`停止插件失败: ${pluginPath}`, result.error)
        }
      } catch (err) {
        failCount++
        console.error(`停止插件异常: ${pluginPath}`, err)
      }
    }

    // 重新加载运行状态
    await loadRunningPlugins()

    // 显示结果
    if (failCount === 0) {
      success(`已停止所有插件（共 ${successCount} 个）`)
    } else if (successCount === 0) {
      error(`停止失败（共 ${failCount} 个）`)
    } else {
      error(`部分停止失败：成功 ${successCount} 个，失败 ${failCount} 个`)
    }
  } catch (err: any) {
    console.error('停止所有插件失败:', err)
    error(`停止所有插件失败: ${err.message || '未知错误'}`)
  } finally {
    isKillingAll.value = false
  }
}

/**
 * 检查插件启用状态并从插件中心启动本机插件。
 * @param plugin 当前插件中心选中的本机插件。
 * @returns 启动请求结束的 Promise。
 */
async function handleOpenPlugin(plugin: any): Promise<void> {
  // 禁用项仍显示在列表中，需要先提示用户启用。
  if (isPluginDisabled(plugin.path)) {
    warning('插件已禁用，请先在设置中启用')
    return
  }
  await openPlugin(plugin)
}

// 打开插件目录
async function handleOpenFolder(plugin: any): Promise<void> {
  try {
    await window.ztools.internal.revealInFinder(plugin.path)
  } catch (err: any) {
    console.error('打开目录失败:', err)
    error(`打开目录失败: ${err.message || '未知错误'}`)
  }
}

function handleOpenMarketDetail(plugin: any): void {
  jumpFunctionPluginMarketSetting({
    type: 'detail',
    payload: plugin.name
  })
}

async function handleTogglePluginDisabled(plugin: any, disabled: boolean): Promise<void> {
  try {
    const result = await window.ztools.internal.setPluginDisabled(plugin.path, disabled)
    if (!result.success) {
      error(`更新插件状态失败: ${result.error || '未知错误'}`)
      return
    }

    await loadPlugins()
    const updated = plugins.value.find((p) => p.path === plugin.path)
    if (updated && selectedPlugin.value?.path === plugin.path) {
      selectedPlugin.value = updated
    }

    success(disabled ? '插件已禁用' : '插件已启用')
  } catch (err: any) {
    console.error('更新插件禁用状态失败:', err)
    error(`更新插件状态失败: ${err.message || '未知错误'}`)
  }
}

/**
 * 经用户确认后导出所有已安装插件到下载目录。
 * @returns 导出操作和结果通知完成后的 Promise。
 */
async function handleExportAllPlugins(): Promise<void> {
  if (isExportingAll.value) return

  const confirmed = await confirm({
    title: '导出全部插件',
    message: '将导出全部已安装插件（不含开发中插件），是否继续？',
    type: 'info',
    confirmText: '导出',
    cancelText: '取消'
  })
  if (!confirmed) return

  // 导出完成前保持入口禁用，避免重复提交。
  isExportingAll.value = true

  try {
    const result = await window.ztools.internal.exportAllPlugins()
    if (result.success) {
      success(`导出成功，共 ${result.count} 个插件`)
    } else {
      error(`导出失败: ${result.error}`)
    }
  } catch (err: any) {
    console.error('导出插件失败:', err)
    error(`导出失败: ${err.message || '未知错误'}`)
  } finally {
    isExportingAll.value = false
  }
}

/**
 * 在「更多」菜单未打开时按层级收起 npm 安装面板或插件详情面板。
 *
 * @param _event 当前键盘事件。
 * @returns 已消费 ESC 返回 true，否则返回 false。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  // 优先关闭 npm 安装面板，其次关闭插件详情面板。
  if (showNpmPanel.value) {
    closeNpmPanel()
    return true
  }
  if (isDetailVisible.value) {
    closePluginDetail()
    return true
  }
  return false
}

// 优先级低于弹窗（300）且高于 DetailPanel（50），确保嵌套确认框先于面板收起。
useEscapeHandler(handleEscape, {
  enabled: () => !showMoreMenu.value && (showNpmPanel.value || isDetailVisible.value),
  priority: 100
})

/**
 * 初始化插件列表和置顶数据。
 *
 * @returns 初始化完成后结束的 Promise。
 */
onMounted(async () => {
  try {
    const data = await window.ztools.internal.dbGet(PINNED_PLUGINS_KEY)
    pinnedPluginPaths.value = Array.isArray(data) ? data : []
  } catch (e) {
    console.error('加载置顶列表失败:', e)
  }
  await loadPlugins()
})

// 处理对应 ztools code 进来的功能
useJumpFunction((state) => {
  void loadRunningPlugins()
  if (state.payload) {
    void openPluginByPayload(state.payload)
  }
})

// 打开指定插件名称的详情
async function openPluginByPayload(payload: string): Promise<void> {
  if (!payload) return

  // 如果插件列表还没加载完，等待加载完成
  if (plugins.value.length === 0 && isLoading.value) {
    await new Promise<void>((resolve) => {
      const unwatch = watch(isLoading, (loading) => {
        if (!loading) {
          unwatch()
          resolve()
        }
      })
    })
  }

  const pluginName = payload

  const plugin = plugins.value.find((candidate) => candidate.name === pluginName)
  if (plugin) {
    openPluginDetail(plugin)
  }
}

// 打开插件详情
function openPluginDetail(plugin: any): void {
  selectedPlugin.value = plugin
  isDetailVisible.value = true
}

// 关闭插件详情
function closePluginDetail(): void {
  isDetailVisible.value = false
  selectedPlugin.value = null
}

/**
 * 打开详情区域内的 npm 安装面板。
 * @returns 无返回值。
 */
function showNpmInstallPanel(): void {
  // 同步激活面板和它所在的详情区域。
  showNpmPanel.value = true
  isDetailVisible.value = true
}

/**
 * 执行插件页「更多」菜单选中的操作。
 * @param key 被选中的菜单项键。
 * @returns 操作处理完成后的 Promise。
 */
async function handleMoreMenuSelect(key: string): Promise<void> {
  // 菜单打开后状态可能变化，执行前再次确认该操作可用。
  const item = moreMenuItems.value.find((item) => item.key === key)
  if (!item || item.disabled) return

  switch (key) {
    case 'import-local':
      return importPlugin()
    case 'install-npm':
      return showNpmInstallPanel()
    case 'update-all':
      return handleUpgradeAllPlugins()
    case 'export-all':
      return handleExportAllPlugins()
    case 'stop-all':
      return handleKillAllPlugins()
  }
}

// 关闭 npm 安装面板
function closeNpmPanel(): void {
  if (isImportingNpm.value) return
  showNpmPanel.value = false
  isDetailVisible.value = false
  npmInstallPanelRef.value?.resetForm()
}

// 从 npm 安装插件
async function handleInstallFromNpm(data: {
  packageName: string
  useChinaMirror: boolean
}): Promise<void> {
  if (isImportingNpm.value) return

  isImportingNpm.value = true
  try {
    const result = await window.ztools.internal.installPluginFromNpm({
      packageName: data.packageName,
      useChinaMirror: data.useChinaMirror
    })
    if (result.success) {
      // 先设置加载状态为 false，这样 closeNpmPanel 才能正常关闭
      isImportingNpm.value = false
      // 重新加载插件列表
      await loadPlugins()
      // 关闭面板
      closeNpmPanel()
      // 显示成功提示
      success(`插件 "${data.packageName}" 安装成功！`)
    } else {
      error(`安装失败: ${result.error}`)
    }
  } catch (err: any) {
    console.error('从 npm 安装插件失败:', err)
    error(`安装失败: ${err.message || '未知错误'}`)
  } finally {
    isImportingNpm.value = false
  }
}
</script>
<template>
  <div class="relative flex h-full flex-col overflow-hidden bg-[var(--z-canvas)]">
    <!-- 可滚动内容区 -->
    <Transition name="list-slide">
      <ZPageShell
        v-show="!isDetailVisible"
        title="已安装插件"
        description="管理已安装插件与版本更新"
        class="scrollable-content absolute inset-0"
        :inert="isDetailVisible"
      >
        <template #actions>
          <ZButton size="sm" :disabled="isImporting" @click="importPlugin">
            <ZIcon name="folder" :size="14" />
            <span>{{ isImporting ? '导入中...' : '导入插件' }}</span>
          </ZButton>

          <ZDropdown
            :items="moreMenuItems"
            align="end"
            :side-offset="6"
            @select="handleMoreMenuSelect"
            @update:open="showMoreMenu = $event"
          >
            <ZButton size="sm" class="btn-more">
              <span>更多</span>
              <ZIcon
                name="chevron-down"
                :size="14"
                class="transition-transform duration-150"
                :class="showMoreMenu && 'rotate-180'"
              />
            </ZButton>
          </ZDropdown>
        </template>

        <template #toolbar>
          <ZTabs
            :model-value="filterStatus"
            :items="filterTabItems"
            aria-label="插件筛选"
            @update:model-value="handleFilterStatusChange"
          />

          <div class="flex items-center gap-2">
            <!-- 全部视图发现可更新插件时提供直达入口，无需反复切换核对。 -->
            <ZButton
              v-if="filterStatus === 'all' && upgradablePluginsCount > 0"
              variant="danger"
              size="xs"
              class="!h-[28px] !rounded-full !border-[var(--z-danger-border)] !bg-[var(--z-danger-soft)] !px-2.5 !text-[12px] !text-[var(--z-danger)] !shadow-none hover:enabled:!border-[var(--z-danger)] hover:enabled:!bg-[color-mix(in_srgb,var(--z-danger)_18%,transparent)] hover:enabled:!text-[var(--z-danger)] active:enabled:!bg-[color-mix(in_srgb,var(--z-danger)_24%,transparent)]"
              @click="filterStatus = 'upgradable'"
            >
              <span class="size-1.5 rounded-full bg-[var(--z-danger)]"></span>
              <span class="tabular-nums">{{ upgradablePluginsCount }} 个可更新</span>
              <ZIcon name="chevron-right" :size="12" />
            </ZButton>

            <!-- 更新视图直接暴露“全部更新”，避免藏在更多菜单里。 -->
            <ZButton
              v-if="filterStatus === 'upgradable' && upgradablePluginsCount > 0"
              variant="solid"
              size="sm"
              :disabled="
                isUpgradingAll ||
                !!upgradingPluginPath ||
                !!installingPlugin ||
                isCheckingMarketUpdates
              "
              @click="handleUpgradeAllPlugins"
            >
              <ZIcon name="refresh" :size="13.5" :class="isUpgradingAll && 'animate-spin'" />
              <span>
                {{
                  isUpgradingAll
                    ? `更新中 ${upgradeProgressDone}/${upgradeProgressTotal}`
                    : `全部更新 (${upgradablePluginsCount})`
                }}
              </span>
            </ZButton>

            <!-- 运行中视图直接提供“停止全部”快捷操作。 -->
            <ZButton
              v-if="filterStatus === 'running' && runningPluginsCount > 0"
              variant="warning"
              size="sm"
              :disabled="isKillingAll"
              @click="handleKillAllPlugins"
            >
              <ZIcon name="stop" :size="13" />
              <span>{{ isKillingAll ? '停止中...' : '停止全部' }}</span>
            </ZButton>

            <ZTooltip content="检查市场更新" side="bottom">
              <ZButton
                variant="icon"
                aria-label="检查市场更新"
                :disabled="isCheckingMarketUpdates || isUpgradingAll"
                @click="handleRefreshMarketUpdates"
              >
                <ZIcon
                  name="refresh"
                  :size="14"
                  :class="isCheckingMarketUpdates && 'animate-spin'"
                />
              </ZButton>
            </ZTooltip>
          </div>
        </template>

        <!-- 插件列表 -->
        <div
          v-if="isLoading && plugins.length === 0"
          class="flex min-h-[300px] flex-1 flex-col items-center justify-center py-12"
        >
          <ZSpinner size="md" label="正在加载插件..." class="flex-col gap-3" />
        </div>

        <div v-else class="flex flex-1 flex-col gap-2">
          <ZCard
            v-for="plugin in filteredPlugins"
            :key="plugin.path"
            padding="none"
            clickable
            class="plugin-item group flex items-center gap-3 px-4 py-3"
            :class="isPluginDisabled(plugin.path) && 'opacity-75'"
            @click="openPluginDetail(plugin)"
          >
            <div class="relative size-10 shrink-0">
              <ZAdaptiveIcon
                v-if="plugin.logo && !isPluginIconFailed(plugin.logo)"
                :src="plugin.logo"
                class="size-full rounded-[9px] object-contain"
                alt="插件图标"
                draggable="false"
                @error="markPluginIconFailed(plugin.logo)"
              />
              <ZIconBox v-else size="lg">
                <ZIcon name="plugin" :size="18" />
              </ZIconBox>
              <span
                v-if="plugin.isDevelopment"
                class="absolute -right-1 -bottom-1 inline-flex min-w-[18px] items-center justify-center rounded-full border border-solid border-[var(--z-surface)] bg-[var(--z-success-solid)] px-1 py-0.5 text-[8.5px] leading-none font-bold text-white"
              >
                DEV
              </span>
              <ZTooltip
                v-if="plugin.hasUpdate"
                :content="`有新版本 v${plugin.latestVersion}`"
                side="top"
              >
                <span
                  class="plugin-update-dot absolute -top-[3px] -left-[3px] z-[1] size-[9px] rounded-full border-[1.5px] border-solid border-[var(--z-surface)] bg-[var(--z-danger)]"
                ></span>
              </ZTooltip>
            </div>

            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <div
                class="flex flex-wrap items-center gap-1.5 text-[13.5px] leading-[1.35] font-semibold text-[var(--z-fg)]"
              >
                <span class="min-w-0 truncate">{{ plugin.title || plugin.name }}</span>
                <ZBadge class="plugin-version tabular-nums">v{{ plugin.version }}</ZBadge>
                <ZBadge
                  v-if="plugin.hasUpdate && plugin.latestVersion"
                  tone="accent"
                  class="tabular-nums"
                >
                  → v{{ plugin.latestVersion }}
                </ZBadge>
                <ZTooltip v-if="isPluginPinned(plugin.path)" content="已置顶" side="top">
                  <span class="inline-flex items-center text-[var(--z-accent)]">
                    <ZIcon name="pin" :size="12" />
                  </span>
                </ZTooltip>
                <ZBadge v-if="isPluginDisabled(plugin.path)" tone="warning">已禁用</ZBadge>
                <ZBadge v-if="isPluginRunning(plugin.path)" tone="success">
                  <span class="status-dot size-1.5 rounded-full bg-[var(--z-success)]"></span>
                  运行中
                </ZBadge>
              </div>
              <div class="truncate text-[12px] leading-[1.45] text-[var(--z-fg-secondary)]">
                {{ plugin.description || '暂无描述' }}
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1">
              <PluginUpgradeButton
                v-if="filterStatus === 'upgradable'"
                class="upgrade-btn"
                :disabled="
                  upgradingPluginPath === plugin.path
                    ? isCancellingUpgrade
                    : isUpgradingAll || !!upgradingPluginPath || !!installingPlugin
                "
                :version="plugin.latestVersion"
                :loading="upgradingPluginPath === plugin.path"
                :download-state="
                  upgradingPluginPath === plugin.path ? downloadStates[plugin.name] : undefined
                "
                @click.stop="handleUpgradePlugin(plugin)"
              />
              <ZTooltip
                :content="isPluginDisabled(plugin.path) ? '插件已禁用' : '打开插件'"
                side="top"
                :wrap-trigger="isPluginDisabled(plugin.path)"
              >
                <ZButton
                  variant="icon"
                  :disabled="isPluginDisabled(plugin.path)"
                  aria-label="打开插件"
                  @click.stop="handleOpenPlugin(plugin)"
                >
                  <ZIcon name="play" :size="14" />
                </ZButton>
              </ZTooltip>
              <ZTooltip v-if="isPluginRunning(plugin.path)" content="终止运行" side="top">
                <ZButton
                  variant="icon"
                  class="!text-[var(--z-warning)] hover:enabled:!bg-[var(--z-warning-soft)]"
                  aria-label="终止运行"
                  :disabled="isKilling"
                  @click.stop="handleKillPlugin(plugin)"
                >
                  <ZIcon name="stop" :size="14" />
                </ZButton>
              </ZTooltip>
              <ZTooltip content="打开插件目录" side="top">
                <ZButton
                  variant="icon"
                  aria-label="打开插件目录"
                  @click.stop="handleOpenFolder(plugin)"
                >
                  <ZIcon name="folder" :size="14" />
                </ZButton>
              </ZTooltip>
              <ZTooltip :content="isPluginPinned(plugin.path) ? '取消置顶' : '置顶'" side="top">
                <ZButton
                  variant="icon"
                  :active="isPluginPinned(plugin.path)"
                  :aria-label="isPluginPinned(plugin.path) ? '取消置顶' : '置顶'"
                  @click.stop="togglePin(plugin)"
                >
                  <ZIcon name="pin" :size="14" />
                </ZButton>
              </ZTooltip>
              <ZIcon
                name="chevron-right"
                :size="14"
                class="ml-0.5 shrink-0 text-[var(--z-fg-muted)] opacity-40 transition-[transform,opacity] duration-150 group-hover:translate-x-0.5 group-hover:opacity-85 motion-reduce:transition-none"
              />
            </div>
          </ZCard>

          <!-- 空状态 -->
          <ZEmpty
            v-if="!isLoading && plugins.length === 0"
            :icon="Puzzle"
            title="暂无插件"
            description="点击右上角“导入插件”或前往插件市场安装你的第一个插件"
            framed
            class="min-h-[300px] flex-1"
          />

          <!-- 更新栏目为空 -->
          <ZEmpty
            v-else-if="
              !isLoading &&
              plugins.length > 0 &&
              filteredPlugins.length === 0 &&
              filterStatus === 'upgradable' &&
              !searchQuery
            "
            :icon="Puzzle"
            :title="isCheckingMarketUpdates ? '正在检测更新...' : '全部插件均为最新版本'"
            :description="isCheckingMarketUpdates ? undefined : '有新版本的插件会出现在这里'"
            framed
            class="min-h-[300px] flex-1"
          />

          <!-- 搜索无结果 -->
          <ZEmpty
            v-else-if="!isLoading && plugins.length > 0 && filteredPlugins.length === 0"
            :icon="Search"
            title="未找到匹配的插件"
            description="尝试使用其他关键词搜索"
            framed
            class="min-h-[300px] flex-1"
          />
        </div>
      </ZPageShell>
    </Transition>

    <!-- 插件详情覆盖面板组件 -->
    <Transition name="slide">
      <PluginDetail
        v-if="isDetailVisible && selectedPlugin && !showNpmPanel"
        :plugin="selectedPlugin"
        :is-running="isPluginRunning(selectedPlugin.path)"
        :is-pinned="isPluginPinned(selectedPlugin.path)"
        :is-disabled="isPluginDisabled(selectedPlugin.path)"
        :show-market-button="!!selectedPlugin.marketPlugin"
        @back="closePluginDetail"
        @open="handleOpenPlugin(selectedPlugin)"
        @uninstall="handleUninstallFromDetail(selectedPlugin, $event)"
        @kill="handleKillPlugin(selectedPlugin)"
        @open-folder="handleOpenFolder(selectedPlugin)"
        @open-market="handleOpenMarketDetail(selectedPlugin)"
        @toggle-pin="togglePin(selectedPlugin)"
        @toggle-disabled="handleTogglePluginDisabled(selectedPlugin, $event)"
      />
    </Transition>

    <!-- npm 安装面板 -->
    <Transition name="slide">
      <NpmInstallPanel
        v-if="isDetailVisible && showNpmPanel"
        ref="npmInstallPanelRef"
        :visible="showNpmPanel"
        @back="closeNpmPanel"
        @install="handleInstallFromNpm"
      />
    </Transition>
  </div>
</template>

<style scoped>
.status-dot {
  animation: pulse-dot 2s infinite;
}

@keyframes pulse-dot {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.45;
  }
}

@media (prefers-reduced-motion: reduce) {
  .status-dot {
    animation: none;
  }
}
</style>
