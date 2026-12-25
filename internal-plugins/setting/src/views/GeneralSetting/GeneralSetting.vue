<script setup lang="ts">
import {
  ZButton,
  ZColorPicker,
  ZDropdown,
  ZIcon,
  ZInput,
  ZPageShell,
  ZRadioGroup,
  ZSelect,
  ZSettingGroup,
  ZSettingRow,
  ZSlider,
  ZSwitch,
  ZTooltip,
  useColorScheme,
  type ZDropdownItem,
  type ZRadioOption,
  type ZRadioValue
} from '@ui'
import {
  PRIMARY_COLOR_PALETTE,
  applyCustomColor,
  applyPrimaryColor,
  resolvePrimaryColorHex
} from '@ui/utils/theme'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  DEFAULT_AVATAR,
  DEFAULT_PLACEHOLDER,
  type AutoBackToSearchOption,
  type AutoClearOption,
  type AutoPasteOption,
  type MouseButtonType,
  type PrimaryColor,
  type TerminalType,
  type ThemeType,
  type WindowPositionStrategy
} from '@/constants'
import { HotkeyInput, useToast } from '@/components'
import {
  DEFAULT_SEARCH_WALLPAPER_BLUR,
  DEFAULT_SEARCH_WALLPAPER_OPACITY,
  normalizeSearchWallpaperConfig,
  type SearchWallpaperConfig
} from '@shared/searchWallpaper'

import {
  DEFAULT_MAIN_WINDOW_SLEEP_SECONDS,
  normalizeMainWindowSleepSeconds
} from '@shared/mainWindowSleep'
import {
  MAX_PLUGIN_CLOSE_DELAY_MS,
  normalizePluginCloseDelay,
  PLUGIN_CLOSE_DELAY_UNIT_MS
} from '@shared/pluginCloseDelay'
import {
  getDefaultWindowBackground,
  normalizeWindowBackground,
  type WindowBackground
} from '@shared/windowBackground'
import {
  MAX_WINDOW_BLUR_RADIUS,
  MIN_WINDOW_BLUR_RADIUS,
  normalizeWindowBlurSettings
} from '@shared/windowBlur'

const { success, error, info } = useToast()
const { isDark } = useColorScheme()

// Dropdown 选项数据
const themeOptions = [
  { label: '跟随系统', value: 'system' },
  { label: '明亮', value: 'light' },
  { label: '暗黑', value: 'dark' }
]

const autoPasteOptions = [
  { label: '关闭', value: 'off' },
  { label: '1秒内', value: '1s' },
  { label: '3秒内', value: '3s' },
  { label: '5秒内', value: '5s' },
  { label: '10秒内', value: '10s' }
]

const autoClearOptions = [
  { label: '立即', value: 'immediately' },
  { label: '1分钟', value: '1m' },
  { label: '2分钟', value: '2m' },
  { label: '3分钟', value: '3m' },
  { label: '5分钟', value: '5m' },
  { label: '10分钟', value: '10m' },
  { label: '从不', value: 'never' }
]

const autoBackToSearchOptions = [
  { label: '立即', value: 'immediately' },
  { label: '30秒', value: '30s' },
  { label: '1分钟', value: '1m' },
  { label: '3分钟', value: '3m' },
  { label: '5分钟', value: '5m' },
  { label: '10分钟', value: '10m' },
  { label: '从不', value: 'never' }
]

const windowPositionStrategyOptions = [
  { label: '记住上次位置', value: 'remember' },
  { label: '鼠标屏居中', value: 'cursor' },
  { label: '主屏居中', value: 'primary' },
  { label: '上次活动屏居中', value: 'lastActive' }
]

const recentRowsOptions = [
  { label: '1行', value: 1 },
  { label: '2行', value: 2 },
  { label: '3行', value: 3 },
  { label: '4行', value: 4 }
]

const pinnedRowsOptions = [
  { label: '1行', value: 1 },
  { label: '2行', value: 2 },
  { label: '3行', value: 3 },
  { label: '4行', value: 4 }
]

const searchModeOptions = [
  { label: '聚合模式', value: 'aggregate' },
  { label: '列表模式', value: 'list' }
]

const tabKeyFunctionOptions = [
  { label: '切换选中', value: 'navigate' },
  { label: '目标指令', value: 'target-command' }
]

const devToolsModeOptions = [
  { label: '独立窗口', value: 'detach' },
  { label: '靠右', value: 'right' },
  { label: '靠下', value: 'bottom' },
  { label: '独立窗口（可停靠）', value: 'undocked' }
]

const superPanelMouseButtonOptions = [
  { label: '按下鼠标中键', value: 'middle' },
  { label: '长按鼠标中键', value: 'middle-long' },
  { label: '长按鼠标右键', value: 'right-long' },
  { label: '按下鼠标后退键', value: 'back' },
  { label: '长按鼠标后退键', value: 'back-long' },
  { label: '按下鼠标前进键', value: 'forward' },
  { label: '长按鼠标前进键', value: 'forward-long' }
]

// 当前平台（与 window.ztools.getPlatform 返回类型保持一致）
const platform = ref<'darwin' | 'win32' | 'linux'>('darwin')

// 终端打开设置
const terminal = ref<TerminalType>('default')
const terminalCustomCommand = ref('')

// 终端预设选项（按平台；仅 UI 标签，启动逻辑在主进程 terminalLauncher）
const terminalOptions = computed(() => {
  if (platform.value === 'win32') {
    return [
      { label: '系统默认', value: 'default' },
      { label: 'Windows Terminal', value: 'wt' },
      { label: 'PowerShell', value: 'powershell' },
      { label: 'CMD', value: 'cmd' },
      { label: '自定义', value: 'custom' }
    ]
  }
  if (platform.value === 'linux') {
    return [
      { label: '系统默认', value: 'default' },
      { label: 'GNOME Terminal', value: 'gnome-terminal' },
      { label: 'Konsole', value: 'konsole' },
      { label: 'XTerm', value: 'xterm' },
      { label: '自定义', value: 'custom' }
    ]
  }
  return [
    { label: '系统默认 (Terminal)', value: 'default' },
    { label: 'Ghostty', value: 'ghostty' },
    { label: 'iTerm2', value: 'iterm2' },
    { label: '自定义', value: 'custom' }
  ]
})

// 默认快捷键（根据平台区分文案）
const defaultHotkey = computed(() => {
  return platform.value === 'win32' ? 'Alt+Z' : 'Option+Z'
})

// 快捷键预设选项（根据平台）
const hotkeyPresets = computed(() => {
  if (platform.value === 'win32') {
    return [
      { label: 'Alt + Space', value: 'Alt+Space' },
      { label: 'Ctrl + Space', value: 'Ctrl+Space' }
    ]
  }
  return [
    { label: 'Command + Space', value: 'Command+Space' },
    { label: 'Option + Space', value: 'Option+Space' }
  ]
})

const hotkeyQuickActionItems = computed<ZDropdownItem[]>(() => [
  ...hotkeyPresets.value.map((preset) => ({
    key: `preset:${preset.value}`,
    label: preset.label,
    mono: true,
    shortcut: hotkey.value === preset.value ? '当前' : undefined
  })),
  {
    key: 'reset',
    label: `重置为默认`,
    shortcut: defaultHotkey.value,
    separatorBefore: true
  }
])

const settingsLoaded = ref(false)

// 本地状态（替代 windowStore）
const theme = ref<ThemeType>('system')
const primaryColor = ref<PrimaryColor>('green')
const placeholder = ref(DEFAULT_PLACEHOLDER)
const avatar = ref(DEFAULT_AVATAR)
const autoPaste = ref<AutoPasteOption>('3s')
const autoClear = ref<AutoClearOption>('immediately')
const autoBackToSearch = ref<AutoBackToSearchOption>('never')
const hideMainWindowOnPluginEsc = ref(false)
const windowPositionStrategy = ref<WindowPositionStrategy>('remember')
const showRecentInSearch = ref(true)
const showMatchRecommendation = ref(true)
const localAppSearch = ref(true)
const recentRows = ref(2)
const pinnedRows = ref(2)
const searchMode = ref<'aggregate' | 'list'>('aggregate')
const clipboardRetentionDays = ref(180)

const availableAutoBackToSearchOptions = computed(() =>
  hideMainWindowOnPluginEsc.value
    ? autoBackToSearchOptions.filter((option) => option.value === 'immediately')
    : autoBackToSearchOptions
)

// Tab 键目标指令
const tabTargetCommand = ref('')
const tabKeyFunction = ref<'navigate' | 'target-command'>('navigate')

// 空格打开指令
const spaceOpenCommand = ref(false)

// 悬浮球双击目标指令
const floatingBallDoubleClickCommand = ref('')

// 超级面板设置
const superPanelEnabled = ref(false)
const superPanelMouseButton = ref<MouseButtonType>('middle')
const superPanelLongPressMs = ref(500)
const superPanelBlockedApps = ref<Array<{ app: string; bundleId?: string; label?: string }>>([])

const router = useRouter()

// 跳转到提供商页面的翻译 tab（翻译能力已迁移）
function goToTranslationProviders(): void {
  router.push({ name: 'Providers', query: { tab: 'translation' } })
}

// 唤醒黑名单
const wakeupBlacklist = ref<Array<{ app: string; bundleId?: string; label?: string }>>([])

// 全屏模式下忽略热键
const ignoreHotkeysOnFullscreen = ref(false)

// 超级面板翻译设置（开关已迁移到「提供商 → 翻译」，这里仅保留字段以兼容历史持久化数据）
const superPanelTranslateEnabled = ref(false)
// 超级面板触发模式（计算属性）
const superPanelTriggerMode = computed({
  get: () => {
    // 右键特殊处理，如果配置是右键，强制显示为长按右键
    if (superPanelMouseButton.value === 'right') {
      return 'right-long'
    }
    // 如果长按时间大于0，显示为长按模式
    if (superPanelLongPressMs.value > 0) {
      return `${superPanelMouseButton.value}-long`
    }
    // 否则显示为短按模式
    return superPanelMouseButton.value
  },
  set: () => {
    // 这里的 setter 主要用于 v-model 绑定，实际更新逻辑在 handleSuperPanelTriggerModeChange 中
  }
})

// 实际快捷键字符串
const hotkey = ref('')

// 不透明度设置
const opacity = ref(1)

// 主窗口紧凑顶部栏设置
const compactMainWindowHeader = ref(false)
const mainWindowSleepEnabled = ref(false)
const mainWindowSleepSeconds = ref(DEFAULT_MAIN_WINDOW_SLEEP_SECONDS)
const pluginCloseDelay = ref(normalizePluginCloseDelay(undefined))
const pluginCloseDelayUnitOptions = [
  { value: 'seconds', label: '秒' },
  { value: 'minutes', label: '分钟' }
]
const pluginCloseDelayMax = computed(() =>
  Math.floor(MAX_PLUGIN_CLOSE_DELAY_MS / PLUGIN_CLOSE_DELAY_UNIT_MS[pluginCloseDelay.value.unit])
)

/**
 * 校验并保存用户提交的回收延时。
 * @param event 数值输入框的变更事件。
 * @returns 保存完成后结束的 Promise。
 */
async function changeMainWindowSleepSeconds(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  // 保留上一次有效值，避免空输入、零或小数触发立即销毁。
  if (!input.validity.valid || !Number.isSafeInteger(input.valueAsNumber)) {
    input.value = String(mainWindowSleepSeconds.value)
    error('请输入大于 0 的整数秒数')
    return
  }
  mainWindowSleepSeconds.value = input.valueAsNumber
  await saveSettings()
}

/**
 * 保存输入的插件关闭时长，输入无效时恢复上次保存的数值。
 * @param event 数值输入框提交的变更事件。
 * @returns 保存完成后结束的 Promise。
 */
async function changePluginCloseDelayValue(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  // 使用同一时长上限，避免数值在主进程中被转换为无效定时器。
  if (!input.validity.valid || !Number.isSafeInteger(input.valueAsNumber)) {
    input.value = String(pluginCloseDelay.value.value)
    error(`请输入 0 到 ${pluginCloseDelayMax.value} 之间的整数`)
    return
  }
  pluginCloseDelay.value.value = input.valueAsNumber
  await saveSettings()
}

