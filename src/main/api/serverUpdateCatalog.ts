import { app } from 'electron'
import { OFFICIAL_SERVER_HTTP_URL } from '../../shared/syncServerUrl'
import { httpRequest } from '../utils/httpRequest'
import type { PlatformUpdateInfo, UpdateDownloadSource } from './platformUpdater/types'
import databaseAPI from './shared/database'
import { HOST_STORAGE_KEYS } from '../../shared/storageKeys'
import { resolveUpdateChannel, type UpdateChannel } from '../../shared/updateChannel'
import pluginDeviceAPI from './plugin/device'

export interface ServerUpdateInfo {
  available: boolean
  latestVersion: string
  releaseNotes: string
  publishedAt: number
}

interface ServerUpdateResponse {
  update: ServerUpdateInfo | null
}

interface ServerDownloadsResponse {
  version: string
  systemType: string
  sources: UpdateDownloadSource[]
}

/** 服务端未登记当前平台发布信息的告警只需输出一次，避免定时检查刷屏。 */
let warnedUnsupportedRelease = false

/**
 * 返回服务端更新目录使用的系统类型。
 * @returns 当前 Electron 运行平台与架构对应的系统类型。
 */
export function getUpdateSystemType(): string {
  if (process.platform === 'win32') return 'windows-x64-installer'
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'macos-arm64' : 'macos-x64'
  if (process.platform === 'linux') return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64'
  return `${process.platform}-${process.arch}`
}

/**
 * 根据当前应用版本和本地更新偏好选择服务端更新通道。
 * @returns 当前应使用的 stable 或 beta 通道。
 */
export function getUpdateChannel(): UpdateChannel {
  const version = app.getVersion()
  try {
    // Beta 订阅属于设备级更新偏好，自动和手动检查统一读取同一设置。
    const settings = databaseAPI.dbGet(HOST_STORAGE_KEYS.settingsGeneral)
    return resolveUpdateChannel(version, settings?.receiveBetaUpdates === true)
  } catch (error) {
    console.warn('[Updater] 读取 Beta 更新偏好失败，使用版本默认通道:', error)
    return resolveUpdateChannel(version)
  }
}

/**
 * 从官方服务端执行一次主动更新检查。
 * @returns 服务端返回的最新版本信息；没有适用版本时为 null。
 */
export async function fetchLatestServerUpdate(): Promise<ServerUpdateInfo | null> {
  const query = new URLSearchParams({
    systemType: getUpdateSystemType(),
    currentVersion: app.getVersion(),
    updateChannel: getUpdateChannel(),
    deviceId: pluginDeviceAPI.getDeviceIdPublic()
  })
  const response = await httpRequest(
    `${OFFICIAL_SERVER_HTTP_URL}/api/updates/latest?${query.toString()}`,
    {
      // 状态码 400 代表服务端未登记当前平台的发布信息，需要读取响应体区分处理。
      validateStatus: (status) => (status >= 200 && status < 300) || status === 400
    }
  )

  // 未登记平台（例如 Linux 构建）不是故障，仅表示没有可用更新，避免反复报错。
  if (response.status === 400 && (response.data as { error?: string })?.error) {
    if (!warnedUnsupportedRelease) {
      warnedUnsupportedRelease = true
      console.warn(
        `[Updater] 服务端未提供 ${getUpdateSystemType()} 的发布信息，跳过应用内更新检查: ${
          (response.data as { error?: string }).error
        }`
      )
    }
    return null
  }

  return (response.data as ServerUpdateResponse)?.update ?? null
}

/**
 * 获取指定版本在当前系统上的官方、GitHub 和人工下载入口。
 * @param version 检查更新接口返回的目标版本号。
 * @returns 当前系统可用的下载源列表。
 */
export async function fetchServerUpdateSources(version: string): Promise<UpdateDownloadSource[]> {
  const query = new URLSearchParams({
    version,
    systemType: getUpdateSystemType(),
    updateChannel: getUpdateChannel(),
    deviceId: pluginDeviceAPI.getDeviceIdPublic()
  })
  const response = await httpRequest(
    `${OFFICIAL_SERVER_HTTP_URL}/api/updates/downloads?${query.toString()}`
  )
  const data = response.data as ServerDownloadsResponse
  return Array.isArray(data?.sources) ? data.sources : []
}

/**
 * 将服务端版本信息和下载源转换为现有更新窗口使用的数据结构。
 * @param update 服务端返回的版本信息。
 * @returns 可交给平台更新器和更新窗口使用的统一信息。
 */
export async function resolvePlatformUpdateInfo(
  update: ServerUpdateInfo
): Promise<PlatformUpdateInfo> {
  const sources = await fetchServerUpdateSources(update.latestVersion)
  const directSource = sources.find((source) => source.isDirect && source.feedUrl)
  const fallbackSource = sources.find((source) => !source.isDirect) ?? sources[0]
  return {
    version: update.latestVersion,
    changelog: update.releaseNotes,
    releaseNotes: update.releaseNotes,
    downloadUrl: directSource?.downloadUrl,
    feedUrl: directSource?.feedUrl,
    releaseUrl: fallbackSource?.downloadUrl ?? directSource?.downloadUrl,
    manualDownloadRequired: !directSource,
    sources
  }
}
