/** 旧版 Windows 静态设置表持久化的清空回收站命令。 */
export const LEGACY_EMPTY_RECYCLE_BIN_URI =
  'PowerShell.exe -NoProfile -Command "Clear-RecycleBin -Force"'

/** 旧版历史记录 / 固定项可能持久化的回收站清理命令标识（全小写）。 */
const LEGACY_EMPTY_RECYCLE_BIN_URIS = new Set([
  LEGACY_EMPTY_RECYCLE_BIN_URI.toLowerCase(),
  'ztools-action:empty-recycle-bin'
])

/**
 * 判断启动路径是否为旧版静态条目或语义化内部回收站清理标识。
 * @param appPath 启动器收到的目标路径或命令字符串。
 * @returns 命中清空回收站动作时返回 true。
 */
export function isLegacyEmptyRecycleBinUri(appPath: string): boolean {
  return LEGACY_EMPTY_RECYCLE_BIN_URIS.has(appPath.trim().toLowerCase())
}
