<script setup lang="ts">
import {
  ZAdaptiveIcon,
  ZBadge,
  ZButton,
  ZDropdown,
  ZEmpty,
  ZIcon,
  ZPageShell,
  ZSpinner,
  ZTabs,
  ZTooltip,
  type ZDropdownItem,
  type ZTabItem
} from '@ui'
import { Search } from 'lucide-vue-next'
import { useInfiniteScroll } from '@vueuse/core'
import { computed, onMounted, ref, watch } from 'vue'
import settingsFillIcon from '@/assets/image/settings-fill.png'
import { weightedSearch } from '@/utils'
import FeatureCard from '@/components/common/FeatureCard/FeatureCard.vue'
import { CommandTag, CommandCard, MatchCommandDetailDialog } from '@/components'
import { usePluginCommandActions, useZtoolsSubInput } from '@/composables'
import {
  jumpFunctionShortcutsSetting,
  type ShortcutsSettingAliasDraftTarget
} from '@/views/ShortcutsSetting/ShortcutsSetting'
import {
  DIRECT_APP_ALIAS_GROUP_KEY,
  DIRECT_APP_ALIAS_GROUP_TITLE,
  LOCAL_SHORTCUT_ALIAS_GROUP_KEY,
  LOCAL_SHORTCUT_ALIAS_GROUP_TITLE,
  getCommandId as _getCommandId,
  getLegacyDirectAppCommandId
} from '@shared/commandShared'

// 定义 Command 类型（从 commandDataStore 复制）
export type CommandType = 'direct' | 'plugin' | 'builtin'
export type CommandSubType = 'app' | 'system-setting' | 'local-shortcut'
export type CommandCmdType = 'text' | 'regex' | 'over' | 'img' | 'files' | 'window'

type MatchCmd = {
  type: string
  match: string | Record<string, any>
  exclude?: string
  minLength?: number
  maxLength?: number
  fileType?: 'file' | 'directory'
  extensions?: string[]
  [key: string]: any
}

export interface Command {
  resultId: string
  targetId?: string
  name: string
  path?: string
  icon?: string
  type: CommandType
  subType?: CommandSubType
  pinyin?: string
  pinyinAbbr?: string
  featureCode?: string
  pluginExplain?: string
  pluginName?: string
  pluginTitle?: string
  cmdType?: CommandCmdType
  matchCmd?: MatchCmd
}

interface Feature {
  code: string
  name: string
  explain: string
  icon: string
  textCmds: {
    text: string
    name: string
  }[]
  matchCmds: {
    type: CommandCmdType
    match: MatchCmd
    name: string
  }[]
}

interface Source {
  type?: string
  subType?: string
  name: string
  title?: string
  path?: string
  logo?: string
}

// 本地状态：指令数据
const loading = ref(true)
const commands = ref<Command[]>([])
const regexCommands = ref<Command[]>([])

const plugins = ref<any[]>([])
const selectedSource = ref<Source | null>(null)
const activeTab = ref<'text' | 'match'>('text')

// 生成指令唯一标识（direct/app 用）
function getCommandId(
  command: Pick<Command, 'name' | 'path' | 'type' | 'subType' | 'featureCode' | 'cmdType'> & {
    pluginName?: string
  }
): string {
  return _getCommandId({
    type: command.type,
    subType: command.subType,
    path: command.path,
    pluginName: command.pluginName,
    featureCode: command.featureCode,
    name: command.name,
    cmdType: command.cmdType
  })
}

function isDirectAppCommand(cmd: Command): boolean {
  return cmd.type === 'direct' && (cmd.subType === 'app' || cmd.subType === 'local-shortcut')
}

function buildAppAliasDraftTarget(cmd: Command): ShortcutsSettingAliasDraftTarget {
  const isLocalShortcut = cmd.subType === 'local-shortcut'
  const groupKey = isLocalShortcut ? LOCAL_SHORTCUT_ALIAS_GROUP_KEY : DIRECT_APP_ALIAS_GROUP_KEY
  const groupTitle = isLocalShortcut
    ? LOCAL_SHORTCUT_ALIAS_GROUP_TITLE
    : DIRECT_APP_ALIAS_GROUP_TITLE

  return {
    commandId: getCommandId(cmd),
    type: 'direct',
    subType: cmd.subType as 'app' | 'local-shortcut',
    path: cmd.path,
    groupKey,
    groupTitle,
    featureCode: cmd.path || '',
    subtitle: cmd.path || '',
    pluginName: groupKey,
    pluginTitle: groupTitle,
    cmdName: cmd.name,
    cmdType: 'text',
    icon: cmd.icon
  }
}

function isDirectAppCommandDisabled(cmd: Command): boolean {
  const nextId = getCommandId(cmd)
  const legacyId = getLegacyDirectAppCommandId(cmd.name, cmd.cmdType || 'text')
  return disabledCommands.value.includes(nextId) || disabledCommands.value.includes(legacyId)
}

