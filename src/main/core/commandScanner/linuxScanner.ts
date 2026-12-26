import fs from 'fs/promises'
import type { Dirent } from 'fs'
import path from 'path'
import os from 'os'
import { pinyin as getPinyin } from 'pinyin-pro'
import { extractAcronym } from '../../utils/common'
import { getLinuxApplicationPaths } from '../../utils/systemPaths'
import { ApplicationScanResult, Command } from './types'
import { pLimit } from './utils'

// ============================================================
// XDG .desktop 文件解析器
// ============================================================

interface DesktopEntry {
  Name?: string
  GenericName?: string
  Comment?: string
  Exec?: string
  TryExec?: string
  Icon?: string
  NoDisplay?: string
  Hidden?: string
  Type?: string
  Terminal?: string
  DBusActivatable?: string
  OnlyShowIn?: string
  NotShowIn?: string
  // 本地化字段
  [key: string]: string | undefined
}

/**
 * 解析 .desktop 文件，返回 [Desktop Entry] 部分的键值对
 */
function parseDesktopFile(content: string): DesktopEntry {
  const result: DesktopEntry = {}
  let inDesktopEntry = false

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()

    if (line === '[Desktop Entry]') {
      inDesktopEntry = true
      continue
    }

    // 遇到下一个 section 停止解析
    if (line.startsWith('[') && line.endsWith(']') && inDesktopEntry) {
      break
    }

    if (!inDesktopEntry || !line || line.startsWith('#')) continue

    const eqIdx = line.indexOf('=')
    if (eqIdx === -1) continue

    const key = line.slice(0, eqIdx).trim()
    const value = line.slice(eqIdx + 1).trim()
    result[key] = value
  }

  return result
}

/**
 * 按 XDG 规范解析语言优先级列表。
 * LANGUAGE 是冒号分隔的优先级列表，优先级高于 LC_ALL/LC_MESSAGES/LANG。
 */
function getLanguagePriorityList(): string[] {
  const raw =
    process.env.LANGUAGE || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ''

  const codes: string[] = []
  for (const item of raw.split(':')) {
    const code = item.split('.')[0].split('@')[0].trim() // 去掉 .UTF-8 与 @modifier
    // C/POSIX 表示未本地化，不参与 Name[xx] 匹配
    if (code && code !== 'C' && code !== 'POSIX') {
      codes.push(code)
    }
  }

  return codes
}

/**
 * 获取本地化的应用名称
 * 优先级：按 LANGUAGE 列表依次尝试 Name[lang_COUNTRY] > Name[lang]，最后回退 Name
 */
function getLocalizedName(entry: DesktopEntry): string {
  const candidates: string[] = []

  for (const code of getLanguagePriorityList()) {
    candidates.push(`Name[${code}]`)
    const base = code.split('_')[0]
    if (base && base !== code) {
      candidates.push(`Name[${base}]`) // Name[zh]
    }
  }
  candidates.push('Name') // 兜底

  for (const key of candidates) {
    const value = entry[key]
    if (value && value.trim()) {
      return value.trim()
    }
  }

  return entry['Name']?.trim() || ''
}

/**
 * 清理 Exec 字段中的 % 参数占位符（如 %f, %u, %F, %U ...）
 * 并提取实际可执行文件路径
 */
function cleanExecCommand(exec: string): string {
  return (
    exec
      // %% 表示字面量 %，其余 %x 占位符（%f %u %F %U %i %c %k）整体移除
      .replace(/%([%a-zA-Z])/g, (_match, char: string) => (char === '%' ? '%' : ''))
      .replace(/[ \t]+/g, ' ') // 合并多余空白（用 [ \t] 而非 \s，避免影响后续的引号解析）
      .trim()
  )
}

/**
 * .desktop 的布尔字段大小写不敏感（规范允许 `true` 与 `True`）。
 */
function isTrue(value: string | undefined): boolean {
  return value?.toLowerCase() === 'true'
}

/**
 * 判断条目是否应在当前桌面环境下显示。
 * OnlyShowIn / NotShowIn 以分号分隔，与 XDG_CURRENT_DESKTOP（冒号分隔）比对。
 */
