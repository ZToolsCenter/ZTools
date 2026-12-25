<script setup lang="ts">
import {
  ZAdaptiveIcon,
  ZButton,
  ZEmpty,
  ZIcon,
  ZKbd,
  ZPageShell,
  ZSettingGroup,
  ZSwitch,
  ZTabs,
  ZTooltip,
  type ZTabItem
} from '@ui'
import { Keyboard, Search, Terminal } from 'lucide-vue-next'
import { computed, nextTick, onMounted, ref } from 'vue'
import { useToast, ShortcutEditor } from '@/components'
import { weightedSearch } from '@/utils'
import { useJumpFunction, useZtoolsSubInput } from '@/composables'
import type {
  ShortcutsSettingAliasCommandOption,
  ShortcutsSettingAliasDialogState,
  ShortcutsSettingAliasDraftTarget,
  ShortcutsSettingJumpFunction,
  ShortcutsSettingShortcutTargetOption,
  ShortcutsSettingTab
} from '@/views/ShortcutsSetting/ShortcutsSetting'
import {
  buildShortcutTargetValue,
  loadCommandTargetOptions
} from '@/views/ShortcutsSetting/ShortcutsSetting'
import { COMMAND_ALIASES_KEY, normalizeCommandAliases } from '@shared/commandShared'
import type { CommandAliasEntry, CommandAliasStore } from '@shared/commandShared'
import { getPanelItemKey } from '@shared/commandService'
import { formatShortcutForDisplay } from '@shared/shortcut'
import AliasMappingDialog from './components/AliasMappingDialog.vue'
import SuperPanelSetting from './components/SuperPanelSetting.vue'
import SuperPanelPicker from './components/SuperPanelPicker.vue'

const { success, error, warning, confirm } = useToast()

interface GlobalShortcut {
  id: string
  shortcut: string
  target: string
  enabled: boolean
  configurable?: boolean
  configKey?: BuiltInShortcutKey
  autoCopy?: boolean
  preScreenshotOptimization?: boolean
}

type BuiltInShortcutKey = 'search' | 'closePlugin' | 'killPlugin' | 'esc'

type BuiltInShortcutConfig = Record<BuiltInShortcutKey, boolean>

interface AliasRow {
  id: string
  commandId: string
  alias: string
  icon?: string
  target: ShortcutsSettingAliasCommandOption | null
  targetLabel: string
  missingTarget: boolean
}

const DEFAULT_BUILTIN_SHORTCUTS_ENABLED: BuiltInShortcutConfig = {
  search: true,
  closePlugin: true,
  killPlugin: true,
  esc: true
}

// 获取平台信息
const isMac = ref(false)
const isWindows = ref(false)

// 基础内置快捷键配置（使用 MOD 占位符表示 Cmd/Ctrl）
const baseBuiltInShortcuts: GlobalShortcut[] = [
  {
    id: 'builtin-detach',
    shortcut: 'MOD+D',
    target: '分离插件到独立窗口',
    enabled: true
  },
  {
    id: 'builtin-search',
    shortcut: 'MOD+F',
    target: '固定搜索框的文本，进行二次筛选',
    enabled: true,
    configurable: true,
    configKey: 'search'
  },
  {
    id: 'builtin-tab-target',
    shortcut: 'Tab',
    target: '在搜索框输入文字后，按 Tab 进入 Tab 键目标指令',
    enabled: true
  },
  {
    id: 'builtin-settings',
    shortcut: 'MOD+,',
    target: '打开设置',
    enabled: true
  },
  {
    id: 'builtin-kill-plugin',
    shortcut: 'MOD+Q',
    target: '终止当前插件运行',
    enabled: true,
    configurable: true,
    configKey: 'killPlugin'
  },
  {
    id: 'builtin-close-plugin',
    shortcut: 'MOD+W',
    target: '关闭插件/隐藏窗口',
    enabled: true,
    configurable: true,
    configKey: 'closePlugin'
  },
  {
    id: 'builtin-esc',
    shortcut: 'ESC',
    target: '清空输入/退出插件/隐藏窗口',
    enabled: true,
    configurable: true,
    configKey: 'esc'
  },
  {
    id: 'builtin-devtools',
    shortcut: 'DEVTOOLS',
    target: '打开/关闭开发者工具',
    enabled: true
  }
]

// 根据平台转换快捷键修饰符
const builtInAppShortcuts = computed<GlobalShortcut[]>(() => {
  const modifier = isMac.value ? 'Command' : isWindows.value ? 'Ctrl' : ''
  if (!modifier) return []

  return baseBuiltInShortcuts.map((item) => {
    if (item.shortcut === 'DEVTOOLS') {
      return {
        ...item,
        shortcut: isMac.value ? 'Option+Command+I' : 'Ctrl+Shift+I'
      }
    }

    return {
      ...item,
      shortcut: item.shortcut.replace('MOD', modifier)
    }
  })
})

const activeTab = ref<ShortcutsSettingTab>('global')
const shortcutTabItems: ZTabItem[] = [
  { value: 'global', label: '全局快捷键' },
  { value: 'app', label: '应用快捷键' },
  { value: 'alias', label: '指令别名' },
  { value: 'superPanel', label: '超级面板' }
]
const globalShortcuts = ref<GlobalShortcut[]>([])
const appShortcuts = ref<GlobalShortcut[]>([])
const isDeleting = ref(false)
const loading = ref(true)
const builtInShortcutsEnabled = ref<BuiltInShortcutConfig>({ ...DEFAULT_BUILTIN_SHORTCUTS_ENABLED })

