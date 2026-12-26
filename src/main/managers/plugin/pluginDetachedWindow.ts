import { getDetachedWindowSizeKey } from '../../../shared/pluginRuntimeNamespace'
import databaseAPI from '../../api/shared/database'
import { DETACHED_TITLEBAR_HEIGHT } from '../../core/detachedWindowManager'

/**
 * 读取并校验插件分离窗口上次保存的正文尺寸。
 * @param pluginName 插件运行时名称。
 * @returns 有效的尺寸，没有可用记录时为 null。
 */
export function getStoredDetachedSize(
  pluginName: string
): { width: number; height: number } | null {
  try {
    const sizes = databaseAPI.dbGet('detached-window-sizes')
    const sizeKey = getDetachedWindowSizeKey(pluginName)
    if (sizes && typeof sizes === 'object' && !Array.isArray(sizes) && sizes[sizeKey]) {
      // 旧版本可能保存为字符串；正文最小高度扣除独立标题栏。
      const rawSize = sizes[sizeKey]
      const width = Number(rawSize?.width)
      const height = Number(rawSize?.height)
      if (Number.isFinite(width) && Number.isFinite(height)) {
        return {
          width: Math.max(400, Math.round(width)),
          height: Math.max(300 - DETACHED_TITLEBAR_HEIGHT, Math.round(height))
        }
      }
    }
  } catch (error) {
    console.error('[Plugin] 读取分离窗口尺寸失败:', error)
  }
  return null
}
