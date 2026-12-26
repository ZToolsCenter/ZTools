<script setup lang="ts">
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
import { Dropdown, HotkeyInput, Slider, useToast } from '@/components'
import { applyCustomColor, applyPrimaryColor } from '@/utils'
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

const showHotkeyQuickActions = ref(false)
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
type BlockedApp = { app: string; bundleId?: string; label?: string }
const superPanelBlockedApps = ref<BlockedApp[]>([])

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
 * @returns 保存完成后结束的 Promise。
 */
async function changePluginCloseDelayUnit(): Promise<void> {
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

let windowBackgroundDefaults = getDefaultWindowBackground(platform.value)
const windowBackground = ref({ ...windowBackgroundDefaults })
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

// 颜色选择器引用
const colorPickerInput = ref<HTMLInputElement | null>(null)

// 自动检查更新（保留用于设置持久化）
const autoCheckUpdate = ref(true)

// 主题色选项
const themeColors = [
  { label: '翡翠绿', value: 'green', hex: '#059669' },
  { label: '天空蓝', value: 'blue', hex: '#0284c7' },
  { label: '罗兰紫', value: 'purple', hex: '#7c3aed' },
  { label: '活力橙', value: 'orange', hex: '#ea580c' },
  { label: '宝石红', value: 'red', hex: '#dc2626' }
]

// 自定义颜色
const customColor = ref('#db2777')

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

function handleQuickActionsClickOutside(): void {
  showHotkeyQuickActions.value = false
}

function toggleHotkeyQuickActions(): void {
  showHotkeyQuickActions.value = !showHotkeyQuickActions.value
}

async function handleHotkeyPresetSelect(preset: string): Promise<void> {
  await applyHotkeyPreset(preset)
  showHotkeyQuickActions.value = false
}

async function handleHotkeyResetClick(): Promise<void> {
  await resetHotkey()
  showHotkeyQuickActions.value = false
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
    await saveSettings(superPanelBlockedApps.value.map((item) => ({ ...item })))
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
    await saveSettings(superPanelBlockedApps.value.map((item) => ({ ...item })))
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

// 打开颜色选择器
function openColorPicker(): void {
  colorPickerInput.value?.click()
}

// 处理自定义颜色变化
async function handleCustomColorChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  const color = target.value
  customColor.value = color

  // 如果当前主题色是自定义，立即应用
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
 * 组合色盘和不透明度滑块的 RGBA 色值，并实时预览。
 * @param mode 正在编辑的主题
 * @param event RGB 色盘或不透明度滑块的输入事件
 * @returns 无返回值
 */
function updateWindowBackground(mode: keyof WindowBackground, event: Event): void {
  const field = event.target as HTMLInputElement
  const current = windowBackground.value[mode]

  // 修改一个通道时沿用同一主题的其余通道。
  windowBackground.value[mode] =
    field.type === 'color'
      ? field.value + current.slice(7)
      : current.slice(0, 7) + field.valueAsNumber.toString(16).padStart(2, '0')

  // 输入事件只更新窗口，等控件确认后再保存设备配置。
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
 * 恢复指定主题的默认窗口背景色和不透明度。
 * @param mode 要重置的主题
 * @returns 设置保存完成后结束的 Promise
 */
async function resetWindowBackground(mode: keyof WindowBackground): Promise<void> {
  // 移除这一项的覆盖值，恢复宿主材质的默认叠色。
  windowBackground.value[mode] = windowBackgroundDefaults[mode]
  await saveWindowBackground(mode, null)
}

/**
 * 保存 Linux 毛玻璃开关与强度；已显示的主窗口会在主进程下一次截屏时按新值重画。
 * @param options 变更项
 * @returns 保存完成后结束的 Promise
 */
async function saveWindowBlur(options?: { enabled?: boolean; radius?: number }): Promise<void> {
  if (options?.enabled !== undefined) windowBlurEnabled.value = options.enabled
  if (options?.radius !== undefined) {
    windowBlurRadius.value = Math.min(
      MAX_WINDOW_BLUR_RADIUS,
      Math.max(MIN_WINDOW_BLUR_RADIUS, Math.round(options.radius))
    )
  }
  await saveSettings()
}

/**
 * 提交模糊强度滑块，写入范围内取整后的半径。
 * @param event 滑块变更事件
 * @returns 保存完成后结束的 Promise
 */
async function changeWindowBlurRadius(event: Event): Promise<void> {
  await saveWindowBlur({ radius: (event.target as HTMLInputElement).valueAsNumber })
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

// 处理悬浮球开关变化
async function handleFloatingBallChange(): Promise<void> {
  try {
    await window.ztools.internal.setFloatingBallEnabled(floatingBallEnabled.value)
    console.log('悬浮球设置已更新:', floatingBallEnabled.value)
  } catch (err) {
    console.error('更新悬浮球设置失败:', err)
    // 恢复状态
    floatingBallEnabled.value = !floatingBallEnabled.value
  }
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
    const settings = await window.ztools.internal.dbGet('settings-general')
    const result = await window.ztools.internal.dbPut('settings-general', {
      ...settings,
      disableGpuAcceleration: disabled
    })
    if (!result?.ok) throw new Error(result?.message || result?.error || 'GPU 设置写入失败')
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
    windowBackgroundDefaults = getDefaultWindowBackground(platform.value, material)
    windowBackground.value = {
      ...windowBackgroundDefaults,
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
      floatingBallEnabled.value = data.floatingBallEnabled ?? false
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
async function saveSettings(blockedApps?: BlockedApp[]): Promise<void> {
  try {
    // 只有自定义头像才保存到数据库，默认头像不保存
    const avatarToSave = avatar.value === defaultAvatar ? undefined : avatar.value

    // 先读取现有设置，保留本页不管理的字段（如 builtinAppShortcutsEnabled）。
    // 普通设置保存不能用页面中的旧屏蔽列表覆盖超级面板刚写入的记录；
    // 只有添加/移除屏蔽应用时才显式传入新列表。
    const existing = (await window.ztools.internal.dbGet('settings-general')) || {}
    const nextBlockedApps = blockedApps ?? existing.superPanelBlockedApps ?? []

    await window.ztools.internal.dbPut('settings-general', {
      ...existing,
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
      floatingBallEnabled: floatingBallEnabled.value,
      floatingBallLetter: floatingBallLetter.value,
      superPanelEnabled: superPanelEnabled.value,
      superPanelMouseButton: superPanelMouseButton.value,
      superPanelLongPressMs: superPanelLongPressMs.value,
      superPanelBlockedApps: nextBlockedApps.map((item: BlockedApp) => ({ ...item })),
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
    superPanelBlockedApps.value = nextBlockedApps.map((item: BlockedApp) => ({ ...item }))
  } catch (error) {
    console.error('保存设置失败:', error)
  }
}

// 从超级面板屏蔽应用后，设置窗口重新获得焦点时同步最新列表。
async function refreshBlockedAppsOnFocus(): Promise<void> {
  try {
    const data = await window.ztools.internal.dbGet('settings-general')
    superPanelBlockedApps.value = data?.superPanelBlockedApps ?? []
  } catch (error) {
    console.error('刷新超级面板屏蔽列表失败:', error)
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
  document.addEventListener('click', handleQuickActionsClickOutside)
  window.addEventListener('focus', refreshBlockedAppsOnFocus)
  void initializeSettings()
})

onUnmounted(() => {
  document.removeEventListener('click', handleQuickActionsClickOutside)
  window.removeEventListener('focus', refreshBlockedAppsOnFocus)

  // 离开设置时取消尚未确认的窗口预览。
  if (previewedWindowBackgroundMode) {
    void window.ztools.internal
      .updateWindowBackground(previewedWindowBackgroundMode, null, true)
      .catch((error) => console.error('取消窗口背景色预览失败:', error))
  }
})
</script>

<template>
  <div v-if="settingsLoaded" class="content-panel">
    <!-- ==================== 基础 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">基础</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>呼出快捷键</span>
          <span class="setting-desc">设置全局快捷键来呼出应用</span>
        </div>
        <div class="setting-control">
          <HotkeyInput v-model="hotkey" :platform="platform" @change="handleHotkeyChange" />
          <div class="quick-actions-wrapper">
            <button
              type="button"
              class="icon-btn quick-actions-trigger"
              :class="{ active: showHotkeyQuickActions }"
              title="快捷设置"
              @click.stop="toggleHotkeyQuickActions"
            >
              <div class="i-z-settings font-size-16px" />
            </button>
            <Transition name="dropdown">
              <div v-if="showHotkeyQuickActions" class="quick-actions-dropdown" @click.stop>
                <button
                  v-for="preset in hotkeyPresets"
                  :key="preset.value"
                  type="button"
                  class="quick-actions-item"
                  :class="{ active: hotkey === preset.value }"
                  @click="handleHotkeyPresetSelect(preset.value)"
                >
                  <div class="quick-actions-item-info">
                    <span class="quick-actions-item-label">{{ preset.label }}</span>
                    <span class="quick-actions-item-desc">快速应用该快捷键预设</span>
                  </div>
                </button>
                <button
                  type="button"
                  class="quick-actions-item quick-actions-item-reset"
                  @click="handleHotkeyResetClick"
                >
                  <div class="quick-actions-item-info">
                    <span class="quick-actions-item-label">重置</span>
                    <span class="quick-actions-item-desc"
                      >恢复为默认快捷键 {{ defaultHotkey }}</span
                    >
                  </div>
                </button>
              </div>
            </Transition>
          </div>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>开机自动启动</span>
          <span class="setting-desc">登录系统时自动启动应用</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input v-model="launchAtLogin" type="checkbox" @change="handleLaunchAtLoginChange" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>显示托盘图标</span>
          <span class="setting-desc">在系统托盘中显示应用图标</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input v-model="showTrayIcon" type="checkbox" @change="handleTrayIconChange" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-item blocked-apps-setting">
        <div class="blocked-apps-content">
          <div class="blocked-apps-header">
            <div class="setting-label">
              <span>唤醒黑名单</span>
              <span class="setting-desc">在指定应用窗口中按快捷键不唤醒主窗口</span>
            </div>
            <div class="setting-control">
              <button class="btn btn-sm" @click="handleAddWakeupBlacklistApp">添加当前窗口</button>
            </div>
          </div>
          <div v-if="wakeupBlacklist.length > 0" class="blocked-apps-tags">
            <span v-for="(app, index) in wakeupBlacklist" :key="app.app" class="blocked-app-tag">
              {{ app.label || app.app }}
              <button class="blocked-app-remove" @click="handleRemoveWakeupBlacklistApp(index)">
                &times;
              </button>
            </span>
          </div>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>全屏模式下忽略热键</span>
          <span class="setting-desc">当全屏应用激活时禁用快捷键（建议游戏时打开）</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="ignoreHotkeysOnFullscreen"
              type="checkbox"
              aria-label="全屏模式下忽略热键"
              @change="handleIgnoreHotkeysOnFullscreenChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>
    </div>

    <!-- ==================== 外观 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">外观</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>主题设置</span>
          <span class="setting-desc">选择应用的主题外观</span>
        </div>
        <div class="setting-control">
          <Dropdown v-model="theme" :options="themeOptions" @change="handleThemeChange" />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>紧凑顶部栏</span>
          <span class="setting-desc">缩小主搜索框和插件顶部栏，显示更多内容</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="compactMainWindowHeader"
              type="checkbox"
              aria-label="紧凑顶部栏"
              @change="handleCompactMainWindowHeaderChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>主题色</span>
          <span class="setting-desc">自定义应用的主色调</span>
        </div>
        <div class="setting-control color-control">
          <div
            v-for="color in themeColors"
            :key="color.value"
            class="color-option"
            :class="{ active: primaryColor === color.value }"
            :style="{ backgroundColor: color.hex }"
            :title="color.label"
            @click="handlePrimaryColorChange(color.value)"
          ></div>
          <div
            class="color-option custom-color-option"
            :class="{ active: primaryColor === 'custom' }"
            :style="{ backgroundColor: customColor }"
            title="自定义"
            @click="handleSelectCustomColor"
          ></div>
          <button v-if="primaryColor === 'custom'" class="btn btn-sm" @click="openColorPicker">
            自定义
          </button>
          <input
            ref="colorPickerInput"
            type="color"
            :value="customColor"
            class="color-picker-hidden"
            @input="handleCustomColorChange"
          />
        </div>
      </div>

      <div v-if="platform !== 'linux'" class="setting-item window-opacity-setting">
        <div class="setting-label">
          <span>窗口不透明度</span>
          <span class="setting-desc">调整窗口的透明度</span>
        </div>
        <div class="setting-control opacity-control">
          <Slider
            v-model="opacity"
            :min="0.3"
            :max="1"
            :step="0.01"
            :formatter="(value) => `${Math.round(value * 100)}%`"
            @change="handleOpacityChange"
          />
        </div>
      </div>

      <template v-if="platform === 'darwin' || platform === 'win32' || platform === 'linux'">
        <div v-for="{ mode, label } in windowBackgroundOptions" :key="mode" class="setting-item">
          <label class="setting-label" :for="`window-background-${mode}`">
            <span>{{ label }}</span>
          </label>
          <div class="setting-control window-background-color-control">
            <span aria-hidden="true">{{ windowBackground[mode] }}</span>
            <input
              :id="`window-background-${mode}`"
              :value="windowBackground[mode].slice(0, 7)"
              :style="{ '--window-background-alpha': getWindowBackgroundAlpha(mode) / 255 }"
              type="color"
              @input="updateWindowBackground(mode, $event)"
              @change="saveWindowBackground(mode)"
            />
            <label class="window-background-opacity">
              <span>不透明度</span>
              <input
                :id="`window-background-${mode}-alpha`"
                :value="getWindowBackgroundAlpha(mode)"
                :aria-label="`${label}不透明度`"
                type="range"
                :min="platform === 'linux' ? 77 : 0"
                max="255"
                @input="updateWindowBackground(mode, $event)"
                @change="saveWindowBackground(mode)"
              />
              <span aria-hidden="true">
                {{ Math.round(getWindowBackgroundAlpha(mode) / 2.55) }}%
              </span>
            </label>
            <button
              type="button"
              class="icon-btn window-background-reset"
              title="恢复默认背景色"
              :aria-label="`恢复${label}默认值`"
              @click="resetWindowBackground(mode)"
            >
              <span class="i-z-reset font-size-20px" aria-hidden="true" />
            </button>
          </div>
        </div>
      </template>

      <template v-if="platform === 'linux'">
        <div class="setting-item">
          <div class="setting-label">
            <span>毛玻璃模糊</span>
            <span class="setting-desc">唤出窗口时截取它下方的桌面并模糊；Wayland 会话不支持</span>
          </div>
          <div class="setting-control">
            <label class="toggle">
              <input
                v-model="windowBlurEnabled"
                type="checkbox"
                aria-label="毛玻璃模糊"
                @change="saveWindowBlur({ enabled: windowBlurEnabled })"
              />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>

        <div v-if="windowBlurEnabled" class="setting-item">
          <div class="setting-label">
            <span>模糊强度</span>
            <span class="setting-desc">数值越大越模糊，文字与图标保持清晰可读</span>
          </div>
          <div class="setting-control window-background-opacity">
            <input
              :value="windowBlurRadius"
              :min="MIN_WINDOW_BLUR_RADIUS"
              :max="MAX_WINDOW_BLUR_RADIUS"
              aria-label="模糊强度"
              type="range"
              @input="windowBlurRadius = ($event.target as HTMLInputElement).valueAsNumber"
              @change="changeWindowBlurRadius"
            />
            <span aria-hidden="true">{{ windowBlurRadius }}px</span>
          </div>
        </div>
      </template>

      <div class="setting-item wallpaper-setting-item">
        <div class="setting-label">
          <span>主搜索窗口壁纸</span>
          <span class="setting-desc">图片副本保存在 .ztools/avatar，超宽图片会自动压缩</span>
        </div>
        <div class="setting-control wallpaper-control">
          <div v-if="searchWallpaper" class="wallpaper-preview-wrapper">
            <img
              v-if="!searchWallpaperPreviewFailed"
              :src="searchWallpaper.url"
              class="wallpaper-preview"
              alt="主搜索窗口壁纸预览"
              draggable="false"
              @load="searchWallpaperPreviewFailed = false"
              @error="searchWallpaperPreviewFailed = true"
            />
            <div v-else class="wallpaper-preview wallpaper-preview-error">图片不可用</div>
          </div>
          <div class="wallpaper-actions">
            <span v-if="searchWallpaper" class="wallpaper-file-name" :title="searchWallpaper.path">
              {{ searchWallpaperFileName }}
            </span>
            <div class="wallpaper-buttons">
              <button class="btn" @click="handleSelectSearchWallpaper">
                {{ searchWallpaper ? '更换图片' : '选择图片' }}
              </button>
              <button v-if="searchWallpaper" class="btn" @click="handleClearSearchWallpaper">
                清除
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="searchWallpaper" class="setting-item">
        <div class="setting-label">
          <span>壁纸透明度</span>
          <span class="setting-desc">只调整壁纸图片层，不影响窗口和文字透明度</span>
        </div>
        <div class="setting-control opacity-control">
          <Slider
            v-model="searchWallpaper.opacity"
            :min="0.05"
            :max="1"
            :step="0.05"
            :formatter="(value) => `${Math.round(value * 100)}%`"
            @change="handleSearchWallpaperEffectChange"
          />
        </div>
      </div>

      <div v-if="searchWallpaper" class="setting-item">
        <div class="setting-label">
          <span>壁纸模糊</span>
          <span class="setting-desc">模糊仅作用于壁纸图片，范围 0 至 20 像素</span>
        </div>
        <div class="setting-control opacity-control">
          <Slider
            v-model="searchWallpaper.blur"
            :min="0"
            :max="20"
            :step="1"
            :formatter="(value) => `${value}px`"
            @change="handleSearchWallpaperEffectChange"
          />
        </div>
      </div>
    </div>

    <!-- ==================== 终端打开 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">终端打开</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>打开终端应用</span>
          <span class="setting-desc">从 Finder 唤出「在终端打开」时使用的终端</span>
        </div>
        <div class="setting-control">
          <Dropdown v-model="terminal" :options="terminalOptions" @change="saveSettings" />
        </div>
      </div>

      <div v-if="terminal === 'custom'" class="setting-item">
        <div class="setting-label">
          <span>自定义命令</span>
          <span class="setting-desc"
            >用 {path} 代表目标目录，如 ghostty --working-directory={path}</span
          >
        </div>
        <div class="setting-control">
          <input
            v-model="terminalCustomCommand"
            type="text"
            class="input"
            placeholder="alacritty --working-directory={path}"
            @blur="saveSettings"
            @keyup.enter="saveSettings"
          />
        </div>
      </div>
    </div>

    <!-- ==================== 搜索 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">搜索</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>搜索框提示文字</span>
          <span class="setting-desc">自定义搜索框的占位提示文字</span>
        </div>
        <div class="setting-control">
          <input
            v-model="placeholder"
            type="text"
            class="input"
            placeholder="输入提示文字"
            @blur="handlePlaceholderChange"
            @keyup.enter="handlePlaceholderChange"
          />
          <button
            v-if="placeholder !== defaultPlaceholder"
            class="btn btn-icon"
            title="重置"
            @click="handleResetPlaceholder"
          >
            <div class="i-z-refresh font-size-20px" />
          </button>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>搜索框头像</span>
          <span class="setting-desc">自定义搜索框右侧显示的头像</span>
        </div>
        <div class="setting-control avatar-control">
          <img
            v-if="avatar"
            :src="avatar"
            :class="['avatar-preview', { 'default-avatar': avatar === defaultAvatar }]"
            alt="头像预览"
            draggable="false"
          />
          <button class="btn" @click="handleSelectAvatar">选择图片</button>
          <button
            v-if="avatar !== defaultAvatar"
            class="btn btn-icon"
            title="重置"
            @click="handleResetAvatar"
          >
            <div class="i-z-refresh font-size-20px" />
          </button>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>搜索框模式</span>
          <span class="setting-desc">选择搜索框的显示模式</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="searchMode"
            :options="searchModeOptions"
            @change="handleSearchModeChange"
          />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>搜索框显示最近使用</span>
          <span class="setting-desc">开启后搜索框将显示最近使用的应用</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="showRecentInSearch"
              type="checkbox"
              @change="handleShowRecentInSearchChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>匹配推荐</span>
          <span class="setting-desc">
            开启后显示匹配推荐分组(建议不要关闭否则带 over 匹配无法正常运行)
          </span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="showMatchRecommendation"
              type="checkbox"
              @change="handleShowMatchRecommendationChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div v-if="showRecentInSearch && searchMode === 'aggregate'" class="setting-item">
        <div class="setting-label">
          <span>最近使用显示行数</span>
          <span class="setting-desc">设置最近使用列表显示的行数（每行9个）</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="recentRows"
            :options="recentRowsOptions"
            @change="handleRecentRowsChange"
          />
        </div>
      </div>

      <div v-if="searchMode === 'aggregate'" class="setting-item">
        <div class="setting-label">
          <span>固定栏显示行数</span>
          <span class="setting-desc">设置已固定应用列表显示的行数（每行9个）</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="pinnedRows"
            :options="pinnedRowsOptions"
            @change="handlePinnedRowsChange"
          />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>本地应用搜索</span>
          <span class="setting-desc">开启后搜索结果将包含本地安装的应用</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input v-model="localAppSearch" type="checkbox" @change="handleLocalAppSearchChange" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>空格打开指令</span>
          <span class="setting-desc">搜索框为空时按空格键打开选中的指令</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="spaceOpenCommand"
              type="checkbox"
              @change="handleSpaceOpenCommandChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-item tab-target-setting-item">
        <div class="setting-label">
          <span>Tab 功能</span>
          <span class="setting-desc">设置 Tab 键用于切换选中项，或直接进入指定指令</span>
        </div>
        <div class="setting-control-column">
          <div class="setting-control">
            <Dropdown
              v-model="tabKeyFunction"
              :options="tabKeyFunctionOptions"
              @change="handleTabKeyFunctionChange"
            />
          </div>
        </div>
      </div>

      <div v-if="tabKeyFunction === 'target-command'" class="setting-item tab-target-setting-item">
        <div class="setting-label">
          <span>Tab 键目标指令</span>
          <span class="setting-desc"
            >配置后在搜索框输入文字按 Tab 键可直接进入对应指令，常用于快速打开 AI 对话等场景</span
          >
        </div>
        <div class="setting-control-column">
          <div class="setting-control">
            <input
              v-model="tabTargetCommand"
              type="text"
              class="input"
              placeholder="例如：AI助手/对话"
              @blur="handleTabTargetChange"
              @keyup.enter="handleTabTargetChange"
            />
            <button
              v-if="tabTargetCommand"
              class="btn btn-icon"
              title="清除"
              @click="handleClearTabTarget"
            >
              <div class="i-z-close font-size-20px" />
            </button>
          </div>
          <div class="hotkey-presets">
            <button
              class="hotkey-preset-btn"
              :class="{ active: tabTargetCommand === 'AI助手/AI对话' }"
              @click="applyTabTargetPreset('AI助手/AI对话')"
            >
              AI提问
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- ==================== 行为 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">行为</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>自动粘贴搜索框</span>
          <span class="setting-desc">复制文本后在设定时间内打开窗口自动粘贴</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="autoPaste"
            :options="autoPasteOptions"
            @change="handleAutoPasteChange"
          />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>隐藏主窗口后节省模式</span>
          <span class="setting-desc">
            搜索窗口和超级面板各自隐藏达到设定时间后释放内存，下次唤醒时重新加载。搜索窗口会等待其中的插件退出。
          </span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="mainWindowSleepEnabled"
              type="checkbox"
              aria-label="隐藏主窗口后节省模式"
              @change="saveSettings"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>
      <div v-if="mainWindowSleepEnabled" class="setting-item">
        <div class="setting-label"><span>隐藏后等待时间</span></div>
        <div class="setting-control">
          <input
            :value="mainWindowSleepSeconds"
            type="number"
            class="input"
            min="1"
            step="1"
            required
            aria-label="隐藏后等待时间"
            style="width: 80px"
            @change="changeMainWindowSleepSeconds"
          />
          <span>秒</span>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>自动清空搜索框</span>
          <span class="setting-desc">窗口显示状态切换后自动清空搜索框内容的时间</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="autoClear"
            :options="autoClearOptions"
            @change="handleAutoClearChange"
          />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>插件内 ESC 直接隐藏</span>
          <span class="setting-desc">在插件中按 ESC 直接隐藏主窗口，下次呼出时显示搜索</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="hideMainWindowOnPluginEsc"
              type="checkbox"
              aria-label="插件内 ESC 直接隐藏"
              @change="handleHideMainWindowOnPluginEscChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>自动返回到搜索</span>
          <span class="setting-desc">主窗口打开插件后隐藏，在设定时间后自动返回搜索界面</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="autoBackToSearch"
            :options="availableAutoBackToSearchOptions"
            @change="handleAutoBackToSearchChange"
          />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>插件延时关闭时间</span>
          <span class="setting-desc">
            退出插件或隐藏主窗口后开始计时，继续使用时取消计时。设为 0 可停用。
          </span>
        </div>
        <div class="setting-control plugin-close-delay-control">
          <input
            :value="pluginCloseDelay.value"
            type="number"
            class="input"
            min="0"
            :max="pluginCloseDelayMax"
            step="1"
            required
            aria-label="插件延时关闭时间"
            @change="changePluginCloseDelayValue"
          />
          <select
            v-model="pluginCloseDelay.unit"
            class="select"
            aria-label="插件延时关闭单位"
            @change="changePluginCloseDelayUnit"
          >
            <option value="seconds">秒</option>
            <option value="minutes">分钟</option>
          </select>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>窗口呼出位置</span>
          <span class="setting-desc">每次呼出主窗口时的定位策略</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="windowPositionStrategy"
            :options="windowPositionStrategyOptions"
            @change="handleWindowPositionStrategyChange"
          />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>插件默认高度</span>
          <span class="setting-desc">设置进入插件时的默认高度（像素）</span>
        </div>
        <div class="setting-control">
          <input
            v-model.number="windowDefaultHeight"
            type="number"
            class="input"
            placeholder="600"
            min="200"
            @blur="handleWindowDefaultHeightChange"
            @keyup.enter="handleWindowDefaultHeightChange"
          />
          <button
            v-if="windowDefaultHeight !== 541"
            class="btn btn-icon"
            title="重置"
            @click="resetWindowDefaultHeight"
          >
            <div class="i-z-refresh font-size-20px" />
          </button>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>剪贴板历史保存天数</span>
          <span class="setting-desc">剪贴板历史记录的保留时长（天）</span>
        </div>
        <div class="setting-control">
          <input
            v-model.number="clipboardRetentionDays"
            type="number"
            class="input"
            placeholder="180"
            min="1"
            max="3650"
            @blur="handleClipboardRetentionDaysChange"
            @keyup.enter="handleClipboardRetentionDaysChange"
          />
          <button
            v-if="clipboardRetentionDays !== 180"
            class="btn btn-icon"
            title="重置"
            @click="resetClipboardRetentionDays"
          >
            <div class="i-z-refresh font-size-20px" />
          </button>
        </div>
      </div>
    </div>

    <!-- ==================== 超级面板 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">超级面板</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>启用超级面板</span>
          <span class="setting-desc">长按鼠标按键弹出超级面板，快速访问应用和插件</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="superPanelEnabled"
              type="checkbox"
              @change="handleSuperPanelEnabledChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div v-if="superPanelEnabled" class="setting-item">
        <div class="setting-label">
          <span>鼠标按键弹出</span>
          <span class="setting-desc">选择触发超级面板的鼠标按键</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="superPanelTriggerMode"
            :options="superPanelMouseButtonOptions"
            @change="handleSuperPanelTriggerModeChange"
          />
        </div>
      </div>

      <div v-if="superPanelEnabled && superPanelTriggerMode.endsWith('-long')" class="setting-item">
        <div class="setting-label">
          <span>长按响应时间</span>
          <span class="setting-desc">长按鼠标按键多少毫秒后弹出超级面板</span>
        </div>
        <div class="setting-control">
          <input
            v-model.number="superPanelLongPressMs"
            type="number"
            class="input"
            placeholder="500"
            min="200"
            max="3000"
            @blur="handleSuperPanelLongPressMsChange"
            @keyup.enter="handleSuperPanelLongPressMsChange"
          />
        </div>
      </div>

      <div v-if="superPanelEnabled" class="setting-item">
        <div class="setting-label">
          <span>翻译</span>
          <span class="setting-desc"
            >翻译能力已迁移至「提供商 → 翻译」，点击前往管理翻译引擎与提供商</span
          >
        </div>
        <div class="setting-control">
          <button class="btn" @click="goToTranslationProviders">前往翻译</button>
        </div>
      </div>

      <div v-if="superPanelEnabled" class="setting-item blocked-apps-setting">
        <div class="blocked-apps-content">
          <div class="blocked-apps-header">
            <div class="setting-label">
              <span>屏蔽弹出</span>
              <span class="setting-desc">在指定应用窗口中不触发超级面板</span>
            </div>
            <div class="setting-control">
              <button class="btn btn-sm" @click="handleAddBlockedApp">添加当前窗口</button>
            </div>
          </div>
          <div
            v-if="superPanelEnabled && superPanelBlockedApps.length > 0"
            class="blocked-apps-tags"
          >
            <span
              v-for="(app, index) in superPanelBlockedApps"
              :key="app.app"
              class="blocked-app-tag"
            >
              {{ app.label || app.app }}
              <button class="blocked-app-remove" @click="handleRemoveBlockedApp(index)">
                &times;
              </button>
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- ==================== 悬浮球 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">悬浮球</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>显示悬浮球</span>
          <span class="setting-desc"
            >在桌面显示一个置顶悬浮球，点击可快速启动/隐藏主界面，支持拖入文件到悬浮球</span
          >
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="floatingBallEnabled"
              type="checkbox"
              @change="handleFloatingBallChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div v-if="floatingBallEnabled" class="setting-item">
        <div class="setting-label">
          <span>悬浮球文字</span>
          <span class="setting-desc">自定义悬浮球上显示的文字，默认为 Z</span>
        </div>
        <div class="setting-control">
          <input
            v-model="floatingBallLetter"
            type="text"
            class="input"
            placeholder="Z"
            maxlength="2"
            style="width: 60px; text-align: center"
            @blur="handleFloatingBallLetterChange"
            @keyup.enter="handleFloatingBallLetterChange"
          />
        </div>
      </div>

      <div v-if="floatingBallEnabled" class="setting-item">
        <div class="setting-label">
          <span>悬浮球双击目标指令</span>
          <span class="setting-desc"
            >配置后双击悬浮球可直接进入对应指令，常用于快速打开 AI 对话等场景</span
          >
        </div>
        <div class="setting-control">
          <input
            v-model="floatingBallDoubleClickCommand"
            type="text"
            class="input"
            placeholder="例如：AI助手/对话"
            @blur="handleFloatingBallDoubleClickChange"
            @keyup.enter="handleFloatingBallDoubleClickChange"
          />
          <button
            v-if="floatingBallDoubleClickCommand"
            class="btn btn-icon"
            title="清除"
            @click="handleClearFloatingBallDoubleClick"
          >
            <div class="i-z-close font-size-20px" />
          </button>
        </div>
      </div>
    </div>

    <!-- ==================== 网络 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">网络</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>网络代理</span>
          <span class="setting-desc">配置 HTTP/HTTPS 代理服务器</span>
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input v-model="proxyEnabled" type="checkbox" @change="handleProxyEnabledChange" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div v-if="proxyEnabled" class="setting-item">
        <div class="setting-label">
          <span>代理地址</span>
          <span class="setting-desc">格式: http://host:port 或 socks5://host:port</span>
        </div>
        <div class="setting-control">
          <input
            v-model="proxyUrl"
            type="text"
            class="input"
            placeholder="例如: http://127.0.0.1:7890"
            @blur="handleProxyUrlChange"
            @keyup.enter="handleProxyUrlChange"
          />
        </div>
      </div>
    </div>

    <!-- ==================== 开发者 ==================== -->
    <div class="setting-group">
      <h3 class="setting-group-title">开发者</h3>

      <div class="setting-item">
        <div class="setting-label">
          <span>开发者工具位置</span>
          <span class="setting-desc">设置插件开发者工具的默认打开位置</span>
        </div>
        <div class="setting-control">
          <Dropdown
            v-model="devToolsMode"
            :options="devToolsModeOptions"
            style="min-width: 200px"
            @change="handleDevToolsModeChange"
          />
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span id="gpu-acceleration-label">{{
            platform === 'win32' ? '完全禁用 GPU 加速' : '关闭 GPU 加速'
          }}</span>
          <span v-if="platform === 'win32'" class="setting-desc">
            默认仅关闭 GPU 图层合成，保留 3D
            等硬件加速。遇到渲染兼容性问题时可开启此项，修改后需重启。
          </span>
          <span v-else class="setting-desc"
            >禁用硬件加速渲染，可解决白屏、渲染异常等 GPU 兼容性问题，修改后需重启应用生效</span
          >
        </div>
        <div class="setting-control">
          <label class="toggle">
            <input
              v-model="disableGpuAcceleration"
              type="checkbox"
              aria-labelledby="gpu-acceleration-label"
              :disabled="savingGpuAcceleration"
              @change="handleDisableGpuAccelerationChange"
            />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>
    </div>
  </div>
  <div v-else class="content-panel" aria-busy="true"></div>
</template>

<style scoped>
/* 原生亚克力不与整窗透明度混用；分离时按当前宿主的材质更新。 */
:global(html[data-material='acrylic'] .window-opacity-setting) {
  display: none;
}
.content-panel {
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 20px;
  background: var(--bg-color);
}

/* 设置分组 */
.setting-group {
  margin-bottom: 28px;
}

.setting-group:last-child {
  margin-bottom: 0;
}

.setting-group-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--primary-color);
  margin: 0 0 4px 0;
  line-height: 1.4;
}

/* 设置项 */
.setting-item {
  position: relative;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 20px 0;
}

.setting-item:not(:last-child)::after {
  content: '';
  position: absolute;
  right: 30px;
  bottom: 0;
  left: 30px;
  height: 1px;
  background: linear-gradient(to right, transparent, var(--divider-color) 10% 90%, transparent);
  pointer-events: none;
}

.setting-label {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.setting-label > span:first-child {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
}

.setting-desc {
  font-size: 12px;
  color: var(--text-secondary);
}

.linux-blur-hint {
  margin: -4px 0 4px;
  padding-inline-start: 2px;
  line-height: 1.5;
}

.setting-control {
  display: flex;
  align-items: center;
  gap: 10px;
}

.plugin-close-delay-control {
  flex-shrink: 0;
  margin-inline-start: 12px;
}

.plugin-close-delay-control > .input,
.plugin-close-delay-control > .select {
  width: 90px;
  min-width: 0;
}

.quick-actions-wrapper {
  position: relative;
}

.quick-actions-trigger {
  color: var(--text-secondary);
}

.quick-actions-trigger:hover {
  background: var(--hover-bg);
  color: var(--primary-color);
}

.quick-actions-trigger.active {
  background: var(--hover-bg);
  color: var(--primary-color);
}

.quick-actions-dropdown {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: 240px;
  background: var(--dialog-bg, var(--bg-color));
  border: 1px solid var(--divider-color);
  border-radius: 10px;
  box-shadow: 0 8px 24px var(--shadow-color);
  z-index: 100;
  overflow: hidden;
}

.quick-actions-item {
  width: 100%;
  display: flex;
  align-items: center;
  padding: 10px 14px;
  gap: 12px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease;
}

.quick-actions-item + .quick-actions-item {
  border-top: 1px solid var(--divider-color);
}

.quick-actions-item:hover {
  background: var(--hover-bg);
}

.quick-actions-item.active {
  background: var(--primary-light-bg);
}

.quick-actions-item-reset:hover .quick-actions-item-label {
  color: var(--primary-color);
}

.quick-actions-item-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.quick-actions-item-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-color);
}

.quick-actions-item-desc {
  font-size: 11px;
  line-height: 1.3;
  color: var(--text-secondary);
}

.dropdown-enter-active {
  transition:
    opacity 0.15s ease,
    transform 0.15s ease;
}

.dropdown-leave-active {
  transition:
    opacity 0.1s ease,
    transform 0.1s ease;
}

.dropdown-enter-from,
.dropdown-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.98);
}

/* 不透明度控制 */
.opacity-control {
  min-width: 250px;
  gap: 12px;
}

.wallpaper-setting-item {
  align-items: flex-start;
}

.window-background-color-control {
  gap: 10px;
  font-variant-numeric: tabular-nums;
}

.window-background-color-control input[type='color'] {
  width: 40px;
  height: 28px;
  padding: 2px;
  border: 1px solid var(--control-border);
  border-radius: 5px;
  background: var(--control-bg);
  cursor: pointer;
}

.window-background-color-control input[type='color']::-webkit-color-swatch {
  opacity: var(--window-background-alpha);
}

.window-background-opacity {
  display: flex;
  align-items: center;
  gap: 6px;
}

.window-background-opacity input {
  width: 86px;
  accent-color: var(--primary-color);
  cursor: pointer;
}

.window-background-opacity span:last-child {
  min-width: 4ch;
  text-align: right;
}

.window-background-reset:hover,
.window-background-reset:focus-visible {
  color: var(--primary-color);
}

.wallpaper-control {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  min-width: 360px;
}

.wallpaper-preview-wrapper {
  width: 96px;
  height: 60px;
  flex: 0 0 auto;
  overflow: hidden;
  border: 1px solid var(--control-border);
  border-radius: 6px;
  background: var(--control-bg);
}

.wallpaper-preview {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.wallpaper-preview-error {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px;
  color: var(--text-secondary);
  font-size: 11px;
  text-align: center;
}

.wallpaper-actions {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.wallpaper-file-name {
  max-width: 230px;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wallpaper-buttons {
  display: flex;
  gap: 8px;
}

/* 文本输入框 - 只设置布局，颜色由 global.css 控制 */
:deep(.input) {
  min-width: 250px;
}

/* 头像控制 */
.avatar-control {
  display: flex;
  align-items: center;
  gap: 10px;
}

.avatar-preview {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  object-fit: cover;
  border: 2px solid var(--control-border);
}

/* 颜色选择器 */
/* 组合控件（如：开关+按钮） */
.combined-control {
  gap: 16px;
}

.color-control {
  display: flex;
  gap: 12px;
}

.color-option {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  cursor: pointer;
  transition: all 0.2s;
  position: relative;
  border: 2px solid transparent;
  box-shadow:
    0 0 0 1px rgba(0, 0, 0, 0.1),
    0 1px 3px rgba(0, 0, 0, 0.15);
}

.color-option:hover {
  transform: scale(1.1);
}

.color-option.active {
  border-color: var(--text-color);
  transform: scale(1.1);
}

.color-option.active::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 8px;
  height: 8px;
  background: white;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
}

/* 自定义颜色选择器 */
.custom-color-option {
  position: relative;
  overflow: hidden;
}

/* 隐藏的颜色选择器 */
.color-picker-hidden {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
}

/* 自定义按钮 */

/* Tab 目标设置项 */
.tab-target-setting-item {
  align-items: flex-start;
}

.setting-control-column {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.hotkey-presets {
  display: flex;
  gap: 6px;
}

.hotkey-preset-btn {
  padding: 3px 10px;
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--control-bg);
  border: 1px solid var(--control-border);
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
}

.hotkey-preset-btn:hover {
  color: var(--primary-color);
  background: var(--primary-light-bg);
  border-color: var(--primary-color);
}

.hotkey-preset-btn.active {
  color: var(--primary-color);
  background: var(--primary-light-bg);
  border-color: var(--primary-color);
  font-weight: 500;
}

.blocked-apps-content {
  width: 100%;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.blocked-apps-header {
  display: flex;
  justify-content: space-between;
}

.blocked-apps-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  background-color: var(--control-bg);
  border-radius: 4px;
  border: 2px solid var(--control-border);
}

.blocked-app-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  font-size: 12px;
  background: var(--control-bg);
  border: 1px solid var(--control-border);
  border-radius: 6px;
  color: var(--text-color);
  transition: border-color 0.2s;
}

.blocked-app-tag:hover {
  border-color: var(--danger-color);
}

.blocked-app-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  border-radius: 50%;
  transition:
    color 0.2s,
    background 0.2s;
}

.blocked-app-remove:hover {
  color: var(--danger-color);
  background: var(--danger-light-bg);
}
</style>
