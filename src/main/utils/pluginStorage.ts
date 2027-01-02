import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { physicalFs } from './physicalFs.js'

export type PluginStorageKind = 'asar' | 'directory'

/**
 * 解析插件记录使用的物理存储类型，并兼容缺少 storageKind 的历史记录。
 * @param plugin 插件记录中的存储类型和路径
 * @returns ASAR 或目录存储类型
 */
export function resolvePluginStorageKind(plugin: {
  storageKind?: unknown
  path?: string
}): PluginStorageKind {
  if (plugin.storageKind === 'asar' || plugin.storageKind === 'directory') {
    return plugin.storageKind
  }
  return plugin.path?.toLowerCase().endsWith('.asar') ? 'asar' : 'directory'
}

/**
 * 校验字符串可以安全作为插件实体文件名的一部分。
 * @param value 待校验值
 * @param field 错误信息中使用的字段名称
 * @returns 校验通过时无返回值
 */
export function assertSafePluginArtifactPart(
  value: unknown,
  field: string
): asserts value is string {
  if (
    typeof value !== 'string' ||
    !value ||
    value === '.' ||
    value === '..' ||
    value.includes('\0') ||
    value.includes('/') ||
    value.includes('\\') ||
    path.isAbsolute(value) ||
    path.win32.isAbsolute(value)
  ) {
    throw new Error(`${field} 不能用于生成插件文件名`)
  }
}

/**
 * 生成不会覆盖既有版本的 ASAR 安装路径。
 * @param pluginsDir 插件实体根目录
 * @param name 插件名称
 * @param version 插件版本
 * @param installId 本次安装的唯一标识
 * @returns 带版本和安装标识的 ASAR 绝对路径
 */
export function createAsarArtifactPath(
  pluginsDir: string,
  name: string,
  version: string,
  installId = randomUUID().slice(0, 8)
): string {
  // 所有文件名片段先独立校验，避免 path.join 接受越界输入。
  assertSafePluginArtifactPart(name, '插件名称')
  assertSafePluginArtifactPart(version, '插件版本')
  assertSafePluginArtifactPart(installId, '安装标识')
  return path.join(pluginsDir, `${name}-${version}-${installId}.asar`)
}

/**
 * 删除插件物理实体；ASAR 会同时删除同名 unpack 目录。
 * @param plugin 待删除插件的路径、存储类型和开发状态
 * @returns 删除完成后结束的 Promise
 * @throws 重试后仍无法删除插件归档或目录实体时抛出异常
 */
export async function removePluginArtifact(plugin: {
  path: string
  storageKind?: unknown
  isDevelopment?: boolean
}): Promise<void> {
  // 开发插件引用用户项目目录，卸载时不能删除源文件。
  if (plugin.isDevelopment) return
  const fs = physicalFs.promises
  const maxRetries = 5
  const retryDelay = 100
  const options = { recursive: true, force: true, maxRetries, retryDelay }
  if (resolvePluginStorageKind(plugin) === 'asar') {
    // ASAR 按文件删除。Node 仅为递归 rm 重试，文件锁需要单独处理。
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rm(plugin.path, { force: true })
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (attempt >= maxRetries || (code !== 'EBUSY' && code !== 'EPERM')) throw error
        await setTimeout(retryDelay * (attempt + 1))
      }
    }
    // 归档可删除后才清理 sidecar，避免失败时仍登记的插件缺少依赖。
    try {
      await fs.rm(`${plugin.path}.unpacked`, options)
    } catch (error) {
      // 归档已经移除，保留注册记录也无法运行插件；仅记录 sidecar 清理失败。
      console.warn('[PluginStorage] 未能清理已删除归档的 unpacked 目录:', plugin.path, error)
    }
    return
  }
  await fs.rm(plugin.path, options)
}
