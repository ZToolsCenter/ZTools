/**
 * 插件支持平台标识（与 Node.js `process.platform` 保持一致）。
 */
export type SupportedPlatform = 'win32' | 'darwin' | 'linux'

/**
 * 允许传入的原始平台声明形态。
 */
export type PluginPlatformInput = string | readonly string[] | null | undefined

/**
 * 单个平台的展示元数据。
 */
export interface PlatformMeta {
  /** 平台标准标识 */
  id: SupportedPlatform
  /** 界面展示名称 */
  label: string
}

/**
 * 支持平台的固定展示顺序。
 */
export const SUPPORTED_PLATFORM_ORDER: readonly SupportedPlatform[] = ['win32', 'darwin', 'linux']

/**
 * 支持平台标识到展示名称的映射表。
 */
export const PLATFORM_META_MAP: Readonly<Record<SupportedPlatform, PlatformMeta>> = {
  win32: { id: 'win32', label: 'Windows' },
  darwin: { id: 'darwin', label: 'macOS' },
  linux: { id: 'linux', label: 'Linux' }
}

/**
 * 校验并规范化单个原始平台字符串。
 * @param value 原始平台标识字符串。
 * @returns 受支持的标准平台标识；无法识别时返回 null。
 */
function parseSupportedPlatform(value: unknown): SupportedPlatform | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (normalized === 'win32' || normalized === 'darwin' || normalized === 'linux') {
    return normalized
  }
  return null
}

/**
 * 规范化插件声明或市场返回的平台列表，按 Windows、macOS、Linux 顺序去重输出。
 * 缺失、空数组或不包含有效平台值时返回 null，避免将未知状态误标为全平台。
 * @param raw 原始平台声明（支持字符串、字符串数组或空值）。
 * @returns 规范化后的平台列表；未知或缺失时返回 null。
 */
export function normalizePluginPlatforms(raw: PluginPlatformInput): SupportedPlatform[] | null {
  // 兼容 plugin.json 中单字符串与数组两种写法，其余空值直接视为未知。
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : null
  if (!list || list.length === 0) return null

  const matched = new Set<SupportedPlatform>()
  for (const item of list) {
    const platform = parseSupportedPlatform(item)
    if (platform) matched.add(platform)
  }

  // 未匹配到任何受支持平台时保持未知态，不得回退为全平台。
  if (matched.size === 0) return null
  return SUPPORTED_PLATFORM_ORDER.filter((platform) => matched.has(platform))
}

/**
 * 将原始平台声明转换为可直接渲染的展示元数据列表。
 * @param raw 原始平台声明。
 * @returns 按固定顺序排列的平台元数据列表；未知或缺失时返回 null。
 */
export function getPluginPlatformMetas(raw: PluginPlatformInput): PlatformMeta[] | null {
  const normalized = normalizePluginPlatforms(raw)
  if (!normalized) return null
  return normalized.map((platform) => PLATFORM_META_MAP[platform])
}

/**
 * 生成插件支持平台的纯文本摘要，用于无障碍标签或提示文案。
 * @param raw 原始平台声明。
 * @param fallback 未知或缺失时的回退文案。
 * @returns 拼接后的平台名称文本，例如 "Windows / macOS / Linux"。
 */
export function formatPluginPlatformsLabel(raw: PluginPlatformInput, fallback = '未知'): string {
  const metas = getPluginPlatformMetas(raw)
  if (!metas) return fallback
  return metas.map((item) => item.label).join(' / ')
}