/**
 * 切换时长单位，并约束数值在该单位允许的范围内。
 * @param unit 下拉框选择的单位。
 * @returns 保存完成后结束的 Promise。
 */
async function changePluginCloseDelayUnit(unit: string | number): Promise<void> {
  if (unit !== 'seconds' && unit !== 'minutes') return
  pluginCloseDelay.value.unit = unit
  // 更长的单位可能使当前数值超过可调度的最大时长。
  pluginCloseDelay.value.value = Math.min(pluginCloseDelay.value.value, pluginCloseDelayMax.value)
  await saveSettings()
}

// 插件默认高度设置
const windowDefaultHeight = ref(541)

// 托盘图标显示设置
const showTrayIcon = ref(true)

// 悬浮球设置
const floatingBallEnabled = ref(false)
const floatingBallLetter = ref('Z')
let floatingBallEnabledUpdates = 0
let stopFloatingBallEnabledListener: (() => void) | undefined

// 开机启动设置
const launchAtLogin = ref(false)

// 开发者工具位置
const devToolsMode = ref<'right' | 'bottom' | 'undocked' | 'detach'>('detach')

// 关闭 GPU 加速（兜底方案，修改后需重启生效）
const disableGpuAcceleration = ref(false)
const savingGpuAcceleration = ref(false)

// 代理设置
const proxyEnabled = ref(false)
const proxyUrl = ref('')

const windowBackgroundDefaults = ref(getDefaultWindowBackground(platform.value))
const windowBackground = ref({ ...windowBackgroundDefaults.value })
// Linux 毛玻璃：是否启用截屏模糊，以及模糊强度（CSS px）。
const windowBlurEnabled = ref(true)
const windowBlurRadius = ref(18)
const windowBackgroundOptions = [
  { mode: 'light', label: '明亮模式窗口背景色' },
  { mode: 'dark', label: '暗黑模式窗口背景色' }
] as const
let previewedWindowBackgroundMode: keyof WindowBackground | null = null
// 主搜索窗口壁纸保存宿主管理的本地副本，用户原始文件保持不变
const searchWallpaper = ref<SearchWallpaperConfig | null>(null)
const searchWallpaperPreviewFailed = ref(false)
const searchWallpaperFileName = computed(() => {
  const wallpaperPath = searchWallpaper.value?.path
  if (!wallpaperPath) return ''
  return wallpaperPath.split(/[\\/]/).pop() || wallpaperPath
})

// 自定义主题色跨窗取色器及其锚点容器引用
const themeColorGroupEl = ref<HTMLElement | null>(null)
const customColorPicker = ref<InstanceType<typeof ZColorPicker> | null>(null)
const CUSTOM_THEME_COLOR_PRESETS = [
  '#db2777',
  '#2563eb',
  '#059669',
  '#7c3aed',
  '#ea580c',
  '#dc2626',
  '#0891b2',
  '#ca8a04'
]

// 自动检查更新（保留用于设置持久化）
const autoCheckUpdate = ref(true)

// 主题色选项元数据（实际色块随当前明暗模式读取共享色表，确保勾选图标高对比度）
const PRESET_THEME_COLORS = [
  { label: '翡翠绿', value: 'green' },
  { label: '天空蓝', value: 'blue' },
  { label: '罗兰紫', value: 'purple' },
  { label: '活力橙', value: 'orange' },
  { label: '宝石红', value: 'red' }
] as const

const themeColors = computed(() => {
  // 按当前明暗主题取用对应色阶，使暗色模式下深色对勾与亮色色块保持清晰对比。
  const palette = PRIMARY_COLOR_PALETTE[isDark.value ? 'dark' : 'light']
  return PRESET_THEME_COLORS.map((item) => ({
    ...item,
    hex: palette[item.value]
  }))
})

// 自定义颜色
const customColor = ref('#db2777')
const customColorSwatch = computed(() =>
  resolvePrimaryColorHex('custom', customColor.value, isDark.value)
)

const themeColorOptions = computed<ZRadioOption[]>(() => [
  ...themeColors.value.map((color) => ({
    value: color.value,
    label: color.label,
    tooltip: color.label,
    swatch: color.hex,
    ariaLabel: `主题色：${color.label}`
  })),
  {
    value: 'custom',
    label: '自定义',
    tooltip: '自定义',
    swatch: primaryColor.value === 'custom' ? customColorSwatch.value : undefined,
    ariaLabel: '自定义主题色',
    class: 'custom-color-option'
  }
])

// 头像默认值
const defaultAvatar = DEFAULT_AVATAR

// 搜索框提示文字默认值
const defaultPlaceholder = DEFAULT_PLACEHOLDER

// 处理快捷键变化
async function handleHotkeyChange(newHotkey: string): Promise<void> {
  const previousHotkey = hotkey.value
  try {
    // 调用 IPC 更新全局快捷键
    const result = await window.ztools.internal.updateShortcut(newHotkey)
    if (result.success) {
      // 保存到数据库
      await saveSettings()
      console.log('新快捷键设置成功:', hotkey.value)
    } else {
      // 设置失败（被占用等），还原为之前的快捷键
      hotkey.value = previousHotkey
      error(`快捷键设置失败: ${result.error || '未知错误'}`)
    }
  } catch (err: any) {
    hotkey.value = previousHotkey
    console.error('设置快捷键失败:', err)
    error(`设置快捷键失败: ${err.message || '未知错误'}`)
  }
}

// 应用快捷键预设
async function applyHotkeyPreset(preset: string): Promise<void> {
  const previousHotkey = hotkey.value
  try {
    const result = await window.ztools.internal.updateShortcut(preset)
    if (result.success) {
      hotkey.value = preset
      await saveSettings()
      console.log('快捷键预设已应用:', preset)
    } else {
      hotkey.value = previousHotkey
      error(`快捷键设置失败: ${result.error || '未知错误'}`)
    }
  } catch (err: any) {
    hotkey.value = previousHotkey
    console.error('应用快捷键预设失败:', err)
    error(`应用快捷键预设失败: ${err.message || '未知错误'}`)
  }
}

// 重置快捷键
async function resetHotkey(): Promise<void> {
  try {
    const result = await window.ztools.internal.updateShortcut(defaultHotkey.value)
    if (result.success) {
      hotkey.value = defaultHotkey.value
      await saveSettings()
      console.log('重置快捷键成功:', hotkey.value)
    } else {
      error(`重置快捷键失败: ${result.error || '未知错误'}`)
    }
  } catch (err: any) {
    console.error('重置快捷键失败:', err)
    error(`重置快捷键失败: ${err.message || '未知错误'}`)
  }
}

/**
 * 处理呼出快捷键快捷菜单项选择（应用预设或恢复默认）。
 *
 * @param key 选中的菜单项键值。
 * @returns 快捷键更新和保存完成后结束的 Promise。
 */
async function handleHotkeyQuickActionSelect(key: string): Promise<void> {
  // 重置分支直接恢复当前平台默认快捷键。
  if (key === 'reset') {
    await resetHotkey()
    return
  }
  // 预设分支提取快捷键字符串并立即应用。
  if (key.startsWith('preset:')) {
    await applyHotkeyPreset(key.slice('preset:'.length))
  }
}

// 处理不透明度变化
async function handleOpacityChange(): Promise<void> {
  try {
    await window.ztools.internal.setWindowOpacity(opacity.value)
    // 保存到数据库
    await saveSettings()
  } catch (error) {
    console.error('设置窗口不透明度失败:', error)
  }
}

/**
 * 保存主窗口顶部栏密度，并立即同步到宿主运行时。
 * @returns 设置保存和运行时更新完成后结束的 Promise。
 */
async function handleCompactMainWindowHeaderChange(): Promise<void> {
  try {
    // 先持久化用户选择，确保后续启动直接使用相同布局。
    await saveSettings()
    const result = await window.ztools.internal.setCompactMainWindowHeader(
      compactMainWindowHeader.value
    )
    if (!result.success) {
      throw new Error(result.error || '主窗口布局更新失败')
    }
  } catch (error) {
    console.error('设置主窗口紧凑顶部栏失败:', error)
  }
}

// 处理窗口默认高度变化
async function handleWindowDefaultHeightChange(): Promise<void> {
  try {
    // 验证输入值
    if (!windowDefaultHeight.value || windowDefaultHeight.value < 200) {
      windowDefaultHeight.value = 541
    }
    await saveSettings()
    // 通知主进程更新
    await window.ztools.internal.setWindowDefaultHeight(windowDefaultHeight.value)
    console.log('插件默认高度已更新:', windowDefaultHeight.value)
  } catch (error) {
    console.error('设置插件默认高度失败:', error)
  }
}

// 重置窗口默认高度
async function resetWindowDefaultHeight(): Promise<void> {
  try {
    windowDefaultHeight.value = 541
    await saveSettings()
    await window.ztools.internal.setWindowDefaultHeight(541)
    console.log('插件默认高度已重置')
  } catch (error) {
    console.error('重置插件默认高度失败:', error)
  }
}

// 处理剪贴板历史保存天数变化
async function handleClipboardRetentionDaysChange(): Promise<void> {
  try {
    if (!clipboardRetentionDays.value || clipboardRetentionDays.value < 1) {
      clipboardRetentionDays.value = 180
    }
    await saveSettings()
    // 通知主进程更新剪贴板配置
    await window.ztools.internal.updateClipboardConfig({
      retentionDays: clipboardRetentionDays.value
    })
    console.log('剪贴板历史保存天数已更新:', clipboardRetentionDays.value)
  } catch (error) {
    console.error('保存剪贴板历史保存天数失败:', error)
  }
}

// 重置剪贴板历史保存天数
async function resetClipboardRetentionDays(): Promise<void> {
  try {
    clipboardRetentionDays.value = 180
    await handleClipboardRetentionDaysChange()
  } catch (error) {
    console.error('重置剪贴板历史保存天数失败:', error)
  }
}

// 处理 placeholder 变化
async function handlePlaceholderChange(): Promise<void> {
  try {
    // 如果为空，恢复默认值
    if (!placeholder.value.trim()) {
      placeholder.value = defaultPlaceholder
    }
    // 保存到数据库
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updatePlaceholder(placeholder.value)
    console.log('搜索框提示文字已更新:', placeholder.value)
  } catch (error) {
    console.error('保存搜索框提示文字失败:', error)
  }
}

// 重置搜索框提示文字
async function handleResetPlaceholder(): Promise<void> {
  try {
    placeholder.value = defaultPlaceholder
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updatePlaceholder(placeholder.value)
    console.log('搜索框提示文字已重置')
  } catch (error) {
    console.error('重置搜索框提示文字失败:', error)
  }
}

// 选择头像
async function handleSelectAvatar(): Promise<void> {
  try {
    const result = await window.ztools.internal.selectAvatar()
    if (result.success && result.path) {
      avatar.value = result.path
      await saveSettings()
      // 通知主渲染进程更新
      await window.ztools.internal.updateAvatar(avatar.value)
      console.log('头像已更新:', avatar.value)
    } else if (result.error) {
      console.error('选择头像失败:', result.error)
    }
  } catch (error) {
    console.error('选择头像失败:', error)
  }
}

// 重置头像
async function handleResetAvatar(): Promise<void> {
  try {
    avatar.value = defaultAvatar
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateAvatar(avatar.value)
    console.log('头像已重置')
  } catch (error) {
    console.error('重置头像失败:', error)
  }
}

// 处理自动粘贴配置变化
async function handleAutoPasteChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateAutoPaste(autoPaste.value)
    console.log('自动粘贴配置已更新:', autoPaste.value)
  } catch (error) {
    console.error('保存自动粘贴配置失败:', error)
  }
}

// 处理自动清空配置变化
async function handleAutoClearChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateAutoClear(autoClear.value)
    console.log('自动清空配置已更新:', autoClear.value)
  } catch (error) {
    console.error('保存自动清空配置失败:', error)
  }
}