const aliasMappings = ref<CommandAliasStore>({})
// alias 目标列表来自主进程整理后的 canonical commands，仅包含允许直接触发的插件指令和系统应用。
const aliasTargetOptions = ref<ShortcutsSettingAliasCommandOption[]>([])
const shortcutTargetOptions = computed<ShortcutsSettingShortcutTargetOption[]>(() =>
  aliasTargetOptions.value.map((target) => ({
    ...target,
    value: buildShortcutTargetValue(target)
  }))
)
const aliasDialogVisible = ref(false)
const aliasDialogRef = ref<InstanceType<typeof AliasMappingDialog> | null>(null)
const aliasDialogState = ref<ShortcutsSettingAliasDialogState | null>(null)
const aliasSaving = ref(false)

const currentShortcuts = computed(() => {
  if (activeTab.value === 'global') return globalShortcuts.value
  if (activeTab.value === 'app') return appShortcuts.value
  return []
})

const { value: searchQuery } = useZtoolsSubInput('', '搜索快捷键或别名...')

const filteredShortcuts = computed(() =>
  weightedSearch(currentShortcuts.value, searchQuery.value || '', [
    { value: (s) => s.shortcut || '', weight: 10 },
    { value: (s) => s.target || '', weight: 5 }
  ])
)

/**
 * 将快捷键转换为当前平台的用户可读文本。
 * @param shortcut 内部存储格式的快捷键字符串。
 * @returns 当前平台对应的显示文本。
 */
function displayShortcut(shortcut: string): string {
  return formatShortcutForDisplay(
    shortcut,
    isWindows.value ? 'win32' : isMac.value ? 'darwin' : 'linux'
  )
}

const aliasTargetMap = computed(
  () => new Map(aliasTargetOptions.value.map((target) => [target.commandId, target]))
)

const aliasRows = computed<AliasRow[]>(() => {
  const rows: AliasRow[] = []

  // 持久化结构按 commandId 分桶，这里扁平化成表格行，方便展示和编辑。
  // 目标指令缺失时保留映射并标记 missingTarget，避免用户无感丢失历史配置。
  for (const [commandId, entries] of Object.entries(aliasMappings.value)) {
    for (const entry of entries || []) {
      const normalizedAlias = entry.alias.trim()
      if (!normalizedAlias) continue

      const target = aliasTargetMap.value.get(commandId) || null
      rows.push({
        id: `${commandId}::${normalizedAlias}`,
        commandId,
        alias: normalizedAlias,
        icon: entry.icon,
        target,
        targetLabel: getAliasTargetLabel(target),
        missingTarget: !target
      })
    }
  }

  return rows
})

const filteredAliasRows = computed(() =>
  weightedSearch(aliasRows.value, searchQuery.value || '', [
    { value: (row) => row.alias || '', weight: 10 },
    { value: (row) => row.targetLabel || '', weight: 6 },
    { value: (row) => row.commandId || '', weight: 2 }
  ])
)

const addButtonLabel = computed(() => {
  if (activeTab.value === 'alias') return '添加映射'
  if (activeTab.value === 'superPanel') return '添加内容'
  return '添加快捷键'
})

const showAliasEmptyState = computed(() => !loading.value && aliasRows.value.length === 0)

const showAliasSearchEmptyState = computed(
  () => !loading.value && aliasRows.value.length > 0 && filteredAliasRows.value.length === 0
)

const superPanelSettingRef = ref<InstanceType<typeof SuperPanelSetting> | null>(null)
const superPanelPickerOpen = ref(false)
const superPanelPickerContainerKey = ref<string | null>(null)
const superPanelPinnedKeys = ref<Set<string>>(new Set())
const superPanelFolders = ref<Array<{ label: string; value: string }>>([])

const showShortcutEditor = computed(
  () => showEditor.value && activeTab.value !== 'alias' && activeTab.value !== 'superPanel'
)
const showAliasEditor = computed(() => aliasDialogVisible.value && activeTab.value === 'alias')
const showDetailPanel = computed(
  () => showShortcutEditor.value || showAliasEditor.value || superPanelPickerOpen.value
)

const showEditor = ref(false)
const editingShortcut = ref<GlobalShortcut | null>(null)
const prefillTarget = ref('')

function getAliasTargetLabel(target: ShortcutsSettingAliasCommandOption | null): string {
  if (!target) return '目标已失效'
  return target.label
}

function cloneAliasStore(): CommandAliasStore {
  // 先转成普通对象，避免直接修改响应式引用，也避免后续 IPC 传输时混入 Vue 代理对象
  return JSON.parse(JSON.stringify(aliasMappings.value || {}))
}

function focusAliasInput(select = true): void {
  aliasDialogRef.value?.focusAliasInput(select)
}

function handleAliasDialogAfterEnter(): void {
  focusAliasInput(false)
}

function getAliasDisplayIcon(row: AliasRow): string | undefined {
  return row.icon || row.target?.icon
}

function resolveAliasTarget(
  target: ShortcutsSettingAliasDraftTarget
): ShortcutsSettingAliasCommandOption {
  return (
    // 优先复用当前最新的目标指令数据；若目标已经不在候选列表中，则退回路由里带过来的草稿信息
    aliasTargetMap.value.get(target.commandId) || {
      ...target,
      label: `${target.groupTitle} / ${target.cmdName}`
    }
  )
}

function openAliasDialog(state: ShortcutsSettingAliasDialogState): void {
  closeEditor()
  aliasDialogState.value = {
    ...state,
    target: state.target ? { ...state.target } : null
  }
  aliasDialogVisible.value = true
}

function closeAliasDialog(): void {
  aliasDialogVisible.value = false
  aliasDialogState.value = null
}

function openCreateAliasDialog(target?: ShortcutsSettingAliasDraftTarget): void {
  activeTab.value = 'alias'
  openAliasDialog({
    mode: 'create',
    alias: '',
    icon: undefined,
    target: target ? resolveAliasTarget(target) : null
  })
}

function openEditAliasDialog(row: AliasRow): void {
  openAliasDialog({
    mode: 'edit',
    originalCommandId: row.commandId,
    originalAlias: row.alias,
    alias: row.alias,
    icon: row.icon,
    target: row.target
  })
}

