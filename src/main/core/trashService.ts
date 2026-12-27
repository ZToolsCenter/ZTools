import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import { dialog, type BrowserWindow } from 'electron'
import {
  TrashManager,
  type EmptyTrashOptions,
  type EmptyTrashResult,
  type TrashQueryResult
} from './native'
import { isLegacyEmptyRecycleBinUri, LEGACY_EMPTY_RECYCLE_BIN_URI } from './trashConstants'

export { isLegacyEmptyRecycleBinUri, LEGACY_EMPTY_RECYCLE_BIN_URI }

const execFileAsync = promisify(execFile)

/** 缺少 GIO 时锁定确认过的本地目录和条目，避免确认后扩大清理范围。 */
interface LocalTrashSnapshot {
  trashReal: string | null
  filesReal: string | null
  entries: string[]
}

type TrashPreflight = TrashQueryResult & { local?: LocalTrashSnapshot }

/** 进程级单飞锁，避免双击或并发 IPC 弹出重复确认框或并发清理。 */
let activeConfirmAndEmptyPromise: Promise<ConfirmAndEmptyTrashOutcome> | null = null

/** Toast 轻量提示载荷。 */
export interface TrashToastPayload {
  message: string
  type: 'info' | 'success' | 'warning' | 'error'
}

/** 带确认与通知交互的清空流程配置。 */
export interface ConfirmAndEmptyTrashOptions {
  /** 调用方已展示过确认框时设为 true，避免重复弹窗。 */
  skipConfirm?: boolean
  /** 确认弹窗绑定的可见宿主窗口（避免焦点漂移触发主窗自动隐藏）。 */
  parentWindow?: BrowserWindow | null
  /** 弹窗期间申请主窗口失焦隐藏保护，返回对应的释放函数。 */
  acquireBlurHideSuppression?: () => () => void
  /** 用户确认后、执行实际清空前的回调（可用于立即收起搜索主窗）。 */
  onConfirmed?: () => void
  /** 确认已空后通知调用方刷新系统回收站图标。 */
  onEmptied?: (state: 'empty') => void
  /** 状态提示回调（由调用方接入主进程 Toast 服务，避免核心层直接依赖插件 API）。 */
  onNotify?: (payload: TrashToastPayload) => void
  /** 覆盖平台检测，仅供单元测试使用。 */
  platform?: NodeJS.Platform
}

/** 带确认流程的清空结果。 */
export interface ConfirmAndEmptyTrashOutcome {
  success: boolean
  alreadyEmpty: boolean
  cancelled: boolean
  error?: string
}

/**
 * 将字节数格式化为面向用户展示的体积文本。
 * @param bytes 字节数（负值或非有限数时返回空字符串）。
 * @returns 可读体积字符串（如 `12.4 MB`）。
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const formatted = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, '')
  return `${formatted} ${units[unitIndex]}`
}

/**
 * 返回当前平台面向用户的回收站名称与动词文案。
 * @param platform 运行平台。
 * @param local 是否仅处理 Linux 用户数据目录内的回收站。
 * @returns 包含名词、动作标题与完成文案的本地化文案表。
 */
export function getTrashCopy(
  platform: NodeJS.Platform = process.platform,
  local = false
): {
  noun: string
  actionTitle: string
  confirmMessage: string
  alreadyEmptyMessage: string
  emptiedMessage: string
} {
  if (platform === 'darwin') {
    return {
      noun: '废纸篓',
      actionTitle: '清倒废纸篓',
      confirmMessage: '确定要清倒废纸篓吗？',
      alreadyEmptyMessage: '废纸篓已经是空的',
      emptiedMessage: '已清倒废纸篓'
    }
  }
  const noun = local ? '本地回收站' : '回收站'
  return {
    noun,
    actionTitle: `清空${noun}`,
    confirmMessage: `确定要清空${noun}吗？`,
    alreadyEmptyMessage: `${noun}已经是空的`,
    emptiedMessage: `已清空${noun}`
  }
}

