import { nativeTheme } from 'electron'
import { normalizePrimaryColor, PRIMARY_COLOR_PALETTE } from '@shared/theme'
import databaseAPI from '../api/shared/database'

/**
 * 插件页面需要的主题色状态。
 */
export interface PluginThemeState {
  isDark: boolean
  primaryColor: string
  customColor?: string
}

/**
 * 读取宿主当前主题色状态，供插件页面初始化时使用。
 * @returns 当前主题色名称和自定义颜色。
 */
export function getCurrentPluginThemeState(): PluginThemeState {
  const settings = databaseAPI.dbGet('settings-general')
  return {
    isDark: nativeTheme.shouldUseDarkColors,
    primaryColor: settings?.primaryColor || 'green',
    customColor: settings?.customColor
  }
}

/**
 * 将主题色名称解析为插件页面可直接使用的颜色值。
 * @param themeState 宿主主题色状态。
 * @returns 规范化后的十六进制颜色值。
 */
export function resolvePluginPrimaryColor(themeState: PluginThemeState): string {
  const { customColor, isDark } = themeState
  const primaryColor = normalizePrimaryColor(themeState.primaryColor)
  // 插件主题直接使用合法的自定义色值，保留用户指定的亮度。
  if (primaryColor === 'custom' && customColor && /^#[\da-f]{6}$/i.test(customColor)) {
    return customColor
  }

  // 无效的名称或自定义色回退到当前明暗模式的绿色。
  const palette = PRIMARY_COLOR_PALETTE[isDark ? 'dark' : 'light']
  return palette[primaryColor === 'custom' ? 'green' : primaryColor]
}

/**
 * 构建插件页面首次加载时注入的主题 CSS。
 * @param themeState 宿主主题色状态。
 * @returns 设置插件主题色变量的 CSS 文本。
 */
export function buildPluginThemeCSS(themeState: PluginThemeState): string {
  const color = resolvePluginPrimaryColor(themeState)
  return `:root { --plugin-primary-color: ${color} !important; }`
}

/**
 * 构建主题切换时在插件页面执行的 JavaScript。
 * @param themeState 宿主主题色状态。
 * @returns 更新插件主题色变量的 JavaScript 文本。
 */
export function buildPluginThemeScript(themeState: PluginThemeState): string {
  const color = JSON.stringify(resolvePluginPrimaryColor(themeState))
  return `(() => {
    const root = document.documentElement
    if (!root) return
    root.style.setProperty('--plugin-primary-color', ${color}, 'important')
  })()`
}
