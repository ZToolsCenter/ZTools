import type { WindowBackground } from '@shared/windowBackground'
import { applyPrimaryColor, normalizePrimaryColor, normalizeTheme } from '@ui/utils/theme'

type AppearanceSettings = {
  theme?: unknown
  primaryColor?: unknown
  customColor?: unknown
}

type ThemeValue = 'system' | 'light' | 'dark'
type WindowMaterialValue = 'acrylic' | 'none'

export type ApplyInitialAppearanceDeps = {
  dbGet: (key: string) => Promise<AppearanceSettings | undefined>
  setTheme: (theme: ThemeValue) => Promise<void>
  getWindowMaterial: () => Promise<WindowMaterialValue>
  getWindowBackground?: () => Promise<Partial<WindowBackground> | undefined>
  isWindows: boolean
}

/**
 * 将宿主窗口的浅色与深色叠色写入设置页根节点，缺省项移除覆盖以回退默认底色。
 *
 * @param background 主进程返回的当前或实时预览窗口叠色。
 * @returns 无返回值。
 */
export function applyWindowBackground(background?: Partial<WindowBackground>): void {
  const { style } = document.documentElement
  // 分别同步浅色与深色叠色变量，空值时清除内联覆盖以恢复材质默认值。
  for (const mode of ['light', 'dark'] as const) {
    const color = background?.[mode]
    if (typeof color === 'string' && color) {
      style.setProperty(`--window-background-${mode}`, color)
    } else {
      style.removeProperty(`--window-background-${mode}`)
    }
  }
}

/**
 * 按通用设置数据与明暗状态应用主题色与自定义强调色变量。
 *
 * @param data 通用设置对象（含 primaryColor 与 customColor 字段）。
 * @param isDark 可选明暗模式覆盖，缺省时跟随当前系统媒体查询。
 * @returns 无返回值。
 */
export function applyAppearancePrimaryColor(data?: AppearanceSettings, isDark?: boolean): void {
  // 规范化主题色名称与自定义色值，统一委托共享主题工具写入类名与变量。
  const primaryColor = normalizePrimaryColor(data?.primaryColor)
  const customColor = typeof data?.customColor === 'string' ? data.customColor : undefined
  applyPrimaryColor(primaryColor, customColor, isDark)
}

/**
 * 初始化设置页主题、窗口叠色变量，并让 Windows 页面样式跟随宿主窗口材质。
 *
 * @param deps 读取外观、应用主题、同步窗口叠色和查询宿主材质的接口。
 * @returns 页面外观应用完成后结束的 Promise。
 */
export async function applyInitialAppearance(deps: ApplyInitialAppearanceDeps): Promise<void> {
  // 启动时从通用设置读取外观，保持与设置页持久化字段一致。
  const data = await deps.dbGet('settings-general')
  const theme = normalizeTheme(data?.theme)

  await deps.setTheme(theme)
  applyAppearancePrimaryColor(data)

  // 同步宿主当前的窗口叠色，使设置页弹窗与浮层跟随主窗口色系。
  if (deps.getWindowBackground) {
    const background = await deps.getWindowBackground()
    if (background !== undefined) {
      applyWindowBackground(background)
    }
  }

  if (!deps.isWindows) {
    return
  }

  // 以当前宿主的实际材质初始化页面样式。
  const material = await deps.getWindowMaterial()
  document.documentElement.setAttribute('data-material', material)
}
