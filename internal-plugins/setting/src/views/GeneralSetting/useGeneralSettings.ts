import { applyPrimaryColor } from '@ui/utils/theme'
import {
  computed,
  inject,
  onMounted,
  onUnmounted,
  provide,
  ref,
  type ComputedRef,
  type InjectionKey,
  type Ref
} from 'vue'
import {
  DEFAULT_AVATAR,
  DEFAULT_PLACEHOLDER,
  type AutoBackToSearchOption,
  type AutoClearOption,
  type AutoPasteOption,
  type ListQuickLaunchModifier,
  type MouseButtonType,
  type PrimaryColor,
  type TerminalType,
  type ThemeType,
  type WindowPositionStrategy
} from '@/constants'
import {
  DEFAULT_MAIN_WINDOW_SLEEP_SECONDS,
  normalizeMainWindowSleepSeconds
} from '@shared/mainWindowSleep'
import { normalizePluginCloseDelay, type PluginCloseDelay } from '@shared/pluginCloseDelay'
import { normalizeSearchWallpaperConfig, type SearchWallpaperConfig } from '@shared/searchWallpaper'
import {
  getDefaultWindowBackground,
  normalizeWindowBackground,
  type WindowBackground
} from '@shared/windowBackground'
import { normalizeWindowBlurSettings } from '@shared/windowBlur'

export type GeneralPlatform = 'darwin' | 'win32' | 'linux'

export interface AppBlacklistItem {
  app: string
  bundleId?: string
  label?: string
}

export type DevToolsMode = 'right' | 'bottom' | 'undocked' | 'detach'

export interface GeneralSettingsContext {
  platform: Ref<GeneralPlatform>
  settingsLoaded: Ref<boolean>
  defaultHotkey: ComputedRef<string>

  // 基础
  hotkey: Ref<string>
  launchAtLogin: Ref<boolean>
  showTrayIcon: Ref<boolean>
  wakeupBlacklist: Ref<AppBlacklistItem[]>
  ignoreHotkeysOnFullscreen: Ref<boolean>

  // 外观
  theme: Ref<ThemeType>
  compactMainWindowHeader: Ref<boolean>
  primaryColor: Ref<PrimaryColor>
  customColor: Ref<string>
  opacity: Ref<number>
  windowBackgroundDefaults: Ref<WindowBackground>
  windowBackground: Ref<WindowBackground>
  previewedWindowBackgroundMode: Ref<keyof WindowBackground | null>
  windowBlurEnabled: Ref<boolean>
  windowBlurRadius: Ref<number>
  searchWallpaper: Ref<SearchWallpaperConfig | null>

  // 终端打开
  terminal: Ref<TerminalType>
  terminalCustomCommand: Ref<string>

  // 搜索
  placeholder: Ref<string>
  avatar: Ref<string>
  showSearchPlaceholder: Ref<boolean>
  showSearchLogo: Ref<boolean>
  searchMode: Ref<'aggregate' | 'list'>
  listQuickLaunchModifier: Ref<ListQuickLaunchModifier>
  gridRowWrap: Ref<boolean>
  showRecentInSearch: Ref<boolean>
  showMatchRecommendation: Ref<boolean>
  recentRows: Ref<number>
  pinnedRows: Ref<number>
  localAppSearch: Ref<boolean>
  spaceOpenCommand: Ref<boolean>
  tabKeyFunction: Ref<'navigate' | 'target-command'>
  tabTargetCommand: Ref<string>

  // 行为
  autoPaste: Ref<AutoPasteOption>
  mainWindowSleepEnabled: Ref<boolean>
  mainWindowSleepSeconds: Ref<number>
  autoClear: Ref<AutoClearOption>
  hideMainWindowOnPluginEsc: Ref<boolean>
  autoBackToSearch: Ref<AutoBackToSearchOption>
  pluginCloseDelay: Ref<PluginCloseDelay>
  windowPositionStrategy: Ref<WindowPositionStrategy>
  windowDefaultHeight: Ref<number>
  clipboardRetentionDays: Ref<number>

