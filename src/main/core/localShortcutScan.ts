import { promises as fs } from 'fs'
import type { Dirent } from 'fs'
import path from 'path'

/** 本地启动项类型，扫描范围只作为父条目录入数据库。 */
export type LocalShortcutItemType = 'file' | 'folder' | 'app' | 'scan'

/** 扫描范围收录的一级子项。 */
export interface LocalScanChild {
  /** 搜索与列表展示使用的名称，文件去掉扩展名 */
  name: string
  /** 子项完整路径 */
  path: string
  /** 子项类型，扫描范围自身不会出现在子项中 */
  type: Exclude<LocalShortcutItemType, 'scan'>
}

/** 扫描范围读取状态。 */
export type ScanScopeReadStatus = 'ok' | 'failed'

/** 扫描范围读取失败原因，用于区分“暂时不可读”和“已不存在”。 */
export type ScanScopeReadError = 'timeout' | 'enoent' | 'eacces' | 'unknown'

/** 扫描范围读取结果，失败时不返回空目录而是标记状态。 */
export interface ScanScopeReadResult {
  status: ScanScopeReadStatus
  /** 仅在 status 为 ok 时有意义，已过滤噪声并按名称排序 */
  children: LocalScanChild[]
  /** 失败原因，供删除失效项与设置页区分展示 */
  error?: ScanScopeReadError
}

/** 单次目录读取超时时间，超时按失败处理而不是当空目录。 */
export const SCAN_SCOPE_READ_TIMEOUT_MS = 3000

/** 单个扫描范围的收录上限。 */
export const SCAN_SCOPE_CHILD_LIMIT = 500

/** 全部扫描范围共享的收录预算。 */
export const GLOBAL_SCAN_CHILD_BUDGET = 2000

/** 同一扫描范围签名校验的最小间隔。 */
export const SCAN_SIGNATURE_INTERVAL_MS = 10_000

/** 读取失败后的退避重试间隔，用尽后固定按最后一档重复。 */
export const SCAN_RETRY_DELAYS_MS = [60_000, 120_000, 300_000, 900_000] as const

/** 一次目录重建允许等待扫描范围读取的总预算。 */
export const SCAN_EXPANSION_BUDGET_MS = SCAN_SCOPE_READ_TIMEOUT_MS

/** 明确的系统/临时噪声文件名（统一小写比较）。 */
const SCAN_NOISE_FILE_NAMES = new Set(['desktop.ini', 'thumbs.db', '.ds_store'])

/** 目录读取依赖，单元测试可注入桩实现避免真实 IO。 */
export interface ScanScopeFsDeps {
  /** 读取目录项，等价于 fs.readdir(target, { withFileTypes: true }) */
  readdir: (target: string) => Promise<Dirent[]>
}

/** 卷根可达性探测依赖，单元测试可注入桩实现。 */
export interface ScanScopeRootDeps {
  /** 探测路径是否可访问，等价于 fs.access(target) */
  access: (target: string) => Promise<void>
}

const defaultFsDeps: ScanScopeFsDeps = {
  readdir: (target) => fs.readdir(target, { withFileTypes: true })
}

const defaultRootDeps: ScanScopeRootDeps = {
  access: (target) => fs.access(target)
}

/**
 * 同一路径最多保留一个在途目录读取。
 * 超时只是调用方放弃等待，底层线程池任务仍在运行，重复提交会逐个占满 libuv 槽位。
 */
const pendingDirReads = new Map<string, Promise<Dirent[]>>()

/**
 * 把本地路径归一化为可比较的键。
 * @param targetPath 待比较的本地路径。
 * @returns 去掉分隔符差异后的路径键，Windows 下同时忽略大小写。
 */
