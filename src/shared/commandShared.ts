import { HOST_STORAGE_KEYS } from './storageKeys'

/**
 * 可参与 commandId 计算的最小指令字段集合
 */
export interface CommandIdLike {
  name: string
  pluginName?: string
  featureCode?: string
  cmdType?: string
  type?: string
  subType?: string
  path?: string
}

/**
 * 单条指令别名配置
 * icon 用于在别名命中时覆盖结果图标，未提供时回退到原指令图标
 */
export type CommandAliasEntry = {
  alias: string
  icon?: string
}

/**
 * 指令别名存储结构
 * key 为 getCommandId 生成的 commandId，value 为该指令下的别名列表
 */
export type CommandAliasStore = Record<string, CommandAliasEntry[]>

/**
 * 指令别名在主程序数据库中的存储 key
 * 设置插件和主窗口渲染进程都会通过该 key 读取同一份映射
 */
export const COMMAND_ALIASES_KEY = HOST_STORAGE_KEYS.commandAliases
export const DIRECT_APP_ALIAS_GROUP_KEY = '__direct_app__'
export const DIRECT_APP_ALIAS_GROUP_TITLE = '系统应用'
export const LOCAL_SHORTCUT_ALIAS_GROUP_KEY = '__local_shortcut__'
export const LOCAL_SHORTCUT_ALIAS_GROUP_TITLE = '本地启动项'

function normalizeDirectAppPath(path?: string): string {
  return (path || '').replace(/\\/g, '/')
}

/**
 * 生成指令的持久化配置身份。系统设置按原入口和任务名区分，插件仍按功能和类型区分。
 * @param cmd 待配置的指令
 * @returns 与搜索显示名和功能分组无关的原始指令键
 */
export function getCommandId(cmd: CommandIdLike): string {
  const cmdType = cmd.cmdType || 'text'

  if (cmd.type === 'direct' && cmd.subType === 'app') {
    const normalizedPath = normalizeDirectAppPath(cmd.path)
    if (normalizedPath) {
      return `direct:app:${normalizedPath}`
    }
  }

  // 一个页面可有多个任务，同名任务也可能打开不同页面。
  if (cmd.type === 'direct' && cmd.subType === 'system-setting' && cmd.path) {
    return `direct:system-setting:${JSON.stringify([cmd.path, cmd.name])}`
  }

  if (cmd.type === 'direct' && cmd.subType === 'local-shortcut') {
    const normalizedPath = normalizeDirectAppPath(cmd.path)
    if (normalizedPath) {
      return `direct:local-shortcut:${normalizedPath}`
    }
  }

  if (cmd.type === 'direct' && cmd.subType === 'system-setting') {
    const normalizedPath = normalizeDirectAppPath(cmd.path)
    if (normalizedPath) {
      return `direct:system-setting:${normalizedPath}`
    }
  }

  return `${cmd.pluginName || ''}:${cmd.featureCode || ''}:${cmd.name}:${cmdType}`
}

/**
 * 判断别名键是否明确属于指定插件。
 * @param key 持久化指令键
 * @param pluginName 插件有效名称
 * @returns 仅在标准四段插件键可以确定归属时返回 true
 */
export function isPluginCommandId(key: string, pluginName: string): boolean {
  // 系统入口使用 direct 保留前缀；包含额外冒号的历史键无法唯一拆分。
  if (/^direct:(?:app|system-setting|local-shortcut):/.test(key)) return false
  const parts = key.split(':')
  return parts.length === 4 && parts[0] === pluginName && Boolean(parts[1] && parts[2] && parts[3])
}

/**
 * direct/app 兼容旧版 name-based 禁用键。
 * 旧版本按应用名称持久化禁用状态，因此 alias 生效后仍需回退到原名命中旧记录。
 */
export function getLegacyDirectAppCommandId(name: string, cmdType = 'text'): string {
  return getCommandId({ name, cmdType })
}

/**
 * 归一化指令别名存储，兼容旧版 string[] 结构
 * 规则：
 * 1. 同时兼容 string[] 与 { alias, icon }[] 两种输入
 * 2. 去除 alias 首尾空白并过滤空值
 * 3. 按 alias 文本去重，重复项以后写为准并保留 icon
 * 4. 移除归一化后为空的 commandId bucket
 */
export function normalizeCommandAliases(
  store: CommandAliasStore | null | undefined
): CommandAliasStore {
  const normalized: CommandAliasStore = {}

  for (const [commandId, aliases] of Object.entries(store || {})) {
    const nextAliases = Array.from(
      new Map(
        ((aliases || []) as Array<string | CommandAliasEntry>)
          .map((aliasEntry) => {
            if (typeof aliasEntry === 'string') {
              return { alias: aliasEntry.trim(), icon: undefined }
            }

            return {
              alias: (aliasEntry?.alias || '').trim(),
              icon: aliasEntry?.icon || undefined
            }
          })
          .filter((aliasEntry) => Boolean(aliasEntry.alias))
          .map((aliasEntry) => [aliasEntry.alias, aliasEntry] as const)
      ).values()
    )

    if (nextAliases.length > 0) {
      normalized[commandId] = nextAliases
    }
  }

  return normalized
}
