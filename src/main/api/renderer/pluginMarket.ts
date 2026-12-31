import { LRUCache } from 'lru-cache'
import { httpGet } from '../../utils/httpRequest.js'
import databaseAPI from '../shared/database'
import type { PluginReleaseHistoryResult } from '../../../shared/pluginReleaseHistory'
import {
  PluginMarketAuthRequiredError,
  PluginMarketAuthMode,
  getPluginMarketApiBase,
  requestPluginMarket
} from './pluginMarketConfig'

// ━━━ Types ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** 插件市场中单个插件的描述信息（来自 ZTools 线上市场 API） */
export type PluginMarketPlugin = {
  name: string
  version: string
  title?: string
  description?: string
  logo?: string
  author?: string
  homepage?: string
  size?: number
  downloadCount?: number
  updatedAt?: number
  publishedAt?: number
  categoryId?: number | null
  categoryTitle?: string
  sourceType?: 'open_source' | 'closed_source'
  sourceLabel?: string
  [key: string]: unknown
}

/** 市场首页轮播图项 */
type PluginMarketBannerItem = {
  /** 轮播图图片 URL */
  image: string
  /** 点击跳转链接 */
  url?: string
}

/** 分类详情页的布局区域配置 */
type PluginMarketCategoryLayoutSection = {
  /** 区域类型：list / fixed / random */
  type: string
  /** 支持模板字符串如 '${title}系列，共${count}个工具' */
  title?: string
  count?: number
  plugins?: string[]
}

/** 插件市场分类（构建后的视图数据） */
type PluginMarketStorefrontCategory = {
  key: string
  title: string
  description?: string
  icon?: string
  /** 该分类下的插件对象列表（已按平台过滤） */
  plugins: PluginMarketPlugin[]
}

/** 插件市场首页的单个布局区域（联合类型） */
type PluginMarketStorefrontSection =
  | {
      type: 'banner'
      key: string
      items: PluginMarketBannerItem[]
      height?: number
    }
  | {
      type: 'navigation'
      key: string
      title?: string
      categories: Array<{
        key: string
        title: string
        description?: string
        icon?: string
        showDescription: boolean
        pluginCount?: number
      }>
    }
  | {
      type: 'fixed' | 'random'
      key: string
      title?: string
      plugins: PluginMarketPlugin[]
    }

/** 插件市场完整的首页视图数据 */
type PluginMarketStorefront = {
  /** 首页布局区域列表（按顺序渲染） */
  sections: PluginMarketStorefrontSection[]
  /** 所有分类的详细信息，以 key 为索引 */
  categories: Record<string, PluginMarketStorefrontCategory>
  /** 各分类详情页的布局配置 */
  categoryLayouts: Record<string, PluginMarketCategoryLayoutSection[]>
}

type MarketBannerResponse = {
  title?: string
  imageUrl?: string
  linkUrl?: string
}

type MarketCategoryResponse = {
  id?: number
  title?: string
  description?: string
  logo?: string
  plugins?: PluginMarketPlugin[]
}

type MarketPluginsResponse = {
  banners?: MarketBannerResponse[]
  categories?: MarketCategoryResponse[]
  latest?: PluginMarketPlugin[]
}

type PluginMarketTag = {
  id: number
  name: string
  description: string
  logo: string
  plugins: PluginMarketPlugin[]
}

type PluginMarketRankingType = 'popular' | 'recent'

type PluginMarketRankingResponse = {
  type?: PluginMarketRankingType
  items?: PluginMarketPlugin[]
}

type PluginMarketRankings = Record<PluginMarketRankingType, PluginMarketPlugin[]>

type PluginMarketCommentItem = {
  id: number
  pluginName: string
  uid: string
  nickname: string
  avatarUrl?: string
  parentId?: number | null
  parent?: PluginMarketCommentParent | null
  content: string
  likeCount: number
  liked: boolean
  deleted?: boolean
  createdAt: number
  updatedAt: number
}