function isShownInCurrentDesktop(entry: DesktopEntry): boolean {
  const current = (process.env.XDG_CURRENT_DESKTOP || '')
    .split(':')
    .map((item) => item.trim())
    .filter(Boolean)

  // 无法判定当前桌面时不过滤，避免把应用全部误杀
  if (current.length === 0) return true

  const parseList = (value: string | undefined): string[] =>
    (value || '')
      .split(';')
      .map((item) => item.trim())
      .filter(Boolean)

  const onlyShowIn = parseList(entry.OnlyShowIn)
  if (onlyShowIn.length > 0 && !onlyShowIn.some((desktop) => current.includes(desktop))) {
    return false
  }

  const notShowIn = parseList(entry.NotShowIn)
  if (notShowIn.length > 0 && notShowIn.some((desktop) => current.includes(desktop))) {
    return false
  }

  return true
}

/**
 * 检查命令是否存在于 PATH 中（TryExec 校验用）。
 */
async function isExecutableInPath(command: string): Promise<boolean> {
  if (!command) return false

  if (command.includes('/')) {
    try {
      await fs.access(command, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }

  const pathEnv = process.env.PATH || ''
  for (const dir of pathEnv.split(':').filter(Boolean)) {
    try {
      await fs.access(path.join(dir, command), fs.constants.X_OK)
      return true
    } catch {
      // 继续在后续目录中查找
    }
  }

  return false
}

// ============================================================
// 图标解析
// ============================================================

/**
 * 获取图标主题搜索路径。
 *
 * 直接从 XDG 应用目录反推所属数据目录，这样 Flatpak 导出目录（
 * `<数据目录>/flatpak/exports/share`）下的图标也会被覆盖，无需重复维护
 * 一份 XDG 目录列表。
 * @returns 去重后的图标搜索目录。
 */
function getIconSearchPaths(): string[] {
  const home = os.homedir()
  // getLinuxApplicationPaths 每项都是 `<数据目录>/applications`，取父目录即数据目录。
  const dataDirs = getLinuxApplicationPaths()
    .map((dir) => path.dirname(dir))
    .filter((value, index, list) => list.indexOf(value) === index)
  return [
    path.join(home, '.local/share/icons'),
    ...dataDirs.map((dir) => path.join(dir, 'icons')),
    path.join(home, '.icons'),
    ...dataDirs.map((dir) => path.join(dir, 'pixmaps')),
    '/usr/share/pixmaps'
  ].filter((value, index, list) => list.indexOf(value) === index)
}

const ICON_EXTENSIONS = ['.png', '.svg', '.xpm']
const ICON_PREFERRED_SIZES = ['256x256', '128x128', '64x64', '48x48', '32x32', 'scalable']

type IconResolver = (name: string) => Promise<string | null>

/**
 * 一次性读取本轮 XDG 图标主题，保留原有的主题、尺寸、分类和扩展名优先级。
 * @returns 按原查找顺序排列的目录与文件名索引。
 */
async function readIconDirectories(): Promise<Array<{ dir: string; names: Set<string> | null }>> {
  /**
   * 枚举单个主题目录；仅可通行但不可枚举的目录保留按路径探测。
   * @param dir 图标目录路径。
   * @returns 目录条目，或按路径探测的标记。
   */
  async function readEntries(dir: string): Promise<Dirent[] | null> {
    try {
      return await fs.readdir(dir, { withFileTypes: true })
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EACCES' ? null : []
    }
  }

  const groups = await Promise.all(
    getIconSearchPaths().map(async (root) => {
      const entries = await readEntries(root)
      const themes =
        entries?.filter((entry) => entry.isDirectory()).map((entry) => entry.name) ?? []
      const dirs = entries?.length
        ? [...new Set(['hicolor', ...themes])].flatMap((theme) =>
            ICON_PREFERRED_SIZES.flatMap((size) =>
              ['apps', 'applications'].map((category) => path.join(root, theme, size, category))
            )
          )
        : []
      return { root, entries, dirs }
    })
  )
  // 目录读取限制全局并发，按路径存储结果，完成顺序不改变主题优先级。
  const byDirectory = new Map<string, Set<string> | null>()
  await pLimit(
    [...new Set(groups.flatMap(({ dirs }) => dirs))].map((dir) => async () => {
      const entries = await readEntries(dir)
      byDirectory.set(dir, entries && new Set(entries.map((entry) => entry.name)))
    }),
    16
  )
  return groups.flatMap(({ root, entries, dirs }) => [
    ...dirs.map((dir) => ({ dir, names: byDirectory.get(dir) ?? null })),
    // 根目录已读过；直接图标接在同一根目录的主题图标之后。
    { dir: root, names: entries && new Set(entries.map((entry) => entry.name)) }
  ])
}

/**
 * 为一次扫描创建图标解析器，在并发应用之间共享查找和未命中结果。
 * @returns 接收图标路径或主题名称并返回本地路径的解析器。
 */
function createIconResolver(): IconResolver {
  let directories: ReturnType<typeof readIconDirectories> | undefined
  const cache = new Map<string, Promise<string | null>>()

  /**
   * 确认可访问的图标文件，跳过不存在的候选和失效符号链接。
   * @param name 图标名称或绝对路径。
   * @returns 首个满足条件的图标路径。
   */
  async function resolve(name: string): Promise<string | null> {
    if (path.isAbsolute(name)) {
      try {
        await fs.access(name)
        return name
      } catch {
        return null
      }
    }

    // 第一个主题名称触发目录枚举；之后只探测已列出的候选或不可枚举目录。
    for (const { dir, names } of await (directories ??= readIconDirectories())) {
      for (const ext of ICON_EXTENSIONS) {
        const file = name + ext
        if (names && !names.has(file)) continue
        const icon = path.join(dir, file)
        try {
          await fs.access(icon)
          return icon
        } catch {
          // 主题目录可能包含断链，继续按原优先级查找。
        }
      }
    }
    return null
  }

  return (name) => {
    const key = path.isAbsolute(name) ? name : name.replace(/\.(png|svg|xpm)$/, '')
    // 共享正在执行的任务，包括多个应用引用同一个不存在的图标的情况。
    let result = cache.get(key)
    if (!result) {
      result = resolve(key)
      cache.set(key, result)
    }
    return result
  }
}

// ============================================================
// 拼音首字母支持
// ============================================================

/**
 * 提取中文字符串的拼音首字母
 * 例如：「微信」→「wx」，「谷歌浏览器」→「gglq」
 */
function extractPinyinAcronym(name: string): string {
  let result = ''
  for (const char of name) {
    if (/[\u4e00-\u9fa5]/.test(char)) {
      try {
        result += getPinyin(char, { pattern: 'first', toneType: 'none' })
      } catch {
        // 忽略
      }
    } else if (/[a-zA-Z]/.test(char)) {
      result += char.toLowerCase()
    }
  }
  return result
}

/**
 * 判断字符串是否包含中文字符
 */
function hasChinese(str: string): boolean {
  return /[\u4e00-\u9fa5]/.test(str)
}

// ============================================================
// 应用扫描入口
// ============================================================

/**
 * 按 XDG 优先级收集 .desktop 文件。
 *
 * 规范规定同一 desktop-file ID（文件名）出现在多个目录时排在前面的优先，
 * 否则用户覆盖安装的条目会和系统条目重复。
 */
async function collectDesktopFiles(dirs: string[]): Promise<{
  files: string[]
  readableDirs: number
}> {
  const byId = new Map<string, string>()
  let readableDirs = 0

  for (const dirPath of dirs) {
    let entries: Dirent[]
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true })
      readableDirs++
    } catch {
      continue // 目录不存在或不可读，跳过
    }

    for (const entry of entries) {
      // Flatpak 与部分发行版把导出的 .desktop 做成符号链接，
      // Dirent.isFile() 对符号链接返回 false，只判断 isFile() 会整类漏掉。
      if (!entry.name.endsWith('.desktop')) continue
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      // 先到先得：高优先级目录已经登记的 ID 不再被覆盖
      if (!byId.has(entry.name)) {
        byId.set(entry.name, path.join(dirPath, entry.name))
      }
    }
  }

  return { files: [...byId.values()], readableDirs }
}