/**
 * 根据查询范围、项目数与占用体积构造确认弹窗的详情说明。
 * @param query 查询到的回收站状态。
 * @param platform 运行平台。
 * @returns 面向用户的确认弹窗详情文本。
 */
export function buildConfirmDetail(
  query: TrashPreflight,
  platform: NodeJS.Platform = process.platform
): string {
  const { noun } = getTrashCopy(platform, Boolean(query.local))
  const scope = query.local ? '仅清理当前用户的本地回收站，不包括其他挂载卷。' : ''
  if (query.success && query.itemCount > 0) {
    const sizeText = query.totalSize > 0 ? formatByteSize(query.totalSize) : ''
    const summary = sizeText
      ? `${query.itemCount} 个项目（共 ${sizeText}）`
      : `${query.itemCount} 个项目`
    return `${scope}当前${noun}包含 ${summary}，清理后将永久删除，无法恢复。`
  }
  return `${scope}${noun}的全部文件将永久删除，无法恢复。`
}

/**
 * 判断命令或文件是否不存在（ENOENT）。
 * @param error 子进程或文件操作抛出的异常对象。
 * @returns 错误码为 ENOENT 时返回 true。
 */
function isNotFoundError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && (error as { code?: unknown }).code === 'ENOENT'
  )
}

/**
 * 解析 Linux Freedesktop 规范的用户回收站目录路径。
 * 按原值校验 `XDG_DATA_HOME` 是否绝对路径，保留目录名中的合法空格。
 * @returns 回收站根目录绝对路径（如 `~/.local/share/Trash`）。
 */
export function getLinuxTrashDir(): string {
  const xdgDataHome = process.env.XDG_DATA_HOME
  const baseDir =
    xdgDataHome && path.isAbsolute(xdgDataHome)
      ? xdgDataHome
      : path.join(os.homedir(), '.local', 'share')
  return path.join(baseDir, 'Trash')
}

/**
 * 无损解码本地文件名或真实路径，避免替换字符误指向另一个文件。
 * @param bytes 文件系统返回的原始路径字节。
 * @returns 可无损往返 UTF-8 的路径文本。
 * @throws 路径不能无损解码时抛出错误。
 */
function decodeTrashPath(bytes: Buffer): string {
  const value = bytes.toString('utf8')
  if (!Buffer.from(value).equals(bytes)) {
    throw new Error('本地回收站包含非 UTF-8 路径，已中止操作')
  }
  return value
}

/**
 * 校验目录存在、为真实目录（非符号链接）且归属当前用户，并无损解析路径。
 * @param dirPath 待校验的目录路径。
 * @returns 通过安全边界校验时返回规范化真实路径，缺失返回 null。
 * @throws 目录为符号链接、非目录、不属于当前用户或路径无法无损解码时抛出错误。
 */
async function assertOwnedRealDirectory(dirPath: string): Promise<string | null> {
  let stat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    stat = await fs.lstat(dirPath)
  } catch (error: unknown) {
    if (isNotFoundError(error)) return null
    throw error
  }

  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`回收站目录不是合法真实目录: ${dirPath}`)
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`回收站目录归属异常，已中止操作: ${dirPath}`)
  }
  return decodeTrashPath(await fs.realpath(dirPath, { encoding: 'buffer' }))
}

/**
 * 校验子目录位于已验证的父目录真实路径之下，防止父路径符号链接逃逸。
 * @param parentRealPath 已验证的父目录真实路径。
 * @param childRealPath 已验证的子目录真实路径。
 * @returns 满足包含关系时返回 true。
 */
