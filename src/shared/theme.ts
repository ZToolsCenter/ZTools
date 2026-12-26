/**
 * ZTools 支持的主题模式。
 */
export type ThemeMode = 'system' | 'light' | 'dark'

/**
 * ZTools 支持的预设主题色与自定义主题色标识。
 */
export type PrimaryColorName = 'blue' | 'purple' | 'green' | 'orange' | 'red' | 'pink' | 'custom'

/**
 * 唯一真相源：亮/暗模式下的预设主题色表（用于细线条、文字链接、激活图标、焦点环与 3px 指示条）。
 */
export const PRIMARY_COLOR_PALETTE: Record<
  'light' | 'dark',
  Record<Exclude<PrimaryColorName, 'custom'>, string>
> = {
  light: {
    blue: '#0284c7',
    purple: '#7c3aed',
    green: '#059669',
    orange: '#ea580c',
    red: '#dc2626',
    pink: '#db2777'
  },
  dark: {
    blue: '#38bdf8',
    purple: '#a78bfa',
    green: '#34d399',
    orange: '#fb923c',
    red: '#f87171',
    pink: '#f472b6'
  }
}

/**
 * 唯一真相源：沉稳实心强调色表（亮/暗模式统一，配纯白文字，用于主按钮与实心交互控件）。
 */
export const PRIMARY_SOLID_PALETTE: Record<Exclude<PrimaryColorName, 'custom'>, string> = {
  blue: '#0284c7',
  purple: '#7c3aed',
  green: '#059669',
  orange: '#d95308',
  red: '#dc2626',
  pink: '#db2777'
}

/**
 * 唯一真相源：跨平台原生无衬线系统字体栈（与 src/ui/styles/tokens.css 保持 1:1 对齐）。
 */
export const SHARED_FONT_SANS =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"

/**
 * 唯一真相源：跨平台原生等宽系统字体栈（与 src/ui/styles/tokens.css 保持 1:1 对齐）。
 */
export const SHARED_FONT_MONO =
  "'SFMono-Regular', Consolas, 'Cascadia Code', 'JetBrains Mono', ui-monospace, Menlo, monospace"

/**
 * 跨进程共享的亮/暗表面与状态令牌结构（供主进程独立 HTML 弹窗、全局 Toast 与渲染进程对齐使用）。
 */
export interface SharedSurfaceTokens {
  canvas: string
  popover: string
  fg: string
  fgSecondary: string
  fgMuted: string
  border: string
  borderStrong: string
  divider: string
  surface: string
  surfaceHover: string
  surfaceSubtle: string
  cardBg: string
  cardBorder: string
  cardShadow: string
  controlBg: string
  controlHover: string
  controlActive: string
  controlBorder: string
  controlShadow: string
  hover: string
  active: string
  selectionBg: string
  selectionBorder: string
  popoverShadow: string
  specular: string
  badgeSpecular: string
  info: string
  infoSoft: string
  infoBorder: string
  danger: string
  dangerSolid: string
  dangerSoft: string
  dangerBorder: string
  warning: string
  warningSolid: string
  warningSoft: string
  warningBorder: string
  success: string
  successSolid: string
  successSoft: string
  successBorder: string
  scrollbarThumb: string
  scrollbarThumbHover: string
  scrollbarThumbActive: string
}

/**
 * 唯一真相源：与 src/ui/styles/tokens.css 1:1 对齐的亮/暗表面语义令牌表。
 */
