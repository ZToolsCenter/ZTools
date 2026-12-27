import {
  getCommandId,
  getLegacyDirectAppCommandId,
  normalizeCommandAliases,
  type CommandAliasStore
} from '../../../shared/commandShared'
import {
  findLegacyWindowsSetting,
  INDEXED_SETTING_PREFIX,
  LEGACY_WINDOWS_TOOLS,
  legacySettings,
  WINDOWS_SETTINGS,
  type WindowsSetting
} from '../systemSettings/windowsSettings'
import { LEGACY_EMPTY_RECYCLE_BIN_URI } from '../trashConstants'

// 路径键无法区分同页任务，只允许原静态页面继承，避免误禁用其他任务。
const staticPages = new Map(WINDOWS_SETTINGS.map(({ uri, name }) => [uri, name]))

/**
 * 汇总静态旧名称和本机索引合并的入口，仅匹配已知的规范目标。
 * @param setting 当前目录中的设置。
 * @returns 可用于旧配置及直启的身份。
 */
export function legacySettingIdentities(setting: WindowsSetting): { uri: string; name: string }[] {
  if (process.platform !== 'win32') return []
  const identities = [...(setting.legacyIdentities ?? [])]
  for (const [uri, name, current] of legacySettings) {
    if (setting.name === current && findLegacyWindowsSetting(uri, name)?.uri === setting.uri)
      identities.push({ uri, name })
  }
  return identities
}

/**
 * 收集兼容配置键，路径与名称的组合优先于仅含路径或名称的旧键。
 * @param setting 规范设置，清空回收站使用原静态入口。
 * @param identities 合并前的任务身份。
 * @returns 按回退优先级排列的旧配置键。
 */
export function legacySettingKeys(
  setting: Pick<WindowsSetting, 'name' | 'uri'>,
  identities: { uri: string; name: string }[]
): string[] {
  const keys: string[] = []
  const paths = new Set([setting.uri])
  for (const { uri, name } of identities) {
    // 索引协议前缀不是独立入口，只有已发布的完整索引 ID 能用于路径匹配。
    if (uri !== INDEXED_SETTING_PREFIX) {
      keys.push(getCommandId({ type: 'direct', subType: 'system-setting', path: uri, name }))
      paths.add(uri)
    }
  }
  for (const uri of paths) {
    if (!staticPages.has(uri) || staticPages.get(uri) === setting.name)
      keys.push(`direct:system-setting:${uri.replaceAll('\\', '/')}`)
  }
  for (const { name } of identities) keys.push(getLegacyDirectAppCommandId(name))
  keys.push(getLegacyDirectAppCommandId(setting.name))
  return keys
}

/** 回收站由静态设置变为插件指令，配置仍可能引用旧路径。 */
export const legacyTrashSetting: WindowsSetting = {
  uri: LEGACY_EMPTY_RECYCLE_BIN_URI,
  name: '清空回收站',
  category: '系统'
}

/**
 * 将唯一归属的旧禁用键和别名移到设置页实际编辑的身份，移除旧键以免重新启用后复活。
 * @param settings 本轮静态或完整系统设置目录。
 * @param apps 已知的扫描应用，启动时缺省使用缓存排除与应用共用的名称键。
 * @param read 读取当前持久化文档。
 * @param write 保存已变更的文档。
 * @returns 无返回值。
 */
export function migrateWindowsCommandConfig(
  settings: WindowsSetting[],
  apps: { name: string; subType?: string }[] | undefined,
  read: (key: string) => any,
  write: (key: string, value: any) => void
): void {
  if (process.platform !== 'win32') return
  try {
    const disabled = read('disable-commands')
    const aliases = read('command-aliases')
    const ids = Array.isArray(disabled) ? disabled : []
    const buckets = aliases && typeof aliases === 'object' && !Array.isArray(aliases) ? aliases : {}
    const pending = new Set([...ids, ...Object.keys(buckets)])
    if (!pending.size) return

    // 仅认领设置和回收站的旧键。名称或路径有多个可能目标时保留原配置。
    const owners = new Map<string, string | null>()
    const knownApps = apps ?? read('cached-commands')
    for (const app of Array.isArray(knownApps) ? knownApps : []) {
      if (!app?.name || (app.subType && app.subType !== 'app')) continue
      const key = getLegacyDirectAppCommandId(app.name)
      if (pending.has(key)) owners.set(key, null)
    }
    for (const setting of [...settings, legacyTrashSetting]) {
      if (!setting?.uri) continue
      const { uri, name } = setting
      const trash = setting === legacyTrashSetting
      const id = trash
        ? getCommandId({ pluginName: 'system', featureCode: 'empty-recycle-bin', name })
        : getCommandId({ type: 'direct', subType: 'system-setting', path: uri, name })
      const identities = trash ? [legacyTrashSetting] : legacySettingIdentities(setting)
      for (const key of legacySettingKeys(setting, identities)) {
        if (!pending.has(key) || key === id) continue
        owners.set(key, owners.has(key) && owners.get(key) !== id ? null : id)
      }
    }

    // 按旧键优先级迁移；已有的规范别名（包括显式空列表）始终优先。
    const nextAliases = { ...buckets }
    let aliasChanged = false
    for (const [key, id] of owners) {
      if (!id || !Object.hasOwn(buckets, key)) continue
      if (!Object.hasOwn(nextAliases, id)) nextAliases[id] = buckets[key]
      delete nextAliases[key]
      aliasChanged = true
    }
    if (aliasChanged) write('command-aliases', nextAliases)
    if (ids.some((key) => owners.get(key))) {
      // 仅合并此次迁移命中的重复禁用项，其他记录及其顺序原样保留。
      const targets = new Set(ids.map((key) => owners.get(key)).filter(Boolean))
      const seen = new Set<string>()
      const nextIds = ids.flatMap((key) => {
        const id = owners.get(key) || key
        if (!targets.has(id)) return [key]
        if (seen.has(id)) return []
        seen.add(id)
        return [id]
      })
      write('disable-commands', nextIds)
    }
  } catch (error) {
    // 同一文档一次写入，失败后仍可沿用目录的只读兼容逻辑。
    console.warn('[Commands] 迁移 Windows 指令配置失败', error)
  }
}

