import path from 'node:path'
import * as electron from 'electron'
import { getPluginSessionPartition } from '../../shared/pluginRuntimeNamespace'
import { physicalFs } from './physicalFs'
import { assertSafePluginArtifactPart } from './pluginStorage'

/**
 * 按 Electron 的 MakePartitionName 规则编码插件会话分区名。
 * @param pluginName 插件有效名称
 * @returns Partitions 下的单级目录名
 * @throws 插件名无法安全用作单级目录时抛出异常
 */
export function makePartitionDirName(pluginName: string): string {
  // Chromium 的 EscapePath 保留部分符号（包括正斜杠），须先校验路径片段。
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
 * 清除插件的 Electron 会话和对应持久化分区目录。
 * @param pluginName 插件有效名称
 * @param otherPluginNames 仍注册的其他插件名称，用于识别复用同一物理分区的名称
 * @returns 会话和目录清理尝试完成后结束的 Promise
 */
export async function clearPluginSessionStorage(
  pluginName: string,
  otherPluginNames: string[]
): Promise<void> {
  const fs = physicalFs.promises
  try {
    // Electron 在磁盘上合并仅 ASCII 大小写不同的分区名，跳过共享分区。
    const directory = makePartitionDirName(pluginName)
    const sharesPartition = otherPluginNames.some((name) => {
      try {
        const other = makePartitionDirName(name)
        return (process.platform === 'win32' ? other.replace(/\.+$/, '') : other) === directory
      } catch {
        return false
      }
    })
    if (sharesPartition) return

    // 单元测试环境可能没有真实的 Electron app 和 session 对象。
    if (!('app' in electron)) return
    const userData = electron.app?.getPath?.('userData')
    if (!userData || !path.isAbsolute(userData)) return
    const root = path.join(userData, 'Partitions')
    const target = path.resolve(root, directory)
    // 拒绝会被 Win32 重解释的名称以及任何越出根目录的路径。
    if (
      path.relative(root, target) !== directory ||
      (process.platform === 'win32' &&
        (directory.endsWith('.') ||
          directory.includes('*') ||
          /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(directory)))
    ) {
      return
    }

    // 分区根或目标是重解析点时，不初始化会话，也不删除目录。
    for (const entry of [root, target]) {
      try {
        if (!(await fs.lstat(entry)).isDirectory()) return
        // 实际目录名须与编码结果一致，避免 Windows 短文件名等别名指向其他分区。
        if (entry === target && path.basename(await fs.realpath(entry)) !== directory) return
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
      }
    }

    try {
      const pluginSession =
        'session' in electron
          ? electron.session?.fromPartition?.(getPluginSessionPartition(pluginName))
          : undefined
      if (pluginSession) {
        // 一项运行时清理失败时仍尝试其余项目，并最后刷新存储。
        const tasks = [
          'clearStorageData',
          'clearCache',
          'clearCodeCaches',
          'clearAuthCache'
        ] as const
        for (const task of tasks) {
          try {
            if (task === 'clearCodeCaches') await pluginSession[task]?.({})
            else await pluginSession[task]?.()
          } catch (error) {
            console.warn(`[PluginSession] ${task} 失败:`, error)
          }
        }
        pluginSession.flushStorageData?.()
      }
    } catch (error) {
      console.warn('[PluginSession] 清理运行时会话失败:', error)
    }

    // Windows 的 Chromium 文件句柄可能稍后才释放；给予有限的重试时间。
    if (!(await fs.lstat(root)).isDirectory()) return
    await fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn('[PluginSession] 清理持久化分区失败:', error)
    }
  }
}
