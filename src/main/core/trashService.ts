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
 * @returns 包含名词、动作标题与完成文案的本地化文案表。
 */
export function getTrashCopy(platform: NodeJS.Platform = process.platform): {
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
  return {
    noun: '回收站',
    actionTitle: '清空回收站',
    confirmMessage: '确定要清空回收站吗？',
    alreadyEmptyMessage: '回收站已经是空的',
    emptiedMessage: '已清空回收站'
  }
}

/**
 * 根据查询到的项目数与占用体积构造确认弹窗的详情说明。
 * @param query 查询到的回收站状态。
 * @param platform 运行平台。
 * @returns 面向用户的确认弹窗详情文本。
 */
export function buildConfirmDetail(
  query: TrashQueryResult,
  platform: NodeJS.Platform = process.platform
): string {
  const { noun } = getTrashCopy(platform)
  if (query.success && query.itemCount > 0) {
    const sizeText = query.totalSize > 0 ? formatByteSize(query.totalSize) : ''
    const summary = sizeText
      ? `${query.itemCount} 个项目（共 ${sizeText}）`
      : `${query.itemCount} 个项目`
    return `当前${noun}包含 ${summary}，清理后将永久删除，无法恢复。`
  }
  return `${noun}的全部文件将永久删除，无法恢复。`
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
 * 仅接受绝对路径的 `XDG_DATA_HOME`，避免相对路径误指向任意工作目录。
 * @returns 回收站根目录绝对路径（如 `~/.local/share/Trash`）。
 */
export function getLinuxTrashDir(): string {
  const xdgDataHome = process.env.XDG_DATA_HOME?.trim()
  const baseDir =
    xdgDataHome && path.isAbsolute(xdgDataHome)
      ? xdgDataHome
      : path.join(os.homedir(), '.local', 'share')
  return path.join(baseDir, 'Trash')
}

/**
 * 校验目录存在、为真实目录（非符号链接）且归属当前用户。
 * @param dirPath 待校验的目录路径。
 * @returns 通过安全边界校验时返回规范化真实路径，缺失返回 null。
 * @throws 目录为符号链接、非目录或不属于当前用户时抛出错误。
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
  return fs.realpath(dirPath)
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
 * 通过 `osascript` 回退清倒 macOS 废纸篓（兼容尚未重新编译的旧版 macOS 原生二进制）。
 * 不修改 Finder 全局 `warns before emptying` 偏好，避免并发或异常中断永久改写用户设置。
 * @returns 清空结果 Promise。
 */
async function emptyMacTrashViaOsascript(): Promise<EmptyTrashResult> {
  const before = await queryMacTrashViaOsascript()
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
 * 通过 GIO 统计所有挂载卷的回收站项目，清空后复查时也使用同一后端。
 * @returns GIO 列出的项目数。
 * @throws 无法启动 gio 或列出回收站内容时抛出错误。
 */
async function countLinuxTrashViaGio(): Promise<number> {
  const { stdout } = await execFileAsync('gio', ['list', 'trash:///'])
  // 仅忽略空行，纯空格也可能是有效文件名。
  return stdout.split(/\r?\n/).filter(Boolean).length
}

/**
 * 查询 Linux 回收站项目数。
 * 优先使用 `gio list trash:///` 与 `gio trash --empty` 保持多挂载卷统计口径一致；
 * 仅在未安装 `gio`（ENOENT）时回退读取经边界校验的本机 `$XDG_DATA_HOME/Trash/files`。
 * @returns 查询结果 Promise。
 */
async function queryLinuxTrash(): Promise<TrashQueryResult> {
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
    const trashDir = getLinuxTrashDir()
    const trashReal = await assertOwnedRealDirectory(trashDir)
    if (!trashReal) return { success: true, itemCount: 0, totalSize: 0 }

    const filesReal = await assertOwnedRealDirectory(path.join(trashReal, 'files'))
    if (!filesReal) return { success: true, itemCount: 0, totalSize: 0 }
    if (!isDirectChildRealPath(trashReal, filesReal)) {
      return {
        success: false,
        itemCount: -1,
        totalSize: -1,
        error: '回收站 files 目录路径超出安全边界'
      }
    }

    const entries = await fs.readdir(filesReal)
    return { success: true, itemCount: entries.length, totalSize: -1 }
  } catch (error: unknown) {
    return {
      success: false,
      itemCount: -1,
      totalSize: -1,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * 清空 Linux 回收站。
 * 仅在启动清空命令时缺少 gio 才允许文件系统回退，命令成功后必须通过 GIO 复查。
 * @returns 清空结果 Promise。
 */
async function emptyLinuxTrash(): Promise<EmptyTrashResult> {
  try {
    await execFileAsync('gio', ['trash', '--empty'])
  } catch (error: unknown) {
    // gio 存在但返回错误（如权限不足或文件锁定）时直接上报，绝不绕过 gio 强删文件系统。
    if (isNotFoundError(error)) return emptyLinuxTrashViaFilesystem()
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
 * 仅在缺少 gio 时校验用户回收站边界，并按快照删除文件及配对的元数据。
 * @returns 本地回收站清空结果，包含校验或删除失败的原因。
 */
async function emptyLinuxTrashViaFilesystem(): Promise<EmptyTrashResult> {
  try {
    // 删除前先验证根目录和两个子目录的属主与真实路径。
    const trashDir = getLinuxTrashDir()
    const trashReal = await assertOwnedRealDirectory(trashDir)
    if (!trashReal) {
      return { success: true, alreadyEmpty: true, itemCount: 0, totalSize: 0 }
    }

    const filesReal = await assertOwnedRealDirectory(path.join(trashReal, 'files'))
    if (!filesReal) {
      return { success: true, alreadyEmpty: true, itemCount: 0, totalSize: 0 }
    }
    if (!isDirectChildRealPath(trashReal, filesReal)) {
      throw new Error('回收站 files 目录路径超出安全边界')
    }

    const infoReal = await assertOwnedRealDirectory(path.join(trashReal, 'info'))
    if (infoReal && !isDirectChildRealPath(trashReal, infoReal)) {
      throw new Error('回收站 info 目录路径超出安全边界')
    }

    const entries = await fs.readdir(filesReal)
    if (entries.length === 0) {
      return { success: true, alreadyEmpty: true, itemCount: 0, totalSize: 0 }
    }

    // 仅逐项删除本次快照中的文件及其对应的 .trashinfo，避免二次扫表误删并发移入项的元信息。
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
 * 跨平台异步查询系统回收站 / 废纸篓状态。
 * @param platform 运行平台，默认取 `process.platform`。
 * @returns 查询结果 Promise。
 */
export async function querySystemTrash(
  platform: NodeJS.Platform = process.platform
): Promise<TrashQueryResult> {
  if (platform === 'win32') {
    if (TrashManager.isQuerySupported()) {
      const result = await TrashManager.query()
      if (!result.unsupported) return result
    }
    return { success: false, itemCount: -1, totalSize: -1 }
  }

  if (platform === 'darwin') {
    if (TrashManager.isQuerySupported()) {
      const result = await TrashManager.query()
      if (!result.unsupported) return result
    }
    return queryMacTrashViaOsascript()
  }

  if (platform === 'linux') {
    return queryLinuxTrash()
  }

  return {
    success: false,
    itemCount: -1,
    totalSize: -1,
    error: `Unsupported platform: ${platform}`
  }
}

/**
 * 跨平台异步清空系统回收站 / 废纸篓（无控制台弹窗）。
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

  if (platform === 'win32') {
    if (TrashManager.isEmptySupported()) {
      const result = await TrashManager.empty(normalized)
      if (!result.unsupported) return result
    }
    return emptyWindowsTrashFallback()
  }

  if (platform === 'darwin') {
    if (TrashManager.isEmptySupported()) {
      const result = await TrashManager.empty(normalized)
      if (!result.unsupported) return result
    }
    return emptyMacTrashViaOsascript()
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
 * 将底层清空错误转换为面向用户的简短提示文本。
 * @param result 原生或回退链路返回的失败结果。
 * @param platform 运行平台。
 * @returns 适合在 Toast 中展示的中文提示。
 */
function formatTrashErrorForUser(
  result: Pick<EmptyTrashResult, 'error' | 'errorNumber'>,
  platform: NodeJS.Platform
): string {
  const { actionTitle } = getTrashCopy(platform)
  const raw = result.error ?? ''
  // macOS AppleEvents 拒绝自动化权限时的典型错误码为 -1743。
  if (platform === 'darwin' && (result.errorNumber === -1743 || raw.includes('-1743'))) {
    return '请在「系统设置 → 隐私与安全性 → 自动化」中允许 ZTools 控制访达'
  }
  return raw ? `${actionTitle}失败：${raw}` : `${actionTitle}失败`
}

/**
 * 弹出绑定宿主窗口并受失焦保护的清空确认框。
 * 破坏性操作只接受明确点击确认按钮（索引 1），其他任何返回值均视为取消。
 * @param options 交互配置。
 * @param query 已查询到的回收站状态。
 * @param platform 运行平台。
 * @returns 用户明确确认清空时返回 true。
 */
async function promptEmptyTrashConfirmation(
  options: ConfirmAndEmptyTrashOptions,
  query: TrashQueryResult,
  platform: NodeJS.Platform
): Promise<boolean> {
  const copy = getTrashCopy(platform)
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
 * 执行单次完整的「先查空 → 确认弹窗 → 原生静默清空 → 缓存刷新与提示」流程。
 * @param options 交互回调与流程选项。
 * @returns 流程结果 Promise。
 */
async function runConfirmAndEmptyTrash(
  options: ConfirmAndEmptyTrashOptions
): Promise<ConfirmAndEmptyTrashOutcome> {
  const platform = options.platform ?? process.platform
  const copy = getTrashCopy(platform)

  // 先查询回收站状态：确认已空时直接提示，不再弹出破坏性确认框。
  const query = await querySystemTrash(platform)
  if (query.success && query.itemCount === 0) {
    options.onConfirmed?.()
    options.onEmptied?.('empty')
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

  const result = await emptySystemTrash(
    { noConfirmation: true, noProgressUi: true, noSound: false },
    platform
  )
  if (result.success) {
    options.onEmptied?.('empty')
    options.onNotify?.({
      message: result.alreadyEmpty ? copy.alreadyEmptyMessage : copy.emptiedMessage,
      type: result.alreadyEmpty ? 'info' : 'success'
    })
    return { success: true, alreadyEmpty: result.alreadyEmpty, cancelled: false }
  }

  const errorMessage = formatTrashErrorForUser(result, platform)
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
