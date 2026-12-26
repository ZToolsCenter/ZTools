import path from 'path'
import { pathToFileURL } from 'url'

/** 内置系统插件使用的跨平台原生回收站 / 废纸篓图标协议地址。 */
export const SYSTEM_TRASH_ICON_URL = 'ztools-icon://system-trash'

/** 允许在插件清单中直接透传的系统图标协议白名单，避免外部插件构造任意本地路径协议请求。 */
const ALLOWED_PLUGIN_ZTOOLS_ICON_URLS = new Set([SYSTEM_TRASH_ICON_URL])

/**
 * 将本地文件路径封装为 ZTools 动态图标协议 URL。
 *
 * @param filePath 用于提取图标的本地文件路径。
 * @returns 编码后的 ztools-icon URL；空路径返回空字符串。
 */
export function toZToolsIconUrl(filePath: string): string {
  if (!filePath) return ''
  return `ztools-icon://${encodeURIComponent(filePath)}`
}

/**
 * 标准化图标路径
 * @param iconPath 原始图标路径
 * @param basePath 基础路径（插件根目录路径）
 * @returns 标准化后的图标路径
 */
export function normalizeIconPath(iconPath: string, basePath: string): string {
  // 如果是 base64，直接返回
  if (iconPath.startsWith('data:')) {
    return iconPath
  }

  // 如果是 http/https，直接返回
  if (iconPath.startsWith('http://') || iconPath.startsWith('https://')) {
    return iconPath
  }

  // 仅放行已备案的系统语义图标协议，禁止外部插件传入任意 ztools-icon:// 本地文件路径。
  if (iconPath.startsWith('file:///') || ALLOWED_PLUGIN_ZTOOLS_ICON_URLS.has(iconPath)) {
    return iconPath
  }

  // 否则认为是相对路径，转换为绝对路径
  const absolutePath = path.join(basePath, iconPath)
  return pathToFileURL(absolutePath).href
}