  // 超级面板 & 悬浮球
  superPanelEnabled: Ref<boolean>
  superPanelMouseButton: Ref<MouseButtonType>
  superPanelLongPressMs: Ref<number>
  superPanelBlockedApps: Ref<AppBlacklistItem[]>
  floatingBallEnabled: Ref<boolean>
  floatingBallDoubleClickCommand: Ref<string>
  updateFloatingBallEnabled: (enabled: boolean) => Promise<void>

  // 网络 & 开发者
  proxyEnabled: Ref<boolean>
  proxyUrl: Ref<string>
  devToolsMode: Ref<DevToolsMode>
  disableGpuAcceleration: Ref<boolean>

  // 持久化
  saveSettings: () => Promise<boolean>
}

// 使用全局注册表 Symbol.for 保持跨模块实例唯一性，避免 Vite 开发态 HMR 局部热更新产生双份模块实例导致 provide/inject 键失配。
const GENERAL_SETTINGS_KEY: InjectionKey<GeneralSettingsContext> = Symbol.for(
  'ztools:setting:GeneralSettingsContext'
)

/**
 * 校验并规范化列表模式数字快捷启动修饰键配置。
 *
 * @param value 数据库读取到的原始修饰键值。
 * @returns 合法的修饰键枚举值，缺省或非法时回退为 'off'。
 */
function normalizeListQuickLaunchModifier(value: unknown): ListQuickLaunchModifier {
  // 仅保留契约定义的修饰键枚举，异常或历史缺省值统一关闭。
  if (value === 'alt' || value === 'ctrl' || value === 'meta' || value === 'off') {
    return value
  }
  return 'off'
}

/**
 * 创建并提供通用设置页面的共享状态、初始化加载、持久化保存与宿主事件订阅。
 *
 * @returns 通用设置上下文对象。
 */