export const SHARED_SURFACE_TOKENS: Record<'light' | 'dark', SharedSurfaceTokens> = {
  light: {
    canvas: '#f4f4f4',
    popover: '#ffffff',
    fg: '#333333',
    fgSecondary: '#666666',
    fgMuted: '#858585',
    border: 'rgba(0, 0, 0, 0.09)',
    borderStrong: 'rgba(0, 0, 0, 0.22)',
    divider: 'rgba(0, 0, 0, 0.075)',
    surface: '#ffffff',
    surfaceHover: '#fafafa',
    surfaceSubtle: 'rgba(0, 0, 0, 0.032)',
    cardBg: '#ffffff',
    cardBorder: 'rgba(0, 0, 0, 0.08)',
    cardShadow: '0 1px 2px rgba(0, 0, 0, 0.04), inset 0 1px 0 rgba(255, 255, 255, 0.85)',
    controlBg: '#ffffff',
    controlHover: '#f5f5f7',
    controlActive: '#ebebee',
    controlBorder: 'rgba(0, 0, 0, 0.12)',
    controlShadow: '0 1px 1.5px rgba(0, 0, 0, 0.05), inset 0 1px 0 rgba(255, 255, 255, 0.9)',
    hover: 'rgba(0, 0, 0, 0.04)',
    active: 'rgba(0, 0, 0, 0.075)',
    selectionBg: 'rgba(0, 0, 0, 0.075)',
    selectionBorder: 'rgba(0, 0, 0, 0.11)',
    popoverShadow:
      '0 12px 32px rgba(0, 0, 0, 0.13), 0 2px 8px rgba(0, 0, 0, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.86)',
    specular: 'inset 0 1px 0 rgba(255, 255, 255, 0.72)',
    badgeSpecular: 'inset 0 1px 0 rgba(255, 255, 255, 0.65)',
    info: '#0369a1',
    infoSoft: '#e0f2fe',
    infoBorder: '#7dd3fc',
    danger: '#dc2626',
    dangerSolid: '#cf2a2a',
    dangerSoft: '#fee2e2',
    dangerBorder: '#fca5a5',
    warning: '#b45309',
    warningSolid: '#c96a08',
    warningSoft: '#fef3c7',
    warningBorder: '#fcd34d',
    success: '#047857',
    successSolid: '#059669',
    successSoft: '#ecfdf5',
    successBorder: '#a7f3d0',
    scrollbarThumb: 'rgba(0, 0, 0, 0.16)',
    scrollbarThumbHover: 'rgba(0, 0, 0, 0.28)',
    scrollbarThumbActive: 'rgba(0, 0, 0, 0.4)'
  },
  dark: {
    canvas: '#303133',
    popover: '#333437',
    fg: '#f2f2f2',
    fgSecondary: '#adadad',
    fgMuted: '#8c8c8c',
    border: 'rgba(255, 255, 255, 0.1)',
    borderStrong: 'rgba(255, 255, 255, 0.22)',
    divider: 'rgba(255, 255, 255, 0.08)',
    surface: 'rgba(255, 255, 255, 0.045)',
    surfaceHover: 'rgba(255, 255, 255, 0.075)',
    surfaceSubtle: 'rgba(255, 255, 255, 0.055)',
    cardBg: 'rgba(255, 255, 255, 0.045)',
    cardBorder: 'rgba(255, 255, 255, 0.085)',
    cardShadow: '0 1px 2px rgba(0, 0, 0, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.055)',
    controlBg: 'rgba(255, 255, 255, 0.07)',
    controlHover: 'rgba(255, 255, 255, 0.115)',
    controlActive: 'rgba(255, 255, 255, 0.155)',
    controlBorder: 'rgba(255, 255, 255, 0.12)',
    controlShadow: '0 1px 2px rgba(0, 0, 0, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.075)',
    hover: 'rgba(255, 255, 255, 0.055)',
    active: 'rgba(255, 255, 255, 0.11)',
    selectionBg: 'rgba(255, 255, 255, 0.11)',
    selectionBorder: 'rgba(255, 255, 255, 0.15)',
    popoverShadow:
      '0 14px 36px rgba(0, 0, 0, 0.44), 0 2px 10px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.09)',
    specular: 'inset 0 1px 0 rgba(255, 255, 255, 0.07)',
    badgeSpecular: 'inset 0 1px 0 rgba(255, 255, 255, 0.08)',
    info: '#38bdf8',
    infoSoft: 'rgba(56, 189, 248, 0.16)',
    infoBorder: 'rgba(56, 189, 248, 0.36)',
    danger: '#f87171',
    dangerSolid: '#c93338',
    dangerSoft: 'rgba(248, 113, 113, 0.16)',
    dangerBorder: 'rgba(248, 113, 113, 0.36)',
    warning: '#fbbf24',
    warningSolid: '#c87619',
    warningSoft: 'rgba(251, 191, 36, 0.16)',
    warningBorder: 'rgba(251, 191, 36, 0.34)',
    success: '#34d399',
    successSolid: '#059669',
    successSoft: 'rgba(52, 211, 153, 0.16)',
    successBorder: 'rgba(52, 211, 153, 0.34)',
    scrollbarThumb: 'rgba(255, 255, 255, 0.18)',
    scrollbarThumbHover: 'rgba(255, 255, 255, 0.32)',
    scrollbarThumbActive: 'rgba(255, 255, 255, 0.46)'
  }
}

