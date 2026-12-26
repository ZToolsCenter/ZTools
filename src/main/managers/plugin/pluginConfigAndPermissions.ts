import fsSync from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import hideWindowHtml from '../../../../resources/hideWindow.html?asset'
import { getPluginDataPrefix } from '../../../shared/pluginRuntimeNamespace'
import databaseAPI from '../../api/shared/database'
import {
  CUSTOM_INTERNAL_API_DISABLED_KEY,
  CUSTOM_INTERNAL_API_PERMISSIONS_KEY,
  CUSTOM_INTERNAL_API_PLUGIN_NAMES_KEY,
  canPluginUseInternalApi,
  isBundledInternalPlugin,
  isTrustedInternalApiPlugin,
  normalizeCustomInternalApiPluginNames,
  normalizeInternalApiDisabledPluginList,
  normalizeInternalApiPermissionsMap
} from '../../core/internalPlugins'
import lmdbInstance from '../../core/lmdb/lmdbInstance'

/**
 * 从设备插件列表查询指定路径的插件。
 * @param pluginPath 插件物理路径。
 * @returns 插件记录，无法读取时为 null。
 */
export function fetchPluginInfoFromDB(pluginPath: string): any {
  try {
    const plugins = databaseAPI.dbGet('plugins')
    if (plugins && Array.isArray(plugins)) {
      return plugins.find((p: any) => p.path === pluginPath) || null
    }
  } catch (error) {
    console.error('[Plugin] 查询插件信息失败:', error)
  }
  return null
}

/**
 * 读取插件实体目录中的清单。
 * @param pluginPath 插件物理路径。
 * @returns 解析后的插件配置。
 * @throws 读取文件或解析 JSON 失败时抛出原始错误。
 */
export function readPluginConfig(pluginPath: string): any {
  const pluginJsonPath = path.join(pluginPath, 'plugin.json')
  return JSON.parse(fsSync.readFileSync(pluginJsonPath, 'utf-8'))
}

/**
 * 判断插件是否为需要保护源码的正式闭源插件。
 * @param pluginPath 插件物理路径。
 * @returns 正式闭源插件为 true，开发模式保留调试能力。
 */
export function isClosedSourcePlugin(pluginPath: string): boolean {
  const pluginInfo = fetchPluginInfoFromDB(pluginPath)
  if (pluginInfo?.isDevelopment === true) return false
  if (pluginInfo?.sourceType === 'closed_source') return true

  // 旧注册记录可能没有 sourceType；清单只能提供更严格的限制。
  try {
    return readPluginConfig(pluginPath)?.sourceType === 'closed_source'
  } catch {
    return false
  }
}

/**
 * 读取指定 feature 的静态及动态 mainHide 配置。
 * @param pluginPath 插件物理路径。
 * @param featureCode 功能代码。
 * @returns 任一配置要求隐藏主窗口时为 true。
 */
export function isFeatureMainHide(pluginPath: string, featureCode: string): boolean {
  try {
    // 先检查清单中的静态功能，再按运行实例名称查询动态功能。
    const pluginConfig = readPluginConfig(pluginPath)
    const staticFeature = pluginConfig.features?.find((f: any) => f.code === featureCode)
    if (staticFeature?.mainHide === true) return true

    const pluginInfoFromDB = fetchPluginInfoFromDB(pluginPath)
    const effectiveName = pluginInfoFromDB?.name || pluginConfig.name
    if (effectiveName) {
      const doc = lmdbInstance.get(`${getPluginDataPrefix(effectiveName)}dynamic-features`)
      if (doc?.data) {
        const dynamicFeatures = JSON.parse(doc.data).features || []
        const dynamicFeature = dynamicFeatures.find((f: any) => f.code === featureCode)
        if (dynamicFeature?.mainHide === true) return true
      }
    }
    return false
  } catch {
    return false
  }
}