type PluginMarketCommentParent = {
  id: number
  uid: string
  nickname: string
  avatarUrl?: string
  content: string
  deleted: boolean
  createdAt: number
}

type PluginMarketCommentPage = {
  items: PluginMarketCommentItem[]
  page: {
    page: number
    pageSize: number
    total: number
  }
}

/** fetchPluginMarket 的返回结果 */
export type PluginMarketResult = {
  success: boolean
  /** 全量插件列表（原始数据，未按平台过滤） */
  data?: PluginMarketPlugin[]
  /** 构建好的首页视图数据（平台已过滤） */
  storefront?: PluginMarketStorefront
  error?: string
}

export type PluginMarketLatestResult = {
  available: boolean
  reason?: 'not_found' | 'unsupported_platform'
  plugin?: PluginMarketPlugin
}

type PluginMarketLatestResponse = {
  available?: boolean
  reason?: 'not_found' | 'unsupported_platform'
  plugin?: PluginMarketPlugin
}

// ━━━ Constants ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** storefront 视图数据在 LMDB 中的缓存键 */
const PLUGIN_MARKET_STOREFRONT_CACHE_KEY = 'plugin-market-storefront'
/** storefront 指纹在 LMDB 中的缓存键，用于判断缓存是否失效 */
const PLUGIN_MARKET_STOREFRONT_FINGERPRINT_CACHE_KEY = 'plugin-market-storefront-fingerprint'
const PLUGIN_MARKET_RECOMMEND_LIMIT = 12
const PLUGIN_MARKET_RANKING_LIMIT = 50
const PLUGIN_MARKET_LATEST_CACHE_MS = 5 * 60 * 1000
const PLUGIN_MARKET_LATEST_UNAVAILABLE_CACHE_MS = 60 * 1000

// ━━━ PluginMarketAPI ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * 插件市场 API。
 * 负责从 ZTools 线上市场获取插件列表、缓存管理和首页 storefront 视图数据构建。
 */
export class PluginMarketAPI {
  private latestPluginCache = new LRUCache<string, PluginMarketLatestResult>({ max: 512 })
  private latestPluginRequests = new Map<string, Promise<PluginMarketLatestResult>>()