/**
 * 按当前明暗环境返回共享表面语义令牌快照。
 *
 * @param dark 是否处于暗色模式。
 * @returns 对应明暗模式的共享表面令牌集合。
 */
export function resolveSharedSurfaceTokens(dark: boolean = false): SharedSurfaceTokens {
  // 直接返回不可变预置表对应分支，确保跨进程弹窗与 tokens.css 零偏差。
  return dark ? SHARED_SURFACE_TOKENS.dark : SHARED_SURFACE_TOKENS.light
}

const VALID_PRIMARY_COLORS = new Set<PrimaryColorName>([
  'blue',
  'purple',
  'green',
  'orange',
  'red',
  'pink',
  'custom'
])

/**
 * 规范化主题模式，非法值回退为 system。
 *
 * @param theme 待校验的原始主题值。
 * @returns 合法的主题模式。
 */
export function normalizeTheme(theme: unknown): ThemeMode {
  // 仅接受三种受支持的主题模式，避免脏配置破坏外观。
  return theme === 'light' || theme === 'dark' || theme === 'system' ? theme : 'system'
}

/**
 * 规范化主题色名称，非法值回退为 green。
 *
 * @param color 待校验的原始主题色名称。
 * @returns 合法的主题色标识。
 */
export function normalizePrimaryColor(color: unknown): PrimaryColorName {
  // 校验是否在预设集合或 custom 内，非法值回退默认翡翠绿。
  return typeof color === 'string' && VALID_PRIMARY_COLORS.has(color as PrimaryColorName)
    ? (color as PrimaryColorName)
    : 'green'
}

/**
 * 按当前明暗环境轻度矫正自定义颜色，防止极亮或极暗色不可读。
 *
 * @param color 原始十六进制颜色。
 * @param dark 是否为暗色模式。
 * @returns 矫正后的十六进制颜色。
 */
export function adjustColorForTheme(color: string, dark: boolean = false): string {
  const rgb = hexToRgb(color)
  if (!rgb) return color

  // 计算感知亮度，在亮色下压暗过白颜色、在暗色下提亮过黑颜色。
  const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255
  if (!dark && luminance > 0.9) return adjustBrightness(color, 0.4)
  if (dark && luminance < 0.15) return adjustBrightness(color, 0.6)
  return color
}

/**
 * 解析指定主题色在明暗模式下的最终十六进制颜色值。
 *
 * @param primaryColor 主题色名称。
 * @param customColor 自定义十六进制颜色（仅 custom 时生效）。
 * @param dark 是否为暗色模式。
 * @returns 十六进制颜色字符串。
 */
export function resolvePrimaryColorHex(
  primaryColor: PrimaryColorName,
  customColor?: string,
  dark: boolean = false
): string {
  // 自定义色合法时优先返回按明暗模式矫正后的十六进制色。
  if (
    primaryColor === 'custom' &&
    typeof customColor === 'string' &&
    /^#[\da-f]{6}$/i.test(customColor)
  ) {
    return adjustColorForTheme(customColor, dark)
  }
  const palette = PRIMARY_COLOR_PALETTE[dark ? 'dark' : 'light']
  return primaryColor !== 'custom' ? palette[primaryColor] : palette.green
}

/**
 * 解析指定主题色用于主按钮与实心控件的沉稳填充十六进制色值。
 *
 * @param primaryColor 主题色名称。
 * @param customColor 自定义十六进制颜色（仅 custom 时生效）。
 * @param dark 是否为暗色模式。
 * @returns 实心强调色十六进制字符串。
 */
export function resolvePrimarySolidColorHex(
  primaryColor: PrimaryColorName,
  customColor?: string,
  dark: boolean = false
): string {
  // 自定义色忠实保留用户色相并按明暗环境做极端亮度兜底。
  if (
    primaryColor === 'custom' &&
    typeof customColor === 'string' &&
    /^#[\da-f]{6}$/i.test(customColor)
  ) {
    return adjustColorForTheme(customColor, dark)
  }
  return primaryColor !== 'custom'
    ? PRIMARY_SOLID_PALETTE[primaryColor]
    : PRIMARY_SOLID_PALETTE.green
}

/**
 * 解析实心强调色控件上的高对比度文字前景色。
 *
 * @param primaryColor 主题色名称。
 * @param customColor 自定义十六进制颜色（仅 custom 时生效）。
 * @param dark 是否为暗色模式。
 * @returns 预设沉稳色统一返回纯白（#ffffff），自定义色按 WCAG 对比度自动择优。
 */