/**
 * 将单个桌面入口转换为可显示的指令。
 * @param desktopPath 桌面入口文件路径。
 * @param resolveIcon 本轮扫描共享的图标解析器。
 * @returns 指令对象，或在入口不可显示时返回 null。
 */
async function parseDesktopFileToCommand(
  desktopPath: string,
  resolveIcon: IconResolver
): Promise<Command | null> {
  try {
    const content = await fs.readFile(desktopPath, 'utf-8')
    const entry = parseDesktopFile(content)

    // 过滤不应显示的条目
    if (
      entry.Type !== 'Application' ||
      isTrue(entry.NoDisplay) ||
      isTrue(entry.Hidden) ||
      !entry.Exec
    ) {
      return null
    }

    // 桌面环境限定（KDE/Unity 专属条目不应出现在 GNOME 下）
    if (!isShownInCurrentDesktop(entry)) return null

    // TryExec：规范规定它指向的可执行文件不存在时，该条目视为未安装
    if (entry.TryExec && !(await isExecutableInPath(entry.TryExec))) return null

    const name = getLocalizedName(entry)
    if (!name) return null

    const exec = cleanExecCommand(entry.Exec)
    if (!exec) return null

    // Terminal=true 直接 spawn 会起一个没有终端宿主的进程（静默消失），
    // DBusActivatable=true 规范要求走 D-Bus 激活；两者交给 gio launch 处理
    const needsDesktopLaunch = isTrue(entry.Terminal) || isTrue(entry.DBusActivatable)
    const launchPath = needsDesktopLaunch ? `gio launch "${desktopPath}"` : exec

    // 查找图标
    let iconUrl: string | undefined
    if (entry.Icon) {
      const iconPath = await resolveIcon(entry.Icon)
      if (iconPath) {
        // 路径可能含空格或中文，需按 URL 规则编码
        iconUrl = `file://${encodeURI(iconPath)}`
      }
    }

    // 生成搜索别名（英文名 + GenericName + 拼音首字母）
    const aliases: string[] = []

    // 如果有英文原名（Name 字段与本地化名称不同），添加为搜索别名
    const rawEnglishName = entry['Name']?.trim()
    if (rawEnglishName && rawEnglishName !== name) {
      aliases.push(rawEnglishName)
    }

    // GenericName 是「网页浏览器」这类通用描述，用户常按它搜索
    const genericName = entry.GenericName?.trim()
    if (genericName && genericName !== name && !aliases.includes(genericName)) {
      aliases.push(genericName)
    }

    // 生成缩写：英文首字母缩写
    const acronym = extractAcronym(name) || (rawEnglishName ? extractAcronym(rawEnglishName) : '')

    // 如果名称包含中文，生成拼音首字母并加入 aliases
    if (hasChinese(name)) {
      const pinyinAcronym = extractPinyinAcronym(name)
      if (pinyinAcronym && pinyinAcronym !== acronym) {
        aliases.push(pinyinAcronym)
      }
    }

    return {
      name,
      path: launchPath,
      icon: iconUrl,
      aliases: aliases.length > 0 ? aliases : undefined,
      acronym: acronym || undefined
    }
  } catch {
    return null
  }
}