  /**
   * 获取插件市场列表。
   * 缓存策略：
   * 1. 优先请求线上聚合 API
   * 2. 网络失败时降级使用本地缓存，聚合请求遇到 HTTP/2 PING 失败且无缓存时重试一次
   * @returns 插件列表和可选的 storefront 视图数据
   */
  public async fetchPluginMarket(): Promise<PluginMarketResult> {
    // 刷新目录时失效逐项版本，旧请求仍可完成，但不能回填刷新前的缓存。
    this.latestPluginCache.clear()
    this.latestPluginRequests.clear()

    const getCachedResult = (): PluginMarketResult | null => {
      const cachedData = databaseAPI.dbGet('plugin-market-data')
      if (!Array.isArray(cachedData)) {
        return null
      }

      this.syncInstalledPluginSourceTypes(cachedData)

      const storefrontFingerprint = databaseAPI.dbGet(
        PLUGIN_MARKET_STOREFRONT_FINGERPRINT_CACHE_KEY
      )
      const cachedStorefront = databaseAPI.dbGet(PLUGIN_MARKET_STOREFRONT_CACHE_KEY)
      const currentFingerprint = this.getPluginMarketFingerprint(cachedData)
      const storefront =
        storefrontFingerprint === currentFingerprint && cachedStorefront
          ? cachedStorefront
          : undefined

      return {
        success: true,
        data: cachedData,
        ...(storefront ? { storefront } : {})
      }
    }

    let pingFallback: PluginMarketResult | null = null
    try {
      const marketApiBase = getPluginMarketApiBase()
      const timestamp = Date.now()
      const platform = process.platform
      const marketUrl = `${marketApiBase}/plugins?limit=${PLUGIN_MARKET_RECOMMEND_LIMIT}&platform=${encodeURIComponent(platform)}&t=${timestamp}`

      console.log('[Plugins] 从 ZTools 插件市场获取列表...', marketApiBase)

      const [marketResponse, recommendations, popularRanking, recentRanking, tags] =
        await Promise.all([
          httpGet(marketUrl).catch((error: unknown) => {
            if (!(error instanceof Error) || error.message !== 'net::ERR_HTTP2_PING_FAILED') {
              throw error
            }

            // 有缓存时让 Promise.all 立即结束，无需等待推荐、排行和标签请求。
            try {
              pingFallback = getCachedResult()
            } catch {
              // 缓存读取失败也允许重试聚合请求。
            }
            if (pingFallback) throw error
            return httpGet(marketUrl)
          }),
          this.fetchPluginMarketRecommendations(PLUGIN_MARKET_RECOMMEND_LIMIT).catch((error) => {
            console.warn('[Plugins] 获取推荐插件失败，将仅使用市场聚合数据:', error)
            return []
          }),
          this.fetchPluginMarketRanking('popular', platform).catch((error) => {
            console.warn('[Plugins] 获取最受欢迎排行榜失败:', error)
            return []
          }),
          this.fetchPluginMarketRanking('recent', platform).catch((error) => {
            console.warn('[Plugins] 获取最近更新排行榜失败:', error)
            return []
          }),
          this.fetchPluginMarketTags(platform).catch((error) => {
            console.warn('[Plugins] 获取市场标签失败:', error)
            return []
          })
        ])

      const marketData = this.parseMarketPluginsResponse(marketResponse.data)
      const rankings: PluginMarketRankings = {
        popular: popularRanking,
        recent: recentRanking
      }
      const plugins = this.collectPlugins(marketData, rankings, tags)
      this.syncInstalledPluginSourceTypes(plugins)
      const storefront = this.buildPluginMarketStorefront(marketData, recommendations, rankings)
      const pluginMarketFingerprint = this.getPluginMarketFingerprint(plugins)

      databaseAPI.dbPut('plugin-market-version', String(timestamp))
      databaseAPI.dbPut('plugin-market-data', plugins)
      databaseAPI.dbPut(PLUGIN_MARKET_STOREFRONT_CACHE_KEY, storefront)
      databaseAPI.dbPut(PLUGIN_MARKET_STOREFRONT_FINGERPRINT_CACHE_KEY, pluginMarketFingerprint)

      // 标签入口以在线显示状态为准，避免离线缓存继续显示已关闭的标签。
      return {
        success: true,
        data: plugins,
        storefront: this.addTagsToStorefront(storefront, tags)
      }
    } catch (error: unknown) {
      if (pingFallback) {
        console.warn('[Plugins] 获取插件市场列表失败，降级使用本地缓存:', error)
        return pingFallback
      }
      console.error('[Plugins] 获取插件市场列表失败:', error)
      try {
        const cachedResult = getCachedResult()
        if (cachedResult) {
          console.log('[Plugins] 获取失败，降级使用本地缓存')
          return cachedResult
        }
      } catch {
        // ignore
      }
      return { success: false, error: error instanceof Error ? error.message : '获取失败' }
    }
  }

  /**
   * 按市场实际发布情况查询详情页的桌面平台列表。
   * @param name 插件唯一名称。
   * @returns 可下载的系统列表，无法确认完整列表时返回 null。
   */
  public async fetchPluginMarketPlatforms(name: string): Promise<string[] | null> {
    if (typeof name !== 'string' || !name.trim()) return null

    // 市场摘要没有平台清单。仅详情页按需查询，复用版本检查的请求合并和缓存。
    const platforms = ['win32', 'darwin', 'linux'] as const
    try {
      const results = await Promise.all(
        platforms.map((platform) => this.fetchLatestPlugin(name, platform))
      )
      // 不把接口异常、缺少字段或下架误报成平台不兼容。
      if (results.some((result) => !result.available && result.reason !== 'unsupported_platform')) {
        return null
      }
      return platforms.filter((_, index) => results[index].available)
    } catch {
      return null
    }
  }

