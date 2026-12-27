import { access } from 'node:fs/promises'
import { win32 as path } from 'node:path'
import type { WindowsSettingsIndexEntry } from './windowsSettingsIndex'
import { INDEXED_SETTING_PREFIX, WINDOWS_SETTINGS, type WindowsSetting } from './windowsSettings'
import type { SystemSetting } from './types'
import {
  resolveWindowsSettingTarget,
  windowsSettingIconUrl,
  WINDOWS_CONTROL_PANEL_ICON,
  WINDOWS_RECYCLE_BIN_ICON,
  WINDOWS_SETTINGS_APP_ICON,
  type WindowsSettingTarget
} from './windowsSettingsTargets'

export { INDEXED_SETTING_PREFIX }
const securityHost = '{6e6ddbcb-9c89-434b-a994-d5f22239523b}'

export interface WindowsSettingsCatalog {
  settings: WindowsSetting[]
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

const GENERIC_SYSTEM_HOST_FILES = new Set(['control.exe', 'rundll32.exe', 'mmc.exe', 'shell32.dll'])

/**
 * 为可执行进程类设置项解析适合展示的系统图标来源，避免通用宿主程序回退成默认白齿轮或杂乱 DLL 图标。
 *
 * @param target 已校验的进程执行目标。
 * @returns 用于图标协议的资源路径或控制面板默认图标标识。
 */
function resolveProcessIconSource(
  target: Extract<WindowsSettingTarget, { kind: 'process' }>
): string {
  // 优先取末位专用模块（如 .cpl / .msc / 独立 .exe），通用宿主或 shell32 回落至控制面板图标。
  const leaf = target.requires.at(-1)!
  return GENERIC_SYSTEM_HOST_FILES.has(path.basename(leaf).toLowerCase())
    ? WINDOWS_CONTROL_PANEL_ICON
    : leaf
}

/**
 * 在常见 Windows 系统目录中定位静态工具的实际可执行文件，避免非 System32 根目录工具（如 regedit.exe、powershell.exe）提取图标失败。
 *
 * @param leaf 目标模块路径（默认位于 System32 下）。
 * @param root 本机 Windows 安装目录。
 * @returns 实际存在的模块路径；均不存在时回落至控制面板默认图标标识。
 */
async function resolveExistingProcessIconSource(leaf: string, root: string): Promise<string> {
  const baseName = path.basename(leaf)
  if (GENERIC_SYSTEM_HOST_FILES.has(baseName.toLowerCase())) {
    return WINDOWS_CONTROL_PANEL_ICON
  }
  const candidates = [
    leaf,
    path.join(root, baseName),
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', baseName)
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // 当前目录不存在该系统工具时继续探测下一个常见系统目录。
    }
  }
  return WINDOWS_CONTROL_PANEL_ICON
}

/**
 * 给本机静态入口补充可按需加载的系统资源，保持持久化身份。
 * @param root Windows 系统目录。
 * @returns 补充图标后的静态目录 Promise。
 */
async function staticCatalog(root: string): Promise<SystemSetting[]> {
  return Promise.all(
    WINDOWS_SETTINGS.map(async (setting) => {
      if (setting.icon) return { ...setting }
      if (/RecycleBin/i.test(setting.uri)) {
        return { ...setting, icon: windowsSettingIconUrl(WINDOWS_RECYCLE_BIN_ICON) }
      }
      const target = resolveWindowsSettingTarget(setting.uri, root)
      const source = /^ms-settings(?:-connectabledevices)?:/i.test(setting.uri)
        ? WINDOWS_SETTINGS_APP_ICON
        : target?.kind === 'process'
          ? await resolveExistingProcessIconSource(target.requires.at(-1)!, root)
          : undefined
      return source ? { ...setting, icon: windowsSettingIconUrl(source) } : { ...setting }
    })
  )
}

/**
 * 判断动态设置名称是否属于已有静态设置页的「X设置 / X 设置」同义总入口。
 *
 * @param dynamicName 动态索引条目的本地化名称。
 * @param staticName 已有静态条目的显示名称。
 * @returns 当动态名称为静态名称的「设置」后缀变体时返回 true。
 */