/**
 * 扫描 Linux 系统上安装的所有应用程序
 *
 * @returns 应用列表与扫描完整性（不完整时上层会保留旧缓存）。
 */
export async function scanApplications(): Promise<ApplicationScanResult> {
  const errors: string[] = []

  try {
    console.time('[LinuxScanner] 扫描应用')

    const searchPaths = getLinuxApplicationPaths()
    const { files: uniqueFiles, readableDirs } = await collectDesktopFiles(searchPaths)

    console.log(
      `[LinuxScanner] 在 ${readableDirs}/${searchPaths.length} 个目录中找到 ${uniqueFiles.length} 个 .desktop 文件`
    )

    // 并行解析应用，本轮任务共享图标目录及已解析的图标。
    const resolveIcon = createIconResolver()
    const tasks = uniqueFiles.map(
      (filePath) => () => parseDesktopFileToCommand(filePath, resolveIcon)
    )
    const results = await pLimit(tasks, 30)

    // 过滤掉解析失败或不应显示的项
    const apps = results.filter((cmd): cmd is Command => cmd !== null)

    console.timeEnd('[LinuxScanner] 扫描应用')
    console.log(`[LinuxScanner] 成功加载 ${apps.length} 个应用`)

    // 一个目录都读不到属于环境异常
    if (readableDirs === 0) {
      errors.push('没有可读取的 XDG 应用目录')
      return { apps, complete: false, errors }
    }

    // 有 .desktop 却一个都没解析出来说明链路有问题，需报告不完整以免覆盖旧缓存
    if (uniqueFiles.length > 0 && apps.length === 0) {
      errors.push(`解析 ${uniqueFiles.length} 个 .desktop 文件后没有得到任何可用应用`)
      return { apps, complete: false, errors }
    }

    return { apps, complete: true, errors }
  } catch (error) {
    console.error('[LinuxScanner] 扫描应用失败:', error)
    return { apps: [], complete: false, errors: [String(error)] }
  }
}