/**
 * 保存自动返回搜索配置；插件 ESC 直接隐藏启用时强制保持立即返回。
 * @returns 设置保存和运行时更新完成后结束的 Promise。
 */
async function handleAutoBackToSearchChange(): Promise<void> {
  try {
    // 直接隐藏依赖立即返回，防止下次呼出时仍停留在插件页面。
    if (hideMainWindowOnPluginEsc.value) {
      autoBackToSearch.value = 'immediately'
    }
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateAutoBackToSearch(autoBackToSearch.value)
    console.log('自动返回搜索配置已更新:', autoBackToSearch.value)
  } catch (error) {
    console.error('保存自动返回搜索配置失败:', error)
  }
}

/**
 * 保存插件内 ESC 行为，并在启用时同步锁定立即返回搜索。
 * @returns 设置保存和运行时更新完成后结束的 Promise。
 */
async function handleHideMainWindowOnPluginEscChange(): Promise<void> {
  try {
    // 先收敛关联配置，再一次性持久化，避免两个字段短暂不一致。
    if (hideMainWindowOnPluginEsc.value) {
      autoBackToSearch.value = 'immediately'
    }
    await saveSettings()
    const result = await window.ztools.internal.updateHideMainWindowOnPluginEsc(
      hideMainWindowOnPluginEsc.value
    )
    if (!result.success) {
      throw new Error(result.error || '插件 ESC 行为更新失败')
    }
  } catch (error) {
    console.error('保存插件 ESC 行为失败:', error)
  }
}

// 处理窗口呼出位置策略变化
async function handleWindowPositionStrategyChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateWindowPositionStrategy(windowPositionStrategy.value)
    console.log('窗口呼出位置策略已更新:', windowPositionStrategy.value)
  } catch (error) {
    console.error('保存窗口呼出位置策略失败:', error)
  }
}

// 处理主题变化
async function handleThemeChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.setTheme(theme.value)
    console.log('主题配置已更新:', theme.value)
  } catch (error) {
    console.error('更新主题配置失败:', error)
  }
}

// 处理显示最近使用配置变化
async function handleShowRecentInSearchChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateShowRecentInSearch(showRecentInSearch.value)
    console.log('显示最近使用配置已更新:', showRecentInSearch.value)
  } catch (error) {
    console.error('保存显示最近使用配置失败:', error)
  }
}

// 处理匹配推荐配置变化
async function handleShowMatchRecommendationChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateMatchRecommendation(showMatchRecommendation.value)
    console.log('匹配推荐配置已更新:', showMatchRecommendation.value)
  } catch (error) {
    console.error('保存匹配推荐配置失败:', error)
  }
}

// 处理本地应用搜索配置变化
async function handleLocalAppSearchChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateLocalAppSearch(localAppSearch.value)
    console.log('本地应用搜索配置已更新:', localAppSearch.value)
  } catch (error) {
    console.error('保存本地应用搜索配置失败:', error)
  }
}

// 处理最近使用行数变化
async function handleRecentRowsChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateRecentRows(recentRows.value)
    console.log('最近使用行数已更新:', recentRows.value)
  } catch (error) {
    console.error('保存最近使用行数配置失败:', error)
  }
}

// 处理固定栏行数变化
async function handlePinnedRowsChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updatePinnedRows(pinnedRows.value)
    console.log('固定栏行数已更新:', pinnedRows.value)
  } catch (error) {
    console.error('保存固定栏行数配置失败:', error)
  }
}

// 处理搜索框模式变化
async function handleSearchModeChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateSearchMode(searchMode.value)
    console.log('搜索框模式已更新:', searchMode.value)
  } catch (error) {
    console.error('保存搜索框模式配置失败:', error)
  }
}

// 处理空格打开指令变化
async function handleSpaceOpenCommandChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateSpaceOpenCommand(spaceOpenCommand.value)
    console.log('空格打开指令已更新:', spaceOpenCommand.value)
  } catch (error) {
    console.error('保存空格打开指令失败:', error)
  }
}

// 处理 Tab 键目标指令变化
async function handleTabTargetChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateTabTarget(tabTargetCommand.value)
    console.log('Tab 键目标指令已更新:', tabTargetCommand.value)
  } catch (error) {
    console.error('保存 Tab 键目标指令失败:', error)
  }
}

// 处理 Tab 键功能变化
async function handleTabKeyFunctionChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateTabKeyFunction(tabKeyFunction.value)
    console.log('Tab 键功能已更新:', tabKeyFunction.value)
  } catch (error) {
    console.error('保存 Tab 键功能失败:', error)
  }
}

// 清除 Tab 键目标指令
async function handleClearTabTarget(): Promise<void> {
  try {
    tabTargetCommand.value = ''
    await saveSettings()
    await window.ztools.internal.updateTabTarget('')
    console.log('Tab 键目标指令已清除')
  } catch (error) {
    console.error('清除 Tab 键目标指令失败:', error)
  }
}

// 应用 Tab 键目标指令预设
async function applyTabTargetPreset(preset: string): Promise<void> {
  try {
    tabTargetCommand.value = preset
    await saveSettings()
    await window.ztools.internal.updateTabTarget(preset)
    console.log('Tab 键目标指令预设已应用:', preset)
  } catch (err) {
    console.error('应用 Tab 键目标指令预设失败:', err)
  }
}

// 处理悬浮球双击目标指令变化
async function handleFloatingBallDoubleClickChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updateFloatingBallDoubleClickCommand(
      floatingBallDoubleClickCommand.value
    )
    console.log('悬浮球双击目标指令已更新:', floatingBallDoubleClickCommand.value)
  } catch (error) {
    console.error('保存悬浮球双击目标指令失败:', error)
  }
}

// 清除悬浮球双击目标指令
async function handleClearFloatingBallDoubleClick(): Promise<void> {
  try {
    floatingBallDoubleClickCommand.value = ''
    await saveSettings()
    await window.ztools.internal.updateFloatingBallDoubleClickCommand('')
    console.log('悬浮球双击目标指令已清除')
  } catch (error) {
    console.error('清除悬浮球双击目标指令失败:', error)
  }
}

// 处理超级面板开关变化
async function handleSuperPanelEnabledChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateSuperPanelConfig({
      enabled: superPanelEnabled.value,
      mouseButton: superPanelMouseButton.value,
      longPressMs: superPanelLongPressMs.value
    })
    console.log('超级面板开关已更新:', superPanelEnabled.value)
  } catch (err) {
    console.error('更新超级面板开关失败:', err)
  }
}

// 处理超级面板触发模式变化
async function handleSuperPanelTriggerModeChange(mode: string | number): Promise<void> {
  try {
    const triggerMode = String(mode)
    let mouseButton: MouseButtonType
    let longPressMs: number

    if (triggerMode.endsWith('-long')) {
      // 长按模式
      mouseButton = triggerMode.replace('-long', '') as MouseButtonType
      // 如果之前的长按时间太短或为0，设置为默认200ms
      longPressMs =
        superPanelLongPressMs.value && superPanelLongPressMs.value >= 200
          ? superPanelLongPressMs.value
          : 200
    } else {
      // 短按模式
      mouseButton = triggerMode as MouseButtonType
      longPressMs = 0
    }

    // 更新本地状态
    superPanelMouseButton.value = mouseButton
    superPanelLongPressMs.value = longPressMs

    await saveSettings()
    await window.ztools.internal.updateSuperPanelConfig({
      enabled: superPanelEnabled.value,
      mouseButton: superPanelMouseButton.value,
      longPressMs: superPanelLongPressMs.value
    })
    console.log('超级面板触发模式已更新:', triggerMode)
  } catch (err) {
    console.error('更新超级面板触发模式失败:', err)
  }
}

// 处理超级面板长按响应时间变化
async function handleSuperPanelLongPressMsChange(): Promise<void> {
  try {
    if (!superPanelLongPressMs.value || superPanelLongPressMs.value < 200) {
      superPanelLongPressMs.value = 200
    }
    if (superPanelLongPressMs.value > 3000) {
      superPanelLongPressMs.value = 3000
    }
    await saveSettings()
    await window.ztools.internal.updateSuperPanelConfig({
      enabled: superPanelEnabled.value,
      mouseButton: superPanelMouseButton.value,
      longPressMs: superPanelLongPressMs.value
    })
    console.log('超级面板长按响应时间已更新:', superPanelLongPressMs.value)
  } catch (err) {
    console.error('更新超级面板长按响应时间失败:', err)
  }
}

// 添加屏蔽应用（获取当前窗口）
async function handleAddBlockedApp(): Promise<void> {
  try {
    console.log('[Setting] handleAddBlockedApp 开始')
    const windowInfo = await window.ztools.internal.getCurrentWindowInfo()
    console.log('[Setting] getCurrentWindowInfo 返回:', JSON.stringify(windowInfo))
    if (!windowInfo) {
      error('无法获取当前窗口信息')
      return
    }

    // 去重检查
    const exists = superPanelBlockedApps.value.some(
      (item) => item.app.toLowerCase() === windowInfo.app.toLowerCase()
    )
    if (exists) {
      info('该应用已在屏蔽列表中')
      return
    }

    // 生成显示名称：去掉 .exe / .app 后缀
    const label = windowInfo.app.replace(/\.(exe|app)$/i, '')

    superPanelBlockedApps.value.push({
      app: windowInfo.app,
      bundleId: windowInfo.bundleId,
      label
    })

    console.log(
      '[Setting] saveSettings 前, blockedApps:',
      JSON.stringify(superPanelBlockedApps.value)
    )
    await saveSettings()
    console.log('[Setting] saveSettings 完成, 开始调用 updateSuperPanelBlockedApps')
    await window.ztools.internal.updateSuperPanelBlockedApps(
      superPanelBlockedApps.value.map((item) => ({ ...item }))
    )
    console.log('[Setting] updateSuperPanelBlockedApps 完成')
  } catch (err) {
    console.error('添加屏蔽应用失败:', err)
  }
}

// 移除屏蔽应用
async function handleRemoveBlockedApp(index: number): Promise<void> {
  try {
    superPanelBlockedApps.value.splice(index, 1)
    await saveSettings()
    await window.ztools.internal.updateSuperPanelBlockedApps(
      superPanelBlockedApps.value.map((item) => ({ ...item }))
    )
  } catch (err) {
    console.error('移除屏蔽应用失败:', err)
  }
}

// 添加到唤醒黑名单
async function handleAddWakeupBlacklistApp(): Promise<void> {
  try {
    const windowInfo = await window.ztools.internal.getCurrentWindowInfo()
    if (!windowInfo) {
      error('无法获取当前窗口信息')
      return
    }

    const isDuplicate =
      platform.value === 'darwin' && windowInfo.bundleId
        ? wakeupBlacklist.value.some((item) => item.bundleId === windowInfo.bundleId)
        : wakeupBlacklist.value.some(
            (item) => item.app.toLowerCase() === windowInfo.app.toLowerCase()
          )

    if (isDuplicate) {
      info('该应用已在唤醒黑名单中')
      return
    }

    const label = windowInfo.app.replace(/\.(exe|app)$/i, '')
    wakeupBlacklist.value.push({
      app: windowInfo.app,
      bundleId: windowInfo.bundleId,
      label
    })

    await saveSettings()
    await window.ztools.internal.updateWakeupBlacklist(
      wakeupBlacklist.value.map((item) => ({ ...item }))
    )
  } catch (err) {
    console.error('添加唤醒黑名单失败:', err)
  }
}

// 移除唤醒黑名单应用
async function handleRemoveWakeupBlacklistApp(index: number): Promise<void> {
  try {
    wakeupBlacklist.value.splice(index, 1)
    await saveSettings()
    await window.ztools.internal.updateWakeupBlacklist(
      wakeupBlacklist.value.map((item) => ({ ...item }))
    )
  } catch (err) {
    console.error('移除唤醒黑名单失败:', err)
  }
}

// 全屏模式下忽略热键
async function handleIgnoreHotkeysOnFullscreenChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.setIgnoreHotkeysOnFullscreen(ignoreHotkeysOnFullscreen.value)
  } catch (err) {
    console.error('更新全屏忽略热键设置失败:', err)
  }
}

