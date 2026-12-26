import { access } from 'node:fs/promises'
import { win32 as path } from 'node:path'
import type { WindowsSettingsIndexEntry } from './windowsSettingsIndex'
import { WINDOWS_SETTINGS } from './windowsSettings'
import type { SystemSetting } from './types'
import {
  resolveWindowsSettingTarget,
  windowsSettingIconUrl,
  WINDOWS_CONTROL_PANEL_ICON,
  WINDOWS_SETTINGS_APP_ICON,
  type WindowsSettingTarget
} from './windowsSettingsTargets'

export const INDEXED_SETTING_PREFIX = 'ztools-windows-setting:'
const securityHost = '{6e6ddbcb-9c89-434b-a994-d5f22239523b}'

export interface WindowsSettingsCatalog {
  settings: SystemSetting[]
  targets: Map<string, WindowsSettingTarget>
}

/**
 * 选出与页面名匹配的 URI，优先使用已知的入口而不是该页面下的子操作。
 * @param page 索引中的页面名。
 * @param policies 同一页面的策略 ID 列表。
 * @param knownUris 静态目录中已知的 URI。
 * @returns 页面 URI，缺少有效候选时返回 undefined。
 */
function pageUri(page: string, policies: string, knownUris: Set<string>): string | undefined {
  const slug = page.toLowerCase().replace(/^settingspage/, '')
  const ids = policies
    .toLowerCase()
    .split(';')
    .map((id) => id.trim())
    .filter((id) => /^[a-z0-9-]+$/.test(id))
  const direct = ids.find((id) => id.replaceAll('-', '') === slug)
  const known = ids.find((id) => knownUris.has('ms-settings:' + id))
  // 策略列表可能包含多个子页。优先选择能覆盖这些子页的入口。
  const parent = ids.find((id) => ids.some((other) => other.startsWith(id + '-')))
  const candidate = direct || parent || known || ids[0]
  return candidate ? 'ms-settings:' + candidate : undefined
}

/**
 * 合并系统索引版本，保留较新的显示字段并补齐旧版才有的页面映射。
 * @param indexes 按优先顺序排列的索引版本。
 * @returns 去重后的索引及跨版本页面 URI。
 */
export function mergeWindowsIndexes(indexes: WindowsSettingsIndexEntry[][]): {
  rows: WindowsSettingsIndexEntry[]
  pages: Map<string, string>
} {
  const entries = new Map<string, WindowsSettingsIndexEntry>()
  const pages = new Map<string, string>()
  const knownUris = new Set(WINDOWS_SETTINGS.map(({ uri }) => uri.toLowerCase()))
  for (const index of indexes) {
    for (const row of index) {
      const page = row.page.toLowerCase()
      if (page && row.policyIds && !pages.has(page)) {
        const uri = pageUri(page, row.policyIds, knownUris)
        if (uri) pages.set(page, uri)
      }
      if (!entries.has(row.id)) entries.set(row.id, row)
    }
  }
  return { rows: Array.from(entries.values()), pages }
}

/**
 * 给本机静态入口补充可按需加载的系统资源，保持持久化身份。
 * @param root Windows 系统目录。
 * @returns 补充图标后的静态目录。
 */
function staticCatalog(root: string): SystemSetting[] {
  return WINDOWS_SETTINGS.map((setting) => {
    if (setting.icon) return { ...setting }
    const target = resolveWindowsSettingTarget(setting.uri, root)
    const source = setting.uri.startsWith('ms-settings:')
      ? WINDOWS_SETTINGS_APP_ICON
      : target?.kind === 'process'
        ? target.requires.at(-1)
        : undefined
    return source ? { ...setting, icon: windowsSettingIconUrl(source) } : { ...setting }
  })
}

/**
 * 保留可启动的本机条目，将搜索关键词和显示名分开，并原子地产出目录和启动目标。
 * @param rows 合并后的原始索引。
 * @param pages 跨版本解析出的页面入口。
 * @param localized 本地语言资源，缺失值允许跳过。
 * @param applicable 当前设备满足的条件集合。
 * @param root 本机 Windows 目录。
 * @returns 可发布的目录及其对应的主进程启动映射。
 */
