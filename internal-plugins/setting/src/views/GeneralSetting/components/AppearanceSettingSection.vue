<script setup lang="ts">
import {
  ZButton,
  ZColorPicker,
  ZIcon,
  ZRadioGroup,
  ZSelect,
  ZSettingGroup,
  ZSettingRow,
  ZSlider,
  ZSwitch,
  ZTooltip,
  useColorScheme,
  type ZRadioOption,
  type ZRadioValue
} from '@ui'
import {
  PRIMARY_COLOR_PALETTE,
  applyCustomColor,
  applyPrimaryColor,
  resolvePrimaryColorHex
} from '@ui/utils/theme'
import { computed, ref } from 'vue'
import type { PrimaryColor } from '@/constants'
import { useToast } from '@/components'
import {
  DEFAULT_SEARCH_WALLPAPER_BLUR,
  DEFAULT_SEARCH_WALLPAPER_OPACITY,
  normalizeSearchWallpaperConfig
} from '@shared/searchWallpaper'
import type { WindowBackground } from '@shared/windowBackground'
import { MAX_WINDOW_BLUR_RADIUS, MIN_WINDOW_BLUR_RADIUS } from '@shared/windowBlur'
import { useGeneralSettingsContext } from '../useGeneralSettings'

const { success, error } = useToast()
const { isDark } = useColorScheme()
const {
  platform,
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
  saveSettings
} = useGeneralSettingsContext()

const themeOptions = [
  { label: '跟随系统', value: 'system' },
  { label: '明亮', value: 'light' },
  { label: '暗黑', value: 'dark' }
]

const windowBackgroundOptions = [
  { mode: 'light', label: '明亮模式窗口背景色' },
  { mode: 'dark', label: '暗黑模式窗口背景色' }
] as const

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

// 主题色选项元数据（实际色块随当前明暗模式读取共享色表，确保勾选图标高对比度）
const PRESET_THEME_COLORS = [
  { label: '翡翠绿', value: 'green' },
  { label: '天空蓝', value: 'blue' },
  { label: '罗兰紫', value: 'purple' },
  { label: '活力橙', value: 'orange' },
  { label: '宝石红', value: 'red' }
] as const

// 自定义主题色跨窗取色器及其锚点容器引用
const themeColorGroupEl = ref<HTMLElement | null>(null)
const customColorPicker = ref<InstanceType<typeof ZColorPicker> | null>(null)

const themeColors = computed(() => {
  // 按当前明暗主题取用对应色阶，使暗色模式下深色对勾与亮色色块保持清晰对比。
  const palette = PRIMARY_COLOR_PALETTE[isDark.value ? 'dark' : 'light']
  return PRESET_THEME_COLORS.map((item) => ({
    ...item,
    hex: palette[item.value]
  }))
})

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
    swatchSpectrum: true,
    ariaLabel: '自定义主题色',
    class: 'custom-color-option'
  }
])

const searchWallpaperPreviewFailed = ref(false)
const searchWallpaperFileName = computed(() => {
  const wallpaperPath = searchWallpaper.value?.path
  if (!wallpaperPath) return ''
  return wallpaperPath.split(/[\\/]/).pop() || wallpaperPath
})

/**
 * 保存并同步应用主题模式（跟随系统 / 明亮 / 暗黑）。
 *
 * @returns 设置保存与主进程同步完成后结束的 Promise。
 */
async function handleThemeChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.setTheme(theme.value)
    console.log('主题配置已更新:', theme.value)
  } catch (err) {
    console.error('更新主题配置失败:', err)
  }
}

/**
 * 保存主窗口顶部栏密度，并立即同步到宿主运行时。
 *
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
  } catch (err) {
    console.error('设置主窗口紧凑顶部栏失败:', err)
  }
}

/**
 * 应用并持久化预设主题色，同时通知主渲染进程更新。
 *
 * @param color 选中的预设主题色键值。
 * @returns 主题色保存与广播完成后结束的 Promise。
 */
async function handlePrimaryColorChange(color: string): Promise<void> {
  try {
    primaryColor.value = color as PrimaryColor
    applyPrimaryColor(primaryColor.value, customColor.value)
    await saveSettings()
    await window.ztools.internal.updatePrimaryColor(color, customColor.value)
    console.log('主题色已更新:', color)
  } catch (err) {
    console.error('更新主题色失败:', err)
  }
}