function isDirectChildRealPath(parentRealPath: string, childRealPath: string): boolean {
  const relative = path.relative(parentRealPath, childRealPath)
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * 通过 `osascript` 回退查询 macOS 废纸篓项目数（兼容尚未重新编译的旧版 macOS 原生二进制）。
 * @returns 查询结果 Promise。
 */
async function queryMacTrashViaOsascript(): Promise<TrashQueryResult> {
  try {
    const { stdout } = await execFileAsync('osascript', [
      '-e',
      'tell application "Finder" to return count of items of trash'
    ])
    const count = Number.parseInt(stdout.trim(), 10)
    return {
      success: Number.isFinite(count) && count >= 0,
      itemCount: Number.isFinite(count) && count >= 0 ? count : -1,
      totalSize: -1
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      itemCount: -1,
      totalSize: -1,
      error: message
    }
  }
}

/**
 * 判断 Finder 是否明确拒绝了自动化请求，兼容脚本输出中的错误码。
 * @param result 原生或脚本的查询或清倒结果。
 * @returns Finder 拒绝 AppleEvents 时返回 true。
 */
function isFinderDenied(result: Pick<TrashQueryResult, 'errorNumber' | 'error'>): boolean {
  return result.errorNumber === -1743 || Boolean(result.error?.includes('-1743'))
}

/**
 * 通过 `osascript` 回退清倒 macOS 废纸篓，预检已拒绝授权时不再发送清倒请求。
 * 不修改 Finder 全局 `warns before emptying` 偏好，避免并发或异常中断永久改写用户设置。
 * @returns 清空结果 Promise。
 */
async function emptyMacTrashViaOsascript(): Promise<EmptyTrashResult> {
  const before = await queryMacTrashViaOsascript()
  if (isFinderDenied(before)) return { ...before, alreadyEmpty: false }
  if (before.success && before.itemCount === 0) {
    return { success: true, alreadyEmpty: true, itemCount: 0, totalSize: -1 }
  }

  try {
    await execFileAsync('osascript', ['-e', 'tell application "Finder" to empty trash'])
    return {
      success: true,
      alreadyEmpty: false,
      itemCount: before.itemCount,
      totalSize: -1
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      alreadyEmpty: false,
      itemCount: before.itemCount,
      totalSize: -1,
      error: message
    }
  }
}

/**
 * 通过隐藏窗口的 PowerShell 回退清空 Windows 回收站（仅当旧版原生二进制未包含 emptyTrash 时触发）。
 * 使用 `-ErrorAction Stop` 暴露真实权限或占用错误，仅对已空时的 `0x8000FFFF` 做无害归一化。
 * @returns 清空结果 Promise。
 */
async function emptyWindowsTrashFallback(): Promise<EmptyTrashResult> {
  const command =
    'try { Clear-RecycleBin -Force -ErrorAction Stop } catch { if ($_.Exception.HResult -eq -2147418113) { exit 0 } throw }'
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command],
      { windowsHide: true }
    )
    return { success: true, alreadyEmpty: false, itemCount: -1, totalSize: -1 }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      alreadyEmpty: false,
      itemCount: -1,
      totalSize: -1,
      error: message
    }
  }
}

/**
 * 限时执行 GIO 命令，将超时与程序不存在明确区分。
 * @param args GIO 子命令和参数。
 * @returns 命令标准输出。
 * @throws 启动失败、超时或执行失败时抛出错误。
 */
async function runGio(args: string[]): Promise<string> {
  const listing = args[0] === 'list'
  try {
    // 清理大目录可能耗时较长，枚举则应尽快给出交互反馈。
    const { stdout } = await execFileAsync('gio', args, {
      timeout: listing ? 15_000 : 120_000,
      killSignal: 'SIGKILL'
    })
    return stdout
  } catch (error) {
    const cause = error as NodeJS.ErrnoException & { killed?: boolean }
    if (cause.killed || cause.code === 'ETIMEDOUT') {
      throw new Error(listing ? 'GIO 查询回收站超时' : 'GIO 清空回收站超时，结果未知')
    }
    throw error
  }
}

/**
 * 通过 GIO 统计所有挂载卷的回收站项目，清空后复查时也使用同一后端。
 * @returns GIO 列出的项目数。
 * @throws 无法启动 gio 或列出回收站内容时抛出错误。
 */