  /**
   * 获取单个插件在当前平台可用的市场最新版本，并合并并发请求及短期缓存结果。
   * @param pluginName 插件唯一名称
   * @param platform 目标运行平台
   * @returns 市场可用状态和最新插件元数据
   * @throws 当插件名无效或市场请求失败时抛出错误
   */
  public async fetchLatestPlugin(
    pluginName: string,
    platform = process.platform
  ): Promise<PluginMarketLatestResult> {
    const normalizedName = pluginName.trim()
    if (!normalizedName) {
      throw new Error('插件名称不能为空')
    }

    const cacheKey = `${platform}:${normalizedName}`
    const cached = this.latestPluginCache.get(cacheKey)
    if (cached) return cached

    const pending = this.latestPluginRequests.get(cacheKey)
    if (pending) return pending

    // 同一插件的同时检查共享一次网络请求，避免频繁切换视图造成重复查询。
    const request = this.loadLatestPlugin(normalizedName, platform).then((result) => {
      const ttl = result.available
        ? PLUGIN_MARKET_LATEST_CACHE_MS
        : PLUGIN_MARKET_LATEST_UNAVAILABLE_CACHE_MS
      if (this.latestPluginRequests.get(cacheKey) === request) {
        this.latestPluginCache.set(cacheKey, result, { ttl })
      }
      return result
    })
    this.latestPluginRequests.set(cacheKey, request)
    try {
      return await request
    } finally {
      if (this.latestPluginRequests.get(cacheKey) === request) {
        this.latestPluginRequests.delete(cacheKey)
      }
    }
  }

  /**
   * 请求服务端的单插件最新版本接口并校验响应结构。
   * @param pluginName 插件唯一名称
   * @param platform 目标运行平台
   * @returns 服务端返回的市场可用状态和插件元数据
   * @throws 当响应声明可用却缺少有效插件信息时抛出错误
   */
  private async loadLatestPlugin(
    pluginName: string,
    platform: string
  ): Promise<PluginMarketLatestResult> {
    const query = new URLSearchParams({ name: pluginName })
    if (platform) query.set('platform', platform)

    const response = await requestPluginMarket(`/plugins/latest?${query.toString()}`)
    const data = (
      typeof response.data === 'string' ? JSON.parse(response.data) : response.data
    ) as PluginMarketLatestResponse
    if (!data?.available) {
      return { available: false, reason: data?.reason }
    }
    if (!data.plugin?.name || !data.plugin.version) {
      throw new Error('市场最新版本响应无效')
    }
    return { available: true, plugin: data.plugin }
  }

  /**
   * 获取已发布的插件版本日志，沿用市场地址及本地开发覆盖配置。
   * @param pluginName 插件唯一名称。
   * @param offset 已读取的版本条数。
   * @returns 已发布版本日志和上游缓存状态。
   * @throws 网络失败或响应格式无效时抛出错误。
   */
  public async fetchReleaseHistory(
    pluginName: string,
    offset = 0
  ): Promise<PluginReleaseHistoryResult> {
    if (typeof pluginName !== 'string' || !pluginName.trim()) {
      throw new Error('插件名称不能为空')
    }
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的日志分页')
    const query = new URLSearchParams({
      name: pluginName.trim(),
      limit: '20',
      offset: String(offset)
    })
    const response = await requestPluginMarket(`/plugins/releases?${query}`)
    const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
    if (!data || !Array.isArray(data.items) || typeof data.currentVersion !== 'string') {
      throw new Error('更新日志响应无效')
    }
    return data as PluginReleaseHistoryResult
  }

