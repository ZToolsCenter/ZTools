import {
  PRIMARY_COLOR_PALETTE,
  PRIMARY_SOLID_PALETTE,
  SHARED_FONT_MONO,
  SHARED_FONT_SANS,
  SHARED_SURFACE_TOKENS,
  adjustColorForTheme as adjustColorForThemeShared,
  normalizePrimaryColor,
  normalizeTheme,
  resolveContrastForeground,
  resolvePrimaryColorHex as resolvePrimaryColorHexShared,
  resolvePrimarySolidColorHex as resolvePrimarySolidColorHexShared,
  resolvePrimarySolidForeground as resolvePrimarySolidForegroundShared,
  resolveSharedSurfaceTokens,
  type PrimaryColorName,
  type SharedSurfaceTokens,
  type ThemeMode
} from '@shared/theme'
import { setupDesktopHover } from './desktopHover'

export {
  PRIMARY_COLOR_PALETTE,
  PRIMARY_SOLID_PALETTE,
  SHARED_FONT_MONO,
  SHARED_FONT_SANS,
  SHARED_SURFACE_TOKENS,
  normalizePrimaryColor,
  normalizeTheme,
  resolveContrastForeground,
  resolveSharedSurfaceTokens,
  type PrimaryColorName,
  type SharedSurfaceTokens,
  type ThemeMode
}

/**
 * 宿主窗口原生材质类型（保留 mica 槽位以便未来扩展）。
 */
export type WindowMaterialType = 'acrylic' | 'mica' | 'none'

/**
 * 平台标识。
 */
export type DesktopOS = 'mac' | 'windows' | 'linux'

/**
 * 解析当前环境是否为暗色模式，优先读取 html 根节点显式挂载的 dark / light 类名，再回退到系统媒体查询。
 *
 * @returns 当前命中暗色模式时返回 true。
 */