// 处理主题色变化
async function handlePrimaryColorChange(color: string): Promise<void> {
  try {
    primaryColor.value = color as PrimaryColor

    applyPrimaryColor(primaryColor.value, customColor.value)

    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updatePrimaryColor(color, customColor.value)
    console.log('主题色已更新:', color)
  } catch (error) {
    console.error('更新主题色失败:', error)
  }
}

// 选择自定义颜色（不打开色盘）
async function handleSelectCustomColor(): Promise<void> {
  try {
    primaryColor.value = 'custom' as PrimaryColor

    applyPrimaryColor(primaryColor.value, customColor.value)

    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updatePrimaryColor('custom', customColor.value)
    console.log('已选择自定义主题色')
  } catch (error) {
    console.error('选择自定义主题色失败:', error)
  }
}

/**
 * 响应主题色单选组切换，分别派发预设主题色或自定义主题色更新。
 *
 * @param value 选中的主题色键值。
 * @returns 主题色保存与广播完成后结束的 Promise。
 */
async function handleThemeColorSelect(value: ZRadioValue): Promise<void> {
  // 选中自定义色点时复用自定义分支，其余值按预设主题色处理。
  if (value === 'custom') {
    await handleSelectCustomColor()
    return
  }
  await handlePrimaryColorChange(String(value))
}

/**
 * 在指针按下自定义主题色色点瞬间同步取色器防重开守卫，防止慢松手关闭后立刻重开。
 *
 * @param event 指针按下事件。
 * @returns 无返回值。
 */
function handleCustomColorSwatchPointerDown(event: PointerEvent): void {
  // 仅命中自定义色点时记录守卫状态，避免影响其余预设色点切换。
  if (event.target instanceof HTMLElement && event.target.closest('.custom-color-option')) {
    customColorPicker.value?.handleTriggerPointerDown()
  }
}

/**
 * 在指针取消或键盘激活自定义主题色色点时复位取色器防重开守卫。
 *
 * @returns 无返回值。
 */
function handleCustomColorSwatchPointerCancel(): void {
  customColorPicker.value?.handleTriggerPointerCancel()
}

/**
 * 在已选中自定义主题色时再次点击自定义色点，直接以该色点为锚点唤起跨窗取色器。
 *
 * @param option 被点击的主题色选项。
 * @param alreadyChecked 点击前该选项是否已处于选中状态。
 * @returns 无返回值。
 */
function handleThemeColorItemClick(option: ZRadioOption, alreadyChecked: boolean): void {
  // 仅在重复点击已激活的自定义色点时打开色盘，首次切入不打断选择节奏。
  if (option.value === 'custom' && alreadyChecked) {
    const customDotEl =
      themeColorGroupEl.value?.querySelector<HTMLElement>('.custom-color-option') ?? null
    customColorPicker.value?.openFrom(customDotEl, 'end')
  }
}

/**
 * 以「自定义」按钮元素为锚点呼出跨窗主题色取色器。
 *
 * @param event 按钮点击事件。
 * @returns 无返回值。
 */
function openColorPicker(event: MouseEvent): void {
  // 优先以当前点击按钮为锚点，未命中时回退自定义色点。
  const anchor =
    (event.currentTarget instanceof HTMLElement ? event.currentTarget : null) ??
    themeColorGroupEl.value?.querySelector<HTMLElement>('.custom-color-option') ??
    null
  customColorPicker.value?.openFrom(anchor, 'end')
}

/**
 * 在跨窗取色器拖拽或输入时实时预览自定义主题色。
 *
 * @param color 规范化后的 6 位十六进制颜色值。
 * @returns 无返回值。
 */
function previewCustomColor(color: string): void {
  customColor.value = color

  // 如果当前主题色是自定义，立即应用以实时预览。
  if (primaryColor.value === 'custom') {
    applyCustomColor(color)
  }
}

/**
 * 在跨窗取色器确认或关闭后持久化自定义主题色并通知主渲染进程同步。
 *
 * @param color 最终提交的 6 位十六进制颜色值。
 * @returns 设置保存与主进程同步完成后结束的 Promise。
 */
async function commitCustomColor(color: string): Promise<void> {
  customColor.value = color

  // 如果当前主题色是自定义，确保当前界面与最终提交色值一致。
  if (primaryColor.value === 'custom') {
    applyCustomColor(color)
  }

  try {
    await saveSettings()
    // 通知主渲染进程更新
    await window.ztools.internal.updatePrimaryColor(primaryColor.value, color)
    console.log('自定义主题色已更新:', color)
  } catch (error) {
    console.error('更新自定义主题色失败:', error)
  }
}

/**
 * 读取指定主题的背景 Alpha 字节，供透明度控件使用。
 * @param mode 正在编辑的主题
 * @returns 0 至 255 的不透明度字节
 */
function getWindowBackgroundAlpha(mode: keyof WindowBackground): number {
  return Number.parseInt(windowBackground.value[mode].slice(7), 16)
}

/**
 * 通过 Reka UI 滑块实时更新指定主题的背景 Alpha 字节并触发宿主预览。
 *
 * @param mode 正在编辑的主题模式。
 * @param alpha 滑块派发的新不透明度数值（0 至 255）。
 * @returns 无返回值。
 */
function previewWindowBackgroundAlpha(mode: keyof WindowBackground, alpha: number): void {
  // Linux 下钳制到最低不透明度门槛，其余平台钳制在完整 0 至 255 范围。
  const min = platform.value === 'linux' ? 77 : 0
  const clamped = Math.min(255, Math.max(min, Math.round(alpha)))
  const current = windowBackground.value[mode]
  windowBackground.value[mode] = current.slice(0, 7) + clamped.toString(16).padStart(2, '0')
  previewedWindowBackgroundMode = mode
  void window.ztools.internal
    .updateWindowBackground(mode, windowBackground.value[mode], true)
    .catch((err) => console.error('预览窗口背景色失败:', err))
}

/**
 * 在 Reka UI 滑块松手或键盘确认后持久化对应主题的窗口背景不透明度。
 *
 * @param mode 已确认编辑的主题模式。
 * @param alpha 滑块提交的最终不透明度数值（0 至 255）。
 * @returns 设置保存完成后结束的 Promise。
 */
async function commitWindowBackgroundAlpha(
  mode: keyof WindowBackground,
  alpha: number
): Promise<void> {
  // 先对齐最终不透明度字节再持久化，兼容键盘步进或直跳提交场景。
  const min = platform.value === 'linux' ? 77 : 0
  const clamped = Math.min(255, Math.max(min, Math.round(alpha)))
  const current = windowBackground.value[mode]
  windowBackground.value[mode] = current.slice(0, 7) + clamped.toString(16).padStart(2, '0')
  await saveWindowBackground(mode)
}

/**
 * 更新色盘选中的 RGB 通道并沿用当前 Alpha 字节实时预览。
 *
 * @param mode 正在编辑的主题。
 * @param hex 跨窗取色器回传的 6 位十六进制 RGB 色值。
 * @returns 无返回值。
 */
function previewWindowBackgroundColor(mode: keyof WindowBackground, hex: string): void {
  const current = windowBackground.value[mode]

  // 修改 RGB 通道时沿用同一主题当前的不透明度字节。
  windowBackground.value[mode] = hex + current.slice(7)

  // 拖拽或输入期间只更新窗口预览，等取色器确认或关闭后再保存设备配置。
  previewedWindowBackgroundMode = mode
  void window.ztools.internal
    .updateWindowBackground(mode, windowBackground.value[mode], true)
    .catch((error) => console.error('预览窗口背景色失败:', error))
}

/**
 * 保存指定主题的窗口背景色和不透明度。
 * @param mode 已确认编辑的主题
 * @param color 要保存的颜色，传入 null 可恢复宿主默认色
 * @returns 设置保存完成后结束的 Promise
 */
async function saveWindowBackground(
  mode: keyof WindowBackground,
  color: string | null = windowBackground.value[mode]
): Promise<void> {
  // 结束此次预览，后续输入可以开始新的预览。
  previewedWindowBackgroundMode = null
  try {
    await window.ztools.internal.updateWindowBackground(mode, color, false)
  } catch (error) {
    console.error('保存窗口背景色失败:', error)
  }
}

/**
 * 判断指定主题的窗口背景色或不透明度是否已偏离当前材质默认值。
 *
 * @param mode 要检查的主题模式。
 * @returns 已偏离默认色值时返回 true，否则返回 false。
 */
function isWindowBackgroundCustomized(mode: keyof WindowBackground): boolean {
  // 忽略十六进制大小写差异，实时覆盖预览与已保存自定义两种状态。
  return (
    windowBackground.value[mode].toLowerCase() !==
    windowBackgroundDefaults.value[mode].toLowerCase()
  )
}

/**
 * 恢复指定主题的默认窗口背景色和不透明度。
 * @param mode 要重置的主题
 * @returns 设置保存完成后结束的 Promise
 */
async function resetWindowBackground(mode: keyof WindowBackground): Promise<void> {
  // 移除这一项的覆盖值，恢复宿主材质的默认叠色。
  windowBackground.value[mode] = windowBackgroundDefaults.value[mode]
  await saveWindowBackground(mode, null)
}

/**
 * 保存 Linux 毛玻璃开关与强度；已显示的主窗口会在主进程下一次截屏时按新值重画。
 * @param options 变更项
 * @returns 保存完成后结束的 Promise
 */
async function saveWindowBlur(options?: { enabled?: boolean; radius?: number }): Promise<void> {
  // 按范围规范化模糊开关与半径后写回通用设置。
  if (options?.enabled !== undefined) windowBlurEnabled.value = options.enabled
  if (options?.radius !== undefined) {
    windowBlurRadius.value = Math.min(
      MAX_WINDOW_BLUR_RADIUS,
      Math.max(MIN_WINDOW_BLUR_RADIUS, Math.round(options.radius))
    )
  }
  await saveSettings()
}

// 处理托盘图标显示变化
async function handleTrayIconChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主进程更新托盘图标显示状态
    await window.ztools.internal.setTrayIconVisible(showTrayIcon.value)
    console.log('托盘图标显示状态已更新:', showTrayIcon.value)
  } catch (error) {
    console.error('更新托盘图标显示状态失败:', error)
  }
}

/**
 * 通过悬浮球专用入口保存用户选择。
 * @param enabled 用户选择的开关状态。
 * @returns 设置提交或恢复完成后结束的 Promise。
 */
async function handleFloatingBallChange(enabled: boolean): Promise<void> {
  const updatesBeforeSave = floatingBallEnabledUpdates
  try {
    await window.ztools.internal.setFloatingBallEnabled(enabled)
    console.log('悬浮球设置已更新:', enabled)
  } catch (err) {
    console.error('更新悬浮球设置失败:', err)
    // 保留请求期间从主进程收到的新状态。
    if (floatingBallEnabledUpdates === updatesBeforeSave && floatingBallEnabled.value === enabled) {
      floatingBallEnabled.value = !enabled
    }
  }
}

/**
 * 将主进程发布的悬浮球状态应用到设置页。
 * @param enabled 主进程当前的悬浮球状态。
 * @returns 无返回值。
 */
function syncFloatingBallEnabled(enabled: boolean): void {
  // 首次加载设置时也以已收到的实时状态为准。
  floatingBallEnabledUpdates++
  floatingBallEnabled.value = enabled
}

// 处理悬浮球文字变化
async function handleFloatingBallLetterChange(): Promise<void> {
  try {
    const letter = floatingBallLetter.value.trim() || 'Z'
    floatingBallLetter.value = letter
    await window.ztools.internal.setFloatingBallLetter(letter)
    console.log('悬浮球文字已更新:', letter)
  } catch (err) {
    console.error('更新悬浮球文字失败:', err)
  }
}

/**
 * 保存壁纸配置并通知主搜索窗口立即更新。
 * @returns 保存和通知完成后结束的 Promise
 */