  public async fetchPluginMarketRecommendations(
    limit = PLUGIN_MARKET_RECOMMEND_LIMIT
  ): Promise<PluginMarketPlugin[]> {
    const marketApiBase = getPluginMarketApiBase()
    const timestamp = Date.now()
    const platform = process.platform
    const response = await httpGet(
      `${marketApiBase}/plugins/recommendations?limit=${limit}&platform=${encodeURIComponent(platform)}&t=${timestamp}`
    )
    const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
    const items = Array.isArray(data?.items) ? data.items : []
    return items.filter((plugin: PluginMarketPlugin) => !!plugin?.name)
  }

  /**
   * 一次获取所有启用的标签和当前平台可用的有序插件。
   * @param platform 当前运行平台。
   * @returns 标签和各标签下的插件列表。
   * @throws 请求失败或响应格式无效时抛出错误。
   */
  private async fetchPluginMarketTags(platform: string): Promise<PluginMarketTag[]> {
    // 由 Electron 解压 gzip 响应，服务端返回普通 JSON 时沿用同一解析流程。
    const query = new URLSearchParams({ platform })
    const response = await httpGet(`${getPluginMarketApiBase()}/plugin-tags?${query}`, {
      headers: { 'Accept-Encoding': 'gzip' }
    })
    const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
    if (!Array.isArray(data?.items)) throw new Error('市场标签响应无效')
    return (data.items as PluginMarketTag[]).filter(
      (tag) => Number.isSafeInteger(tag?.id) && !!tag?.name && Array.isArray(tag.plugins)
    )
  }

  /**
   * 获取指定类型的插件排行榜，并校验服务端响应与请求类型一致。
   * @param type 排行榜类型。
   * @param platform 目标运行平台。
   * @returns 排行榜中的有效插件列表，最多五十项。
   * @throws 当请求失败或响应类型无效时抛出错误。
   */
  private async fetchPluginMarketRanking(
    type: PluginMarketRankingType,
    platform: string
  ): Promise<PluginMarketPlugin[]> {
    const query = new URLSearchParams({
      type,
      platform,
      t: String(Date.now())
    })
    const response = await httpGet(
      `${getPluginMarketApiBase()}/plugins/rankings?${query.toString()}`
    )
    const data = (
      typeof response.data === 'string' ? JSON.parse(response.data) : response.data
    ) as PluginMarketRankingResponse
    if (data?.type !== type || !Array.isArray(data.items)) {
      throw new Error(`插件排行榜响应无效: ${type}`)
    }
    return data.items
      .filter((plugin: PluginMarketPlugin) => !!plugin?.name)
      .slice(0, PLUGIN_MARKET_RANKING_LIMIT)
  }

  /**
   * 获取插件评论列表，并可让服务端返回包含指定评论的分页。
   * @param pluginName 插件唯一名称。
   * @param page 请求页码。
   * @param pageSize 每页数量。
   * @param anchorId 需要定位的评论标识；不定位时传 0。
   * @returns 评论列表请求结果。
   */
  public async fetchComments(
    pluginName: string,
    page = 1,
    pageSize = 20,
    anchorId = 0
  ): Promise<{
    success: boolean
    data?: PluginMarketCommentPage
    error?: string
    authRequired?: boolean
  }> {
    try {
      const query = new URLSearchParams({
        pluginName,
        page: String(page),
        pageSize: String(pageSize)
      })
      if (anchorId > 0) query.set('anchorId', String(anchorId))
      const response = await requestPluginMarket(`/plugins/comments?${query.toString()}`)
      return { success: true, data: this.parseCommentPage(response.data) }
    } catch (error: unknown) {
      return this.commentError(error, '评论加载失败')
    }
  }