async function countLinuxTrashViaGio(): Promise<number> {
  // 包含隐藏项，按 URI 输出以转义文件名中的换行，且不跟随回收站中的符号链接。
  const stdout = await runGio([
    'list',
    '--hidden',
    '--print-uris',
    '--nofollow-symlinks',
    'trash:///'
  ])
  return stdout.split(/\r?\n/).filter(Boolean).length
}

/**
 * 校验并只读枚举本地回收站，先验证所有文件名再允许处理快照。
 * @returns 本地回收站的真实目录和文件名快照。
 * @throws 目录不安全、读取失败或名称无法无损解码时抛出错误。
 */
async function readLocalTrash(): Promise<LocalTrashSnapshot> {
  const trashReal = await assertOwnedRealDirectory(getLinuxTrashDir())
  const filesReal = trashReal && (await assertOwnedRealDirectory(path.join(trashReal, 'files')))
  if (!trashReal || !filesReal) return { trashReal, filesReal, entries: [] }
  if (!isDirectChildRealPath(trashReal, filesReal)) {
    throw new Error('回收站 files 目录路径超出安全边界')
  }

  // 禁止默认 UTF-8 解码将非法字节替换成同名的合法字符。
  const names = await fs.readdir(filesReal, { encoding: 'buffer' })
  return { trashReal, filesReal, entries: names.map(decodeTrashPath) }
}

/**
 * 查询 Linux 回收站项目数，仅在缺少 GIO 时记录本地回收站快照。
 * @returns 查询结果 Promise。
 */