function buildAliasEntry(alias: string, icon?: string): CommandAliasEntry {
  return {
    alias: alias.trim(),
    icon: icon || undefined
  }
}

async function saveAliasMappings(nextStore: CommandAliasStore): Promise<boolean> {
  try {
    const normalized = normalizeCommandAliases(nextStore)
    // 保存前再次做一次归一化，并转成普通对象，避免把 Vue 响应式代理直接发给 IPC
    await window.ztools.internal.updateCommandAliases(JSON.parse(JSON.stringify(normalized)))
    aliasMappings.value = normalized
    return true
  } catch (err: any) {
    console.error('保存指令别名失败:', err)
    error(`保存指令别名失败: ${err?.message || '未知错误'}`)
    return false
  }
}

async function loadGlobalShortcuts(): Promise<void> {
  try {
    const data = await window.ztools.internal.dbGet('global-shortcuts')
    globalShortcuts.value = (data || []).map((shortcut: any) => ({
      ...shortcut,
      autoCopy: shortcut.autoCopy ?? false,
      preScreenshotOptimization: shortcut.preScreenshotOptimization ?? false
    }))
  } catch (err) {
    console.error('加载全局快捷键失败:', err)
  }
}

async function loadAppShortcuts(): Promise<void> {
  try {
    const data = await window.ztools.internal.dbGet('app-shortcuts')
    appShortcuts.value = data || []
  } catch (err) {
    console.error('加载应用快捷键失败:', err)
  }
}

async function loadBuiltInShortcutSettings(): Promise<void> {
  try {
    const settings = (await window.ztools.internal.dbGet('settings-general')) || {}
    const config = settings.builtinAppShortcutsEnabled || {}
    builtInShortcutsEnabled.value = {
      ...DEFAULT_BUILTIN_SHORTCUTS_ENABLED,
      ...config
    }
  } catch (err) {
    console.error('加载内置快捷键开关失败:', err)
  }
}

async function loadAliasMappings(): Promise<void> {
  try {
    const data = await window.ztools.internal.dbGet(COMMAND_ALIASES_KEY)
    // 设置页统一读取归一化后的 alias store，兼容旧版 string[] 结构
    aliasMappings.value = normalizeCommandAliases(data)
  } catch (err) {
    console.error('加载指令别名失败:', err)
  }
}

async function loadAliasTargets(): Promise<void> {
  try {
    aliasTargetOptions.value = await loadCommandTargetOptions()
  } catch (err) {
    console.error('加载指令目标失败:', err)
  }
}

async function loadShortcuts(): Promise<void> {
  loading.value = true
  try {
    await Promise.all([
      loadGlobalShortcuts(),
      loadAppShortcuts(),
      loadBuiltInShortcutSettings(),
      loadAliasMappings(),
      loadAliasTargets()
    ])
  } finally {
    loading.value = false
  }
}

/**
 * 响应快捷键分类分段标签切换，并同步互斥清理详情面板状态。
 *
 * @param value ZTabs 选中的分类键值。
 * @returns 无返回值。
 */
function handleTabChange(value: string): void {
  // 校验键值属于合法分类后再切换，避免未知值影响面板状态。
  if (value === 'global' || value === 'app' || value === 'alias' || value === 'superPanel') {
    switchToTab(value)
  }
}

function switchToTab(tab: ShortcutsSettingTab): void {
  activeTab.value = tab

  // 切换 tab 时收起其他页面的详情层，避免多个详情面板同时占用内容区。
  if (tab !== 'superPanel' || superPanelPickerOpen.value) closeSuperPanelPicker()

  // alias 编辑器与快捷键编辑器共用详情面板，切换 tab 时需要互斥清理另一侧状态
  if (tab === 'alias') {
    closeEditor()
    closeAliasDialog()
    return
  }

  closeEditor()
  closeAliasDialog()
}

/**
 * 打开超级面板添加内容详情层，并预先读取已固定内容用于过滤与文件夹选择。
 * @param containerKey 可选的目标文件夹键。
 * @returns 无返回值。
 */
function openSuperPanelPicker(containerKey?: string): void {
  openSuperPanelPickerAsync(containerKey).catch((err) => {
    console.error('打开超级面板内容选择器失败:', err)
  })
}

/** 记录最近一次打开选择器的请求序号，用于丢弃异步读取期间已过期的结果。 */
let superPanelPickerRequestId = 0

/**
 * 异步读取面板内容后打开添加内容详情层。
 * @param containerKey 可选的目标文件夹键。
 * @returns 详情层打开完成后结束的 Promise。
 */
async function openSuperPanelPickerAsync(containerKey?: string): Promise<void> {
  const requestId = ++superPanelPickerRequestId
  closeEditor()
  closeAliasDialog()
  superPanelPickerContainerKey.value = containerKey || null
  let items: any[] = []
  try {
    items = (await window.ztools.internal.getSuperPanelState()) || []
  } catch (err) {
    console.error('读取面板内容失败:', err)
  }
  // 读取期间已切换 tab、关闭面板或发起了更新的打开请求时不再打开详情层。
  if (requestId !== superPanelPickerRequestId || activeTab.value !== 'superPanel') {
    return
  }
  const keys = new Set<string>()
  const folders: Array<{ label: string; value: string }> = []
  for (const item of items) {
    if (item?.isFolder) {
      folders.push({ label: item.name, value: getPanelItemKey(item) })
      for (const child of item.items || []) keys.add(getPanelItemKey(child))
    } else if (item) {
      keys.add(getPanelItemKey(item))
    }
  }
  superPanelPinnedKeys.value = keys
  superPanelFolders.value = folders
  superPanelPickerOpen.value = true
}

/**
 * 关闭超级面板添加内容详情层。
 * @returns 无返回值。
 */