/**
 * 独立切换应用或设置任务，兼容旧版按名称禁用的记录。
 * @param cmd 操作菜单所属的原始指令
 * @returns 保存新的禁用列表后结束的 Promise
 */
async function toggleDirectAppCommandDisabled(cmd: Command): Promise<void> {
  const nextId = getCommandId(cmd)
  const legacyId = getLegacyDirectAppCommandId(cmd.name, cmd.cmdType || 'text')
  const nextIndex = disabledCommands.value.indexOf(nextId)
  const legacyIndex = disabledCommands.value.indexOf(legacyId)
  const isDisabled = nextIndex !== -1 || legacyIndex !== -1

  if (isDisabled) {
    const remaining = new Set(disabledCommands.value)
    remaining.delete(nextId)
    remaining.delete(legacyId)
    // 仅在用户启用旧版同名任务时拆分配置，其他同名入口仍保持禁用。
    if (cmd.subType === 'system-setting' && legacyIndex !== -1) {
      for (const other of commands.value) {
        if (
          other.subType !== 'system-setting' ||
          other.name !== cmd.name ||
          other.path === cmd.path
        )
          continue
        remaining.add(getCommandId(other))
      }
    }
    disabledCommands.value = Array.from(remaining)
  } else {
    disabledCommands.value = [...disabledCommands.value.filter((id) => id !== legacyId), nextId]
  }

  await saveDisabledCommands()
}

function isAppPinnedToSuperPanel(cmd: Command): boolean {
  return superPanelPinned.value.some(
    (item) => item.path === cmd.path && item.name === cmd.name && item.type === 'direct'
  )
}

async function toggleAppSuperPanelPin(cmd: Command): Promise<void> {
  const isPinned = isAppPinnedToSuperPanel(cmd)

  if (isPinned) {
    await window.ztools.internal.unpinSuperPanelCommand(cmd.path || '', cmd.featureCode)
  } else {
    await window.ztools.internal.pinToSuperPanel({
      name: cmd.name,
      path: cmd.path || '',
      icon: cmd.icon || '',
      type: cmd.type,
      featureCode: '',
      pluginName: '',
      pluginExplain: '',
      cmdType: cmd.cmdType || 'text'
    })
  }

  await loadSuperPanelPinned()
}

function isAppPinnedToSearch(cmd: Command): boolean {
  return searchPinned.value.some((item) => item.path === cmd.path && item.name === cmd.name)
}

async function toggleAppSearchPin(cmd: Command): Promise<void> {
  const pinned = isAppPinnedToSearch(cmd)

  if (pinned) {
    await window.ztools.internal.unpinApp(cmd.path || '', undefined, cmd.name)
  } else {
    await window.ztools.internal.pinApp(JSON.parse(JSON.stringify(cmd)))
  }

  await loadSearchPinned()
}

/**
 * 构建系统应用指令的操作菜单。
 * @param cmd 当前应用指令。
 * @returns 包含操作状态与图标名称的菜单项。
 */
function getAppMenuItems(cmd: Command): ZDropdownItem[] {
  // 根据应用指令的类型、固定状态和禁用状态组装菜单。
  const items: ZDropdownItem[] = []
  const disabled = isDirectAppCommandDisabled(cmd)

  items.push({
    key: 'open',
    label: '打开应用',
    icon: 'play'
  })

  if (isDirectAppCommand(cmd)) {
    items.push({
      key: 'custom-alias',
      label: '自定义别名',
      icon: 'alias'
    })
  }

  const superPinned = isAppPinnedToSuperPanel(cmd)
  items.push({
    key: 'pin-super-panel',
    label: superPinned ? '取消固定超级面板' : '固定到超级面板',
    icon: 'pin'
  })

  const pinned = isAppPinnedToSearch(cmd)
  items.push({
    key: 'pin-search',
    label: pinned ? '取消固定搜索' : '固定到搜索',
    icon: 'pin'
  })

  items.push({
    key: 'toggle',
    label: disabled ? '启用指令' : '禁用指令',
    icon: disabled ? 'check' : 'ban',
    danger: !disabled
  })

  return items
}

function openAppAliasShortcut(cmd: Command): void {
  if (!isDirectAppCommand(cmd)) return

  jumpFunctionShortcutsSetting({
    tab: 'alias',
    draftTarget: buildAppAliasDraftTarget(cmd)
  })
}