function isSettingSuffixAlias(dynamicName: string, staticName: string): boolean {
  const normalizedDynamic = dynamicName.trim().toLowerCase()
  const normalizedStatic = staticName.trim().toLowerCase()
  return (
    normalizedDynamic === `${normalizedStatic}设置` ||
    normalizedDynamic === `${normalizedStatic} 设置`
  )
}

/**
 * 合并重复条目的搜索信息，并保留按旧路径和名称恢复的身份。
 *
 * @param existing 已发布的既有设置项。
 * @param aliasName 重合动态条目的本地化显示名。
 * @param uri 旧目录对外发布的入口。
 * @param extraKeywords 重合动态条目的搜索关键词。
 * @param rowIcon 动态索引携带的图标来源（可选）。
 * @returns 无返回值。
 */
function mergeDuplicateIntoSetting(
  existing: WindowsSetting,
  aliasName: string,
  uri: string,
  extraKeywords: string[],
  rowIcon: string
): void {
  // 身份随目录快照传入 Worker，不把路径作为可搜索的关键词。
  if (uri !== existing.uri || aliasName !== existing.name) {
    const identities = (existing.legacyIdentities ??= [])
    identities.push({ uri, name: aliasName })
  }
  // 合并别名与关键词并去重，避免把条目自身标题重复写入 keywords。
  const normalizedOwnName = existing.name.trim().toLowerCase()
  const mergedKeywords = new Set(existing.keywords ?? [])
  if (aliasName && aliasName.trim().toLowerCase() !== normalizedOwnName) {
    mergedKeywords.add(aliasName.trim())
  }
  for (const keyword of extraKeywords) {
    if (keyword.trim().toLowerCase() !== normalizedOwnName) {
      mergedKeywords.add(keyword)
    }
  }
  existing.keywords = Array.from(mergedKeywords)
  // 动态索引提供了精确系统模块图标时优先覆盖静态回退图标。
  if (rowIcon) existing.icon = windowsSettingIconUrl(rowIcon)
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
  const settings = await staticCatalog(root)
  const targets = new Map<string, WindowsSettingTarget>()
  const seen = new Map<string, SystemSetting>()
  const staticByName = new Map<string, SystemSetting>()
  const staticByProcessTarget = new Map<string, SystemSetting>()
  const staticByUri = new Map<string, SystemSetting[]>()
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

  // 索引所有静态条目，支撑按名称、精确进程目标与同 URI「X设置」变体的四层去重，同时维持历史固定身份。
  for (const setting of settings) {
    const normalizedName = setting.name.trim().toLowerCase()
    if (!staticByName.has(normalizedName)) staticByName.set(normalizedName, setting)
    const target = resolveWindowsSettingTarget(setting.uri, root)
    if (!target) continue
    bindFeature(setting, target)
    seen.set(settingKey(setting.name, target), setting)
    if (target.kind === 'process') {
      const targetKey = settingKey('', target)
      if (!staticByProcessTarget.has(targetKey)) staticByProcessTarget.set(targetKey, setting)
    } else if (/^ms-settings:/i.test(target.uri)) {
      const normalizedUri = target.uri.toLowerCase()
      const list = staticByUri.get(normalizedUri) ?? []
      list.push(setting)
      staticByUri.set(normalizedUri, list)
    }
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
        : target.kind === 'process'
          ? resolveProcessIconSource(target)
          : WINDOWS_CONTROL_PANEL_ICON)
    const key = settingKey(name, target)
    // 依次匹配：同名称+同目标、同名静态项（优先保留更精确子页 URI）、同进程静态工具、同 URI「X设置」总入口。
    const existing =
      seen.get(key) ??
      staticByName.get(name.toLowerCase()) ??
      (target.kind === 'process' ? staticByProcessTarget.get(settingKey('', target)) : undefined) ??
      (modern
        ? staticByUri.get(uri)?.find((item) => isSettingSuffixAlias(name, item.name))
        : undefined)
    if (existing) {
      mergeDuplicateIntoSetting(existing, name, uri, keywords, row.icon)
      // 仍可能有旧面板直接提交索引 ID，只绑定本轮已通过校验的目标。
      if (!modern) targets.set(uri, targets.get(existing.uri) ?? target)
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