function closeSuperPanelPicker(): void {
  superPanelPickerRequestId++
  superPanelPickerOpen.value = false
  superPanelPickerContainerKey.value = null
}

/**
 * 处理添加内容成功，刷新超级面板内容列表并收起详情层。
 * @returns 无返回值。
 */
function handleSuperPanelAdded(): void {
  closeSuperPanelPicker()
  void superPanelSettingRef.value?.loadPanelItems()
}

async function handleToggleBuiltInShortcut(
  key: BuiltInShortcutKey,
  enabled: boolean
): Promise<void> {
  try {
    const settings = (await window.ztools.internal.dbGet('settings-general')) || {}
    const nextConfig = {
      ...DEFAULT_BUILTIN_SHORTCUTS_ENABLED,
      ...(settings.builtinAppShortcutsEnabled || {}),
      [key]: enabled
    }
    settings.builtinAppShortcutsEnabled = nextConfig
    await window.ztools.internal.dbPut('settings-general', settings)
    builtInShortcutsEnabled.value = nextConfig
    success(enabled ? '已启用内置快捷键' : '已禁用内置快捷键')
  } catch (err: any) {
    console.error('更新内置快捷键开关失败:', err)
    error(`更新失败: ${err?.message || '未知错误'}`)
  }
}

async function saveGlobalShortcuts(): Promise<void> {
  try {
    await window.ztools.internal.dbPut(
      'global-shortcuts',
      JSON.parse(JSON.stringify(globalShortcuts.value))
    )
  } catch (err) {
    console.error('保存全局快捷键失败:', err)
  }
}

async function saveAppShortcuts(): Promise<void> {
  try {
    await window.ztools.internal.dbPut(
      'app-shortcuts',
      JSON.parse(JSON.stringify(appShortcuts.value))
    )
  } catch (err) {
    console.error('保存应用快捷键失败:', err)
  }
}

async function handleSaveAliasDialog(state: ShortcutsSettingAliasDialogState): Promise<void> {
  if (aliasSaving.value) return

  const nextAlias = state.alias.trim()
  if (!nextAlias) {
    warning('别名不能为空')
    focusAliasInput(false)
    return
  }

  if (!state.target) {
    warning('请先选择目标指令')
    return
  }

  const nextStore = cloneAliasStore()

  // 编辑态采用“先删旧映射，再写新映射”的策略，因此允许同时修改 alias 文本和目标指令
  if (state.mode === 'edit' && state.originalCommandId && state.originalAlias) {
    const originalEntries = [...(nextStore[state.originalCommandId] || [])]
    const filteredOriginalEntries = originalEntries.filter(
      (entry) => entry.alias !== state.originalAlias
    )

    if (filteredOriginalEntries.length > 0) {
      nextStore[state.originalCommandId] = filteredOriginalEntries
    } else {
      delete nextStore[state.originalCommandId]
    }
  }

  const targetEntries = [...(nextStore[state.target.commandId] || [])]
  // 重复校验只限制同一目标指令下的 alias，避免影响其它指令使用同名 alias
  if (targetEntries.some((entry) => entry.alias === nextAlias)) {
    warning('该目标已存在相同别名')
    focusAliasInput()
    return
  }

  nextStore[state.target.commandId] = [...targetEntries, buildAliasEntry(nextAlias, state.icon)]

  aliasSaving.value = true
  const saved = await saveAliasMappings(nextStore)
  aliasSaving.value = false

  if (saved) {
    success(state.mode === 'edit' ? '别名已更新' : '别名已添加')
    closeAliasDialog()
  }
}

async function deleteAliasRow(row: AliasRow): Promise<void> {
  const confirmed = await confirm({
    title: '删除别名映射',
    message: `确定要删除别名“${row.alias}”吗？`,
    type: 'danger',
    confirmText: '删除',
    cancelText: '取消'
  })
  if (!confirmed) return

  const nextStore = cloneAliasStore()
  // 删除维度是 commandId + alias；如果某个 bucket 被删空，就直接移除该 commandId
  const entries = (nextStore[row.commandId] || []).filter((entry) => entry.alias !== row.alias)

  if (entries.length > 0) {
    nextStore[row.commandId] = entries
  } else {
    delete nextStore[row.commandId]
  }

  aliasSaving.value = true
  const saved = await saveAliasMappings(nextStore)
  aliasSaving.value = false

  if (saved) {
    success('别名已删除')
  }
}

function showAddEditor(): void {
  if (activeTab.value === 'alias') {
    openCreateAliasDialog()
    return
  }
  if (activeTab.value === 'superPanel') {
    openSuperPanelPicker()
    return
  }

  editingShortcut.value = null
  prefillTarget.value = ''
  showEditor.value = true
}

function handleEdit(shortcut: GlobalShortcut): void {
  editingShortcut.value = shortcut
  prefillTarget.value = ''
  showEditor.value = true
}

function closeEditor(): void {
  showEditor.value = false
  editingShortcut.value = null
  prefillTarget.value = ''
}

async function handleSave(
  recordedShortcut: string,
  targetCommand: string,
  preScreenshotOptimization: boolean
): Promise<void> {
  if (!recordedShortcut || !targetCommand) {
    return
  }

  if (activeTab.value === 'global') {
    await handleSaveGlobalShortcut(recordedShortcut, targetCommand, preScreenshotOptimization)
  } else {
    await handleSaveAppShortcut(recordedShortcut, targetCommand)
  }
}