async function handleAppMenuSelect(key: string, cmd: Command): Promise<void> {
  if (key === 'open') {
    try {
      await window.ztools.internal.launch({
        path: cmd.path || '',
        type: cmd.type,
        name: cmd.name,
        param: {}
      })
    } catch (error) {
      console.error('打开应用失败:', error)
    }
  } else if (key === 'custom-alias') {
    if (!isDirectAppCommand(cmd)) return
    openAppAliasShortcut(cmd)
  } else if (key === 'pin-super-panel') {
    await toggleAppSuperPanelPin(cmd)
  } else if (key === 'pin-search') {
    await toggleAppSearchPin(cmd)
  } else if (key === 'toggle') {
    await toggleDirectAppCommandDisabled(cmd)
  }
}

// 内置插件名称列表（与主进程保持一致）
const INTERNAL_PLUGIN_NAMES = ['setting', 'system']

// 判断是否为内置插件
function isInternalPlugin(pluginName: string): boolean {
  return INTERNAL_PLUGIN_NAMES.includes(pluginName)
}

// 内置插件列表
const internalPlugins = computed(() => {
  return plugins.value.filter((p) => isInternalPlugin(p.name) && pluginMatchesQuery(p))
})

// 第三方插件列表
const thirdPartyPlugins = computed(() => {
  return plugins.value.filter((p) => !isInternalPlugin(p.name) && pluginMatchesQuery(p))
})

// 所有指令
const allCommands = computed(() => commands.value)
const allRegexCommands = computed(() => regexCommands.value)

// 统计
const appCount = computed(
  () => getFilteredSystemCommandsForSource({ subType: 'app', name: '系统应用' }).length
)

const settingCount = computed(
  () => getFilteredSystemCommandsForSource({ subType: 'system-setting', name: '系统设置' }).length
)

const localShortcutCount = computed(
  () => getFilteredSystemCommandsForSource({ subType: 'local-shortcut', name: '本地启动' }).length
)

const builtinSources = computed<
  Array<{
    subType: 'app' | 'system-setting' | 'local-shortcut'
    name: string
    icon: string
    count: number
  }>
>(() => {
  const list: Array<{
    subType: 'app' | 'system-setting' | 'local-shortcut'
    name: string
    icon: string
    count: number
  }> = []
  if (appCount.value > 0) {
    list.push({ subType: 'app', name: '系统应用', icon: 'monitor', count: appCount.value })
  }
  if (settingCount.value > 0) {
    list.push({
      subType: 'system-setting',
      name: '系统设置',
      icon: 'settings',
      count: settingCount.value
    })
  }
  if (localShortcutCount.value > 0) {
    list.push({
      subType: 'local-shortcut',
      name: '本地启动',
      icon: 'folder',
      count: localShortcutCount.value
    })
  }
  return list
})

const { value: searchQuery } = useZtoolsSubInput('', '搜索指令...')
const normalizedSearchQuery = computed(() => (searchQuery.value || '').trim().toLowerCase())
const isSearching = computed(() => normalizedSearchQuery.value.length > 0)

function includesQuery(value: unknown, query = normalizedSearchQuery.value): boolean {
  if (!query) return true
  return String(value || '')
    .toLowerCase()
    .includes(query)
}

function anyIncludesQuery(values: unknown[], query = normalizedSearchQuery.value): boolean {
  if (!query) return true
  return values.some((value) => includesQuery(value, query))
}

function systemSourceCommands(source: Source): Command[] {
  if (source.subType === 'app') {
    return allCommands.value.filter((c) => c.type === 'direct' && c.subType === 'app')
  }
  if (source.subType === 'system-setting') {
    return allCommands.value
      .filter((c) => c.type === 'direct' && c.subType === 'system-setting')
      .map((cmd) => ({
        ...cmd,
        icon: cmd.icon || settingsFillIcon
      }))
  }
  if (source.subType === 'local-shortcut') {
    return allCommands.value.filter((c) => c.type === 'direct' && c.subType === 'local-shortcut')
  }
  return []
}

function getFilteredSystemCommandsForSource(source: Source): Command[] {
  return weightedSearch(systemSourceCommands(source), searchQuery.value || '', [
    { value: (c) => c.name || '', weight: 10 },
    { value: (c) => c.path || '', weight: 3 }
  ])
}

function commandMatchesQuery(command: Command, plugin?: any): boolean {
  return anyIncludesQuery([
    command.name,
    command.path,
    command.featureCode,
    command.pluginExplain,
    command.pluginName,
    command.pluginTitle,
    command.matchCmd?.type,
    command.matchCmd?.label,
    command.matchCmd?.match,
    plugin?.name,
    plugin?.title,
    plugin?.description
  ])
}

function pluginMatchesQuery(plugin: any): boolean {
  if (!isSearching.value) return true

  return (
    anyIncludesQuery([plugin.name, plugin.title, plugin.description]) ||
    allCommands.value.some(
      (command) =>
        command.type === 'plugin' &&
        command.path === plugin.path &&
        commandMatchesQuery(command, plugin)
    ) ||
    allRegexCommands.value.some(
      (command) => command.path === plugin.path && commandMatchesQuery(command, plugin)
    )
  )
}

