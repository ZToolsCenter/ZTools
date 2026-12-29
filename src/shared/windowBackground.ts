export interface WindowBackground {
  light: string
  dark: string
}

const MAC_WINDOW_BACKGROUND: Readonly<WindowBackground> = {
  light: '#f4f4f45c',
  dark: '#3031335c'
}

const WINDOWS_ACRYLIC_BACKGROUND: Readonly<WindowBackground> = {
  light: '#f5f5f7b8',
  dark: '#161616b8'
}

const WINDOWS_SOLID_BACKGROUND: Readonly<WindowBackground> = {
  light: '#f4f4f4ff',
  dark: '#303133ff'
}

// Linux 用透明窗口 + 正文叠色模拟系统材质：默认半透明，降低不透明度即可透出模糊后的桌面。
const LINUX_WINDOW_BACKGROUND: Readonly<WindowBackground> = {
  light: '#f4f4f4a6',
  dark: '#303133a6'
}

/**
 * 获取设置控件在没有自定义叠色时显示的原厂颜色。
 * @param platform 设置页面所在的平台
 * @param material 设置页面当前宿主的窗口材质
 * @returns 当前平台和材质对应的明暗默认色
 */
export function getDefaultWindowBackground(
  platform: string,
  material: 'acrylic' | 'none' = 'none'
): Readonly<WindowBackground> {
  // Linux 使用透明窗口 + 正文叠色 alpha，不依赖系统材质。
  if (platform === 'linux') return LINUX_WINDOW_BACKGROUND
  if (platform !== 'win32') return MAC_WINDOW_BACKGROUND
  return material === 'acrylic' ? WINDOWS_ACRYLIC_BACKGROUND : WINDOWS_SOLID_BACKGROUND
}

/**
 * 读取八位 RGBA 色值，并保留旧六位色值原先使用的不透明度。
 * @param value 持久化的原始色值
 * @returns 有效的八位十六进制色值，缺失或无效时返回 undefined
 */
function normalizeRgba(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (/^#[0-9a-f]{8}$/i.test(value)) return value.toLowerCase()
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase() + 'ab'
  return undefined
}

/**
 * 规范化已设置的两种主题颜色，缺失的主题继续使用宿主本身的默认色。
 * @param value 持久化的原始配置
 * @returns 有效的明暗叠色覆盖值
 */
export function normalizeWindowBackground(value: unknown): Partial<WindowBackground> {
  const colors = value && typeof value === 'object' ? (value as Partial<WindowBackground>) : {}
  const light = normalizeRgba(colors.light)
  const dark = normalizeRgba(colors.dark)
  return { ...(light && { light }), ...(dark && { dark }) }
}