  public async createComment(input: {
    pluginName: string
    content: string
    parentId?: number | null
  }): Promise<{
    success: boolean
    data?: PluginMarketCommentItem
    error?: string
    authRequired?: boolean
  }> {
    try {
      const response = await requestPluginMarket(
        '/plugins/comments',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input)
        },
        PluginMarketAuthMode.REQUIRED
      )
      return { success: true, data: this.parseCommentItem(response.data) }
    } catch (error: unknown) {
      return this.commentError(error, '评论发布失败')
    }
  }

  public async toggleCommentLike(commentId: number): Promise<{
    success: boolean
    data?: { liked: boolean; likeCount: number }
    error?: string
    authRequired?: boolean
  }> {
    try {
      const response = await requestPluginMarket(
        `/plugins/comments/${commentId}/like`,
        {
          method: 'POST'
        },
        PluginMarketAuthMode.REQUIRED
      )
      const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
      return {
        success: true,
        data: {
          liked: Boolean(data?.liked),
          likeCount: Number(data?.likeCount || 0)
        }
      }
    } catch (error: unknown) {
      return this.commentError(error, '操作失败')
    }
  }

  public async deleteComment(
    commentId: number
  ): Promise<{ success: boolean; error?: string; authRequired?: boolean }> {
    try {
      await requestPluginMarket(
        `/plugins/comments/${commentId}`,
        {
          method: 'DELETE'
        },
        PluginMarketAuthMode.REQUIRED
      )
      return { success: true }
    } catch (error: unknown) {
      return this.commentError(error, '删除失败')
    }
  }

  /**
   * 生成插件列表的指纹字符串。
   * 用于判断缓存的 storefront 是否需要重新构建（插件名称/版本/平台变化时失效）。
   * @param plugins - 全量插件列表
   * @returns 排序后的指纹字符串
   */
  private getPluginMarketFingerprint(plugins: PluginMarketPlugin[]): string {
    return plugins
      .map((plugin) => `${plugin?.name || ''}:${plugin?.version || ''}`)
      .sort()
      .join('|')
  }

  private parseMarketPluginsResponse(value: unknown): MarketPluginsResponse {
    const data = typeof value === 'string' ? JSON.parse(value) : value
    return data && typeof data === 'object' ? (data as MarketPluginsResponse) : {}
  }

  /**
   * 用市场返回的权威来源类型补齐旧安装记录。
   * 早期版本的本地插件注册表没有 sourceType，刷新市场后即可恢复闭源插件的限制。
   */
  private syncInstalledPluginSourceTypes(plugins: PluginMarketPlugin[]): void {
    const installed = databaseAPI.dbGet('plugins')
    if (!Array.isArray(installed) || !Array.isArray(plugins)) return

    const sourceTypes = new Map(
      plugins
        .filter(
          (plugin) =>
            typeof plugin?.name === 'string' &&
            plugin.name.trim() &&
            (plugin.sourceType === 'open_source' || plugin.sourceType === 'closed_source')
        )
        .map((plugin) => [plugin.name, plugin.sourceType as 'open_source' | 'closed_source'])
    )
    let changed = false
    const next = installed.map((plugin: any) => {
      if (!plugin || plugin.isDevelopment === true || typeof plugin.name !== 'string') {
        return plugin
      }
      const sourceType = sourceTypes.get(plugin.name)
      if (!sourceType || plugin.sourceType === sourceType) return plugin
      changed = true
      return { ...plugin, sourceType }
    })

    if (changed) databaseAPI.dbPut('plugins', next)
  }

  private parseCommentPage(value: unknown): PluginMarketCommentPage {
    const data = typeof value === 'string' ? JSON.parse(value) : value
    const page = (data as PluginMarketCommentPage)?.page || { page: 1, pageSize: 20, total: 0 }
    const items = Array.isArray((data as PluginMarketCommentPage)?.items)
      ? (data as PluginMarketCommentPage).items.map((item) => this.parseCommentItem(item))
      : []
    return { items, page }
  }

  private parseCommentItem(value: unknown): PluginMarketCommentItem {
    const item = (typeof value === 'string' ? JSON.parse(value) : value) as PluginMarketCommentItem
    return {
      id: Number(item?.id || 0),
      pluginName: String(item?.pluginName || ''),
      uid: String(item?.uid || ''),
      nickname: String(item?.nickname || ''),
      avatarUrl: String(item?.avatarUrl || ''),
      parentId: item?.parentId == null ? null : Number(item.parentId),
      parent: item?.parent ? this.parseCommentParent(item.parent) : null,
      content: String(item?.content || ''),
      likeCount: Number(item?.likeCount || 0),
      liked: Boolean(item?.liked),
      deleted: Boolean(item?.deleted),
      createdAt: Number(item?.createdAt || 0),
      updatedAt: Number(item?.updatedAt || 0)
    }
  }

  private parseCommentParent(value: unknown): PluginMarketCommentParent {
    const item = (
      typeof value === 'string' ? JSON.parse(value) : value
    ) as PluginMarketCommentParent
    return {
      id: Number(item?.id || 0),
      uid: String(item?.uid || ''),
      nickname: String(item?.nickname || ''),
      avatarUrl: String(item?.avatarUrl || ''),
      content: String(item?.content || ''),
      deleted: Boolean(item?.deleted),
      createdAt: Number(item?.createdAt || 0)
    }
  }

  private commentError(
    error: unknown,
    fallback: string
  ): { success: false; error: string; authRequired?: boolean } {
    if (error instanceof PluginMarketAuthRequiredError) {
      return { success: false, error: error.message, authRequired: true }
    }
    return { success: false, error: error instanceof Error ? error.message : fallback }
  }

  /**
   * 合并市场分类、排行榜和标签中的插件，并按插件名称去重。
   * @param marketData 市场聚合接口数据。
   * @param rankings 两类排行榜数据。
   * @param tags 当前显示的标签及插件列表。
   * @returns 可用于安装状态映射的插件列表。
   */
  private collectPlugins(
    marketData: MarketPluginsResponse,
    rankings: PluginMarketRankings,
    tags: PluginMarketTag[]
  ): PluginMarketPlugin[] {
    const byName = new Map<string, PluginMarketPlugin>()
    const pushPlugin = (plugin?: PluginMarketPlugin): void => {
      if (!plugin?.name) return
      byName.set(plugin.name, plugin)
    }

    for (const category of marketData.categories || []) {
      for (const plugin of category.plugins || []) {
        pushPlugin(plugin)
      }
    }

    for (const plugin of [...rankings.popular, ...rankings.recent]) {
      pushPlugin(plugin)
    }

    for (const tag of tags) {
      for (const plugin of tag.plugins) {
        if (plugin?.name && !byName.has(plugin.name)) pushPlugin(plugin)
      }
    }

    return [...byName.values()]
  }

  /**
   * 将当前启用的标签追加到排行榜导航，保留每个标签的插件顺序。
   * @param storefront 由市场聚合数据生成的首页布局。
   * @param tags 接口返回的可见标签。
   * @returns 包含标签入口和详情数据的首页布局。
   */
  private addTagsToStorefront(
    storefront: PluginMarketStorefront,
    tags: PluginMarketTag[]
  ): PluginMarketStorefront {
    if (!tags.length) return storefront
    const tagCategories = tags.map((tag) => ({
      key: `tag-${tag.id}`,
      title: tag.name,
      description: tag.description,
      icon: tag.logo,
      plugins: tag.plugins.filter((plugin) => !!plugin?.name)
    }))
    // 与已有分类共享详情页和卡片组件，缓存保留原始首页布局。
    return {
      ...storefront,
      categories: {
        ...storefront.categories,
        ...Object.fromEntries(tagCategories.map((tag) => [tag.key, tag]))
      },
      sections: storefront.sections.map((section) => {
        if (section.type !== 'navigation' || section.key !== 'rankings-0') return section
        return {
          ...section,
          categories: [
            ...section.categories,
            ...tagCategories.map(({ key, title, description, icon }) => ({
              key,
              title,
              description,
              icon,
              showDescription: true
            }))
          ]
        }
      })
    }
  }

  /**
   * 构建插件市场首页的 storefront 视图数据。
   * 将线上聚合 API 的 banners/categories/latest/recommendations 转换为渲染端可直接使用的首页结构。
   * @param marketData 市场聚合接口数据。
   * @param recommendations 随机推荐插件列表。
   * @param rankings 最受欢迎和最近更新排行榜数据。
   * @returns 渲染端可直接使用的市场首页和分类详情数据。
   */
  private buildPluginMarketStorefront(
    marketData: MarketPluginsResponse,
    recommendations: PluginMarketPlugin[],
    rankings: PluginMarketRankings
  ): PluginMarketStorefront {
    const categoriesList = Array.isArray(marketData.categories) ? marketData.categories : []
    const latest = Array.isArray(marketData.latest) ? marketData.latest : []

    const categories: Record<string, PluginMarketStorefrontCategory> = {}
    const navigationCategories: Array<{
      key: string
      title: string
      description?: string
      icon?: string
      showDescription: boolean
      pluginCount: number
    }> = []

    for (const category of categoriesList) {
      const key = this.categoryKey(category)
      const plugins = (category.plugins || []).filter((plugin) => !!plugin?.name)
      if (plugins.length === 0) continue

      categories[key] = {
        key,
        title: category.title || key,
        description: category.description,
        icon: category.logo,
        plugins
      }
      navigationCategories.push({
        key,
        title: category.title || key,
        description: category.description,
        icon: category.logo,
        showDescription: true,
        pluginCount: plugins.length
      })
    }

    const sections: PluginMarketStorefrontSection[] = []
    const bannerItems = (marketData.banners || [])
      .map((banner) => ({
        image: banner.imageUrl || '',
        url: banner.linkUrl || undefined
      }))
      .filter((item) => !!item.image)
    if (bannerItems.length > 0) {
      sections.push({ type: 'banner', key: 'banner-0', items: bannerItems, height: 160 })
    }

    if (navigationCategories.length > 0) {
      sections.push({
        type: 'navigation',
        key: 'navigation-0',
        title: '插件分类',
        categories: navigationCategories
      })
    }

    const rankingCategories = [
      {
        key: 'ranking-popular',
        title: '最受欢迎',
        description: '下载量最高的热门插件',
        plugins: rankings.popular
      },
      {
        key: 'ranking-recent',
        title: '最近更新',
        description: '近期发布新版本的插件',
        plugins: rankings.recent
      }
    ]
    for (const ranking of rankingCategories) {
      categories[ranking.key] = {
        key: ranking.key,
        title: ranking.title,
        description: ranking.description,
        plugins: ranking.plugins
      }
    }
    sections.push({
      type: 'navigation',
      key: 'rankings-0',
      title: '排行榜',
      categories: rankingCategories.map((ranking) => ({
        key: ranking.key,
        title: ranking.title,
        description: ranking.description,
        showDescription: true
      }))
    })

    if (latest.length > 0) {
      sections.push({
        type: 'fixed',
        key: 'latest-0',
        title: '最新发布',
        plugins: latest
      })
    }

    const randomPlugins = recommendations.filter((plugin) => !!plugin?.name)
    if (randomPlugins.length > 0) {
      sections.push({
        type: 'random',
        key: 'recommendations-0',
        title: '探索发现',
        plugins: randomPlugins
      })
    }

    return {
      sections,
      categories,
      categoryLayouts: { default: [{ type: 'list' }] }
    }
  }

  private categoryKey(category: MarketCategoryResponse): string {
    if (typeof category.id === 'number' && category.id > 0) {
      return String(category.id)
    }
    return String(category.title || 'category').trim() || 'category'
  }
}