async function persistSearchWallpaper(): Promise<void> {
  // 先持久化设备本地配置，确保下次启动能够恢复。
  await saveSettings()

  // 跨 IPC 前转换为普通对象，避免 Vue Proxy 无法被 Electron 结构化克隆。
  const wallpaperPayload = normalizeSearchWallpaperConfig(searchWallpaper.value)
  await window.ztools.internal.updateSearchWallpaper(wallpaperPayload)
}

/**
 * 打开本地图片选择器，并将选中的图片应用为主搜索窗口壁纸。
 * @returns 选择、保存和通知完成后结束的 Promise
 */
async function handleSelectSearchWallpaper(): Promise<void> {
  try {
    const result = await window.ztools.internal.selectSearchWallpaper()
    if (!result.success || !result.path || !result.url) {
      if (result.error) error(`选择壁纸失败: ${result.error}`)
      return
    }

    // 更换图片时保留用户已经调整的显示参数。
    searchWallpaper.value = {
      path: result.path,
      url: result.url,
      opacity: searchWallpaper.value?.opacity ?? DEFAULT_SEARCH_WALLPAPER_OPACITY,
      blur: searchWallpaper.value?.blur ?? DEFAULT_SEARCH_WALLPAPER_BLUR
    }
    searchWallpaperPreviewFailed.value = false
    await persistSearchWallpaper()
    success('主搜索窗口壁纸已更新')
  } catch (err) {
    console.error('选择主搜索窗口壁纸失败:', err)
    error('选择壁纸失败')
  }
}

/**
 * 保存透明度或模糊参数，并同步到主搜索窗口。
 * @returns 保存和通知完成后结束的 Promise
 */
async function handleSearchWallpaperEffectChange(): Promise<void> {
  try {
    searchWallpaper.value = normalizeSearchWallpaperConfig(searchWallpaper.value)
    await persistSearchWallpaper()
  } catch (err) {
    console.error('更新主搜索窗口壁纸效果失败:', err)
    error('更新壁纸效果失败')
  }
}

/**
 * 清除壁纸配置，但不删除用户选择的原始图片。
 * @returns 清除、保存和通知完成后结束的 Promise
 */
async function handleClearSearchWallpaper(): Promise<void> {
  try {
    // 只移除配置引用，避免对用户本地文件执行破坏性操作。
    searchWallpaper.value = null
    searchWallpaperPreviewFailed.value = false
    await persistSearchWallpaper()
    success('主搜索窗口壁纸已清除')
  } catch (err) {
    console.error('清除主搜索窗口壁纸失败:', err)
    error('清除壁纸失败')
  }
}

// 处理开机启动变化
async function handleLaunchAtLoginChange(): Promise<void> {
  try {
    await window.ztools.internal.setLaunchAtLogin(launchAtLogin.value)
    console.log('开机启动设置已更新:', launchAtLogin.value)
  } catch (error) {
    console.error('更新开机启动设置失败:', error)
    // 恢复状态
    launchAtLogin.value = !launchAtLogin.value
  }
}

// 处理开发者工具位置变化
async function handleDevToolsModeChange(): Promise<void> {
  try {
    await saveSettings()
    console.log('开发者工具位置已更新:', devToolsMode.value)
  } catch (err) {
    console.error('保存开发者工具位置失败:', err)
  }
}

/**
 * 单独保存 GPU 启动策略，确认成功后提示重启。
 * @returns 设置写入或界面状态恢复后结束的 Promise。
 */
async function handleDisableGpuAccelerationChange(): Promise<void> {
  const disabled = disableGpuAcceleration.value
  savingGpuAcceleration.value = true
  try {
    // 合并设备设置，只更新 GPU 字段，保留其他页面写入的配置。
    const result = await window.ztools.internal.patchGeneralSettings({
      disableGpuAcceleration: disabled
    })
    if (!result?.ok) throw new Error(result?.message || 'GPU 设置写入失败')
    info('设置已保存，重启应用后生效')
  } catch (err) {
    disableGpuAcceleration.value = !disabled
    console.error('保存 GPU 加速设置失败:', err)
    error('保存 GPU 加速设置失败')
  } finally {
    savingGpuAcceleration.value = false
  }
}

// 处理代理开关变化
async function handleProxyEnabledChange(): Promise<void> {
  try {
    await saveSettings()
    // 通知主进程更新代理配置
    await window.ztools.internal.setProxyConfig({
      enabled: proxyEnabled.value,
      url: proxyUrl.value
    })
    console.log('代理开关已更新:', proxyEnabled.value)
    info(proxyEnabled.value ? '代理已启用' : '代理已禁用')
  } catch (error) {
    console.error('更新代理开关失败:', error)
    // 恢复状态
    proxyEnabled.value = !proxyEnabled.value
  }
}

// 处理代理地址变化
async function handleProxyUrlChange(): Promise<void> {
  try {
    // 验证代理地址格式
    if (proxyUrl.value && !isValidProxyUrl(proxyUrl.value)) {
      error('代理地址格式不正确，请使用 http://host:port 或 socks5://host:port 格式')
      return
    }

    await saveSettings()
    // 通知主进程更新代理配置
    await window.ztools.internal.setProxyConfig({
      enabled: proxyEnabled.value,
      url: proxyUrl.value
    })
    console.log('代理地址已更新:', proxyUrl.value)
    info('代理地址已更新')
  } catch (err: any) {
    console.error('更新代理地址失败:', err)
    error(`更新代理地址失败: ${err?.message || '未知错误'}`)
  }
}

// 验证代理 URL 格式
function isValidProxyUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return ['http:', 'https:', 'socks5:', 'socks4:'].includes(parsed.protocol)
  } catch {
    return false
  }
}

// ==================== 自定义颜色相关辅助函数 ====================

/**
 * 加载当前操作系统，用于显示平台专属设置。
 * @returns 平台信息加载完成后结束的 Promise。
 */
async function getPlatformInfo(): Promise<void> {
  try {
    const pf = await window.ztools.internal.getPlatform()
    if (pf === 'darwin' || pf === 'win32' || pf === 'linux') {
      platform.value = pf
    }
  } catch (error) {
    console.error('获取平台信息失败:', error)
  }
}

// ==================== 数据持久化 ====================

/**
 * 加载通用设置并应用当前页面负责的运行时状态。
 * @returns 设置加载和应用完成后结束的 Promise
 */
async function loadSettings(): Promise<void> {
  try {
    // 加载数据库中的设置
    const data = await window.ztools.internal.dbGet('settings-general')
    console.log('加载到的设置:', data)

    // 未设置的颜色随当前窗口材质使用默认值，已有颜色继续读原来的设备字段。
    const material =
      platform.value === 'win32' ? await window.ztools.internal.getWindowMaterial() : 'none'
    windowBackgroundDefaults.value = getDefaultWindowBackground(platform.value, material)
    windowBackground.value = {
      ...windowBackgroundDefaults.value,
      ...normalizeWindowBackground(data?.macWindowBackground)
    }
    const blurSettings = normalizeWindowBlurSettings(data?.windowBlur)
    windowBlurEnabled.value = blurSettings.enabled
    windowBlurRadius.value = blurSettings.radius

    if (data) {
      opacity.value = data.opacity ?? 1
      mainWindowSleepEnabled.value = data.mainWindowSleepEnabled === true
      mainWindowSleepSeconds.value = normalizeMainWindowSleepSeconds(data.mainWindowSleepSeconds)
      pluginCloseDelay.value = normalizePluginCloseDelay(data.pluginCloseDelay)
      compactMainWindowHeader.value = data.compactMainWindowHeader === true
      windowDefaultHeight.value = data.windowDefaultHeight ?? 541
      hotkey.value = data.hotkey ?? defaultHotkey.value
      showTrayIcon.value = data.showTrayIcon ?? true
      placeholder.value = data.placeholder ?? DEFAULT_PLACEHOLDER
      avatar.value = data.avatar ?? DEFAULT_AVATAR
      autoPaste.value = data.autoPaste ?? '3s'
      autoClear.value = data.autoClear ?? 'immediately'
      hideMainWindowOnPluginEsc.value = data.hideMainWindowOnPluginEsc === true
      autoBackToSearch.value = hideMainWindowOnPluginEsc.value
        ? 'immediately'
        : (data.autoBackToSearch ?? 'never')
      windowPositionStrategy.value = data.windowPositionStrategy ?? 'remember'
      showRecentInSearch.value = data.showRecentInSearch ?? true
      showMatchRecommendation.value = data.showMatchRecommendation ?? true
      localAppSearch.value = data.localAppSearch ?? true
      recentRows.value = data.recentRows ?? 2
      pinnedRows.value = data.pinnedRows ?? 2
      theme.value = data.theme ?? 'system'
      primaryColor.value = data.primaryColor ?? 'green'
      searchMode.value = data.searchMode ?? 'aggregate'
      autoCheckUpdate.value = data.autoCheckUpdate ?? true
      tabKeyFunction.value =
        data.tabKeyFunction ?? (data.tabTargetCommand ? 'target-command' : 'navigate')
      // Tab 键目标指令
      tabTargetCommand.value = data.tabTargetCommand ?? ''
      // 空格打开指令
      spaceOpenCommand.value = data.spaceOpenCommand ?? false
      // 悬浮球双击目标指令
      floatingBallDoubleClickCommand.value = data.floatingBallDoubleClickCommand ?? ''

      // 超级面板配置
      superPanelEnabled.value = data.superPanelEnabled ?? false
      superPanelMouseButton.value = data.superPanelMouseButton ?? 'middle'
      superPanelLongPressMs.value = data.superPanelLongPressMs ?? 500
      superPanelBlockedApps.value = data.superPanelBlockedApps ?? []
      wakeupBlacklist.value = data.wakeupBlacklist ?? []
      ignoreHotkeysOnFullscreen.value = data.ignoreHotkeysOnFullscreen ?? false
      superPanelTranslateEnabled.value = data.superPanelTranslateEnabled ?? false
      searchWallpaper.value = normalizeSearchWallpaperConfig(data.searchWallpaper)
      // 开发者工具位置
      devToolsMode.value = data.devToolsMode ?? 'detach'
      // GPU 加速控制
      disableGpuAcceleration.value = data.disableGpuAcceleration === true

      // 代理配置
      proxyEnabled.value = data.proxyEnabled ?? false
      proxyUrl.value = data.proxyUrl ?? ''

      // 悬浮球配置
      if (floatingBallEnabledUpdates === 0) {
        floatingBallEnabled.value = data.floatingBallEnabled ?? false
      }
      floatingBallLetter.value = data.floatingBallLetter || 'Z'

      // 终端打开配置
      terminal.value = data.terminal ?? 'default'
      terminalCustomCommand.value = data.terminalCustomCommand ?? ''

      // 加载自定义颜色
      if (data.customColor) {
        customColor.value = data.customColor
      }

      applyPrimaryColor(primaryColor.value, customColor.value)
    }

    // 获取当前实际注册的快捷键
    const currentShortcut = await window.ztools.internal.getCurrentShortcut()
    hotkey.value = currentShortcut || defaultHotkey.value

    // 获取开机启动状态
    launchAtLogin.value = await window.ztools.internal.getLaunchAtLogin()
  } catch (error) {
    console.error('加载设置失败:', error)
  }
}

/**
 * 合并保存通用设置，保留其他页面管理的字段。
 * @returns 设置保存完成后结束的 Promise
 */
