import path from 'node:path'
import * as electron from 'electron'
import { getPluginSessionPartition } from '../../shared/pluginRuntimeNamespace'
import { physicalFs } from './physicalFs'
import { pluginOperations } from './pluginOperations'
import { assertSafePluginArtifactPart } from './pluginStorage'

// 同一个磁盘目录可能对应多个大小写不同的 Electron 会话。
const opened = new Map<string, Set<Electron.Session>>()
const removing = new Set<string>()

/**
 * 按 Electron 的 MakePartitionName 规则编码插件会话分区名。
 * @param pluginName 插件有效名称
 * @returns Partitions 下的单级目录名
 * @throws 插件名无法安全用作单级目录时抛出异常
 */
export function makePartitionDirName(pluginName: string): string {
  // Chromium 的 EscapePath 保留正斜杠，须先校验原始路径片段。
  assertSafePluginArtifactPart(pluginName, '插件会话分区名称')
  const bytes = Buffer.from(pluginName.replace(/[A-Z]/g, (letter) => letter.toLowerCase()))
  let directory = ''
  for (const byte of bytes) {
    const character = String.fromCharCode(byte)
    directory +=
      byte < 0x20 || byte >= 0x7f || ' "#%:<>?[\\]^`{|}'.includes(character)
        ? `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
        : character
  }
  return directory
}

/**
 * 获取 Electron 用户数据目录。
 * @returns 可用的绝对路径，测试环境中可能为空
 */
function getUserData(): string | undefined {
  const root = 'app' in electron ? electron.app?.getPath?.('userData') : undefined
  return root && path.isAbsolute(root) ? root : undefined
}

/**
 * 读取当前设备的分区清理队列。
 * @param userData Electron 用户数据目录
 * @returns 分区目录名和原插件名的映射
 * @throws 队列不可读或格式无效时抛出异常
 */
function readQueue(userData: string): Map<string, string> {
  try {
    return new Map(
      JSON.parse(
        physicalFs.readFileSync(path.join(userData, 'pending-partition-cleanup.json'), 'utf8')
      )
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return new Map()
    throw error
  }
}

/**
 * 原子更新清理队列。
 * @param userData Electron 用户数据目录
 * @param queue 分区目录名和原插件名的映射
 * @returns 无返回值
 * @throws 队列无法持久化时抛出异常
 */
function writeQueue(userData: string, queue: Map<string, string>): void {
  const file = path.join(userData, 'pending-partition-cleanup.json')
  // 先写同目录临时文件，避免中断时截断上一份队列。
  physicalFs.writeFileSync(`${file}.tmp`, JSON.stringify([...queue]))
  physicalFs.renameSync(`${file}.tmp`, file)
}

/**
 * 取消已重新使用分区的待清理标记。
 * @param pluginName 插件有效名称
 * @returns 无返回值
 * @throws 正在删除分区或无法更新队列时抛出异常
 */
export function cancelPendingPluginPartitionCleanup(pluginName: string): void {
  const directory = makePartitionDirName(pluginName)
  // 磁盘删除期间禁止建立会话或发布新安装。
  if (removing.has(directory)) throw new Error('插件会话正在清理，请重试')
  const userData = getUserData()
  if (!userData) return
  const queue = readQueue(userData)
  if (queue.delete(directory)) writeQueue(userData, queue)
}

/**
 * 打开插件共享会话并登记其磁盘分区。
 * @param pluginName 插件有效名称
 * @returns Electron 会话
 * @throws 无法安全复用分区或 Electron 会话创建失败时抛出异常
 */
export function openPluginSession(pluginName: string): Electron.Session {
  const directory = makePartitionDirName(pluginName)
  // 先撤销上一次清理留下的标记，再允许新的页面写入。
  if (pluginOperations.has(pluginName)) throw new Error('插件正在安装或卸载')
  cancelPendingPluginPartitionCleanup(pluginName)
  const pluginSession = electron.session.fromPartition(getPluginSessionPartition(pluginName))
  const sessions = opened.get(directory) ?? new Set<Electron.Session>()
  sessions.add(pluginSession)
  opened.set(directory, sessions)
  return pluginSession
}

/**
 * 检查目标分区是否可以在磁盘上单独清理。
 * @param directory 已编码的分区目录
 * @param pluginName 分区原插件名
 * @param owners 严格读取的已安装插件名，失败时为 null
 * @returns 是否可独占清理
 */
function ownsPartition(directory: string, pluginName: string, owners: string[] | null): boolean {
  return (
    owners !== null &&
    owners.every((name) => {
      try {
        const other = makePartitionDirName(name)
        return (
          name === pluginName ||
          (process.platform === 'win32' ? other.replace(/\.+$/, '') : other) !== directory
        )
      } catch {
        return false
      }
    })
  )
}

/**
 * 删除从未在本进程打开的分区。
 * @param userData Electron 用户数据目录
 * @param directory 已编码的分区目录
 * @returns 删除完成或目标不存在后结束的 Promise
 * @throws 路径不可安全删除或磁盘删除失败时抛出异常
 */
async function removePartition(userData: string, directory: string): Promise<void> {
  const root = path.join(userData, 'Partitions')
  const target = path.resolve(root, directory)
  const fs = physicalFs.promises
  // 保证只删除单级分区，并拒绝 Windows 设备名及路径别名。
  if (
    path.relative(root, target) !== directory ||
    path.dirname(target) !== root ||
    (process.platform === 'win32' &&
      (directory.endsWith('.') ||
        directory.includes('*') ||
        /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(directory)))
  ) {
    throw new Error('插件分区目录无效')
  }
  removing.add(directory)
  try {
    if (
      !(await fs.lstat(root)).isDirectory() ||
      !(await fs.lstat(target)).isDirectory() ||
      path.basename(await fs.realpath(target)) !== directory ||
      !(await fs.lstat(root)).isDirectory()
    ) {
      throw new Error('插件分区目录指向其他位置')
    }
    await fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
  } finally {
    removing.delete(directory)
  }
}

/**
 * 在任何插件启动前删除上次进程留下的分区目录。
 * @param owners 严格读取的已安装插件名，失败时为 null
 * @returns 扫描结束的 Promise
 */
export async function cleanupPendingPluginPartitions(owners: string[] | null): Promise<void> {
  const userData = getUserData()
  if (!userData) return
  try {
    const queue = readQueue(userData)
    for (const [directory, pluginName] of queue) {
      try {
        // 校验原插件名与队列目录匹配，再重新确认当前注册表中的所有权。
        if (
          makePartitionDirName(pluginName) !== directory ||
          !ownsPartition(directory, pluginName, owners) ||
          opened.has(directory)
        )
          continue
        await removePartition(userData, directory)
        cancelPendingPluginPartitionCleanup(pluginName)
      } catch (error) {
        console.warn('[PluginSession] 清理待删除分区失败:', error)
      }
    }
  } catch (error) {
    console.warn('[PluginSession] 无法读取待删除分区:', error)
  }
}

/**
 * 清除插件的会话数据，已打开的分区目录延后到下次进程启动删除。
 * @param pluginName 插件有效名称
 * @param owners 严格读取的当前注册插件名，失败时为 null
 * @returns 清理尝试结束的 Promise
 */
export async function clearPluginSessionStorage(
  pluginName: string,
  owners: string[] | null
): Promise<void> {
  try {
    const userData = getUserData()
    if (!userData) return
    const directory = makePartitionDirName(pluginName)
    if (!ownsPartition(directory, pluginName, owners) || removing.has(directory)) return
    const sessions = opened.get(directory)
    if (!sessions) {
      try {
        await removePartition(userData, directory)
        cancelPendingPluginPartitionCleanup(pluginName)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code !== 'EPERM' && code !== 'EBUSY') throw error
      }
    }

    // 先持久化标记，避免重启前仍残留 Chromium 正占用的数据库文件。
    const queue = readQueue(userData)
    queue.set(directory, pluginName)
    writeQueue(userData, queue)
    for (const pluginSession of sessions ?? []) {
      const tasks = [
        'clearStorageData',
        'clearCache',
        'clearCodeCaches',
        'clearAuthCache',
        'flushStorageData'
      ] as const
      for (const task of tasks) {
        try {
          if (task === 'clearCodeCaches') await pluginSession[task]?.({})
          else await pluginSession[task]?.()
        } catch (error) {
          console.warn(`[PluginSession] ${task} 失败:`, error)
        }
      }
    }
  } catch (error) {
    console.warn('[PluginSession] 清理持久化分区失败:', error)
  }
}
