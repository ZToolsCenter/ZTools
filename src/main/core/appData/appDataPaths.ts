import fs from 'fs'
import os from 'os'
import path from 'path'
import { app } from 'electron'
import { assertSafePluginArtifactPart } from '../../utils/pluginStorage.js'

export interface AppDataPathOptions {
  dataRoot?: string
  homeDir?: string
  legacyUserDataPath?: string
}

export interface ZToolsDataLayout {
  root: string
  lmdbRoot: string
  deviceLmdbPath: string
  accountsRoot: string
  defaultAccountLmdbPath: string
  pluginsPath: string
  avatarPath: string
  clipboardPath: string
  extendsPath: string
  tempPath: string
  logsPath: string
  legacyLmdbPath: string | null
  legacyUserDataPath: string | null
}

let portableDataRoot: string | undefined

/**
 * 记录启动时已通过写入校验的便携目录，供后续主进程模块使用。
 * @param root 便携数据目录的实际路径。
 * @returns 无返回值。
 */
export function setPortableDataRoot(root: string): void {
  portableDataRoot = root
}

/**
 * 按显式配置、便携目录、用户主目录的顺序获取 ZTools 数据根目录。
 *
 * @param options 数据目录解析选项。
 * @returns ZTools 数据根目录绝对路径。
 */
export function getZToolsRoot(options: AppDataPathOptions = {}): string {
  return (
    options.dataRoot ||
    process.env.ZTOOLS_DATA_ROOT ||
    portableDataRoot ||
    path.join(options.homeDir || os.homedir(), '.ztools')
  )
}

export function getLmdbRoot(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'lmdb')
}

export function getDeviceLmdbPath(options: AppDataPathOptions = {}): string {
  return path.join(getLmdbRoot(options), 'device')
}

export function getAccountsRoot(options: AppDataPathOptions = {}): string {
  return path.join(getLmdbRoot(options), 'accounts')
}

export function getDefaultAccountLmdbPath(options: AppDataPathOptions = {}): string {
  return path.join(getAccountsRoot(options), 'default')
}

export function getPluginsPath(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'plugins')
}

/**
 * 获取插件数据目录的根容器（存放所有插件的专属数据目录）。
 *
 * @param options 数据目录解析选项
 * @returns 插件数据根目录绝对路径
 */
export function getPluginDataRoot(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'plugins-data')
}

/**
 * 获取指定插件的专属数据目录（`ztools.getPath('pluginData')` 指向的目录）。
 * 该目录随插件卸载且勾选「同时删除插件数据」时一并删除，禁止存放插件实体。
 *
 * @param pluginName 插件名，用作数据根下的子目录名
 * @param options 数据目录解析选项
 * @returns 插件数据目录绝对路径
 * @throws 插件名不合法（空、`.`、`..`、含分隔符或绝对路径）时抛出异常，避免目录穿越
 */
export function getPluginDataPath(pluginName: string, options: AppDataPathOptions = {}): string {
  assertSafePluginArtifactPart(pluginName, '插件名称')
  return path.join(getPluginDataRoot(options), pluginName)
}

export function getAvatarPath(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'avatar')
}

export function getClipboardPath(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'clipboard')
}

export function getExtendsPath(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'extends')
}

export function getTempPath(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'temp')
}

export function getLogsPath(options: AppDataPathOptions = {}): string {
  return path.join(getZToolsRoot(options), 'logs')
}

/**
 * 获取旧版数据目录，便携模式下停用宿主机旧数据来源。
 * @param options 数据目录解析选项。
 * @returns 旧版数据目录路径，或表示停用导入的 null。
 */
export function getLegacyUserDataPath(options: AppDataPathOptions = {}): string | null {
  if (portableDataRoot) return null
  return options.legacyUserDataPath || getDefaultLegacyUserDataPath(options)
}

/**
 * 获取旧版 LMDB 数据库位置。
 * @param options 数据目录解析选项。
 * @returns 旧版 LMDB 路径，或表示停用导入的 null。
 */
export function getLegacyLmdbPath(options: AppDataPathOptions = {}): string | null {
  const legacyUserDataPath = getLegacyUserDataPath(options)
  return legacyUserDataPath ? path.join(legacyUserDataPath, 'lmdb') : null
}

export function getZToolsDataLayout(options: AppDataPathOptions = {}): ZToolsDataLayout {
  return {
    root: getZToolsRoot(options),
    lmdbRoot: getLmdbRoot(options),
    deviceLmdbPath: getDeviceLmdbPath(options),
    accountsRoot: getAccountsRoot(options),
    defaultAccountLmdbPath: getDefaultAccountLmdbPath(options),
    pluginsPath: getPluginsPath(options),
    avatarPath: getAvatarPath(options),
    clipboardPath: getClipboardPath(options),
    extendsPath: getExtendsPath(options),
    tempPath: getTempPath(options),
    logsPath: getLogsPath(options),
    legacyLmdbPath: getLegacyLmdbPath(options),
    legacyUserDataPath: getLegacyUserDataPath(options)
  }
}

export function hasZToolsRoot(options: AppDataPathOptions = {}): boolean {
  return fs.existsSync(getZToolsRoot(options))
}

/**
 * 检查当前模式是否有可供检测的旧版 LMDB 目录。
 * @param options 数据目录解析选项。
 * @returns 允许导入且旧版 LMDB 路径存在时返回 true。
 */
export function hasLegacyLmdb(options: AppDataPathOptions = {}): boolean {
  const legacyLmdbPath = getLegacyLmdbPath(options)
  return legacyLmdbPath !== null && fs.existsSync(legacyLmdbPath)
}

export function ensure3Layout(options: AppDataPathOptions = {}): ZToolsDataLayout {
  const layout = getZToolsDataLayout(options)
  fs.mkdirSync(layout.deviceLmdbPath, { recursive: true })
  fs.mkdirSync(layout.defaultAccountLmdbPath, { recursive: true })
  fs.mkdirSync(layout.pluginsPath, { recursive: true })
  fs.mkdirSync(layout.avatarPath, { recursive: true })
  fs.mkdirSync(layout.clipboardPath, { recursive: true })
  fs.mkdirSync(layout.extendsPath, { recursive: true })
  fs.mkdirSync(layout.tempPath, { recursive: true })
  fs.mkdirSync(layout.logsPath, { recursive: true })
  return layout
}

function getDefaultLegacyUserDataPath(options: AppDataPathOptions): string {
  if (process.env.ZTOOLS_LEGACY_USER_DATA_PATH) {
    return process.env.ZTOOLS_LEGACY_USER_DATA_PATH
  }
  try {
    const userData = app?.getPath?.('userData')
    if (userData) return userData
  } catch {
    // fall back to the production macOS path below
  }

  if (process.platform === 'darwin') {
    return path.join(options.homeDir || os.homedir(), 'Library', 'Application Support', 'ZTools')
  }
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(options.homeDir || os.homedir(), 'AppData', 'Roaming'),
      'ZTools'
    )
  }
  return path.join(options.homeDir || os.homedir(), '.config', 'ZTools')
}