export function resolvePrimarySolidForeground(
  primaryColor: PrimaryColorName,
  customColor?: string,
  dark: boolean = false
): '#111827' | '#ffffff' {
  // 六套预设实心色均针对白字校准；仅自定义色动态按 WCAG 对比度兜底（如亮黄自动配深字）。
  if (
    primaryColor === 'custom' &&
    typeof customColor === 'string' &&
    /^#[\da-f]{6}$/i.test(customColor)
  ) {
    return resolveContrastForeground(resolvePrimarySolidColorHex(primaryColor, customColor, dark))
  }
  return '#ffffff'
}

/**
 * 计算 sRGB 颜色的 WCAG 2.x 相对亮度。
 *
 * @param rgb 0–255 范围的 RGB 通道对象。
 * @returns 0–1 范围的相对亮度值。
 */
function getRelativeLuminance(rgb: { r: number; g: number; b: number }): number {
  const toLinear = (channel: number): number => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b)
}

const DARK_TEXT_LUMINANCE = getRelativeLuminance({ r: 0x11, g: 0x18, b: 0x27 })

/**
 * 按 WCAG 2.x 对比度比较浅色与深色前景色，选择在当前背景色上对比度更高的文字色。
 *
 * @param hex 十六进制背景颜色。
 * @returns 对比度更高的深色（#111827）或纯白（#ffffff）前景色。
 */
export function resolveContrastForeground(hex: string): '#111827' | '#ffffff' {
  const rgb = hexToRgb(hex)
  if (!rgb) return '#ffffff'

  // 分别计算与纯白及深灰文字的 WCAG 对比度，避免中等亮度预设色（如暗紫 #a78bfa）出现低对比度白字。
  const backgroundLuminance = getRelativeLuminance(rgb)
  const contrastWithWhite = (1.0 + 0.05) / (backgroundLuminance + 0.05)
  const contrastWithDark = (backgroundLuminance + 0.05) / (DARK_TEXT_LUMINANCE + 0.05)
  return contrastWithDark > contrastWithWhite ? '#111827' : '#ffffff'
}

/**
 * 将十六进制颜色解析为 RGB 分量。
 *
 * @param hex 十六进制颜色字符串。
 * @returns RGB 对象，非法字符串返回 null。
 */
function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!result) return null
  return {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16)
  }
}

/**
 * 调整十六进制颜色到目标 HSL 亮度。
 *
 * @param hex 原始十六进制颜色。
 * @param targetLuminance 目标亮度（0-1）。
 * @returns 调整后的十六进制颜色。
 */
function adjustBrightness(hex: string, targetLuminance: number): string {
  const rgb = hexToRgb(hex)
  if (!rgb) return hex
  // 先转换为 HSL 替换亮度，再还原为标准十六进制颜色。
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b)
  hsl.l = targetLuminance
  const next = hslToRgb(hsl.h, hsl.s, hsl.l)
  return rgbToHex(next.r, next.g, next.b)
}

/**
 * 将 RGB 转换为 HSL。
 *
 * @param r 红色分量（0-255）。
 * @param g 绿色分量（0-255）。
 * @param b 蓝色分量（0-255）。
 * @returns HSL 对象（各分量 0-1）。
 */
function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }

  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  switch (max) {
    case r:
      h = (g - b) / d + (g < b ? 6 : 0)
      break
    case g:
      h = (b - r) / d + 2
      break
    case b:
      h = (r - g) / d + 4
      break
  }
  h /= 6
  return { h, s, l }
}

/**
 * 将 HSL 转换为 RGB。
 *
 * @param h 色相（0-1）。
 * @param s 饱和度（0-1）。
 * @param l 亮度（0-1）。
 * @returns RGB 对象（0-255）。
 */
function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  if (s === 0) {
    const v = Math.round(l * 255)
    return { r: v, g: v, b: v }
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (p1: number, q1: number, t: number): number => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p1 + (q1 - p1) * 6 * tt
    if (tt < 1 / 2) return q1
    if (tt < 2 / 3) return p1 + (q1 - p1) * (2 / 3 - tt) * 6
    return p1
  }
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255)
  }
}

/**
 * 将 RGB 转换为十六进制颜色字符串。
 *
 * @param r 红色分量（0-255）。
 * @param g 绿色分量（0-255）。
 * @param b 蓝色分量（0-255）。
 * @returns `#rrggbb` 字符串。
 */
function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')
}
