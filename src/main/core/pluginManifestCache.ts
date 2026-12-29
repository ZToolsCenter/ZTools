import fs from 'fs'
import path from 'path'
import { LRUCache } from 'lru-cache'
import { physicalFs } from '../utils/physicalFs'

type PluginManifest = Readonly<Record<string, unknown>>

const manifests = new LRUCache<string, { signature: string; manifest: PluginManifest }>({
  max: 512
})

/**
 * 读取目录插件或 ASAR 插件的清单，复用尚未变化的解析结果。
 * @param pluginPath 插件目录或 ASAR 路径。
 * @returns 已解析的清单，读取或解析失败时为 undefined。
 */
export function readPluginManifest(pluginPath: unknown): PluginManifest | undefined {
  if (typeof pluginPath !== 'string' || !pluginPath) return undefined

  let root: string | undefined
  try {
    // 归档签名读取实体文件，清单正文仍通过 Electron 的归档文件系统读取。
    root = path.resolve(pluginPath)
    const manifestPath = path.join(root, 'plugin.json')
    const stat = root.toLowerCase().endsWith('.asar')
      ? physicalFs.statSync(root)
      : fs.statSync(manifestPath)
    const signature = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
    const cached = manifests.get(root)
    if (cached?.signature === signature) return cached.manifest

    manifests.delete(root)
    const manifest: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return undefined
    const entry = manifest as PluginManifest
    manifests.set(root, { signature, manifest: entry })
    return entry
  } catch {
    // 临时读不到清单时清掉旧结果，文件修复后可正常读取。
    if (root !== undefined) manifests.delete(root)
    return undefined
  }
}

/**
 * 清除指定插件路径的清单缓存。
 * @param pluginPath 已变更或即将移除的插件路径。
 * @returns 无返回值。
 */
export function invalidatePluginManifest(pluginPath: unknown): void {
  if (typeof pluginPath !== 'string' || !pluginPath) return

  try {
    // 注册表可能包含无法解析的路径，失效操作不能阻断调用方。
    manifests.delete(path.resolve(pluginPath))
  } catch {
    return
  }
}