async function saveSettings(): Promise<void> {
  try {
    // 只有自定义头像才保存到数据库，默认头像不保存
    const avatarToSave = avatar.value === defaultAvatar ? undefined : avatar.value

    // 主进程合并本次字段，保留悬浮球专用入口和其他设置页写入的值。
    await window.ztools.internal.patchGeneralSettings({
      windowBlur: { enabled: windowBlurEnabled.value, radius: windowBlurRadius.value },
      opacity: opacity.value,
      compactMainWindowHeader: compactMainWindowHeader.value,
      mainWindowSleepEnabled: mainWindowSleepEnabled.value,
      mainWindowSleepSeconds: mainWindowSleepSeconds.value,
      pluginCloseDelay: { ...pluginCloseDelay.value },
      windowDefaultHeight: windowDefaultHeight.value,
      hotkey: hotkey.value,
      placeholder: placeholder.value,
      avatar: avatarToSave,
      autoPaste: autoPaste.value,
      autoClear: autoClear.value,
      autoBackToSearch: autoBackToSearch.value,
      hideMainWindowOnPluginEsc: hideMainWindowOnPluginEsc.value,
      windowPositionStrategy: windowPositionStrategy.value,
      showRecentInSearch: showRecentInSearch.value,
      showMatchRecommendation: showMatchRecommendation.value,
      localAppSearch: localAppSearch.value,
      recentRows: recentRows.value,
      pinnedRows: pinnedRows.value,
      searchMode: searchMode.value,
      tabKeyFunction: tabKeyFunction.value,
      tabTargetCommand: tabTargetCommand.value,
      spaceOpenCommand: spaceOpenCommand.value,
      floatingBallDoubleClickCommand: floatingBallDoubleClickCommand.value,
      floatingBallLetter: floatingBallLetter.value,
      superPanelEnabled: superPanelEnabled.value,
      superPanelMouseButton: superPanelMouseButton.value,
      superPanelLongPressMs: superPanelLongPressMs.value,
      superPanelBlockedApps: superPanelBlockedApps.value.map((item) => ({ ...item })),
      wakeupBlacklist: wakeupBlacklist.value.map((item) => ({ ...item })),
      ignoreHotkeysOnFullscreen: ignoreHotkeysOnFullscreen.value,
      superPanelTranslateEnabled: superPanelTranslateEnabled.value,
      theme: theme.value,
      primaryColor: primaryColor.value,
      customColor: customColor.value,
      showTrayIcon: showTrayIcon.value,
      // 数据库 IPC 同样只接收可结构化克隆的普通壁纸对象。
      searchWallpaper: normalizeSearchWallpaperConfig(searchWallpaper.value),
      devToolsMode: devToolsMode.value,
      proxyEnabled: proxyEnabled.value,
      proxyUrl: proxyUrl.value,
      autoCheckUpdate: autoCheckUpdate.value,
      clipboardRetentionDays: clipboardRetentionDays.value,
      terminal: terminal.value,
      terminalCustomCommand: terminalCustomCommand.value
    })
  } catch (error) {
    console.error('保存设置失败:', error)
  }
}

async function initializeSettings(): Promise<void> {
  try {
    // 平台会影响快捷键默认值和平台专属选项，需在设置表单展示前确定。
    await getPlatformInfo()
    await loadSettings()
  } finally {
    settingsLoaded.value = true
  }
}

// 初始化时加载设置
onMounted(() => {
  // 在初始读取前订阅，覆盖加载过程中从托盘发起的切换。
  stopFloatingBallEnabledListener =
    window.ztools.internal.onFloatingBallEnabledChanged(syncFloatingBallEnabled)
  void initializeSettings()
})

onUnmounted(() => {
  stopFloatingBallEnabledListener?.()
  // 离开设置时取消尚未确认的窗口预览。
  if (previewedWindowBackgroundMode) {
    void window.ztools.internal
      .updateWindowBackground(previewedWindowBackgroundMode, null, true)
      .catch((error) => console.error('取消窗口背景色预览失败:', error))
  }
})
</script>