/**
 * 构建插件图标的本地文件 URL。
 * @param pluginPath 插件物理路径。
 * @param logoRelPath 清单中的相对图标路径。
 * @returns 图标 URL，没有配置时返回空字符串。
 */
export function buildPluginLogoUrl(pluginPath: string, logoRelPath?: string): string {
  return logoRelPath ? pathToFileURL(path.join(pluginPath, logoRelPath)).href : ''
}

/**
 * 根据插件类型和运行环境解析插件视图入口 URL。
 * @param pluginPath 插件文件所在目录。
 * @param pluginConfig 插件配置。
 * @param isDevelopment 是否以开发模式运行插件。
 * @returns 插件入口 URL 及无界面插件标记。
 */
export function resolvePluginUrl(
  pluginPath: string,
  pluginConfig: any,
  isDevelopment: boolean
): { pluginUrl: string; isConfigHeadless: boolean } {
  const isConfigHeadless = !pluginConfig.main

  if (isConfigHeadless) {
    console.log('[Plugin] 检测到无界面插件(Config):', pluginConfig.name)
    return { pluginUrl: pathToFileURL(hideWindowHtml).href, isConfigHeadless }
  }
  if (isDevelopment) {
    // E2E 使用独立端口，避免占用日常设置插件开发服务器的 5177 端口。
    const developmentMain =
      pluginConfig.name === 'setting' && process.env.ZTOOLS_SETTING_DEV_SERVER_URL
        ? process.env.ZTOOLS_SETTING_DEV_SERVER_URL
        : pluginConfig.development?.main
    if (developmentMain) {
      console.log('[Plugin] 开发中插件，使用 development.main:', developmentMain)
      return { pluginUrl: developmentMain, isConfigHeadless }
    }
  }
  if (pluginConfig.main.startsWith('http')) {
    console.log('[Plugin] 网络插件:', pluginConfig.main)
    return { pluginUrl: pluginConfig.main, isConfigHeadless }
  }
  return {
    pluginUrl: pathToFileURL(path.join(pluginPath, pluginConfig.main)).href,
    isConfigHeadless
  }
}

/**
 * 读取设备设置中的自定义 internal API 通道授权。
 * @returns 归一化后的插件名称到通道列表映射。
 */
export function getCustomInternalApiPermissions(): Record<string, string[]> {
  const settings = databaseAPI.dbGet('settings-general') || {}
  return normalizeInternalApiPermissionsMap(settings[CUSTOM_INTERNAL_API_PERMISSIONS_KEY])
}

/**
 * 计算主视图、分离视图或子窗口所属插件当前生效的鉴权信息。
 * @param pluginName 窗口对应的插件名。
 * @param settings 已读取的 settings-general 数据。
 * @returns 生效的完全授权、按通道授权和内置插件标记。
 */
export function resolveInternalApiAuth(
  pluginName: string,
  settings: Record<string, unknown>
): { canUseInternalApi: boolean; internalApiPermissions: string[]; isBundledInternal: boolean } {
  const customInternalApiPluginNames = normalizeCustomInternalApiPluginNames(
    settings[CUSTOM_INTERNAL_API_PLUGIN_NAMES_KEY]
  )
  const internalApiPermissions = normalizeInternalApiPermissionsMap(
    settings[CUSTOM_INTERNAL_API_PERMISSIONS_KEY]
  )
  const disabledPluginNames = normalizeInternalApiDisabledPluginList(
    settings[CUSTOM_INTERNAL_API_DISABLED_KEY]
  )

  // 宿主核心插件跳过停用判定；名单中的其他插件失去全部高级 API 权限。
  const suspended =
    !isTrustedInternalApiPlugin(pluginName) && disabledPluginNames.includes(pluginName)
  return {
    canUseInternalApi:
      !suspended && canPluginUseInternalApi(pluginName, customInternalApiPluginNames),
    internalApiPermissions: suspended ? [] : (internalApiPermissions[pluginName] ?? []),
    isBundledInternal: isBundledInternalPlugin(pluginName)
  }
}
