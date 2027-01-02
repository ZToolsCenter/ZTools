import { onScopeDispose, shallowRef } from 'vue'
import { getCommandId, type CommandIdLike } from '@shared/commandShared'
import { HOST_STORAGE_KEYS } from '@shared/storageKeys'
import { highlightMatch } from '../utils/highlight'

export interface CommandAppearance {
  title?: string
  icon?: string
}

type DisplayCommand = CommandIdLike & { icon?: string; highlightRanges?: Array<[number, number]> }
type AppearanceMap = Record<string, CommandAppearance>
const key = HOST_STORAGE_KEYS.commandAppearances
const appearances = shallowRef<AppearanceMap>({})
let revision = 0
let channel: BroadcastChannel | undefined

/**
 * 沿用指令配置键，文件和内置入口另按路径区分同名记录。
 * @param command 未应用外观的指令
 * @returns 独立外观表中的键
 */
function appearanceKey(command: CommandIdLike): string {
  if (command.path && (command.type === 'file' || command.type === 'builtin')) {
    return `${command.type}:${command.path}`
  }
  return getCommandId(command)
}

/**
 * 清理空白字段，兼容存储中损坏的外观条目。
 * @param value 编辑器或数据库提供的外观
 * @returns 有效覆盖项，空配置视为恢复默认
 */
function normalizeAppearance(value: CommandAppearance | null): CommandAppearance | undefined {
  const title = typeof value?.title === 'string' ? value.title.trim() : ''
  const icon = typeof value?.icon === 'string' ? value.icon.trim() : ''
  if (!title && !icon) return undefined
  return { ...(title && { title }), ...(icon && { icon }) }
}

/**
 * 读取独立外观表，不将展示字段合并进指令或固定记录。
 * @returns 清理后的外观表
 * @throws 数据库读取失败时透传错误
 */
async function readAppearances(): Promise<AppearanceMap> {
  const data = await window.ztools.dbGet(key)
  const result: AppearanceMap = Object.create(null)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return result
  for (const [id, value] of Object.entries(data as AppearanceMap)) {
    const appearance = normalizeAppearance(value)
    if (appearance) result[id] = appearance
  }
  return result
}

/**
 * 刷新当前窗口的展示快照，忽略晚于保存或下一次刷新返回的旧数据。
 * @returns 读取完成后结束的 Promise
 */
async function reloadAppearances(): Promise<void> {
  const request = ++revision
  try {
    const next = await readAppearances()
    if (request === revision) appearances.value = next
  } catch (error) {
    console.error('读取指令外观失败', error)
  }
}

/**
 * 主窗口和超级面板各自初始化一次，仅跨窗口通知变更，不广播图标内容。
 * @returns 无返回值
 */
export function useCommandAppearances(): void {
  channel = new BroadcastChannel(key)
  channel.onmessage = reloadAppearances
  void reloadAppearances()
  onScopeDispose(() => {
    channel?.close()
    channel = undefined
  })
}

/**
 * 更新单条指令的外观，写入成功后才发布新快照。
 * @param command 右键选中的原指令
 * @param value 标题或图标覆盖项，null 表示恢复默认
 * @returns 保存完成后结束的 Promise
 * @throws 数据库读写失败时抛错，供编辑器保留输入并重试
 */
export async function saveCommandAppearance(
  command: CommandIdLike,
  value: CommandAppearance | null
): Promise<void> {
  // 保存时重新读取，避免以启动时的旧快照覆盖其他指令的配置。
  const next = await readAppearances()
  const id = appearanceKey(command)
  const appearance = normalizeAppearance(value)
  if (appearance) next[id] = appearance
  else delete next[id]

  const result = await window.ztools.dbPut(key, next)
  if (!result?.ok) throw new Error(result?.message || '保存指令外观失败')
  revision++
  appearances.value = next
  channel?.postMessage('changed')
}

/**
 * 按原始身份查找外观，兼容超级面板中未记录来源类型的旧直接入口。
 * @param command 原始指令或文件夹中的固定记录
 * @returns 已保存的覆盖项，未配置时为空
 */
export function getCommandAppearance(command: CommandIdLike): CommandAppearance | undefined {
  const map = appearances.value
  if (command.type === 'direct' && !command.subType && command.path) {
    // 系统设置需同时匹配名称和入口，应用和本地启动项则只按路径匹配。
    for (const subType of ['system-setting', 'app', 'local-shortcut']) {
      const entry = map[getCommandId({ ...command, subType })]
      if (entry) return entry
    }
  }
  return map[appearanceKey(command)]
}

/**
 * 读取用于文本和图标占位的标题。
 * @param command 原始指令
 * @returns 自定义标题或原始显示名
 */
export function commandTitle(command: CommandIdLike): string {
  return getCommandAppearance(command)?.title || command.name
}

/**
 * 读取展示图标。
 * @param command 原始指令
 * @returns 自定义图标或指令自带图标
 */
export function commandIcon(command: DisplayCommand): string | undefined {
  return getCommandAppearance(command)?.icon || command.icon
}

/**
 * 生成安全的标题 HTML，原名的高亮坐标不能套用到新标题上。
 * @param command 原始搜索结果
 * @param query 搜索词
 * @returns 转义后的高亮标题
 */
export function highlightedCommandTitle(command: DisplayCommand, query?: string): string {
  const title = commandTitle(command)
  return highlightMatch(title, query, title === command.name ? command.highlightRanges : undefined)
}