/**
 * 切换到自定义主题色（不主动弹出取色盘）并广播同步。
 *
 * @returns 自定义主题色保存与广播完成后结束的 Promise。
 */
async function handleSelectCustomColor(): Promise<void> {
  try {
    primaryColor.value = 'custom' as PrimaryColor
    applyPrimaryColor(primaryColor.value, customColor.value)
    await saveSettings()
    await window.ztools.internal.updatePrimaryColor('custom', customColor.value)
    console.log('已选择自定义主题色')
  } catch (err) {
    console.error('选择自定义主题色失败:', err)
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
    await window.ztools.internal.updatePrimaryColor(primaryColor.value, color)
    console.log('自定义主题色已更新:', color)
  } catch (err) {
    console.error('更新自定义主题色失败:', err)
  }
}

/**
 * 同步并保存主窗口整窗不透明度。
 *
 * @returns 不透明度设置与保存完成后结束的 Promise。
 */
async function handleOpacityChange(): Promise<void> {
  try {
    await window.ztools.internal.setWindowOpacity(opacity.value)
    await saveSettings()
  } catch (err) {
    console.error('设置窗口不透明度失败:', err)
  }
}

/**
 * 读取指定主题的背景 Alpha 字节，供透明度控件使用。
 *
 * @param mode 正在编辑的主题。
 * @returns 0 至 255 的不透明度字节。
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
  previewedWindowBackgroundMode.value = mode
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
  previewedWindowBackgroundMode.value = mode
  void window.ztools.internal
    .updateWindowBackground(mode, windowBackground.value[mode], true)
    .catch((err) => console.error('预览窗口背景色失败:', err))
}

/**
 * 保存指定主题的窗口背景色和不透明度。
 *
 * @param mode 已确认编辑的主题。
 * @param color 要保存的颜色，传入 null 可恢复宿主默认色。
 * @returns 设置保存完成后结束的 Promise。
 */
async function saveWindowBackground(
  mode: keyof WindowBackground,
  color: string | null = windowBackground.value[mode]
): Promise<void> {
  // 结束此次预览，后续输入可以开始新的预览。
  previewedWindowBackgroundMode.value = null
  try {
    await window.ztools.internal.updateWindowBackground(mode, color, false)
  } catch (err) {
    console.error('保存窗口背景色失败:', err)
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
 *
 * @param mode 要重置的主题。
 * @returns 设置保存完成后结束的 Promise。
 */
async function resetWindowBackground(mode: keyof WindowBackground): Promise<void> {
  // 移除这一项的覆盖值，恢复宿主材质的默认叠色。
  windowBackground.value[mode] = windowBackgroundDefaults.value[mode]
  await saveWindowBackground(mode, null)
}

/**
 * 保存 Linux 毛玻璃开关与强度；已显示的主窗口会在主进程下一次截屏时按新值重画。
 *
 * @param options 变更项。
 * @returns 保存完成后结束的 Promise。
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

/**
 * 保存壁纸配置并通知主搜索窗口立即更新。
 *
 * @returns 保存和通知完成后结束的 Promise。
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
 *
 * @returns 选择、保存和通知完成后结束的 Promise。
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
 * 保存壁纸透明度或模糊参数，并同步到主搜索窗口。
 *
 * @returns 保存和通知完成后结束的 Promise。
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
 *
 * @returns 清除、保存和通知完成后结束的 Promise。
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
</script>

<template>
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
      <div ref="themeColorGroupEl" class="-m-1 flex flex-wrap items-center justify-end gap-2.5 p-1">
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
        class="flex min-h-[46px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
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
            <span class="max-w-[176px] truncate text-[11.5px] text-[var(--z-fg-secondary)]">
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
</template>

<style>
/* 原生亚克力不与整窗透明度混用；使用非 scoped 样式响应 html[data-material] 祖先属性，严禁在 scoped 内写 :global 后代规则。 */
html[data-material='acrylic'] .window-opacity-setting {
  display: none;
}
</style>

<style scoped>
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

@media (prefers-reduced-motion: reduce) {
  .window-background-reset {
    animation: none;
  }
}
</style>