/**
 * 以本机已验证的入口更新历史和固定项，合并重复设置并清除旧版排序留下的空槽。
 * @param items 扁平持久化记录。
 * @param settings 当前可用的静态或本机目录。
 * @param history 是否按最近使用时间选择冲突记录。
 * @param aliases 当前别名配置，仅用于校验已隐藏工具的旧显示名称。
 * @returns 无改动时返回原数组，否则返回修复后的记录。
 */
export function repairWindowsRecords(
  items: any[],
  settings: WindowsSetting[],
  history: boolean,
  aliases?: CommandAliasStore
): any[] {
  if (process.platform !== 'win32' || !Array.isArray(items) || !items.length) return items
  const redirects = new Map<string, WindowsSetting>()
  const known = new Set<string>()
  // 仅接受该工具实际配置的别名，不能把同路径的任意未知名称当成系统工具。
  if (aliases && Object.keys(aliases).length) {
    const normalized = normalizeCommandAliases(aliases)
    for (const tool of LEGACY_WINDOWS_TOOLS) {
      known.add(JSON.stringify([tool.uri, tool.name]))
      const id = getCommandId({
        type: 'direct',
        subType: 'system-setting',
        path: tool.uri,
        name: tool.name
      })
      const entries = Object.hasOwn(aliases, id)
        ? normalized[id]
        : legacySettingKeys(tool, [])
            .map((key) => normalized[key])
            .find(Boolean)
      for (const { alias } of entries ?? []) {
        if (alias !== tool.name) redirects.set(JSON.stringify([tool.uri, alias]), tool)
      }
    }
  }
  for (const setting of settings) {
    if (!setting) continue
    known.add(JSON.stringify([setting.uri, setting.name]))
    for (const { uri, name } of setting.legacyIdentities ?? [])
      redirects.set(JSON.stringify([uri, name]), setting)
  }

  const winners = new Map<string, any>()
  const rows: { item: any; key?: string }[] = []
  let changed = false
  for (let item of items) {
    if (item == null) {
      changed = true
      continue
    }
    let key: string | undefined
    if (item.type === 'direct' && (!item.subType || item.subType === 'system-setting')) {
      const source = JSON.stringify([item.path, item.name])
      const target = redirects.get(source) ?? findLegacyWindowsSetting(item.path, item.name)
      if (target) {
        item = {
          ...item,
          path: target.uri,
          settingUri: target.uri,
          name: target.name,
          subType: 'system-setting',
          category: target.category
        }
        // 重新生成执行身份，避免旧规则覆盖当前路径。
        delete item.persistedName
        delete item.targetId
        delete item.ruleId
        delete item.resultId
        changed = true
      }
      if (
        target ||
        known.has(source) ||
        staticPages.get(item.path) === item.name ||
        item.subType === 'system-setting'
      )
        key = JSON.stringify([item.path, item.name])
    } else if (item.pluginName === 'system' && item.featureCode === 'empty-recycle-bin') {
      key = 'system/empty-recycle-bin'
    }
    rows.push({ item, key })
    if (!key) continue
    const previous = winners.get(key)
    if (previous) changed = true
    // 固定项保留首个槽位，历史保留最近一条的完整元数据和原位置。
    if (!previous || (history && (item.lastUsed ?? 0) > (previous.lastUsed ?? 0)))
      winners.set(key, item)
  }
  if (!changed) return items
  return rows.flatMap(({ item, key }) => {
    if (!key) return [item]
    if (winners.get(key) !== item) return []
    winners.delete(key)
    return [item]
  })
}