function sourceHasSearchResults(source: Source): boolean {
  if (!isSearching.value) return true
  if (source.subType) {
    return getFilteredSystemCommandsForSource(source).length > 0
  }
  return pluginMatchesQuery(source)
}

const visibleSources = computed<Source[]>(() => {
  const sources: Source[] = []
  if (appCount.value > 0) sources.push({ subType: 'app', name: '系统应用' })
  if (settingCount.value > 0) sources.push({ subType: 'system-setting', name: '系统设置' })
  if (localShortcutCount.value > 0) sources.push({ subType: 'local-shortcut', name: '本地启动' })
  sources.push(...internalPlugins.value, ...thirdPartyPlugins.value)
  return sources
})

const activeSource = computed<Source | null>(() => {
  if (!isSearching.value) return selectedSource.value
  if (selectedSource.value && sourceHasSearchResults(selectedSource.value)) {
    return selectedSource.value
  }
  return visibleSources.value[0] || null
})

function getCurrentSource(): Source | null {
  return activeSource.value || selectedSource.value
}

// 插件指令操作（共享逻辑）+ 与 direct/app 共享的禁用/固定状态
const {
  // 共享状态（direct/app 复用同一份）
  disabledCommands,
  superPanelPinned,
  searchPinned,
  saveDisabledCommands,
  loadSuperPanelPinned,
  loadSearchPinned,
  // 加载
  loadAll,
  loadPluginCommands,
  // 插件指令
  isCommandDisabled,
  getMenuItems,
  handleMenuSelect,
  handleMatchMenuSelect,
  // 匹配指令详情
  selectedMatchCommand,
  selectedMatchCommandDisabled,
  closeMatchCommandDetail,
  toggleSelectedMatchCommandDisabled
} = usePluginCommandActions({
  getPluginName: () => getCurrentSource()?.name,
  getPluginPath: () => getCurrentSource()?.path,
  getPluginTitle: () => getCurrentSource()?.title || getCurrentSource()?.name
})

// 当前选中来源的指令（系统应用/设置/本地启动）
const systemCommands = computed(() => {
  if (!activeSource.value) return []
  return systemSourceCommands(activeSource.value)
})

// 按 feature 分组的插件功能
const groupedFeatures = computed(() => {
  if (!activeSource.value || !activeSource.value.path) return []

  const source = activeSource.value
  const featureMap = new Map<string, Feature>()

  // 收集功能指令
  allCommands.value
    .filter((c) => c.type === 'plugin' && c.path === source.path && c.featureCode)
    .forEach((cmd) => {
      const key = cmd.featureCode || ''
      if (!featureMap.has(key)) {
        featureMap.set(key, {
          code: cmd.featureCode || '',
          name: cmd.name,
          explain: cmd.pluginExplain || '',
          icon: cmd.icon || '',
          textCmds: [],
          matchCmds: []
        })
      }
      const feature = featureMap.get(key)!
      if (cmd.cmdType === 'text') {
        // 对于功能指令，name 就是指令文本
        feature.textCmds.push({
          text: cmd.name,
          name: cmd.name
        })
      }
    })

  // 收集匹配指令
  allRegexCommands.value
    .filter((c) => c.path === source.path)
    .forEach((cmd) => {
      const key = cmd.featureCode || ''
      if (!featureMap.has(key)) {
        featureMap.set(key, {
          code: cmd.featureCode || '',
          name: cmd.name,
          explain: cmd.pluginExplain || '',
          icon: cmd.icon || '',
          textCmds: [],
          matchCmds: []
        })
      }
      const feature = featureMap.get(key)!
      feature.matchCmds.push({
        // regexCommand 的 cmdType 一定存在
        type: cmd.cmdType!,
        match: cmd.matchCmd || { type: '', match: '' },
        name: cmd.name
      })
    })

  return Array.from(featureMap.values())
})

const filteredSystemCommands = computed(() =>
  weightedSearch(systemCommands.value, searchQuery.value || '', [
    { value: (c) => c.name || '', weight: 10 },
    { value: (c) => c.path || '', weight: 3 }
  ])
)

const SYSTEM_COMMAND_BATCH_SIZE = 40
const commandsContent = ref<HTMLElement | null>(null)
const systemCommandLimit = ref(SYSTEM_COMMAND_BATCH_SIZE)
const toggledGroups = ref(new Set<string>())

// 先检索再按目标归组，同一页的命中任务不会分散到多个滚动批次。
const systemGroups = computed(() => {
  const groups = new Map<string, Command[]>()
  for (const cmd of filteredSystemCommands.value) {
    const key = cmd.subType === 'system-setting' ? cmd.targetId || cmd.resultId : cmd.resultId
    const group = groups.get(key)
    if (group) group.push(cmd)
    else groups.set(key, [cmd])
  }
  return Array.from(groups, ([key, items]) => ({ key, items }))
})