<template>
  <ZPageShell
    v-if="settingsLoaded"
    title="通用设置"
    description="自定义启动器外观、窗口材质、快捷键与基础行为"
  >
    <!-- ==================== 基础 ==================== -->
    <ZSettingGroup title="基础">
      <ZSettingRow label="呼出快捷键" description="设置全局快捷键来呼出应用">
        <div class="flex items-center gap-2">
          <HotkeyInput v-model="hotkey" :platform="platform" @change="handleHotkeyChange" />
          <ZTooltip content="快捷设置" wrap-trigger>
            <ZDropdown :items="hotkeyQuickActionItems" @select="handleHotkeyQuickActionSelect">
              <ZButton variant="icon" type="button" aria-label="快捷设置">
                <ZIcon name="settings" :size="15" />
              </ZButton>
            </ZDropdown>
          </ZTooltip>
        </div>
      </ZSettingRow>

      <ZSettingRow label="开机自动启动" description="登录系统时自动启动应用">
        <ZSwitch
          v-model="launchAtLogin"
          aria-label="开机自动启动"
          @change="handleLaunchAtLoginChange"
        />
      </ZSettingRow>

      <ZSettingRow label="显示托盘图标" description="在系统托盘中显示应用图标">
        <ZSwitch v-model="showTrayIcon" aria-label="显示托盘图标" @change="handleTrayIconChange" />
      </ZSettingRow>

      <div class="flex flex-col px-3.5 py-2.5">
        <div class="flex items-center justify-between gap-3.5">
          <div class="min-w-0 flex-1">
            <span class="block text-[13px] font-medium leading-snug text-[var(--z-fg)]">
              唤醒黑名单
            </span>
            <p class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]">
              在指定应用窗口中按快捷键不唤醒主窗口
            </p>
          </div>
          <ZButton size="sm" class="shrink-0" @click="handleAddWakeupBlacklistApp">
            添加当前窗口
          </ZButton>
        </div>
        <div v-if="wakeupBlacklist.length > 0" class="flex flex-wrap items-center gap-1.5 pt-2">
          <span
            v-for="(app, index) in wakeupBlacklist"
            :key="app.app"
            class="inline-flex h-[26px] items-center gap-1.5 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] pr-1.5 pl-2.5 text-[12px] font-medium text-[var(--z-fg)] shadow-[var(--z-control-shadow)] transition-colors duration-150"
          >
            {{ app.label || app.app }}
            <ZButton
              variant="ghost"
              class="!size-[18px] !min-w-0 !rounded-[4px] !p-0 text-[var(--z-fg-secondary)] hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
              :aria-label="`移除 ${app.label || app.app}`"
              @click="handleRemoveWakeupBlacklistApp(index)"
            >
              <ZIcon name="close" :size="12" />
            </ZButton>
          </span>
        </div>
      </div>

      <ZSettingRow
        label="全屏模式下忽略热键"
        description="当全屏应用激活时禁用快捷键（建议游戏时打开）"
      >
        <ZSwitch
          v-model="ignoreHotkeysOnFullscreen"
          aria-label="全屏模式下忽略热键"
          @change="handleIgnoreHotkeysOnFullscreenChange"
        />
      </ZSettingRow>
    </ZSettingGroup>

    <!-- ==================== 外观 ==================== -->
    <ZSettingGroup title="外观">
      <ZSettingRow label="主题设置" description="选择应用的主题外观">
        <ZSelect
          v-model="theme"
          class="w-[156px]"
          :options="themeOptions"
          @change="handleThemeChange"
        />
      </ZSettingRow>

      <ZSettingRow label="紧凑顶部栏" description="缩小主搜索框和插件顶部栏，显示更多内容">
        <ZSwitch
          v-model="compactMainWindowHeader"
          aria-label="紧凑顶部栏"
          @change="handleCompactMainWindowHeaderChange"
        />
      </ZSettingRow>

      <ZSettingRow label="主题色" description="自定义应用的主色调">
        <div
          ref="themeColorGroupEl"
          class="-m-1 flex flex-wrap items-center justify-end gap-2.5 p-1"
        >
          <ZRadioGroup
            :model-value="primaryColor"
            :options="themeColorOptions"
            variant="swatches"
            orientation="horizontal"
            aria-label="主题色"
            item-class="color-option"
            @pointerdown.capture="handleCustomColorSwatchPointerDown"
            @pointercancel.capture="handleCustomColorSwatchPointerCancel"
            @keydown.capture="handleCustomColorSwatchPointerCancel"
            @update:model-value="handleThemeColorSelect"
            @item-click="handleThemeColorItemClick"
          />
          <ZColorPicker
            ref="customColorPicker"
            :model-value="customColor"
            title="自定义主题色"
            :presets="CUSTOM_THEME_COLOR_PRESETS"
            align="end"
            @update:model-value="previewCustomColor"
            @commit="commitCustomColor"
          >
            <template #trigger="{ handleTriggerPointerDown, handleTriggerPointerCancel }">
              <ZButton
                v-if="primaryColor === 'custom'"
                size="sm"
                @pointerdown.capture="handleTriggerPointerDown"
                @pointercancel.capture="handleTriggerPointerCancel"
                @keydown.capture="handleTriggerPointerCancel"
                @click="openColorPicker"
              >
                自定义
              </ZButton>
            </template>
          </ZColorPicker>
        </div>
      </ZSettingRow>

      <ZSettingRow
        v-if="platform !== 'linux'"
        label="窗口不透明度"
        description="调整窗口的透明度"
        class="window-opacity-setting"
      >
        <div class="w-[220px]">
          <ZSlider
            v-model="opacity"
            :min="0.3"
            :max="1"
            :step="0.01"
            :formatter="(value) => `${Math.round(value * 100)}%`"
            show-tooltip
            aria-label="窗口不透明度"
            @update:model-value="handleOpacityChange"
          />
        </div>
      </ZSettingRow>

      <template v-if="platform === 'darwin' || platform === 'win32' || platform === 'linux'">
        <div
          v-for="{ mode, label } in windowBackgroundOptions"
          :key="mode"
          class="flex min-h-[46px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3.5 py-2.5"
        >
          <label
            class="min-w-0 flex-1 text-[13px] font-medium leading-snug text-[var(--z-fg)]"
            :for="`window-background-${mode}`"
          >
            {{ label }}
          </label>
          <div
            class="window-background-color-control flex shrink-0 flex-wrap items-center justify-end gap-2.5"
          >
            <ZColorPicker
              :id="`window-background-${mode}`"
              :model-value="windowBackground[mode].slice(0, 7)"
              :display-text="windowBackground[mode]"
              :swatch-opacity="getWindowBackgroundAlpha(mode) / 255"
              :title="label"
              :aria-label="label"
              align="end"
              class="window-background-picker"
              @update:model-value="previewWindowBackgroundColor(mode, $event)"
              @commit="saveWindowBackground(mode)"
            />
            <div class="window-background-opacity">
              <span>不透明度</span>
              <ZSlider
                :id="`window-background-${mode}-alpha`"
                :model-value="getWindowBackgroundAlpha(mode)"
                :min="platform === 'linux' ? 77 : 0"
                :max="255"
                :step="1"
                :aria-label="`${label}不透明度`"
                class="w-[108px] flex-none"
                @update:model-value="previewWindowBackgroundAlpha(mode, $event)"
                @value-commit="commitWindowBackgroundAlpha(mode, $event)"
              />
              <span aria-hidden="true">
                {{ Math.round(getWindowBackgroundAlpha(mode) / 2.55) }}%
              </span>
            </div>
            <ZTooltip v-if="isWindowBackgroundCustomized(mode)" content="恢复默认背景色">
              <ZButton
                type="button"
                variant="icon"
                class="window-background-reset"
                :aria-label="`恢复${label}默认值`"
                @click="resetWindowBackground(mode)"
              >
                <ZIcon name="reset" :size="14" />
              </ZButton>
            </ZTooltip>
          </div>
        </div>
      </template>

      <template v-if="platform === 'linux'">
        <ZSettingRow
          label="毛玻璃模糊"
          description="唤出窗口时截取它下方的桌面并模糊；Wayland 会话不支持"
        >
          <ZSwitch
            v-model="windowBlurEnabled"
            aria-label="毛玻璃模糊"
            @change="saveWindowBlur({ enabled: windowBlurEnabled })"
          />
        </ZSettingRow>

        <ZSettingRow
          v-if="windowBlurEnabled"
          label="模糊强度"
          description="数值越大越模糊，文字与图标保持清晰可读"
        >
          <div class="window-background-opacity">
            <ZSlider
              :model-value="windowBlurRadius"
              :min="MIN_WINDOW_BLUR_RADIUS"
              :max="MAX_WINDOW_BLUR_RADIUS"
              :step="1"
              aria-label="模糊强度"
              class="w-[140px] flex-none"
              @update:model-value="windowBlurRadius = $event"
              @value-commit="saveWindowBlur({ radius: $event })"
            />
            <span aria-hidden="true">{{ windowBlurRadius }}px</span>
          </div>
        </ZSettingRow>
      </template>

      <ZSettingRow
        label="主搜索窗口壁纸"
        description="图片副本保存在 .ztools/avatar，超宽图片会自动压缩"
      >
        <div class="flex items-center justify-end gap-3">
          <div
            v-if="searchWallpaper"
            class="h-[54px] w-[88px] shrink-0 overflow-hidden rounded-[7px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] shadow-[var(--z-control-shadow)]"
          >
            <img
              v-if="!searchWallpaperPreviewFailed"
              :src="searchWallpaper.url"
              class="size-full object-cover"
              alt="主搜索窗口壁纸预览"
              draggable="false"
              @load="searchWallpaperPreviewFailed = false"
              @error="searchWallpaperPreviewFailed = true"
            />
            <div
              v-else
              class="flex size-full items-center justify-center p-1.5 text-center text-[11px] text-[var(--z-fg-secondary)]"
            >
              图片不可用
            </div>
          </div>
          <div class="flex min-w-0 flex-col items-end gap-1.5">
            <ZTooltip v-if="searchWallpaper" :content="searchWallpaper.path">
              <span
                class="max-w-[176px] truncate font-mono text-[11.5px] text-[var(--z-fg-secondary)]"
              >
                {{ searchWallpaperFileName }}
              </span>
            </ZTooltip>
            <div class="flex items-center gap-1.5">
              <ZButton size="sm" @click="handleSelectSearchWallpaper">
                {{ searchWallpaper ? '更换图片' : '选择图片' }}
              </ZButton>
              <ZButton v-if="searchWallpaper" size="sm" @click="handleClearSearchWallpaper">
                清除
              </ZButton>
            </div>
          </div>
        </div>
      </ZSettingRow>

      <ZSettingRow
        v-if="searchWallpaper"
        label="壁纸透明度"
        description="只调整壁纸图片层，不影响窗口和文字透明度"
      >
        <div class="w-[220px]">
          <ZSlider
            v-model="searchWallpaper.opacity"
            :min="0.05"
            :max="1"
            :step="0.05"
            :formatter="(value) => `${Math.round(value * 100)}%`"
            show-tooltip
            aria-label="壁纸透明度"
            @update:model-value="handleSearchWallpaperEffectChange"
          />
        </div>
      </ZSettingRow>

      <ZSettingRow
        v-if="searchWallpaper"
        label="壁纸模糊"
        description="模糊仅作用于壁纸图片，范围 0 至 20 像素"
      >
        <div class="w-[220px]">
          <ZSlider
            v-model="searchWallpaper.blur"
            :min="0"
            :max="20"
            :step="1"
            :formatter="(value) => `${value}px`"
            show-tooltip
            aria-label="壁纸模糊"
            @update:model-value="handleSearchWallpaperEffectChange"
          />
        </div>
      </ZSettingRow>
    </ZSettingGroup>

    <!-- ==================== 终端打开 ==================== -->
    <ZSettingGroup title="终端打开">
      <ZSettingRow label="打开终端应用" description="从 Finder 唤出「在终端打开」时使用的终端">
        <ZSelect
          v-model="terminal"
          class="w-[180px]"
          :options="terminalOptions"
          @change="saveSettings"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="terminal === 'custom'"
        label="自定义命令"
        description="用 {path} 代表目标目录，如 ghostty --working-directory={path}"
      >
        <ZInput
          v-model="terminalCustomCommand"
          class="w-[220px]"
          placeholder="alacritty --working-directory={path}"
          @blur="saveSettings"
          @keyup.enter="saveSettings"
        />
      </ZSettingRow>
    </ZSettingGroup>

    <!-- ==================== 搜索 ==================== -->
    <ZSettingGroup title="搜索">
      <ZSettingRow label="搜索框提示文字" description="自定义搜索框的占位提示文字">
        <div class="flex items-center gap-2">
          <ZInput
            v-model="placeholder"
            class="w-[220px]"
            placeholder="输入提示文字"
            @blur="handlePlaceholderChange"
            @keyup.enter="handlePlaceholderChange"
          />
          <ZTooltip v-if="placeholder !== defaultPlaceholder" content="重置">
            <ZButton size="icon" aria-label="重置搜索框提示文字" @click="handleResetPlaceholder">
              <ZIcon name="refresh" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
      </ZSettingRow>

      <ZSettingRow label="搜索框头像" description="自定义搜索框右侧显示的头像">
        <div class="flex items-center gap-2.5">
          <img
            v-if="avatar"
            :src="avatar"
            :class="[
              'size-[34px] rounded-full border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] object-cover shadow-[var(--z-control-shadow)]',
              { 'default-avatar': avatar === defaultAvatar }
            ]"
            alt="头像预览"
            draggable="false"
          />
          <ZButton size="sm" @click="handleSelectAvatar">选择图片</ZButton>
          <ZTooltip v-if="avatar !== defaultAvatar" content="重置">
            <ZButton size="icon" aria-label="重置头像" @click="handleResetAvatar">
              <ZIcon name="refresh" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
      </ZSettingRow>

      <ZSettingRow label="搜索框模式" description="选择搜索框的显示模式">
        <ZSelect
          v-model="searchMode"
          class="w-[156px]"
          :options="searchModeOptions"
          @change="handleSearchModeChange"
        />
      </ZSettingRow>

      <ZSettingRow label="搜索框显示最近使用" description="开启后搜索框将显示最近使用的应用">
        <ZSwitch
          v-model="showRecentInSearch"
          aria-label="搜索框显示最近使用"
          @change="handleShowRecentInSearchChange"
        />
      </ZSettingRow>

      <ZSettingRow
        label="匹配推荐"
        description="开启后显示匹配推荐分组(建议不要关闭否则带 over 匹配无法正常运行)"
      >
        <ZSwitch
          v-model="showMatchRecommendation"
          aria-label="匹配推荐"
          @change="handleShowMatchRecommendationChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="showRecentInSearch && searchMode === 'aggregate'"
        label="最近使用显示行数"
        description="设置最近使用列表显示的行数（每行9个）"
      >
        <ZSelect
          v-model="recentRows"
          class="w-[156px]"
          :options="recentRowsOptions"
          @change="handleRecentRowsChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="searchMode === 'aggregate'"
        label="固定栏显示行数"
        description="设置已固定应用列表显示的行数（每行9个）"
      >
        <ZSelect
          v-model="pinnedRows"
          class="w-[156px]"
          :options="pinnedRowsOptions"
          @change="handlePinnedRowsChange"
        />
      </ZSettingRow>

      <ZSettingRow label="本地应用搜索" description="开启后搜索结果将包含本地安装的应用">
        <ZSwitch
          v-model="localAppSearch"
          aria-label="本地应用搜索"
          @change="handleLocalAppSearchChange"
        />
      </ZSettingRow>

      <ZSettingRow label="空格打开指令" description="搜索框为空时按空格键打开选中的指令">
        <ZSwitch
          v-model="spaceOpenCommand"
          aria-label="空格键打开指令"
          @change="handleSpaceOpenCommandChange"
        />
      </ZSettingRow>

      <ZSettingRow label="Tab 功能" description="设置 Tab 键用于切换选中项，或直接进入指定指令">
        <ZSelect
          v-model="tabKeyFunction"
          class="w-[156px]"
          :options="tabKeyFunctionOptions"
          @change="handleTabKeyFunctionChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="tabKeyFunction === 'target-command'"
        label="Tab 键目标指令"
        description="配置后在搜索框输入文字按 Tab 键可直接进入对应指令，常用于快速打开 AI 对话等场景"
        class="items-start"
      >
        <div class="flex flex-col items-end gap-2">
          <div class="flex items-center gap-2">
            <ZInput
              v-model="tabTargetCommand"
              class="w-[220px]"
              placeholder="例如：AI助手/对话"
              @blur="handleTabTargetChange"
              @keyup.enter="handleTabTargetChange"
            />
            <ZTooltip v-if="tabTargetCommand" content="清除">
              <ZButton size="icon" aria-label="清除 Tab 键目标指令" @click="handleClearTabTarget">
                <ZIcon name="close" :size="15" />
              </ZButton>
            </ZTooltip>
          </div>
          <div class="flex gap-1.5">
            <ZButton
              size="xs"
              :class="
                tabTargetCommand === 'AI助手/AI对话'
                  ? '!border-[var(--z-selection-border)] !bg-[var(--z-selection-bg)] !text-[var(--z-fg)] !shadow-none'
                  : ''
              "
              @click="applyTabTargetPreset('AI助手/AI对话')"
            >
              AI提问
            </ZButton>
          </div>
        </div>
      </ZSettingRow>
    </ZSettingGroup>

    <!-- ==================== 行为 ==================== -->
    <ZSettingGroup title="行为">
      <ZSettingRow label="自动粘贴搜索框" description="复制文本后在设定时间内打开窗口自动粘贴">
        <ZSelect
          v-model="autoPaste"
          class="w-[156px]"
          :options="autoPasteOptions"
          @change="handleAutoPasteChange"
        />
      </ZSettingRow>

      <ZSettingRow
        label="隐藏主窗口后节省模式"
        description="搜索窗口和超级面板各自隐藏达到设定时间后释放内存，下次唤醒时重新加载。搜索窗口会等待其中的插件退出。"
      >
        <ZSwitch
          v-model="mainWindowSleepEnabled"
          aria-label="隐藏主窗口后节省模式"
          @change="saveSettings"
        />
      </ZSettingRow>

      <ZSettingRow v-if="mainWindowSleepEnabled" label="隐藏后等待时间">
        <div class="flex items-center gap-2">
          <ZInput
            :model-value="mainWindowSleepSeconds"
            type="number"
            :min="1"
            :step="1"
            required
            aria-label="隐藏后等待时间"
            class="w-[120px] font-mono tabular-nums"
            @change.capture="changeMainWindowSleepSeconds"
          />
          <span class="text-[12.5px] text-[var(--z-fg-secondary)]">秒</span>
        </div>
      </ZSettingRow>

      <ZSettingRow label="自动清空搜索框" description="窗口显示状态切换后自动清空搜索框内容的时间">
        <ZSelect
          v-model="autoClear"
          class="w-[156px]"
          :options="autoClearOptions"
          @change="handleAutoClearChange"
        />
      </ZSettingRow>

      <ZSettingRow
        label="插件内 ESC 直接隐藏"
        description="在插件中按 ESC 直接隐藏主窗口，下次呼出时显示搜索"
      >
        <ZSwitch
          v-model="hideMainWindowOnPluginEsc"
          aria-label="插件内 ESC 直接隐藏"
          @change="handleHideMainWindowOnPluginEscChange"
        />
      </ZSettingRow>

      <ZSettingRow
        label="自动返回到搜索"
        description="主窗口打开插件后隐藏，在设定时间后自动返回搜索界面"
      >
        <ZSelect
          v-model="autoBackToSearch"
          class="w-[156px]"
          :options="availableAutoBackToSearchOptions"
          @change="handleAutoBackToSearchChange"
        />
      </ZSettingRow>

      <ZSettingRow
        label="插件延时关闭时间"
        description="退出插件或隐藏主窗口后开始计时，继续使用时取消计时。设为 0 可停用。"
      >
        <div class="flex shrink-0 items-center gap-2">
          <ZInput
            :model-value="pluginCloseDelay.value"
            type="number"
            :min="0"
            :max="pluginCloseDelayMax"
            :step="1"
            required
            aria-label="插件延时关闭时间"
            class="w-[86px] min-w-0 font-mono tabular-nums"
            @change.capture="changePluginCloseDelayValue"
          />
          <ZSelect
            :model-value="pluginCloseDelay.unit"
            :options="pluginCloseDelayUnitOptions"
            aria-label="插件延时关闭单位"
            class="w-[86px] min-w-0"
            @change="changePluginCloseDelayUnit"
          />
        </div>
      </ZSettingRow>

      <ZSettingRow label="窗口呼出位置" description="每次呼出主窗口时的定位策略">
        <ZSelect
          v-model="windowPositionStrategy"
          class="w-[156px]"
          :options="windowPositionStrategyOptions"
          @change="handleWindowPositionStrategyChange"
        />
      </ZSettingRow>

      <ZSettingRow label="插件默认高度" description="设置进入插件时的默认高度（像素）">
        <div class="flex items-center gap-2">
          <ZInput
            v-model.number="windowDefaultHeight"
            type="number"
            :min="200"
            class="w-[120px] font-mono tabular-nums"
            placeholder="600"
            @blur="handleWindowDefaultHeightChange"
            @keyup.enter="handleWindowDefaultHeightChange"
          />
          <ZTooltip v-if="windowDefaultHeight !== 541" content="重置">
            <ZButton size="icon" aria-label="重置插件默认高度" @click="resetWindowDefaultHeight">
              <ZIcon name="refresh" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
      </ZSettingRow>

      <ZSettingRow label="剪贴板历史保存天数" description="剪贴板历史记录的保留时长（天）">
        <div class="flex items-center gap-2">
          <ZInput
            v-model.number="clipboardRetentionDays"
            type="number"
            :min="1"
            :max="3650"
            class="w-[120px] font-mono tabular-nums"
            placeholder="180"
            @blur="handleClipboardRetentionDaysChange"
            @keyup.enter="handleClipboardRetentionDaysChange"
          />
          <ZTooltip v-if="clipboardRetentionDays !== 180" content="重置">
            <ZButton
              size="icon"
              aria-label="重置剪贴板历史保存天数"
              @click="resetClipboardRetentionDays"
            >
              <ZIcon name="refresh" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
      </ZSettingRow>
    </ZSettingGroup>

    <!-- ==================== 超级面板 ==================== -->
    <ZSettingGroup title="超级面板">
      <ZSettingRow label="启用超级面板" description="长按鼠标按键弹出超级面板，快速访问应用和插件">
        <ZSwitch
          v-model="superPanelEnabled"
          aria-label="超级面板"
          @change="handleSuperPanelEnabledChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="superPanelEnabled"
        label="鼠标按键弹出"
        description="选择触发超级面板的鼠标按键"
      >
        <ZSelect
          v-model="superPanelTriggerMode"
          class="w-[180px]"
          :options="superPanelMouseButtonOptions"
          @change="handleSuperPanelTriggerModeChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="superPanelEnabled && superPanelTriggerMode.endsWith('-long')"
        label="长按响应时间"
        description="长按鼠标按键多少毫秒后弹出超级面板"
      >
        <ZInput
          v-model.number="superPanelLongPressMs"
          type="number"
          :min="200"
          :max="3000"
          class="w-[120px] font-mono tabular-nums"
          placeholder="500"
          @blur="handleSuperPanelLongPressMsChange"
          @keyup.enter="handleSuperPanelLongPressMsChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="superPanelEnabled"
        label="翻译"
        description="翻译能力已迁移至「提供商 → 翻译」，点击前往管理翻译引擎与提供商"
      >
        <ZButton size="sm" @click="goToTranslationProviders">前往翻译</ZButton>
      </ZSettingRow>

      <div v-if="superPanelEnabled" class="flex flex-col px-3.5 py-2.5">
        <div class="flex items-center justify-between gap-3.5">
          <div class="min-w-0 flex-1">
            <span class="block text-[13px] font-medium leading-snug text-[var(--z-fg)]">
              屏蔽弹出
            </span>
            <p class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]">
              在指定应用窗口中不触发超级面板
            </p>
          </div>
          <ZButton size="sm" class="shrink-0" @click="handleAddBlockedApp">添加当前窗口</ZButton>
        </div>
        <div
          v-if="superPanelBlockedApps.length > 0"
          class="flex flex-wrap items-center gap-1.5 pt-2"
        >
          <span
            v-for="(app, index) in superPanelBlockedApps"
            :key="app.app"
            class="inline-flex h-[26px] items-center gap-1.5 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] pr-1.5 pl-2.5 text-[12px] font-medium text-[var(--z-fg)] shadow-[var(--z-control-shadow)] transition-colors duration-150"
          >
            {{ app.label || app.app }}
            <ZButton
              variant="ghost"
              class="!size-[18px] !min-w-0 !rounded-[4px] !p-0 text-[var(--z-fg-secondary)] hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
              :aria-label="`移除 ${app.label || app.app}`"
              @click="handleRemoveBlockedApp(index)"
            >
              <ZIcon name="close" :size="12" />
            </ZButton>
          </span>
        </div>
      </div>
    </ZSettingGroup>

    <!-- ==================== 悬浮球 ==================== -->
    <ZSettingGroup title="悬浮球">
      <ZSettingRow
        label="显示悬浮球"
        description="在桌面显示一个置顶悬浮球，点击可快速启动/隐藏主界面，支持拖入文件到悬浮球"
      >
        <ZSwitch
          v-model="floatingBallEnabled"
          aria-label="悬浮球"
          @change="handleFloatingBallChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="floatingBallEnabled"
        label="悬浮球文字"
        description="自定义悬浮球上显示的文字，默认为 Z"
      >
        <ZInput
          v-model="floatingBallLetter"
          :maxlength="2"
          class="w-[88px]"
          input-class="text-center"
          placeholder="Z"
          @blur="handleFloatingBallLetterChange"
          @keyup.enter="handleFloatingBallLetterChange"
        />
      </ZSettingRow>

      <ZSettingRow
        v-if="floatingBallEnabled"
        label="悬浮球双击目标指令"
        description="配置后双击悬浮球可直接进入对应指令，常用于快速打开 AI 对话等场景"
      >
        <div class="flex items-center gap-2">
          <ZInput
            v-model="floatingBallDoubleClickCommand"
            class="w-[220px]"
            placeholder="例如：AI助手/对话"
            @blur="handleFloatingBallDoubleClickChange"
            @keyup.enter="handleFloatingBallDoubleClickChange"
          />
          <ZTooltip v-if="floatingBallDoubleClickCommand" content="清除">
            <ZButton
              size="icon"
              aria-label="清除悬浮球双击目标指令"
              @click="handleClearFloatingBallDoubleClick"
            >
              <ZIcon name="close" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
      </ZSettingRow>
    </ZSettingGroup>

    <!-- ==================== 网络 ==================== -->
    <ZSettingGroup title="网络">
      <ZSettingRow label="网络代理" description="配置 HTTP/HTTPS 代理服务器">
        <ZSwitch v-model="proxyEnabled" aria-label="网络代理" @change="handleProxyEnabledChange" />
      </ZSettingRow>

      <ZSettingRow
        v-if="proxyEnabled"
        label="代理地址"
        description="格式: http://host:port 或 socks5://host:port"
      >
        <ZInput
          v-model="proxyUrl"
          class="w-[220px]"
          placeholder="例如: http://127.0.0.1:7890"
          @blur="handleProxyUrlChange"
          @keyup.enter="handleProxyUrlChange"
        />
      </ZSettingRow>
    </ZSettingGroup>

    <!-- ==================== 开发者 ==================== -->
    <ZSettingGroup title="开发者">
      <ZSettingRow label="开发者工具位置" description="设置插件开发者工具的默认打开位置">
        <ZSelect
          v-model="devToolsMode"
          class="w-[180px]"
          :options="devToolsModeOptions"
          @change="handleDevToolsModeChange"
        />
      </ZSettingRow>

      <div class="flex min-h-[46px] items-center justify-between gap-3.5 px-3.5 py-2.5">
        <div class="min-w-0 flex-1">
          <span
            id="gpu-acceleration-label"
            class="block text-[13px] font-medium leading-snug text-[var(--z-fg)]"
          >
            {{ platform === 'win32' ? '完全禁用 GPU 加速' : '关闭 GPU 加速' }}
          </span>
          <p
            v-if="platform === 'win32'"
            class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]"
          >
            默认仅关闭 GPU 图层合成，保留 3D
            等硬件加速。遇到渲染兼容性问题时可开启此项，修改后需重启。
          </p>
          <p v-else class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]">
            禁用硬件加速渲染，可解决白屏、渲染异常等 GPU 兼容性问题，修改后需重启应用生效
          </p>
        </div>
        <ZSwitch
          v-model="disableGpuAcceleration"
          aria-labelledby="gpu-acceleration-label"
          class="shrink-0"
          :disabled="savingGpuAcceleration"
          @change="handleDisableGpuAccelerationChange"
        />
      </div>
    </ZSettingGroup>
  </ZPageShell>
  <div v-else class="content-panel h-full bg-[var(--bg-color)]" aria-busy="true"></div>