async function queryLinuxTrash(): Promise<TrashPreflight> {
  try {
    return { success: true, itemCount: await countLinuxTrashViaGio(), totalSize: -1 }
  } catch (error: unknown) {
    // gio 存在但执行失败时不得降级为局部目录统计，避免外接卷非空却误报已空。
    if (!isNotFoundError(error)) {
      return {
        success: false,
        itemCount: -1,
        totalSize: -1,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  try {
    const local = await readLocalTrash()
    return { success: true, itemCount: local.entries.length, totalSize: -1, local }
  } catch (error: unknown) {
    return {
      success: false,
      itemCount: -1,
      totalSize: -1,
      error: `无法读取本地回收站：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

/**
 * 清空 Linux 回收站。
 * @param allowLocalFallback 仅未预先确认 GIO 范围的直接调用允许在启动失败且缺少 gio 时回退。
 * @returns 清空结果 Promise。
 */
async function emptyLinuxTrash(allowLocalFallback = true): Promise<EmptyTrashResult> {
  try {
    await runGio(['trash', '--empty'])
  } catch (error: unknown) {
    // gio 存在但返回错误（如权限不足或文件锁定）时直接上报，绝不绕过 gio 强删文件系统。
    if (allowLocalFallback && isNotFoundError(error)) return emptyLinuxTrashViaFilesystem()
    return {
      success: false,
      alreadyEmpty: false,
      itemCount: -1,
      totalSize: -1,
      error: error instanceof Error ? error.message : String(error)
    }
  }

  // gio 可能忽略枚举或删除错误并返回 0，复查失败（包括 ENOENT）也不能改用本地目录。
  try {
    const remaining = await countLinuxTrashViaGio()
    if (remaining > 0) {
      return {
        success: false,
        alreadyEmpty: false,
        itemCount: -1,
        totalSize: -1,
        error: `回收站未能完全清空（仍剩余 ${remaining} 项）`
      }
    }
    return { success: true, alreadyEmpty: false, itemCount: -1, totalSize: -1 }
  } catch (error: unknown) {
    return {
      success: false,
      alreadyEmpty: false,
      itemCount: -1,
      totalSize: -1,
      error: `无法验证回收站是否已清空：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

/**
 * 仅在缺少 gio 时清理确认和执行前均存在的条目及配对元数据，完成后只读复查。
 * @param confirmed 用户确认时的本地快照，直接调用时取执行前快照。
 * @returns 本地回收站清空结果，包含校验或删除失败的原因。
 */
async function emptyLinuxTrashViaFilesystem(
  confirmed?: LocalTrashSnapshot
): Promise<EmptyTrashResult> {
  try {
    // 确认期间可能切换了路径或新增条目，重新校验边界，但不扩大快照。
    const current = await readLocalTrash()
    const { trashReal, filesReal } = current
    if (confirmed && (confirmed.trashReal !== trashReal || confirmed.filesReal !== filesReal)) {
      throw new Error('本地回收站目录已变更，已中止操作')
    }
    if (!trashReal || !filesReal || current.entries.length === 0) {
      return { success: true, alreadyEmpty: true, itemCount: 0, totalSize: 0 }
    }

    const infoReal = await assertOwnedRealDirectory(path.join(trashReal, 'info'))
    if (infoReal && !isDirectChildRealPath(trashReal, infoReal)) {
      throw new Error('回收站 info 目录路径超出安全边界')
    }

    // 确认期间已恢复的条目不再参与清理，避免随后移入的同名文件及其元数据被删除。
    const approved = confirmed && new Set(confirmed.entries)
    const entries = approved
      ? current.entries.filter((entry) => approved.has(entry))
      : current.entries
    for (const entry of entries) {
      if (entry === '.' || entry === '..' || entry.includes(path.sep)) continue
      try {
        const targetFile = path.join(filesReal, entry)
        const stat = await fs.lstat(targetFile)
        await fs.rm(targetFile, { recursive: stat.isDirectory() })

        // unlink 不跟随符号链接，也不会递归删除意外出现的元数据目录。
        if (infoReal) await fs.unlink(path.join(infoReal, `${entry}.trashinfo`))
      } catch (error: unknown) {
        // 仅容忍条目或配对元数据已被并发移除，权限和 I/O 错误必须上报。
        if (!isNotFoundError(error)) throw error
      }
    }

    // 只读复查，不继续删除并发移入的文件，也不将路径变化当成清空成功。
    const after = await readLocalTrash()
    if (after.trashReal !== trashReal || after.filesReal !== filesReal) {
      throw new Error('本地回收站目录已变更，无法验证清空结果')
    }
    if (after.entries.length > 0) {
      throw new Error(`本地回收站未能完全清空（仍剩余 ${after.entries.length} 项）`)
    }
    return { success: true, alreadyEmpty: false, itemCount: entries.length, totalSize: -1 }
  } catch (error: unknown) {
    return {
      success: false,
      alreadyEmpty: false,
      itemCount: -1,
      totalSize: -1,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * 仅在派发前探测原生能力，旧版动态库探测异常时允许使用平台回退。
 * @param operation 待探测的原生操作。
 * @returns 原生能力明确可用时返回 true。
 */
function supportsNativeTrash(operation: 'query' | 'empty'): boolean {
  try {
    return operation === 'query' ? TrashManager.isQuerySupported() : TrashManager.isEmptySupported()
  } catch {
    return false
  }
}

/**
 * 将原生调用抛出的异常转换为失败结果，保留 Finder 权限错误码。
 * @param error 原生调用异常。
 * @returns 操作失败时的状态和原因。
 */
function nativeTrashFailure(error: unknown): TrashQueryResult {
  return {
    success: false,
    itemCount: -1,
    totalSize: -1,
    error: error instanceof Error ? error.message : String(error),
    errorNumber: (error as { errorNumber?: number } | null)?.errorNumber
  }
}

/**
 * 跨平台异步查询系统回收站 / 废纸篓状态，仅返回统计信息。
 * @param platform 运行平台，默认取 `process.platform`。
 * @returns 查询结果 Promise。
 */
export async function querySystemTrash(
  platform: NodeJS.Platform = process.platform
): Promise<TrashQueryResult> {
  if (platform === 'win32' || platform === 'darwin') {
    if (supportsNativeTrash('query')) {
      try {
        const result = await TrashManager.query()
        if (!result.unsupported) return result
      } catch (error) {
        return nativeTrashFailure(error)
      }
    }
    if (platform === 'darwin') return queryMacTrashViaOsascript()
    return { success: false, itemCount: -1, totalSize: -1 }
  }

  if (platform === 'linux') {
    // 本地文件名快照只供确认流程使用。
    const { local: _local, ...query } = await queryLinuxTrash()
    return query
  }

  return {
    success: false,
    itemCount: -1,
    totalSize: -1,
    error: `Unsupported platform: ${platform}`
  }
}

/**
 * 跨平台异步清空系统回收站 / 废纸篓，原生派发后结果不明时禁止重试。
 * @param options 清空行为选项。
 * @param platform 运行平台，默认取 `process.platform`。
 * @returns 清空结果 Promise。
 */
export async function emptySystemTrash(
  options: EmptyTrashOptions = {},
  platform: NodeJS.Platform = process.platform
): Promise<EmptyTrashResult> {
  const normalized: Required<EmptyTrashOptions> = {
    noConfirmation: options.noConfirmation ?? true,
    noProgressUi: options.noProgressUi ?? true,
    noSound: options.noSound ?? false
  }

  if (platform === 'win32' || platform === 'darwin') {
    if (supportsNativeTrash('empty')) {
      try {
        // 只有明确缺少原生符号（unsupported）才确认没有派发清空操作。
        const result = await TrashManager.empty(normalized)
        if (!result.unsupported) return result
      } catch (error) {
        return { ...nativeTrashFailure(error), alreadyEmpty: false }
      }
    }
    return platform === 'darwin' ? emptyMacTrashViaOsascript() : emptyWindowsTrashFallback()
  }

  if (platform === 'linux') {
    return emptyLinuxTrash()
  }

  return {
    success: false,
    alreadyEmpty: false,
    itemCount: -1,
    totalSize: -1,
    error: `Unsupported platform: ${platform}`
  }
}

/**
 * 按确认范围将底层错误转换为面向用户的简短提示文本。
 * @param result 原生或回退链路返回的失败结果。
 * @param platform 运行平台。
 * @param local 是否仅处理本地回收站。
 * @returns 适合在 Toast 中展示的中文提示。
 */
function formatTrashErrorForUser(
  result: Pick<EmptyTrashResult, 'error' | 'errorNumber'>,
  platform: NodeJS.Platform,
  local = false
): string {
  const { actionTitle } = getTrashCopy(platform, local)
  const raw = result.error ?? ''
  // macOS AppleEvents 拒绝自动化权限时的典型错误码为 -1743。
  if (platform === 'darwin' && isFinderDenied(result)) {
    return '请在「系统设置 → 隐私与安全性 → 自动化」中允许 ZTools 控制访达'
  }
  return raw ? `${actionTitle}失败：${raw}` : `${actionTitle}失败`
}

/**
 * 按预检范围弹出绑定宿主窗口并受失焦保护的清空确认框。
 * 破坏性操作只接受明确点击确认按钮（索引 1），其他任何返回值均视为取消。
 * @param options 交互配置。
 * @param query 已查询到的回收站状态。
 * @param platform 运行平台。
 * @returns 用户明确确认清空时返回 true。
 */
async function promptEmptyTrashConfirmation(
  options: ConfirmAndEmptyTrashOptions,
  query: TrashPreflight,
  platform: NodeJS.Platform
): Promise<boolean> {
  const copy = getTrashCopy(platform, Boolean(query.local))
  const dialogOptions = {
    type: 'warning' as const,
    buttons: ['取消', copy.actionTitle],
    defaultId: 0,
    cancelId: 0,
    title: copy.actionTitle,
    message: copy.confirmMessage,
    detail: buildConfirmDetail(query, platform),
    noLink: true
  }

  const releaseBlurProtection = options.acquireBlurHideSuppression?.()
  try {
    const parent =
      options.parentWindow &&
      !options.parentWindow.isDestroyed() &&
      options.parentWindow.isVisible()
        ? options.parentWindow
        : undefined
    const response = parent
      ? await dialog.showMessageBox(parent, dialogOptions)
      : await dialog.showMessageBox(dialogOptions)
    return response.response === 1
  } finally {
    releaseBlurProtection?.()
  }
}

/**
 * 按同一预检范围执行确认、清空和提示，仅在确认系统回收站已空后刷新图标。
 * @param options 交互回调与流程选项。
 * @returns 流程结果 Promise。
 */
async function runConfirmAndEmptyTrash(
  options: ConfirmAndEmptyTrashOptions
): Promise<ConfirmAndEmptyTrashOutcome> {
  const platform = options.platform ?? process.platform
  const query: TrashPreflight =
    platform === 'linux' ? await queryLinuxTrash() : await querySystemTrash(platform)
  const copy = getTrashCopy(platform, Boolean(query.local))

  // Linux 无法确定清理范围或 Finder 已拒绝授权时，停止流程，避免再次请求。
  if (
    (platform === 'linux' && !query.success) ||
    (platform === 'darwin' && isFinderDenied(query))
  ) {
    const error = formatTrashErrorForUser(query, platform)
    options.onNotify?.({ message: error, type: 'error' })
    return { success: false, alreadyEmpty: false, cancelled: false, error }
  }

  // 先查询回收站状态：确认已空时直接提示，不再弹出破坏性确认框。
  if (query.success && query.itemCount === 0) {
    options.onConfirmed?.()
    if (!query.local) options.onEmptied?.('empty')
    options.onNotify?.({ message: copy.alreadyEmptyMessage, type: 'info' })
    return { success: true, alreadyEmpty: true, cancelled: false }
  }

  // 未跳过确认时展示包含实际项目数与体积的确认弹窗。
  if (!options.skipConfirm) {
    const confirmed = await promptEmptyTrashConfirmation(options, query, platform)
    if (!confirmed) {
      return { success: true, alreadyEmpty: false, cancelled: true }
    }
  }

  // 用户确认后先收起搜索主窗，避免大文件清理期间主窗停留。
  options.onConfirmed?.()

  // 固定用户确认时的后端，避免 GIO 可用性变化导致清理范围改变。
  let result: EmptyTrashResult
  if (query.local) result = await emptyLinuxTrashViaFilesystem(query.local)
  else if (platform === 'linux') result = await emptyLinuxTrash(false)
  else result = await emptySystemTrash({}, platform)
  if (result.success) {
    if (!query.local) options.onEmptied?.('empty')
    options.onNotify?.({
      message: result.alreadyEmpty ? copy.alreadyEmptyMessage : copy.emptiedMessage,
      type: result.alreadyEmpty ? 'info' : 'success'
    })
    return { success: true, alreadyEmpty: result.alreadyEmpty, cancelled: false }
  }

  const errorMessage = formatTrashErrorForUser(result, platform, Boolean(query.local))
  options.onNotify?.({ message: errorMessage, type: 'error' })
  return {
    success: false,
    alreadyEmpty: false,
    cancelled: false,
    error: errorMessage
  }
}

/**
 * 执行带单飞保护的清空回收站 / 废纸篓流程，并发调用会复用进行中的同一操作。
 * @param options 交互回调与流程选项。
 * @returns 流程结果 Promise（包含是否已空、是否取消及错误信息）。
 */
export function confirmAndEmptyTrash(
  options: ConfirmAndEmptyTrashOptions = {}
): Promise<ConfirmAndEmptyTrashOutcome> {
  if (activeConfirmAndEmptyPromise) {
    return activeConfirmAndEmptyPromise
  }

  const task = runConfirmAndEmptyTrash(options).finally(() => {
    if (activeConfirmAndEmptyPromise === task) {
      activeConfirmAndEmptyPromise = null
    }
  })
  activeConfirmAndEmptyPromise = task
  return task
}