export async function buildWindowsSettingsCatalog(
  rows: WindowsSettingsIndexEntry[],
  pages: Map<string, string>,
  localized: ReadonlyMap<string, string>,
  applicable: ReadonlySet<string>,
  root: string
): Promise<WindowsSettingsCatalog> {
  const settings = staticCatalog(root)
  const targets = new Map<string, WindowsSettingTarget>()
  const seen = new Map<string, SystemSetting>()
  const features = new Map<string, { uri: string; target: WindowsSettingTarget }>()
  const available = new Map<string, Promise<boolean>>()
  const categories = new Map(settings.map((item) => [item.uri.toLowerCase(), item.category]))

  /**
   * 共享同一执行目标，保留每条指令自己的公开入口和配置身份。
   * @param setting 当前快照中的指令
   * @param target 已校验的实际执行目标
   * @returns 该功能首次发布的执行目标
   */
  function bindFeature(setting: SystemSetting, target: WindowsSettingTarget): WindowsSettingTarget {
    // 分组包含完整参数，避免将同一控制面板的不同页签合并。
    const key = settingKey('', target)
    const feature = features.get(key)
    if (!feature) {
      features.set(key, { uri: setting.uri, target })
      return target
    }
    if (feature.uri !== setting.uri) setting.featureUri = feature.uri
    return feature.target
  }

  // 将相同名称、相同目标的本机条目合并到已有入口，保持原来的固定和历史记录。
  for (const setting of settings) {
    const target = resolveWindowsSettingTarget(setting.uri, root)
    if (!target) continue
    bindFeature(setting, target)
    seen.set(settingKey(setting.name, target), setting)
  }
  for (const row of rows) {
    if (
      row.host.toLowerCase() === securityHost ||
      (row.condition && !applicable.has(row.condition))
    )
      continue
    const name = readSettingText(row.description, localized)
    const link = row.deepLink || pages.get(row.page.toLowerCase())
    if (!name || !link) continue
    const target = resolveWindowsSettingTarget(link, root)
    if (!target) continue

    if (target.kind === 'process') {
      const exists = await Promise.all(
        target.requires.map((file) => {
          const key = file.toLowerCase()
          let check = available.get(key)
          if (!check) {
            check = access(file).then(
              () => true,
              () => false
            )
            available.set(key, check)
          }
          return check
        })
      )
      if (!exists.every(Boolean)) continue
    }

    const uri =
      target.kind === 'uri' && /^ms-settings:/i.test(target.uri)
        ? target.uri.toLowerCase()
        : INDEXED_SETTING_PREFIX + encodeURIComponent(row.id)
    const keywords = row.keywords
      .flatMap((ref) => readSettingText(ref, localized).split(/[;；]/))
      .map((term) => term.trim())
      .filter(Boolean)
    const modern = uri.startsWith('ms-settings:')
    const source =
      row.icon ||
      (modern
        ? WINDOWS_SETTINGS_APP_ICON
        : target.kind === 'process' &&
            !['control.exe', 'rundll32.exe', 'mmc.exe'].includes(
              path.basename(target.requires.at(-1)!).toLowerCase()
            )
          ? target.requires.at(-1)!
          : WINDOWS_CONTROL_PANEL_ICON)
    const key = settingKey(name, target)
    const existing = seen.get(key)
    if (existing) {
      existing.keywords = Array.from(new Set([...(existing.keywords ?? []), ...keywords]))
      if (row.icon) existing.icon = windowsSettingIconUrl(row.icon)
      continue
    }

    // 动态经典入口只对外发布索引身份，执行参数和文件路径保留在主进程。
    const setting: SystemSetting = {
      name,
      uri,
      keywords: Array.from(new Set(keywords)),
      icon: windowsSettingIconUrl(source),
      category: categories.get(uri) || (modern ? '系统设置' : '控制面板')
    }
    const sharedTarget = bindFeature(setting, target)
    settings.push(setting)
    seen.set(key, setting)
    if (!modern) targets.set(uri, sharedTarget)
  }
  return { settings, targets }
}

/**
 * 生成显示名与实际入口的去重键。
 * @param name 设置项显示名。
 * @param target 已校验的执行目标。
 * @returns 忽略大小写的组合键。
 */
function settingKey(name: string, target: WindowsSettingTarget): string {
  return JSON.stringify(
    target.kind === 'uri' ? [name, target.uri] : [name, target.file, target.args]
  ).toLowerCase()
}

/**
 * 读取本地化资源，丢弃系统未能解析的间接字符串。
 * @param value 索引原文或资源引用。
 * @param localized 已解析的资源映射。
 * @returns 可展示的文本；空串表示资源缺失。
 */
function readSettingText(value: string, localized: ReadonlyMap<string, string>): string {
  const text = (value.startsWith('@') ? localized.get(value) || '' : value).trim()
  return text.startsWith('@') ? '' : text
}