export function useGeneralSettings(): GeneralSettingsContext {
  const platform = ref<GeneralPlatform>('darwin')
  const settingsLoaded = ref(false)
  const defaultHotkey = computed(() => (platform.value === 'win32' ? 'Alt+Z' : 'Option+Z'))

  // 基础
  const hotkey = ref('')
  const launchAtLogin = ref(false)
  const showTrayIcon = ref(true)
  const wakeupBlacklist = ref<AppBlacklistItem[]>([])
  const ignoreHotkeysOnFullscreen = ref(false)

  // 外观
  const theme = ref<ThemeType>('system')
  const compactMainWindowHeader = ref(false)
  const primaryColor = ref<PrimaryColor>('green')
  const customColor = ref('#db2777')
  const opacity = ref(1)
  const windowBackgroundDefaults = ref(getDefaultWindowBackground(platform.value))
  const windowBackground = ref({ ...windowBackgroundDefaults.value })
  const previewedWindowBackgroundMode = ref<keyof WindowBackground | null>(null)
  const windowBlurEnabled = ref(true)
  const windowBlurRadius = ref(18)
  const searchWallpaper = ref<SearchWallpaperConfig | null>(null)

  // 终端打开
  const terminal = ref<TerminalType>('default')
  const terminalCustomCommand = ref('')

  // 搜索
  const placeholder = ref(DEFAULT_PLACEHOLDER)
  const avatar = ref(DEFAULT_AVATAR)
  const showSearchPlaceholder = ref(true)
  const showSearchLogo = ref(true)
  const searchMode = ref<'aggregate' | 'list'>('aggregate')
  const listQuickLaunchModifier = ref<ListQuickLaunchModifier>('off')
  const gridRowWrap = ref(false)
  const showRecentInSearch = ref(true)
  const showMatchRecommendation = ref(true)
  const recentRows = ref(2)
  const pinnedRows = ref(2)
  const localAppSearch = ref(true)
  const spaceOpenCommand = ref(false)
  const tabKeyFunction = ref<'navigate' | 'target-command'>('navigate')
  const tabTargetCommand = ref('')

  // 行为
  const autoPaste = ref<AutoPasteOption>('3s')
  const mainWindowSleepEnabled = ref(false)
  const mainWindowSleepSeconds = ref(DEFAULT_MAIN_WINDOW_SLEEP_SECONDS)
  const autoClear = ref<AutoClearOption>('immediately')
  const hideMainWindowOnPluginEsc = ref(false)
  const autoBackToSearch = ref<AutoBackToSearchOption>('never')
  const pluginCloseDelay = ref(normalizePluginCloseDelay(undefined))
  const windowPositionStrategy = ref<WindowPositionStrategy>('remember')
  const windowDefaultHeight = ref(541)
  const clipboardRetentionDays = ref(180)

  // 超级面板 & 悬浮球
  const superPanelEnabled = ref(false)
  const superPanelMouseButton = ref<MouseButtonType>('middle')
  const superPanelLongPressMs = ref(500)
  const superPanelBlockedApps = ref<AppBlacklistItem[]>([])
  // 开关已迁移到「提供商 → 翻译」，仅保留字段以兼容历史持久化数据。
  const superPanelTranslateEnabled = ref(false)
  const floatingBallEnabled = ref(false)
  const floatingBallDoubleClickCommand = ref('')
  let floatingBallEnabledUpdates = 0
  let stopFloatingBallEnabledListener: (() => void) | undefined

  // 网络 & 开发者
  const proxyEnabled = ref(false)
  const proxyUrl = ref('')
  const devToolsMode = ref<DevToolsMode>('detach')
  const disableGpuAcceleration = ref(false)
  // 保留用于设置持久化兼容。
  const autoCheckUpdate = ref(true)

  /**
   * 将主进程发布的悬浮球状态同步到设置页。
   *
   * @param enabled 主进程当前的悬浮球状态。
   * @returns 无返回值。
   */
  function syncFloatingBallEnabled(enabled: boolean): void {
    // 递增更新序号，确保首次加载设置时以已收到的实时状态为准。
    floatingBallEnabledUpdates++
    floatingBallEnabled.value = enabled
  }

  /**
   * 通过悬浮球专用入口保存用户开关选择，并在失败时安全回滚。
   *
   * @param enabled 用户选择的开关状态。
   * @returns 设置提交或状态回滚完成后结束的 Promise。
   */
  async function updateFloatingBallEnabled(enabled: boolean): Promise<void> {
    const updatesBeforeSave = floatingBallEnabledUpdates
    try {
      await window.ztools.internal.setFloatingBallEnabled(enabled)
      console.log('悬浮球设置已更新:', enabled)
    } catch (err) {
      console.error('更新悬浮球设置失败:', err)
      // 保留请求期间从主进程收到的新状态，仅在无外部更新时回滚。
      if (
        floatingBallEnabledUpdates === updatesBeforeSave &&
        floatingBallEnabled.value === enabled
      ) {
        floatingBallEnabled.value = !enabled
      }
    }
  }

  /**
   * 加载当前操作系统，用于确定快捷键默认值与平台专属设置。
   *
   * @returns 平台信息加载完成后结束的 Promise。
   */
  async function getPlatformInfo(): Promise<void> {
    try {
      const pf = await window.ztools.internal.getPlatform()
      if (pf === 'darwin' || pf === 'win32' || pf === 'linux') {
        platform.value = pf
      }
    } catch (err) {
      console.error('获取平台信息失败:', err)
    }
  }

  /**
   * 并行读取通用设置和运行时状态，按平台与已保存的配置应用默认值。
   *
   * @returns 设置加载和应用完成后结束的 Promise。
   */
  async function loadSettings(): Promise<void> {
    try {
      // 同时发起独立读取，仅窗口材质依赖平台；收齐结果后按原顺序处理失败。
      const [settings, material, shortcut, login] = await Promise.allSettled([
        Promise.resolve().then(() => window.ztools.internal.dbGet('settings-general')),
        getPlatformInfo().then(() =>
          platform.value === 'win32' ? window.ztools.internal.getWindowMaterial() : 'none'
        ),
        Promise.resolve().then(() => window.ztools.internal.getCurrentShortcut()),
        Promise.resolve().then(() => window.ztools.internal.getLaunchAtLogin())
      ])
      if (settings.status === 'rejected') throw settings.reason
      const data = settings.value
      console.log('加载到的设置:', data)

      // 未设置的颜色随当前窗口材质使用默认值，已有颜色继续读原来的设备字段。
      if (material.status === 'rejected') throw material.reason
      windowBackgroundDefaults.value = getDefaultWindowBackground(platform.value, material.value)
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
        clipboardRetentionDays.value = data.clipboardRetentionDays ?? 180
        hotkey.value = data.hotkey ?? defaultHotkey.value
        showTrayIcon.value = data.showTrayIcon ?? true
        placeholder.value = data.placeholder ?? DEFAULT_PLACEHOLDER
        avatar.value = data.avatar ?? DEFAULT_AVATAR
        // 搜索偏好缺省按契约回退默认值，兼容未写入新字段的历史配置。
        showSearchPlaceholder.value = data.showSearchPlaceholder !== false
        showSearchLogo.value = data.showSearchLogo !== false
        listQuickLaunchModifier.value = normalizeListQuickLaunchModifier(
          data.listQuickLaunchModifier
        )
        gridRowWrap.value = data.gridRowWrap === true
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
        tabTargetCommand.value = data.tabTargetCommand ?? ''
        spaceOpenCommand.value = data.spaceOpenCommand ?? false
        floatingBallDoubleClickCommand.value = data.floatingBallDoubleClickCommand ?? ''

        superPanelEnabled.value = data.superPanelEnabled ?? false
        superPanelMouseButton.value = data.superPanelMouseButton ?? 'middle'
        superPanelLongPressMs.value = data.superPanelLongPressMs ?? 500
        superPanelBlockedApps.value = data.superPanelBlockedApps ?? []
        wakeupBlacklist.value = data.wakeupBlacklist ?? []
        ignoreHotkeysOnFullscreen.value = data.ignoreHotkeysOnFullscreen ?? false
        superPanelTranslateEnabled.value = data.superPanelTranslateEnabled ?? false
        searchWallpaper.value = normalizeSearchWallpaperConfig(data.searchWallpaper)
        devToolsMode.value = data.devToolsMode ?? 'detach'
        disableGpuAcceleration.value = data.disableGpuAcceleration === true

        proxyEnabled.value = data.proxyEnabled ?? false
        proxyUrl.value = data.proxyUrl ?? ''

        // 若初始化期间尚未收到主进程实时推送，则回退数据库保存的悬浮球状态。
        if (floatingBallEnabledUpdates === 0) {
          floatingBallEnabled.value = data.floatingBallEnabled ?? false
        }

        terminal.value = data.terminal ?? 'default'
        terminalCustomCommand.value = data.terminalCustomCommand ?? ''

        if (data.customColor) {
          customColor.value = data.customColor
        }

        // 将持久化主题色立即应用到当前设置页文档。
        applyPrimaryColor(primaryColor.value, customColor.value)
      }

      // Linux 注册与回滚都失败时没有实际绑定，保留保存的快捷键，避免修改其他设置时覆盖它。
      if (shortcut.status === 'rejected') throw shortcut.reason
      hotkey.value = shortcut.value || data?.hotkey || defaultHotkey.value
      if (login.status === 'rejected') throw login.reason
      launchAtLogin.value = login.value
    } catch (err) {
      console.error('加载设置失败:', err)
    }
  }

  /**
   * 合并保存通用设置，保留其他页面或专用入口管理的字段。
   *
   * @returns 数据库确认写入成功时返回 true，返回失败结果或抛出异常时返回 false。
   */
  async function saveSettings(): Promise<boolean> {
    try {
      // 只有自定义头像才保存到数据库，默认头像不写入。
      const avatarToSave = avatar.value === DEFAULT_AVATAR ? undefined : avatar.value

      // 主进程合并本次字段，保留悬浮球专用入口和其他设置页写入的值。
      const result = await window.ztools.internal.patchGeneralSettings({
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
        showSearchPlaceholder: showSearchPlaceholder.value,
        showSearchLogo: showSearchLogo.value,
        listQuickLaunchModifier: listQuickLaunchModifier.value,
        gridRowWrap: gridRowWrap.value,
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
      // 显式校验 LMDB 返回契约，避免数据库写入失败时调用方误以为保存成功并继续更新运行时状态。
      if (!result?.ok || result.error) {
        console.error('保存设置失败:', result?.message || result)
        return false
      }
      return true
    } catch (err) {
      console.error('保存设置失败:', err)
      return false
    }
  }

  /**
   * 初始化通用设置，并在读取成功或失败后释放页面加载骨架。
   *
   * @returns 初始化完成后结束的 Promise。
   */
  async function initializeSettings(): Promise<void> {
    try {
      await loadSettings()
    } finally {
      // 即使设置读取失败，也允许用户进入表单查看默认配置。
      settingsLoaded.value = true
    }
  }

  /**
   * 尝试订阅悬浮球状态，再启动设置读取。
   * @returns 无返回值。
   */
  onMounted(() => {
    // 在初始读取前订阅，覆盖加载过程中从托盘发起的悬浮球切换。
    try {
      const internal = window.ztools.internal
      if (typeof internal?.onFloatingBallEnabledChanged === 'function') {
        stopFloatingBallEnabledListener =
          internal.onFloatingBallEnabledChanged(syncFloatingBallEnabled)
      }
    } catch (error) {
      console.warn('订阅悬浮球状态失败:', error)
    }
    void initializeSettings()
  })

  onUnmounted(() => {
    stopFloatingBallEnabledListener?.()
    // 离开设置时取消尚未确认的窗口背景色预览。
    if (previewedWindowBackgroundMode.value) {
      void window.ztools.internal
        .updateWindowBackground(previewedWindowBackgroundMode.value, null, true)
        .catch((err) => console.error('取消窗口背景色预览失败:', err))
    }
  })

  const context: GeneralSettingsContext = {
    platform,
    settingsLoaded,
    defaultHotkey,
    hotkey,
    launchAtLogin,
    showTrayIcon,
    wakeupBlacklist,
    ignoreHotkeysOnFullscreen,
    theme,
    compactMainWindowHeader,
    primaryColor,
    customColor,
    opacity,
    windowBackgroundDefaults,
    windowBackground,
    previewedWindowBackgroundMode,
    windowBlurEnabled,
    windowBlurRadius,
    searchWallpaper,
    terminal,
    terminalCustomCommand,
    placeholder,
    avatar,
    showSearchPlaceholder,
    showSearchLogo,
    searchMode,
    listQuickLaunchModifier,
    gridRowWrap,
    showRecentInSearch,
    showMatchRecommendation,
    recentRows,
    pinnedRows,
    localAppSearch,
    spaceOpenCommand,
    tabKeyFunction,
    tabTargetCommand,
    autoPaste,
    mainWindowSleepEnabled,
    mainWindowSleepSeconds,
    autoClear,
    hideMainWindowOnPluginEsc,
    autoBackToSearch,
    pluginCloseDelay,
    windowPositionStrategy,
    windowDefaultHeight,
    clipboardRetentionDays,
    superPanelEnabled,
    superPanelMouseButton,
    superPanelLongPressMs,
    superPanelBlockedApps,
    floatingBallEnabled,
    floatingBallDoubleClickCommand,
    updateFloatingBallEnabled,
    proxyEnabled,
    proxyUrl,
    devToolsMode,
    disableGpuAcceleration,
    saveSettings
  }

  // 向所有通用设置子区块注入共享状态与持久化方法。
  provide(GENERAL_SETTINGS_KEY, context)

  return context
}

/**
 * 在通用设置子区块组件中获取共享的通用设置上下文。
 *
 * @returns 已注入的通用设置上下文对象。
 * @throws 当组件未在 `useGeneralSettings` 提供者子树内使用时抛出错误。
 */
export function useGeneralSettingsContext(): GeneralSettingsContext {
  const context = inject(GENERAL_SETTINGS_KEY)
  // 防御未包裹上下文时的静默 undefined，尽早暴露装配错误。
  if (!context) {
    throw new Error('useGeneralSettingsContext 必须在 GeneralSetting 上下文内使用')
  }
  return context
}
