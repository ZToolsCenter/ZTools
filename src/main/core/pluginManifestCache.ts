import fs from 'fs'
import path from 'path'
import { LRUCache } from 'lru-cache'

type PluginManifest = Readonly<Record<string, unknown>>

const manifests = new LRUCache<string, { signature: string; manifest: PluginManifest }>({
  max: 512
})

/**
 * 读取目录插件或 ASAR 插件的清单，复用尚未变化的解析结果。
 * @param pluginPath 插件目录或 ASAR 路径。
 * @returns 已解析的清单，读取或解析失败时为 undefined。
 */
export function readPluginManifest(pluginPath: string): PluginManifest | undefined {
  const root = path.resolve(pluginPath)
  const manifestPath = path.join(root, 'plugin.json')
  try {
    // ASAR 内部条目的时间信息可能固定，使用归档本身判断是否已被替换。
    const stat = fs.statSync(root.toLowerCase().endsWith('.asar') ? root : manifestPath)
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
    manifests.delete(root)
    return undefined
  }
}

/**
 * 清除指定插件路径的清单缓存。
 * @param pluginPath 已变更或即将移除的插件路径。
 * @returns 无返回值。
 */
export function invalidatePluginManifest(pluginPath: string): void {
  manifests.delete(path.resolve(pluginPath))
}