// 第一条本身就是可操作的指令，展开时只补充其余命中项。
const visibleSystemGroups = computed(() =>
  systemGroups.value.slice(0, systemCommandLimit.value).map(({ key, items }) => {
    const expanded = isSearching.value !== toggledGroups.value.has(key)
    return { key, expanded, count: items.length, rows: expanded ? items : items.slice(0, 1) }
  })
)

/**
 * 切换当前功能，搜索时默认展开，浏览时默认折叠。
 * @param key 当前快照中的功能标识
 * @returns 无返回值
 */
function toggleSystemGroup(key: string): void {
  // 只记录偏离默认展开状态的功能，不改变指令的启用状态。
  if (toggledGroups.value.has(key)) toggledGroups.value.delete(key)
  else toggledGroups.value.add(key)
}

/**
 * 将下一批已匹配功能追加到列表末尾。
 * @returns 无返回值
 */
function loadMoreSystemCommands(): void {
  // 将上限限制为当前结果数，避免超过最后一批。
  systemCommandLimit.value = Math.min(
    systemCommandLimit.value + SYSTEM_COMMAND_BATCH_SIZE,
    systemGroups.value.length
  )
}

const { reset: recheckSystemScroll } = useInfiniteScroll(commandsContent, loadMoreSystemCommands, {
  distance: 240,
  canLoadMore: () =>
    !loading.value &&
    activeTab.value === 'text' &&
    systemCommandLimit.value < systemGroups.value.length
})

/**
 * 在来源、搜索或标签页变化后复位右侧滚动列表。
 * @returns 无返回值
 */
function resetSystemCommandList(): void {
  // 先复位批次和滚动位置，再让滚动监听在新列表渲染后重新测量。
  toggledGroups.value.clear()
  systemCommandLimit.value = SYSTEM_COMMAND_BATCH_SIZE
  if (commandsContent.value) commandsContent.value.scrollTop = 0
  recheckSystemScroll()
}

watch([activeSource, normalizedSearchQuery, activeTab], resetSystemCommandList)

// 搜索过滤后的分组功能（按指令名过滤）
const filteredGroupedFeatures = computed(() => {
  const query = (searchQuery.value || '').trim().toLowerCase()
  if (!query) return groupedFeatures.value
  return groupedFeatures.value
    .map((feature) => {
      const featureMatched = anyIncludesQuery([feature.code, feature.name, feature.explain], query)
      if (featureMatched) return feature

      return {
        ...feature,
        textCmds: feature.textCmds.filter((cmd) => anyIncludesQuery([cmd.name], query)),
        matchCmds: feature.matchCmds.filter((cmd) =>
          anyIncludesQuery([cmd.name, cmd.type, cmd.match?.type, cmd.match?.match], query)
        )
      }
    })
    .filter((f) => f.textCmds.length > 0 || f.matchCmds.length > 0)
})

const hasCommands = computed(
  () => filteredSystemCommands.value.length > 0 || filteredGroupedFeatures.value.length > 0
)

const textFeaturesCount = computed(() => {
  if (
    activeSource.value?.subType === 'app' ||
    activeSource.value?.subType === 'system-setting' ||
    activeSource.value?.subType === 'local-shortcut'
  ) {
    return filteredSystemCommands.value.length
  }
  // 统计有功能指令的功能数量
  return filteredGroupedFeatures.value.filter((f) => f.textCmds.length > 0).length
})

const matchFeaturesCount = computed(() => {
  // 统计有匹配指令的功能数量
  return filteredGroupedFeatures.value.filter((f) => f.matchCmds.length > 0).length
})

const commandTabItems = computed<ZTabItem[]>(() => [
  { value: 'text', label: '功能指令', badge: textFeaturesCount.value },
  { value: 'match', label: '匹配指令', badge: matchFeaturesCount.value }
])

/**
 * 同步右侧指令视图的标签页切换。
 * @param value 选中的标签键值。
 * @returns 无返回值。
 */
function handleTabChange(value: string): void {
  // 仅接受合法的指令分类标签值。
  activeTab.value = value === 'match' ? 'match' : 'text'
}

// 预计算每个插件的指令数量（一次遍历，避免 N 次全量 filter）
const pluginCommandCountMap = computed(() => {
  const map = new Map<string, number>()
  for (const c of allCommands.value) {
    if (c.type === 'plugin' && c.featureCode && c.path) {
      map.set(c.path, (map.get(c.path) || 0) + 1)
    }
  }
  for (const c of allRegexCommands.value) {
    if (c.featureCode && c.path) {
      map.set(c.path, (map.get(c.path) || 0) + 1)
    }
  }
  return map
})

function getPluginCommandCount(plugin: any): number {
  return pluginCommandCountMap.value.get(plugin.path) || 0
}