async function handleSaveGlobalShortcut(
  recordedShortcut: string,
  targetCommand: string,
  preScreenshotOptimization: boolean
): Promise<void> {
  if (editingShortcut.value) {
    const exists = globalShortcuts.value.some(
      (s) => s.id !== editingShortcut.value!.id && s.shortcut === recordedShortcut
    )
    if (exists) {
      warning('该快捷键已被其他指令占用，请使用其他快捷键')
      return
    }

    const oldShortcut = editingShortcut.value.shortcut
    const oldTarget = editingShortcut.value.target
    const autoCopy = editingShortcut.value.autoCopy ?? false // 保留原有 autoCopy 配置
    const oldPreScreenshotOptimization = editingShortcut.value.preScreenshotOptimization ?? false
    const shouldRestorePreviousRegistration =
      oldShortcut !== recordedShortcut ||
      oldTarget !== targetCommand ||
      oldPreScreenshotOptimization !== preScreenshotOptimization

    try {
      if (oldShortcut !== recordedShortcut) {
        await window.ztools.internal.unregisterGlobalShortcut(oldShortcut)
      }

      const result = await window.ztools.internal.registerGlobalShortcut(
        recordedShortcut,
        targetCommand,
        autoCopy,
        preScreenshotOptimization
      )

      if (result.success) {
        const index = globalShortcuts.value.findIndex((s) => s.id === editingShortcut.value!.id)
        if (index >= 0) {
          globalShortcuts.value[index].shortcut = recordedShortcut
          globalShortcuts.value[index].target = targetCommand
          globalShortcuts.value[index].preScreenshotOptimization = preScreenshotOptimization
        }

        await saveGlobalShortcuts()
        success('快捷键更新成功!')
        closeEditor()
      } else {
        if (shouldRestorePreviousRegistration) {
          await window.ztools.internal.registerGlobalShortcut(
            oldShortcut,
            oldTarget,
            autoCopy,
            oldPreScreenshotOptimization
          )
        }
        error(`快捷键注册失败: ${result.error}`)
      }
    } catch (err: any) {
      if (shouldRestorePreviousRegistration) {
        await window.ztools.internal.registerGlobalShortcut(
          oldShortcut,
          oldTarget,
          autoCopy,
          oldPreScreenshotOptimization
        )
      }
      console.error('更新快捷键失败:', err)
      error(`更新快捷键失败: ${err.message || '未知错误'}`)
    }
    return
  }

  const exists = globalShortcuts.value.some((s) => s.shortcut === recordedShortcut)
  if (exists) {
    warning('该快捷键已存在，请使用其他快捷键')
    return
  }

  const newShortcut: GlobalShortcut = {
    id: Date.now().toString(),
    shortcut: recordedShortcut,
    target: targetCommand,
    enabled: true,
    autoCopy: false,
    preScreenshotOptimization
  }

  globalShortcuts.value.push(newShortcut)
  await saveGlobalShortcuts()

  try {
    const result = await window.ztools.internal.registerGlobalShortcut(
      recordedShortcut,
      targetCommand,
      false,
      preScreenshotOptimization
    )
    if (result.success) {
      success('快捷键添加成功!')
      closeEditor()
    } else {
      globalShortcuts.value = globalShortcuts.value.filter((s) => s.id !== newShortcut.id)
      await saveGlobalShortcuts()
      error(`快捷键注册失败: ${result.error}`)
    }
  } catch (err: any) {
    globalShortcuts.value = globalShortcuts.value.filter((s) => s.id !== newShortcut.id)
    await saveGlobalShortcuts()
    console.error('注册快捷键失败:', err)
    error(`注册快捷键失败: ${err.message || '未知错误'}`)
  }
}

async function handleSaveAppShortcut(
  recordedShortcut: string,
  targetCommand: string
): Promise<void> {
  if (editingShortcut.value) {
    const exists = appShortcuts.value.some(
      (s) => s.id !== editingShortcut.value!.id && s.shortcut === recordedShortcut
    )
    if (exists) {
      warning('该快捷键已被其他指令占用，请使用其他快捷键')
      return
    }

    const oldShortcut = editingShortcut.value.shortcut

    try {
      if (oldShortcut !== recordedShortcut) {
        await window.ztools.internal.unregisterAppShortcut(oldShortcut)
      }

      const result = await window.ztools.internal.registerAppShortcut(
        recordedShortcut,
        targetCommand
      )

      if (result.success) {
        const index = appShortcuts.value.findIndex((s) => s.id === editingShortcut.value!.id)
        if (index >= 0) {
          appShortcuts.value[index].shortcut = recordedShortcut
          appShortcuts.value[index].target = targetCommand
        }

        await saveAppShortcuts()
        success('应用快捷键更新成功!')
        closeEditor()
      } else {
        if (oldShortcut !== recordedShortcut) {
          await window.ztools.internal.registerAppShortcut(
            oldShortcut,
            editingShortcut.value.target
          )
        }
        error(`应用快捷键注册失败: ${result.error}`)
      }
    } catch (err: any) {
      if (oldShortcut !== recordedShortcut) {
        await window.ztools.internal.registerAppShortcut(oldShortcut, editingShortcut.value.target)
      }
      console.error('更新应用快捷键失败:', err)
      error(`更新应用快捷键失败: ${err.message || '未知错误'}`)
    }
    return
  }

  const exists = appShortcuts.value.some((s) => s.shortcut === recordedShortcut)
  if (exists) {
    warning('该快捷键已存在，请使用其他快捷键')
    return
  }

  const newShortcut: GlobalShortcut = {
    id: Date.now().toString(),
    shortcut: recordedShortcut,
    target: targetCommand,
    enabled: true
  }

  appShortcuts.value.push(newShortcut)
  await saveAppShortcuts()

  try {
    const result = await window.ztools.internal.registerAppShortcut(recordedShortcut, targetCommand)
    if (result.success) {
      success('应用快捷键添加成功!')
      closeEditor()
    } else {
      appShortcuts.value = appShortcuts.value.filter((s) => s.id !== newShortcut.id)
      await saveAppShortcuts()
      error(`应用快捷键注册失败: ${result.error}`)
    }
  } catch (err: any) {
    appShortcuts.value = appShortcuts.value.filter((s) => s.id !== newShortcut.id)
    await saveAppShortcuts()
    console.error('注册应用快捷键失败:', err)
    error(`注册应用快捷键失败: ${err.message || '未知错误'}`)
  }
}