</template>

<style scoped>
/* 原生亚克力不与整窗透明度混用；分离时按当前宿主的材质更新。 */
:global(html[data-material='acrylic'] .window-opacity-setting) {
  display: none;
}

/* 窗口背景色与不透明度控件组 */
.window-background-color-control {
  font-variant-numeric: tabular-nums;
}

.window-background-opacity {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--z-fg-secondary);
}

.window-background-opacity span:last-child {
  min-width: 3.8ch;
  text-align: right;
  font-family: var(--z-font-mono);
  font-size: 12px;
  color: var(--z-fg);
}

/* 仅在改动后展示紧凑无边框透明重置按钮，兼容窗口背景色 E2E 契约。 */
@keyframes window-background-reset-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.window-background-reset {
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--z-fg-secondary);
  animation: window-background-reset-in 150ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.window-background-reset:hover {
  background: var(--z-control-hover);
  color: var(--z-fg);
}

.window-background-reset:focus-visible {
  outline: none;
  border: 0;
  background: var(--z-control-hover);
  color: var(--z-fg);
  box-shadow:
    0 0 0 1px var(--z-accent),
    0 0 0 3px var(--z-accent-ring);
}

/* 主题色圆形色块选择器 */
:deep(.color-option) {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
  outline: 2px solid transparent;
  outline-offset: 2px;
  box-shadow:
    inset 0 0 0 1px rgba(0, 0, 0, 0.14),
    0 1px 2px rgba(0, 0, 0, 0.08);
  transition:
    transform 150ms cubic-bezier(0.22, 1, 0.36, 1),
    outline-color 150ms ease,
    box-shadow 150ms ease;
}

:deep(.color-option:hover) {
  transform: scale(1.08);
}

:deep(.color-option.active) {
  outline-color: var(--z-accent);
  transform: scale(1.04);
}

:deep(.color-option:focus-visible) {
  outline-color: var(--z-accent);
  box-shadow:
    inset 0 0 0 1px rgba(0, 0, 0, 0.14),
    0 0 0 4.5px var(--z-accent-ring);
}

:deep(.custom-color-option) {
  overflow: hidden;
}

:deep(.custom-color-option:not(.active)) {
  background: conic-gradient(
    from 180deg,
    var(--z-danger),
    var(--z-warning),
    var(--z-success),
    var(--z-accent),
    var(--z-purple),
    var(--z-danger)
  );
  box-shadow:
    inset 0 0 0 1.5px rgba(0, 0, 0, 0.16),
    0 1px 2px rgba(0, 0, 0, 0.1);
}

:deep(.custom-color-option.active) {
  box-shadow:
    inset 0 0 0 1.5px rgba(0, 0, 0, 0.22),
    0 1px 2px rgba(0, 0, 0, 0.1);
}

@media (prefers-color-scheme: dark) {
  :deep(.color-option) {
    box-shadow:
      inset 0 0 0 1px rgba(255, 255, 255, 0.22),
      0 1px 2px rgba(0, 0, 0, 0.25);
  }

  :deep(.color-option:focus-visible) {
    box-shadow:
      inset 0 0 0 1px rgba(255, 255, 255, 0.22),
      0 0 0 4.5px var(--z-accent-ring);
  }

  :deep(.custom-color-option:not(.active)) {
    box-shadow:
      inset 0 0 0 1.5px rgba(255, 255, 255, 0.26),
      0 1px 2px rgba(0, 0, 0, 0.28);
  }

  :deep(.custom-color-option.active) {
    box-shadow:
      inset 0 0 0 1.5px rgba(255, 255, 255, 0.35),
      0 1px 2px rgba(0, 0, 0, 0.3);
  }
}

@media (prefers-reduced-motion: reduce) {
  :deep(.color-option) {
    transition: none;
  }

  .window-background-reset {
    animation: none;
  }
}
</style>