export function toLocalPathKey(targetPath: string): string {
  const normalized = path.resolve(targetPath).replace(/\\/g, '/').replace(/\/+$/, '')
  // Windows 文件系统不区分大小写，落库路径与选择器返回的写法可能不同。
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 根据路径和目录状态推导本地启动项类型。
 * @param targetPath 待判断的完整路径。
 * @param isDirectory 该路径是否为目录。
 * @returns 应用、文件夹或普通文件类型。
 */
export function resolveLocalShortcutType(
  targetPath: string,
  isDirectory: boolean
): Exclude<LocalShortcutItemType, 'scan'> {
  if (isDirectory) {
    // macOS 应用包本身是目录，但需要按应用启动而不是打开文件夹。
    if (process.platform === 'darwin' && targetPath.endsWith('.app')) return 'app'
    return 'folder'
  }
  // Windows 可执行文件与快捷方式按应用处理，其余文件走系统默认打开方式。
  if (process.platform === 'win32' && /\.(exe|lnk)$/i.test(targetPath)) return 'app'
  return 'file'
}

/**
 * 判断目录项是否属于明确的系统/临时噪声。
 * @param entryName 目录项名称。
 * @returns 命中噪声规则时返回 true。
 */
export function isScanNoiseEntry(entryName: string): boolean {
  const lowerName = entryName.toLowerCase()
  // 只过滤已知的系统文件，不按点开头或隐藏属性一刀切。
  if (SCAN_NOISE_FILE_NAMES.has(lowerName)) return true
  if (lowerName.endsWith('.tmp')) return true
  // Office 临时文件统一以 ~$ 开头。
  return entryName.startsWith('~$')
}

/**
 * 计算扫描范围内容签名，用于低成本判断目录是否变化。
 * @param children 已排序的一级子项。
 * @returns 基于名称与类型计算的 32 位哈希。
 */
export function computeScanSignature(children: LocalScanChild[]): string {
  let hash = 0x811c9dc5
  for (const child of children) {
    const line = `${child.name}\u0000${child.type}\n`
    for (let index = 0; index < line.length; index++) {
      hash ^= line.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * 在去重之后应用单范围与全局预算限制。
 * @param children 已完成去重的子项，保持名称排序。
 * @param globalBudget 当前剩余的全局预算。
 * @returns 实际收录的子项与是否发生截断。
 */
export function applyScanScopeLimits(
  children: LocalScanChild[],
  globalBudget: number
): { children: LocalScanChild[]; truncated: boolean } {
  const perScopeLimited = children.slice(0, SCAN_SCOPE_CHILD_LIMIT)
  const allowed = perScopeLimited.slice(0, Math.max(0, globalBudget))
  return { children: allowed, truncated: allowed.length < children.length }
}

/** 参与收录计划分配的扫描范围输入。 */
export interface ScanScopePlanInput {
  /** 扫描范围目录路径 */
  scopePath: string
  /** 该范围已读取的子项，需已过滤噪声并按名称排序 */
  children: LocalScanChild[]
}

/** 单个扫描范围的收录计划。 */
export interface ScanScopePlanEntry {
  /** 扫描范围目录路径 */
  scopePath: string
  /** 去重前的子项总数，供设置页展示“共 X 项” */
  total: number
  /** 去重与限额后实际收录的子项 */
  children: LocalScanChild[]
  /** 是否因单范围上限或全局预算发生截断 */
  truncated: boolean
}

/**
 * 按显式条目优先、多范围按顺序的规则生成收录计划。
 * 去重先于截断执行，显式条目与父条目不占用全局预算。
 * @param explicitPaths 已登记的启动项路径，含扫描范围父条目自身。
 * @param scopes 按登记顺序排列的扫描范围及其子项。
 * @param globalBudget 全部扫描范围共享的收录预算。
 * @returns 与输入顺序一致的收录计划；脏路径条目被跳过。
 */
export function planScanExpansion(
  explicitPaths: string[],
  scopes: ScanScopePlanInput[],
  globalBudget: number = GLOBAL_SCAN_CHILD_BUDGET
): ScanScopePlanEntry[] {
  // 显式启动项先进入集合：它们始终优先，且不消耗扫描范围预算。
  const seenPaths = new Set(
    explicitPaths
      .filter((itemPath) => typeof itemPath === 'string' && itemPath.length > 0)
      .map((itemPath) => toLocalPathKey(itemPath))
  )
  const plan: ScanScopePlanEntry[] = []
  let remaining = globalBudget
  for (const scope of scopes) {
    // 脏数据不能进入 path.resolve，否则会拖垮整份指令目录。
    if (typeof scope?.scopePath !== 'string' || !scope.scopePath) continue
    const children = (Array.isArray(scope.children) ? scope.children : []).filter(
      (child) => typeof child?.path === 'string' && child.path.length > 0
    )
    // 先与显式条目、先前范围的子项去重，再套用单范围与全局上限。
    const afterDedupe = children.filter((child) => !seenPaths.has(toLocalPathKey(child.path)))
    const limited = applyScanScopeLimits(afterDedupe, remaining)
    for (const child of limited.children) seenPaths.add(toLocalPathKey(child.path))
    remaining -= limited.children.length
    plan.push({
      scopePath: scope.scopePath,
      total: children.length,
      children: limited.children,
      truncated: limited.truncated
    })
  }
  return plan
}

/**
 * 判断目标路径是否为某个扫描范围的一级子项。
 * @param scopePaths 已登记的扫描范围目录路径。
 * @param targetPath 待判断的完整路径。
 * @returns 父目录命中扫描范围时返回 true。
 */
export function isScanScopeChild(scopePaths: string[], targetPath: string): boolean {
  if (!targetPath || scopePaths.length === 0) return false
  const parentKey = toLocalPathKey(path.dirname(targetPath))
  return scopePaths.some((scopePath) => toLocalPathKey(scopePath) === parentKey)
}

/**
 * 解析扫描范围一级子项的启动类型。
 * @param scopePaths 已登记的扫描范围目录路径。
 * @param targetPath 待启动的完整路径。
 * @returns 子项类型；目标不属于任何扫描范围时返回 null。
 */
export async function resolveScanScopeChildType(
  scopePaths: string[],
  targetPath: string
): Promise<Exclude<LocalShortcutItemType, 'scan'> | null> {
  if (!isScanScopeChild(scopePaths, targetPath)) return null
  try {
    const stats = await fs.stat(targetPath)
    return resolveLocalShortcutType(targetPath, stats.isDirectory())
  } catch {
    // 路径瞬时不可读时按文件处理，继续交给系统默认打开方式报错。
    return 'file'
  }
}

/**
 * 给目录读取套上超时，避免网络盘或断开的可移动盘无限等待。
 * @param task 目录读取任务。
 * @param timeoutMs 超时时间。
 * @returns 读取结果。
 * @throws 读取失败或超时时抛出带 code 的错误。
 */
function withTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error('SCAN_SCOPE_TIMEOUT') as NodeJS.ErrnoException
      error.code = 'ETIMEDOUT'
      reject(error)
    }, timeoutMs)
    task.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * 把文件系统错误归类为扫描范围失败原因。
 * @param error 捕获到的错误。
 * @returns 失败原因枚举。
 */
function toScanScopeError(error: unknown): ScanScopeReadError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT') return 'enoent'
  if (code === 'EACCES' || code === 'EPERM') return 'eacces'
  if (code === 'ETIMEDOUT') return 'timeout'
  const message = error instanceof Error ? error.message : ''
  return message === 'SCAN_SCOPE_TIMEOUT' ? 'timeout' : 'unknown'
}

/**
 * 提交或复用一次底层目录读取。
 * @param target 待读取的目录路径。
 * @param deps 目录读取依赖。
 * @returns 底层读取任务；同一路径未归队时复用同一个任务。
 */
function readDirWithGate(target: string, deps: ScanScopeFsDeps): Promise<Dirent[]> {
  const key = toLocalPathKey(target)
  const pending = pendingDirReads.get(key)
  // 上一笔读取仍未归队（例如已被超时放弃）时不再提交新任务。
  if (pending) return pending
  const task = deps.readdir(target)
  pendingDirReads.set(key, task)
  /**
   * 读取归队后释放闸门，允许下一次真正重新读取。
   * @returns 无返回值。
   */
  const release = (): void => {
    if (pendingDirReads.get(key) === task) pendingDirReads.delete(key)
  }
  task.then(release, release)
  return task
}

/**
 * 判断扫描范围所在卷根是否可达。
 * 盘符被拔出时目标自身也返回 ENOENT，必须交叉判定卷根才能区分“已删除”。
 * @param scopePath 扫描范围目录路径。
 * @param deps 卷根探测依赖，默认使用真实文件系统。
 * @returns 卷根可访问时返回 true；无法解析卷根时按可达处理。
 */
export async function isScanScopeRootReachable(
  scopePath: string,
  deps: ScanScopeRootDeps = defaultRootDeps
): Promise<boolean> {
  const root = path.parse(scopePath).root
  // 相对路径等无法解析卷根的情况不做额外判定，交给目标自身的读取结果。
  if (!root) return true
  try {
    await withTimeout(deps.access(root), SCAN_SCOPE_READ_TIMEOUT_MS)
    return true
  } catch {
    return false
  }
}

/**
 * 读取扫描范围的一级子项，不递归子目录。
 * @param scopePath 扫描范围目录路径。
 * @param deps 目录读取依赖，默认使用真实文件系统。
 * @returns 读取结果；超时或不可读时返回 failed，不返回空目录。
 * @throws 仅在依赖实现同步抛错时抛出，正常 IO 错误都会被归类。
 */
export async function readScanScopeChildren(
  scopePath: string,
  deps: ScanScopeFsDeps = defaultFsDeps
): Promise<ScanScopeReadResult> {
  try {
    // 只读取一层目录内容，子目录作为启动项后由用户自行打开。
    const entries = await withTimeout(readDirWithGate(scopePath, deps), SCAN_SCOPE_READ_TIMEOUT_MS)
    const children: LocalScanChild[] = []
    for (const entry of entries) {
      // 过滤明确的系统/临时噪声，并保留同名文件的原样顺序判断。
      if (isScanNoiseEntry(entry.name)) continue
      const childPath = path.join(scopePath, entry.name)
      const isDirectory = entry.isDirectory()
      children.push({
        // 文件沿用本地启动项的命名习惯去掉扩展名，目录保留原名。
        name: isDirectory ? entry.name : path.parse(entry.name).name,
        path: childPath,
        type: resolveLocalShortcutType(childPath, isDirectory)
      })
    }
    // 固定排序，避免目录项顺序随文件系统变化导致搜索结果抖动。
    children.sort((left, right) => left.name.localeCompare(right.name))
    return { status: 'ok', children }
  } catch (error) {
    return { status: 'failed', children: [], error: toScanScopeError(error) }
  }
}