async function handleDelete(id: string): Promise<void> {
  const isGlobal = activeTab.value === 'global'
  const shortcutList = isGlobal ? globalShortcuts.value : appShortcuts.value
  const shortcut = shortcutList.find((s) => s.id === id)
  if (!shortcut) return

  const confirmed = await confirm({
    title: '删除快捷键',
    message: `确定要删除快捷键"${shortcut.shortcut}"吗？`,
    type: 'danger',
    confirmText: '删除',
    cancelText: '取消'
  })
  if (!confirmed) return

  isDeleting.value = true
  try {
    if (isGlobal) {
      const result = await window.ztools.internal.unregisterGlobalShortcut(shortcut.shortcut)
      if (result.success) {
        globalShortcuts.value = globalShortcuts.value.filter((s) => s.id !== id)
        await saveGlobalShortcuts()
      } else {
        error(`快捷键删除失败: ${result.error}`)
      }
    } else {
      const result = await window.ztools.internal.unregisterAppShortcut(shortcut.shortcut)
      if (result.success) {
        appShortcuts.value = appShortcuts.value.filter((s) => s.id !== id)
        await saveAppShortcuts()
      } else {
        error(`应用快捷键删除失败: ${result.error}`)
      }
    }
  } catch (err: any) {
    console.error('删除快捷键失败:', err)
    error(`删除快捷键失败: ${err.message || '未知错误'}`)
  } finally {
    isDeleting.value = false
  }
}

/**
 * 更新快捷键执行后的自动复制设置。
 * @param shortcut 当前快捷键。
 * @param newAutoCopy 开关的新状态。
 * @returns 保存操作完成后结束的 Promise。
 */
async function handleAutoCopyToggle(shortcut: any, newAutoCopy: boolean): Promise<void> {
  console.log('[AutoCopy] 新状态:', newAutoCopy, '旧状态:', shortcut.autoCopy)

  try {
    // 1. 更新本地数据
    const index = globalShortcuts.value.findIndex((s) => s.id === shortcut.id)
    console.log('[AutoCopy] 找到快捷键索引:', index)

    if (index >= 0) {
      globalShortcuts.value[index].autoCopy = newAutoCopy
      console.log('[AutoCopy] 本地数据已更新:', globalShortcuts.value[index])
    }

    // 2. 保存到数据库（清理数据，只保留可序列化的字段）
    console.log('[AutoCopy] 开始保存到数据库...')
    const dataToSave = globalShortcuts.value.map((s) => ({
      id: s.id,
      shortcut: s.shortcut,
      target: s.target,
      enabled: s.enabled,
      autoCopy: s.autoCopy,
      preScreenshotOptimization: s.preScreenshotOptimization,
      ...(s.configurable !== undefined && { configurable: s.configurable }),
      ...(s.configKey !== undefined && { configKey: s.configKey })
    }))
    await window.ztools.internal.dbPut('global-shortcuts', dataToSave)
    console.log('[AutoCopy] 数据库保存成功')

    // 3. 通知主进程更新配置
    console.log('[AutoCopy] 通知主进程更新配置:', {
      shortcut: shortcut.shortcut,
      autoCopy: newAutoCopy,
      preScreenshotOptimization: shortcut.preScreenshotOptimization ?? false
    })
    const result = await window.ztools.internal.updateGlobalShortcutConfig(shortcut.shortcut, {
      autoCopy: newAutoCopy,
      preScreenshotOptimization: shortcut.preScreenshotOptimization ?? false
    })
    console.log('[AutoCopy] 主进程配置更新结果:', result)

    if (!result.success) {
      throw new Error(result.error || '更新配置失败')
    }

    console.log('[AutoCopy] 自动复制开关切换完成')
  } catch (err: any) {
    console.error('[AutoCopy] 更新自动复制开关失败:', err)
    // 回滚
    const index = globalShortcuts.value.findIndex((s) => s.id === shortcut.id)
    if (index >= 0) {
      globalShortcuts.value[index].autoCopy = !newAutoCopy
      console.log('[AutoCopy] 已回滚本地数据')
    }
  }
}

onMounted(() => {
  const userAgent = navigator.userAgent.toLowerCase()
  const platform = navigator.platform.toLowerCase()

  isMac.value = platform.includes('mac') || userAgent.includes('mac')
  isWindows.value = platform.includes('win') || userAgent.includes('windows')

  void loadShortcuts()

  // 监听本地启动项变化，实时更新可选目标列表
  if (window.ztools.internal.onLocalShortcutsChanged) {
    window.ztools.internal.onLocalShortcutsChanged(() => {
      void loadAliasTargets()
    })
  }

  // 监听系统应用变化，实时更新可选目标列表
  if (window.ztools.internal.onAppsChanged) {
    window.ztools.internal.onAppsChanged(() => {
      void loadAliasTargets()
    })
  }

  // 监听指令别名变化，实时更新别名列表
  if (window.ztools.internal.onCommandAliasesChanged) {
    window.ztools.internal.onCommandAliasesChanged(() => {
      void loadAliasMappings()
    })
  }
})