export function isDarkColorScheme(): boolean {
  // 优先响应根节点显式写入的主题类（独立浮层窗或手动锁定明暗模式）。
  if (typeof document !== 'undefined' && document.documentElement?.classList) {
    const classList = document.documentElement.classList
    if (classList.contains('dark')) return true
    if (classList.contains('light')) return false
  }
  // 未显式挂载主题类时回退至系统媒体查询，同时兼容非浏览器测试环境。
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/**
 * 解析指定主题色在明暗模式下的最终十六进制颜色值。
 *
 * @param primaryColor 主题色名称。
 * @param customColor 自定义十六进制颜色（仅 custom 时生效）。
 * @param dark 是否为暗色模式，缺省时跟随当前窗口媒体查询。
 * @returns 十六进制颜色字符串。
 */
export function resolvePrimaryColorHex(
  primaryColor: PrimaryColorName,
  customColor?: string,
  dark: boolean = isDarkColorScheme()
): string {
  // 复用共享主题色解析算法，保留浏览器环境下的明暗默认值。
  return resolvePrimaryColorHexShared(primaryColor, customColor, dark)
}

/**
 * 解析指定主题色用于主按钮与实心控件的沉稳填充十六进制色值。
 *
 * @param primaryColor 主题色名称。
 * @param customColor 自定义十六进制颜色（仅 custom 时生效）。
 * @param dark 是否为暗色模式，缺省时跟随当前窗口媒体查询。
 * @returns 实心强调色十六进制字符串。
 */
export function resolvePrimarySolidColorHex(
  primaryColor: PrimaryColorName,
  customColor?: string,
  dark: boolean = isDarkColorScheme()
): string {
  // 复用共享实心强调色解析算法，保留浏览器环境下的明暗默认值。
  return resolvePrimarySolidColorHexShared(primaryColor, customColor, dark)
}

/**
 * 解析实心强调色控件上的高对比度文字前景色。
 *
 * @param primaryColor 主题色名称。
 * @param customColor 自定义十六进制颜色（仅 custom 时生效）。
 * @param dark 是否为暗色模式，缺省时跟随当前窗口媒体查询。
 * @returns 十六进制前景色字符串（#111827 或 #ffffff）。
 */
export function resolvePrimarySolidForeground(
  primaryColor: PrimaryColorName,
  customColor?: string,
  dark: boolean = isDarkColorScheme()
): '#111827' | '#ffffff' {
  // 复用共享实心前景色策略，确保与主进程弹窗和跨窗浮层完全一致。
  return resolvePrimarySolidForegroundShared(primaryColor, customColor, dark)
}

/**
 * 按当前明暗环境轻度矫正自定义颜色，防止极亮或极暗色不可读。
 *
 * @param color 原始十六进制颜色。
 * @param dark 是否为暗色模式，缺省时跟随当前窗口媒体查询。
 * @returns 矫正后的十六进制颜色。
 */
export function adjustColorForTheme(color: string, dark: boolean = isDarkColorScheme()): string {
  // 复用共享亮度矫正逻辑，保留浏览器环境下的明暗默认值。
  return adjustColorForThemeShared(color, dark)
}

/**
 * 将自定义主题色写入根节点 CSS 变量，并同步更新强调色、高对比度前景色与悬停/按压混色方向。
 *
 * @param color 十六进制自定义颜色。
 * @param dark 可选明暗模式覆盖，缺省时跟随系统媒体查询。
 * @returns 无返回值。
 */
export function applyCustomColor(color: string, dark: boolean = isDarkColorScheme()): void {
  if (!color) return
  // 同步写入标准强调色与沉稳实心强调色变量，并按前景色明暗选择混入白或黑，避免悬停/按压对比度退化。
  const adjusted = adjustColorForTheme(color, dark)
  const foreground = resolveContrastForeground(adjusted)
  const solidMix = foreground === '#111827' ? 'white' : 'black'
  document.documentElement.style.setProperty('--z-accent', adjusted)
  document.documentElement.style.setProperty('--z-accent-fg', foreground)
  document.documentElement.style.setProperty('--z-accent-solid', adjusted)
  document.documentElement.style.setProperty('--z-accent-solid-fg', foreground)
  document.documentElement.style.setProperty('--z-accent-solid-mix', solidMix)
}

/**
 * 清除根节点上的自定义主题色内联覆盖，恢复预设主题类生效。
 *
 * @returns 无返回值。
 */
export function clearCustomColorOverride(): void {
  // 切回预设主题色时必须清除内联属性，否则内联样式会永久盖住 .theme-* 类与默认混色方向。
  document.documentElement.style.removeProperty('--z-accent')
  document.documentElement.style.removeProperty('--z-accent-fg')
  document.documentElement.style.removeProperty('--z-accent-solid')
  document.documentElement.style.removeProperty('--z-accent-solid-fg')
  document.documentElement.style.removeProperty('--z-accent-solid-mix')
}

/**
 * 应用主题色类名到 html 与 body，并在 custom 模式下写入自定义色变量。
 *
 * @param primaryColor 主题色名称。
 * @param customColor 可选自定义十六进制色值。
 * @param dark 可选明暗模式覆盖，供显式持有 isDark 状态的窗口避免媒体查询竞态。
 * @returns 无返回值。
 */
export function applyPrimaryColor(
  primaryColor: PrimaryColorName,
  customColor?: string,
  dark: boolean = isDarkColorScheme()
): void {
  const normalized = normalizePrimaryColor(primaryColor)

  // 同时更新 html 与 body 的 theme-* 类，保证 :root 与 body 作用域派生变量一致。
  for (const target of [document.documentElement, document.body]) {
    const classesToRemove = Array.from(target.classList).filter((c) => c.startsWith('theme-'))
    if (classesToRemove.length > 0) {
      target.classList.remove(...classesToRemove)
    }
    target.classList.add(`theme-${normalized}`)
  }

  // custom 模式写入内联色值；预设模式必须清掉历史内联覆盖。
  if (normalized === 'custom' && typeof customColor === 'string' && customColor) {
    applyCustomColor(customColor, dark)
  } else {
    clearCustomColorOverride()
  }
}

/**
 * 初始化窗口的桌面指针行为，并向 html 根节点写入 os-mac / os-windows / os-linux 类名。
 *
 * @returns 检测到的操作系统标识。
 */
export function detectAndApplyOS(): DesktopOS {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : ''
  const platform = typeof navigator !== 'undefined' ? (navigator.platform || '').toLowerCase() : ''

  // 优先依据 platform/userAgent 识别桌面平台。
  let os: DesktopOS = 'linux'
  if (platform.includes('mac') || ua.includes('mac os')) {
    os = 'mac'
  } else if (platform.includes('win') || ua.includes('windows')) {
    os = 'windows'
  }

  // 主窗口、独立标题栏和浮层各自拥有独立的 document。
  setupDesktopHover()
  document.documentElement.classList.remove('os-mac', 'os-windows', 'os-linux')
  document.documentElement.classList.add(`os-${os}`)
  return os
}

/**
 * 将宿主窗口材质状态写入 html[data-material]。
 *
 * @param material 窗口材质标识。
 * @returns 无返回值。
 */
export function applyWindowMaterial(material: WindowMaterialType | string): void {
  const normalized: WindowMaterialType =
    material === 'acrylic' || material === 'mica' ? material : 'none'
  // 写入标准属性以驱动 tokens.css 中的材质覆盖分支。
  document.documentElement.setAttribute('data-material', normalized)
}

/**
 * 为独立亚克力子窗口（如超级面板、更新窗口）注入或移除柔和叠色遮罩。
 *
 * @param material 当前窗口材质类型。
 * @param styleId 注入 style 标签的唯一标识。
 * @returns 无返回值。
 */
export function applyAcrylicOverlay(
  material: WindowMaterialType | string,
  styleId = 'ztools-acrylic-overlay-style'
): void {
  // 先移除旧样式节点，确保从 acrylic 切到 none 时不残留遮罩。
  const existing = document.getElementById(styleId)
  if (existing) existing.remove()

  if (material !== 'acrylic') return

  // 仅在 Windows 亚克力下叠加轻量柔光遮罩以保证前景可读性。
  const dark = isDarkColorScheme()
  const overlayBg = dark ? 'rgba(22, 23, 27, 0.72)' : 'rgba(246, 247, 249, 0.68)'
  const styleEl = document.createElement('style')
  styleEl.id = styleId
  styleEl.textContent = `
    html.os-windows[data-material='acrylic'] body::before {
      content: '';
      position: fixed;
      inset: 0;
      background: ${overlayBg};
      pointer-events: none;
      z-index: -1;
    }
  `
  document.head.appendChild(styleEl)
}