// 加载指令数据（包含 commands、regexCommands、plugins）
async function loadCommands(): Promise<void> {
  try {
    const result = await window.ztools.internal.getCommands()
    commands.value = result.commands
    regexCommands.value = result.regexCommands
    // 直接使用 getCommands 返回的 plugins，避免额外 IPC 请求
    if (result.plugins) {
      plugins.value = result.plugins
    }
  } catch (error) {
    console.error('加载指令数据失败:', error)
  }
}

// 选择来源
function selectSource(source: Source): void {
  selectedSource.value = source
  activeTab.value = 'text'
  // 切换来源后刷新指令快照：插件来源加载其 canonical 指令（供打开/固定/别名取 icon 等运行时字段），
  // 非插件来源（如系统应用）则清空缓存，避免残留上一个插件的数据。
  void loadPluginCommands()
}

// 初始化
onMounted(async () => {
  loading.value = true
  try {
    // 并行加载禁用指令、超级面板固定、搜索固定，以及插件指令快照
    await loadAll()
    // 加载指令数据（内含 plugins，用于列表展示与搜索过滤）
    await loadCommands()
    // 默认选中系统应用
    if (appCount.value > 0) {
      selectSource({ subType: 'app', name: '系统应用' })
    }
  } finally {
    loading.value = false
  }
})
</script>
<template>
  <ZPageShell
    title="所有指令"
    description="管理应用、插件与系统指令"
    max-width="full"
    class="flex flex-col overflow-hidden"
    content-class="min-h-0 flex-1 gap-3"
  >
    <template #toolbar>
      <ZTabs
        v-if="!loading && hasCommands"
        :model-value="activeTab"
        :items="commandTabItems"
        aria-label="指令类型"
        @update:model-value="handleTabChange"
      />
    </template>

    <!-- 加载状态 -->
    <div
      v-if="loading"
      class="flex min-h-0 flex-1 items-center justify-center rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
    >
      <ZSpinner size="md" label="正在加载指令数据..." class="flex-col gap-3" />
    </div>

    <!-- 主内容分栏卡片 -->
    <div
      v-else
      class="flex min-h-0 flex-1 overflow-hidden rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
    >
      <!-- 左侧：来源列表（视觉语法与 LeftMenu 对齐） -->
      <aside
        class="flex w-[220px] shrink-0 flex-col border-r border-solid border-[var(--z-divider)]"
      >
        <div
          class="flex h-[44px] shrink-0 items-center border-b border-solid border-[var(--z-divider)] px-3.5"
        >
          <h3 class="m-0 text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--z-fg)]">
            指令来源
          </h3>
        </div>
        <div class="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          <!-- 内置分组标题 -->
          <div
            class="shrink-0 px-2.5 pt-1 pb-1 text-[11px] font-medium leading-[1.3] tracking-[0.03em] text-[color-mix(in_srgb,var(--z-fg-secondary)_75%,transparent)]"
          >
            内置
          </div>

          <!-- 系统应用 / 系统设置 / 本地启动 -->
          <ZButton
            v-for="source in builtinSources"
            :key="source.subType"
            variant="ghost"
            type="button"
            class="group relative !h-[31px] w-full !justify-start gap-2.5 !rounded-[7px] !px-2.5 !py-0 text-left text-[13px] active:enabled:!scale-100 focus-ring:!border-[var(--z-accent)] focus-ring:!shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
            :class="
              activeSource?.subType === source.subType
                ? '!bg-[var(--z-selection-bg)] !font-medium !text-[var(--z-fg)] hover:!bg-[var(--z-selection-bg)] before:pointer-events-none before:absolute before:top-1/2 before:left-[3px] before:h-[14px] before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-[var(--z-accent)] before:content-[\'\']'
                : '!font-normal !text-[var(--z-fg)] hover:!bg-[var(--z-hover)]'
            "
            @click="selectSource({ subType: source.subType, name: source.name })"
          >
            <ZIcon
              :name="source.icon"
              :size="16"
              :stroke-width="1.85"
              class="shrink-0 transition-colors duration-150"
              :class="
                activeSource?.subType === source.subType
                  ? 'text-[var(--z-accent)]'
                  : 'text-[var(--z-fg-secondary)] group-hover:text-[var(--z-fg)]'
              "
            />
            <span class="min-w-0 flex-1 truncate">{{ source.name }}</span>
            <ZBadge size="xs" tone="neutral">
              {{ source.count }}
            </ZBadge>
          </ZButton>

          <!-- 内置插件列表 -->
          <ZButton
            v-for="plugin in internalPlugins"
            :key="plugin.path"
            variant="ghost"
            type="button"
            class="group relative !h-[31px] w-full !justify-start gap-2.5 !rounded-[7px] !px-2.5 !py-0 text-left text-[13px] active:enabled:!scale-100 focus-ring:!border-[var(--z-accent)] focus-ring:!shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
            :class="
              activeSource?.path === plugin.path
                ? '!bg-[var(--z-selection-bg)] !font-medium !text-[var(--z-fg)] hover:!bg-[var(--z-selection-bg)] before:pointer-events-none before:absolute before:top-1/2 before:left-[3px] before:h-[14px] before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-[var(--z-accent)] before:content-[\'\']'
                : '!font-normal !text-[var(--z-fg)] hover:!bg-[var(--z-hover)]'
            "
            @click="selectSource(plugin)"
          >
            <ZAdaptiveIcon
              v-if="plugin.logo"
              :src="plugin.logo"
              class="size-[18px] shrink-0 rounded-[4px] object-contain"
              draggable="false"
            />
            <ZIcon
              v-else
              name="plugin"
              :size="16"
              :stroke-width="1.85"
              class="shrink-0 transition-colors duration-150"
              :class="
                activeSource?.path === plugin.path
                  ? 'text-[var(--z-accent)]'
                  : 'text-[var(--z-fg-secondary)] group-hover:text-[var(--z-fg)]'
              "
            />
            <span class="min-w-0 flex-1 truncate">{{ plugin.title }}</span>
            <ZBadge size="xs" tone="neutral">
              {{ getPluginCommandCount(plugin) }}
            </ZBadge>
          </ZButton>

          <!-- 第三方插件分组标题 -->
          <div
            v-if="thirdPartyPlugins.length > 0"
            class="shrink-0 px-2.5 pt-2.5 pb-1 text-[11px] font-medium leading-[1.3] tracking-[0.03em] text-[color-mix(in_srgb,var(--z-fg-secondary)_75%,transparent)]"
          >
            插件
          </div>

          <!-- 第三方插件列表 -->
          <ZButton
            v-for="plugin in thirdPartyPlugins"
            :key="plugin.path"
            variant="ghost"
            type="button"
            class="group relative !h-[31px] w-full !justify-start gap-2.5 !rounded-[7px] !px-2.5 !py-0 text-left text-[13px] active:enabled:!scale-100 focus-ring:!border-[var(--z-accent)] focus-ring:!shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
            :class="
              activeSource?.path === plugin.path
                ? '!bg-[var(--z-selection-bg)] !font-medium !text-[var(--z-fg)] hover:!bg-[var(--z-selection-bg)] before:pointer-events-none before:absolute before:top-1/2 before:left-[3px] before:h-[14px] before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-[var(--z-accent)] before:content-[\'\']'
                : '!font-normal !text-[var(--z-fg)] hover:!bg-[var(--z-hover)]'
            "
            @click="selectSource(plugin)"
          >
            <ZAdaptiveIcon
              v-if="plugin.logo"
              :src="plugin.logo"
              class="size-[18px] shrink-0 rounded-[4px] object-contain"
              draggable="false"
            />
            <ZIcon
              v-else
              name="plugin"
              :size="16"
              :stroke-width="1.85"
              class="shrink-0 transition-colors duration-150"
              :class="
                activeSource?.path === plugin.path
                  ? 'text-[var(--z-accent)]'
                  : 'text-[var(--z-fg-secondary)] group-hover:text-[var(--z-fg)]'
              "
            />
            <span class="min-w-0 flex-1 truncate">{{ plugin.title || plugin.name }}</span>
            <ZBadge size="xs" tone="neutral">
              {{ getPluginCommandCount(plugin) }}
            </ZBadge>
          </ZButton>
        </div>
      </aside>

      <!-- 右侧：指令详情 -->
      <div class="flex min-w-0 flex-1 flex-col">
        <!-- 头部 -->
        <div
          class="flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-solid border-[var(--z-divider)] px-4"
        >
          <span class="min-w-0 truncate text-[13px] font-semibold text-[var(--z-fg)]">
            {{ activeSource ? activeSource.title || activeSource.name : '所有指令' }}
          </span>
          <span
            v-if="activeSource"
            class="shrink-0 text-[11.5px] tabular-nums text-[var(--z-fg-secondary)]"
          >
            {{ activeTab === 'text' ? textFeaturesCount : matchFeaturesCount }} 项
          </span>
        </div>

        <!-- 指令列表 -->
        <div ref="commandsContent" class="relative flex-1 overflow-y-auto p-3.5">
          <!-- 未选择来源 -->
          <ZEmpty
            v-if="!activeSource"
            :icon="Search"
            :title="isSearching ? '暂无匹配指令' : '从左侧选择一个来源查看指令'"
            class="min-h-full"
          />

          <!-- 功能指令 Tab -->
          <div v-else-if="activeTab === 'text'" class="flex min-h-full flex-col gap-2">
            <ZEmpty
              v-if="textFeaturesCount === 0"
              :icon="Search"
              title="暂无功能指令"
              class="flex-1"
            />

            <!-- 同一设置目标共享一组，每个任务仍拥有独立的操作菜单。 -->
            <template
              v-if="
                activeSource?.subType === 'app' ||
                activeSource?.subType === 'system-setting' ||
                activeSource?.subType === 'local-shortcut'
              "
            >
              <template v-for="group in visibleSystemGroups" :key="group.key">
                <CommandCard
                  v-for="(cmd, index) in group.rows"
                  :key="cmd.resultId"
                  :command="cmd"
                  :class="{
                    'ml-6': index > 0
                  }"
                >
                  <template #group>
                    <ZTooltip
                      v-if="index === 0 && group.count > 1"
                      :content="group.expanded ? '收起相关指令' : '展开相关指令'"
                    >
                      <ZButton
                        variant="ghost"
                        size="xs"
                        class="ml-2 shrink-0 tabular-nums"
                        :aria-expanded="group.expanded"
                        :aria-label="`${group.expanded ? '收起' : '展开'}${cmd.name}相关指令`"
                        @click="toggleSystemGroup(group.key)"
                      >
                        <span>{{ group.count }} 条</span>
                        <ZIcon
                          name="chevron-down"
                          :size="13"
                          class="transition-transform duration-150"
                          :class="group.expanded ? 'rotate-180' : ''"
                        />
                      </ZButton>
                    </ZTooltip>
                  </template>
                  <template #action>
                    <ZTooltip content="更多操作" wrap-trigger>
                      <ZDropdown
                        align="start"
                        :items="getAppMenuItems(cmd)"
                        @select="(key) => handleAppMenuSelect(key, cmd)"
                      >
                        <ZButton variant="icon" aria-label="更多操作">
                          <ZIcon name="more" :size="16" />
                        </ZButton>
                      </ZDropdown>
                    </ZTooltip>
                  </template>
                </CommandCard>
              </template>
            </template>

            <!-- 插件：按 feature 分组显示 -->
            <template v-else>
              <FeatureCard
                v-for="feature in filteredGroupedFeatures"
                v-show="feature.textCmds.length > 0"
                :key="feature.code"
                :feature="feature"
              >
                <div
                  v-for="(cmd, idx) in feature.textCmds"
                  :key="idx"
                  class="inline-flex items-center gap-1.5"
                >
                  <ZDropdown
                    align="start"
                    :items="
                      getMenuItems(
                        isCommandDisabled(activeSource?.name || '', feature.code, cmd.name, 'text'),
                        'text',
                        activeSource?.name || '',
                        feature.code,
                        cmd.name
                      )
                    "
                    @select="
                      (key) =>
                        handleMenuSelect(
                          key,
                          activeSource?.name || '',
                          feature.code,
                          cmd.name,
                          'text'
                        )
                    "
                  >
                    <CommandTag
                      :command="cmd"
                      :disabled="
                        isCommandDisabled(activeSource?.name || '', feature.code, cmd.name, 'text')
                      "
                      show-arrow
                    />
                  </ZDropdown>
                </div>
              </FeatureCard>
            </template>
          </div>

          <!-- 匹配指令 Tab -->
          <div v-else-if="activeTab === 'match'" class="flex min-h-full flex-col gap-2">
            <ZEmpty
              v-if="matchFeaturesCount === 0"
              :icon="Search"
              title="暂无匹配指令"
              class="flex-1"
            />

            <!-- 插件：按 feature 分组显示 -->
            <FeatureCard
              v-for="feature in filteredGroupedFeatures"
              v-show="feature.matchCmds.length > 0"
              :key="feature.code"
              :feature="feature"
            >
              <ZDropdown
                v-for="(cmd, idx) in feature.matchCmds"
                :key="idx"
                align="start"
                :items="
                  getMenuItems(
                    isCommandDisabled(activeSource?.name || '', feature.code, cmd.name, cmd.type),
                    cmd.type,
                    activeSource?.name || '',
                    feature.code,
                    cmd.name
                  )
                "
                @select="(key) => handleMatchMenuSelect(key, feature, cmd)"
              >
                <CommandTag
                  :command="cmd"
                  :disabled="
                    isCommandDisabled(activeSource?.name || '', feature.code, cmd.name, cmd.type)
                  "
                  show-arrow
                />
              </ZDropdown>
            </FeatureCard>
          </div>
        </div>
      </div>
    </div>

    <MatchCommandDetailDialog
      :visible="!!selectedMatchCommand"
      :command="selectedMatchCommand?.command"
      :disabled="selectedMatchCommandDisabled"
      show-toggle-disabled
      @close="closeMatchCommandDetail"
      @toggle-disabled="toggleSelectedMatchCommandDisabled"
    />
  </ZPageShell>
</template>