useJumpFunction<ShortcutsSettingJumpFunction>(async (state) => {
  // 支持从“所有指令”页带着 draftTarget 跳转过来，进入 alias tab 后直接打开创建对话框
  if (state.tab === 'alias' && state.draftTarget) {
    switchToTab('alias')
    await nextTick()
    openCreateAliasDialog(state.draftTarget)
    return
  }

  if (state.tab) {
    switchToTab(state.tab)
    return
  }

  if (state.payload && !state.type) {
    activeTab.value = 'global'
    closeAliasDialog()
    prefillTarget.value = state.payload
    editingShortcut.value = null
    showEditor.value = true
  }
})
</script>
<template>
  <div class="relative flex h-full flex-col overflow-hidden bg-[var(--bg-color)]">
    <Transition name="command-editor-slide">
      <ZPageShell
        v-show="!showDetailPanel"
        title="快捷键与别名"
        description="配置全局呼出热键、应用内快捷键、指令别名与超级面板内容"
        class="scrollable-content absolute inset-0"
        :inert="showDetailPanel"
      >
        <template #actions>
          <ZButton variant="solid" size="sm" @click="showAddEditor">
            {{ addButtonLabel }}
          </ZButton>
        </template>

        <template #toolbar>
          <ZTabs
            :model-value="activeTab"
            :items="shortcutTabItems"
            aria-label="快捷键分类"
            @update:model-value="handleTabChange"
          />
        </template>

        <!-- 指令别名列表区 -->
        <div v-if="activeTab === 'alias'" class="flex flex-1 flex-col gap-4">
          <ZSettingGroup v-if="filteredAliasRows.length > 0" title="指令别名映射">
            <div
              v-for="row in filteredAliasRows"
              :key="row.id"
              class="grid grid-cols-[36px_minmax(130px,1fr)_minmax(160px,2fr)_auto] items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-[var(--z-surface-hover)]"
            >
              <div class="flex items-center justify-center">
                <ZAdaptiveIcon
                  v-if="getAliasDisplayIcon(row)"
                  :src="getAliasDisplayIcon(row)!"
                  class="size-[34px] shrink-0 rounded-[8px] object-contain"
                  alt="指令图标"
                  draggable="false"
                />
                <div
                  v-else
                  class="flex size-[34px] shrink-0 items-center justify-center rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-control)] text-[var(--z-fg-secondary)]"
                >
                  <ZIcon name="command" :size="16" />
                </div>
              </div>

              <div class="min-w-0">
                <div class="truncate text-[13.5px] font-semibold text-[var(--z-fg)]">
                  {{ row.alias }}
                </div>
              </div>

              <div class="min-w-0">
                <div
                  class="truncate text-[13px] font-medium"
                  :class="row.missingTarget ? 'text-[var(--z-danger)]' : 'text-[var(--z-fg)]'"
                >
                  {{ row.targetLabel }}
                </div>
                <div
                  class="mt-0.5 truncate text-[var(--z-fg-secondary)]"
                  :class="row.missingTarget ? 'font-mono text-[11.5px]' : 'text-[12px]'"
                >
                  {{ row.missingTarget ? row.commandId : row.target?.subtitle }}
                </div>
              </div>

              <div class="flex items-center justify-end gap-1">
                <ZTooltip content="编辑">
                  <ZButton variant="icon" aria-label="编辑" @click.stop="openEditAliasDialog(row)">
                    <ZIcon name="settings" :size="14" />
                  </ZButton>
                </ZTooltip>
                <ZTooltip content="删除">
                  <ZButton
                    variant="icon"
                    class="hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
                    aria-label="删除"
                    @click.stop="deleteAliasRow(row)"
                  >
                    <ZIcon name="trash" :size="14" />
                  </ZButton>
                </ZTooltip>
              </div>
            </div>
          </ZSettingGroup>

          <ZEmpty
            v-else-if="showAliasEmptyState"
            :icon="Terminal"
            title="暂无指令别名"
            description="点击右上角“添加映射”，或从所有指令中直接创建"
            class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
          />

          <ZEmpty
            v-else-if="showAliasSearchEmptyState"
            :icon="Search"
            title="未找到匹配映射"
            description="换个关键词试试"
            class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
          />
        </div>

        <!-- 超级面板内容管理区 -->
        <div v-else-if="activeTab === 'superPanel'" class="flex flex-1 flex-col gap-4">
          <SuperPanelSetting ref="superPanelSettingRef" @add="openSuperPanelPicker" />
        </div>

        <!-- 快捷键列表区 -->
        <div v-else class="flex flex-1 flex-col gap-4">
          <template v-if="activeTab === 'app'">
            <ZSettingGroup title="自定义快捷键">
              <template v-if="filteredShortcuts.length > 0">
                <div
                  v-for="shortcut in filteredShortcuts"
                  :key="shortcut.id"
                  class="flex items-center justify-between gap-4 px-4 py-3 transition-colors duration-150 hover:bg-[var(--z-surface-hover)]"
                >
                  <div class="flex min-w-0 flex-1 items-center gap-3.5">
                    <ZKbd
                      class="h-auto shrink-0 px-2.5 py-1 text-[12px] font-semibold text-[var(--z-fg)]"
                    >
                      {{ displayShortcut(shortcut.shortcut) }}
                    </ZKbd>
                    <div class="min-w-0 truncate text-[13px] text-[var(--z-fg-secondary)]">
                      {{ shortcut.target }}
                    </div>
                  </div>
                  <div class="flex shrink-0 items-center gap-1">
                    <ZTooltip content="编辑" :wrap-trigger="isDeleting">
                      <ZButton
                        variant="icon"
                        aria-label="编辑"
                        :disabled="isDeleting"
                        @click="handleEdit(shortcut)"
                      >
                        <ZIcon name="settings" :size="14" />
                      </ZButton>
                    </ZTooltip>
                    <ZTooltip content="删除" :wrap-trigger="isDeleting">
                      <ZButton
                        variant="icon"
                        class="hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
                        aria-label="删除"
                        :disabled="isDeleting"
                        @click="handleDelete(shortcut.id)"
                      >
                        <ZIcon name="trash" :size="14" />
                      </ZButton>
                    </ZTooltip>
                  </div>
                </div>
              </template>
              <ZEmpty
                v-else-if="!loading"
                :icon="Keyboard"
                title="暂无自定义快捷键"
                description="点击右上角“添加快捷键”按钮创建"
                class="py-7"
              />
            </ZSettingGroup>

            <ZSettingGroup v-if="builtInAppShortcuts.length > 0" title="内置快捷键">
              <div
                v-for="shortcut in builtInAppShortcuts"
                :key="shortcut.id"
                class="flex items-center justify-between gap-4 px-4 py-3 transition-colors duration-150 hover:bg-[var(--z-surface-hover)]"
              >
                <div class="flex min-w-0 flex-1 items-center gap-3.5">
                  <ZKbd
                    class="h-auto shrink-0 px-2.5 py-1 text-[12px] font-semibold text-[var(--z-fg)]"
                  >
                    {{ displayShortcut(shortcut.shortcut) }}
                  </ZKbd>
                  <div class="min-w-0 truncate text-[13px] text-[var(--z-fg-secondary)]">
                    {{ shortcut.target }}
                  </div>
                </div>
                <ZTooltip
                  v-if="shortcut.configurable && shortcut.configKey"
                  :content="
                    builtInShortcutsEnabled[shortcut.configKey]
                      ? '点击禁用该内置快捷键'
                      : '点击启用该内置快捷键'
                  "
                >
                  <div class="flex shrink-0 items-center">
                    <ZSwitch
                      :model-value="builtInShortcutsEnabled[shortcut.configKey]"
                      size="sm"
                      :aria-label="shortcut.target"
                      @change="handleToggleBuiltInShortcut(shortcut.configKey, $event)"
                    />
                  </div>
                </ZTooltip>
              </div>
            </ZSettingGroup>
          </template>

          <template v-else>
            <ZSettingGroup v-if="filteredShortcuts.length > 0" title="全局快捷键">
              <div
                v-for="shortcut in filteredShortcuts"
                :key="shortcut.id"
                class="flex items-center justify-between gap-4 px-4 py-3 transition-colors duration-150 hover:bg-[var(--z-surface-hover)]"
              >
                <div class="flex min-w-0 flex-1 items-center gap-3.5">
                  <ZKbd
                    class="h-auto shrink-0 px-2.5 py-1 text-[12px] font-semibold text-[var(--z-fg)]"
                  >
                    {{ displayShortcut(shortcut.shortcut) }}
                  </ZKbd>
                  <div class="min-w-0 truncate text-[13px] text-[var(--z-fg-secondary)]">
                    {{ shortcut.target }}
                  </div>
                </div>

                <div class="flex shrink-0 items-center gap-1">
                  <!-- 自动复制开关（仅全局快捷键） -->
                  <ZTooltip
                    :content="(shortcut.autoCopy ?? false) ? '已启用自动复制' : '已禁用自动复制'"
                  >
                    <div
                      class="mr-2 inline-flex shrink-0 items-center gap-2 border-r border-solid border-[var(--z-divider)] pr-2.5"
                    >
                      <span class="whitespace-nowrap text-[12px] text-[var(--z-fg-secondary)]">
                        自动复制
                      </span>
                      <ZSwitch
                        :model-value="shortcut.autoCopy ?? false"
                        size="sm"
                        aria-label="自动复制"
                        @change="handleAutoCopyToggle(shortcut, $event)"
                      />
                    </div>
                  </ZTooltip>

                  <ZTooltip content="编辑" :wrap-trigger="isDeleting">
                    <ZButton
                      variant="icon"
                      aria-label="编辑"
                      :disabled="isDeleting"
                      @click="handleEdit(shortcut)"
                    >
                      <ZIcon name="settings" :size="14" />
                    </ZButton>
                  </ZTooltip>
                  <ZTooltip content="删除" :wrap-trigger="isDeleting">
                    <ZButton
                      variant="icon"
                      class="hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
                      aria-label="删除"
                      :disabled="isDeleting"
                      @click="handleDelete(shortcut.id)"
                    >
                      <ZIcon name="trash" :size="14" />
                    </ZButton>
                  </ZTooltip>
                </div>
              </div>
            </ZSettingGroup>

            <ZEmpty
              v-if="!loading && currentShortcuts.length === 0"
              :icon="Keyboard"
              title="暂无全局快捷键"
              description="点击右上角“添加快捷键”来创建你的第一个全局快捷键"
              class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
            />

            <ZEmpty
              v-else-if="!loading && filteredShortcuts.length === 0"
              :icon="Search"
              title="未找到匹配的快捷键"
              description="换个关键词试试"
              class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
            />
          </template>
        </div>
      </ZPageShell>
    </Transition>

    <Transition name="command-editor-slide">
      <!-- 快捷键编辑面板 -->
      <ShortcutEditor
        v-if="showShortcutEditor"
        :editing-shortcut="editingShortcut"
        :prefill-target="prefillTarget"
        :target-options="shortcutTargetOptions"
        :is-app-shortcut="activeTab === 'app'"
        @back="closeEditor"
        @save="handleSave"
      />
    </Transition>

    <Transition name="command-editor-slide">
      <!-- 超级面板添加内容面板 -->
      <SuperPanelPicker
        v-if="superPanelPickerOpen"
        :pinned-keys="superPanelPinnedKeys"
        :folders="superPanelFolders"
        :initial-container-key="superPanelPickerContainerKey"
        @back="closeSuperPanelPicker"
        @added="handleSuperPanelAdded"
      />
    </Transition>

    <Transition name="command-editor-slide" @after-enter="handleAliasDialogAfterEnter">
      <!-- alias 编辑面板 -->
      <AliasMappingDialog
        v-if="showAliasEditor"
        ref="aliasDialogRef"
        v-model:visible="aliasDialogVisible"
        :initial-state="aliasDialogState"
        :target-options="aliasTargetOptions"
        :saving="aliasSaving"
        @save="handleSaveAliasDialog"
        @cancel="closeAliasDialog"
      />
    </Transition>
  </div>
</template>
