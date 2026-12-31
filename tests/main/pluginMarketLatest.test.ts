import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockRequestPluginMarket = vi.hoisted(() => vi.fn())
const mockHttpGet = vi.hoisted(() => vi.fn())

vi.mock('../../src/main/api/renderer/pluginMarketConfig', () => ({
  PluginMarketAuthRequiredError: class PluginMarketAuthRequiredError extends Error {},
  PluginMarketAuthMode: { OPTIONAL: 'optional', REQUIRED: 'required' },
  getPluginMarketApiBase: () => 'https://z-tools.top/api/market',
  requestPluginMarket: mockRequestPluginMarket
}))

vi.mock('../../src/main/utils/httpRequest.js', () => ({
  httpGet: mockHttpGet
}))

vi.mock('../../src/main/api/shared/database', () => ({
  default: {
    dbGet: vi.fn(),
    dbPut: vi.fn()
  }
}))

import { PluginMarketAPI } from '../../src/main/api/renderer/pluginMarket'
import databaseAPI from '../../src/main/api/shared/database'

describe('PluginMarketAPI.fetchPluginMarketPlatforms', () => {
  beforeEach(() => {
    mockRequestPluginMarket.mockReset()
  })

  it('仅展示市场有版本的平台，同时打开详情时复用请求', async () => {
    mockRequestPluginMarket.mockImplementation(async (url: string) => ({
      data: url.includes('platform=linux')
        ? { available: false, reason: 'unsupported_platform' }
        : { available: true, plugin: { name: 'demo', version: '1.0' } }
    }))
    const api = new PluginMarketAPI()
    const results = await Promise.all([
      api.fetchPluginMarketPlatforms('demo'),
      api.fetchPluginMarketPlatforms('demo')
    ])
    expect(results).toEqual([
      ['win32', 'darwin'],
      ['win32', 'darwin']
    ])
    expect(mockRequestPluginMarket).toHaveBeenCalledTimes(3)
  })

  it('网络错误或插件下架时不推断平台支持情况', async () => {
    mockRequestPluginMarket
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ data: { available: false, reason: 'not_found' } })
    const api = new PluginMarketAPI()
    await expect(api.fetchPluginMarketPlatforms('demo')).resolves.toBeNull()
    await expect(api.fetchPluginMarketPlatforms('removed')).resolves.toBeNull()
  })
})

describe('PluginMarketAPI.fetchPluginMarket', () => {
  const pingError = new Error('net::ERR_HTTP2_PING_FAILED')
  const catalog = vi.fn()

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    catalog.mockReset().mockResolvedValue({ data: { items: [] } })
    // 按地址隔离聚合请求，避免并发请求消耗预设的故障响应。
    mockHttpGet.mockReset().mockImplementation(async (url: string) => {
      if (url.includes('/plugins?limit=')) return catalog(url)
      return { data: { items: [], type: new URL(url).searchParams.get('type') } }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(databaseAPI.dbGet).mockReset()
  })

  it('warns and immediately uses cached plugins on a ping failure', async () => {
    const plugins = [{ name: 'cached', version: '1.0.0' }]
    vi.mocked(databaseAPI.dbGet).mockReturnValueOnce(plugins)
    catalog.mockRejectedValueOnce(pingError)

    await expect(new PluginMarketAPI().fetchPluginMarket()).resolves.toEqual({
      success: true,
      data: plugins
    })
    expect(catalog).toHaveBeenCalledTimes(1)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('本地缓存'), pingError)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('retries only the catalog once when a ping fails without cache', async () => {
    catalog.mockRejectedValueOnce(pingError)

    await expect(new PluginMarketAPI().fetchPluginMarket()).resolves.toMatchObject({
      success: true
    })
    expect(catalog).toHaveBeenCalledTimes(2)
    expect(catalog.mock.calls[1]).toEqual(catalog.mock.calls[0])
    expect(mockHttpGet).toHaveBeenCalledTimes(6)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('reports persistent ping failures after one retry', async () => {
    catalog.mockRejectedValue(pingError)

    await expect(new PluginMarketAPI().fetchPluginMarket()).resolves.toEqual({
      success: false,
      error: pingError.message
    })
    expect(catalog).toHaveBeenCalledTimes(2)
    expect(console.error).toHaveBeenCalledWith('[Plugins] 获取插件市场列表失败:', pingError)
  })

  it('does not retry other network errors', async () => {
    const error = new Error('net::ERR_CONNECTION_RESET')
    catalog.mockRejectedValueOnce(error)

    await expect(new PluginMarketAPI().fetchPluginMarket()).resolves.toEqual({
      success: false,
      error: error.message
    })
    expect(catalog).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith('[Plugins] 获取插件市场列表失败:', error)
  })
})

describe('PluginMarketAPI.fetchLatestPlugin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('deduplicates concurrent requests and reuses the positive cache', async () => {
    let resolveRequest: ((value: any) => void) | undefined
    mockRequestPluginMarket.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve
      })
    )
    const api = new PluginMarketAPI()

    const first = api.fetchLatestPlugin('demo', 'darwin')
    const second = api.fetchLatestPlugin('demo', 'darwin')

    expect(mockRequestPluginMarket).toHaveBeenCalledTimes(1)
    resolveRequest?.({
      status: 200,
      data: {
        available: true,
        plugin: { name: 'demo', title: 'Demo', version: '1.2.0' }
      }
    })

    await expect(first).resolves.toMatchObject({
      available: true,
      plugin: { name: 'demo', version: '1.2.0' }
    })
    await expect(second).resolves.toMatchObject({ available: true })
    await expect(api.fetchLatestPlugin('demo', 'darwin')).resolves.toMatchObject({
      available: true
    })
    expect(mockRequestPluginMarket).toHaveBeenCalledTimes(1)
  })

  it('returns a normal unavailable result for an unlisted plugin', async () => {
    mockRequestPluginMarket.mockResolvedValue({
      status: 200,
      data: { available: false, reason: 'not_found' }
    })
    const api = new PluginMarketAPI()

    await expect(api.fetchLatestPlugin('local-only', 'win32')).resolves.toEqual({
      available: false,
      reason: 'not_found'
    })
  })

  it('invalidates latest versions on catalog refresh and ignores outdated in-flight results', async () => {
    mockHttpGet.mockImplementation(async (url: string) => ({
      data: { items: [], type: new URL(url).searchParams.get('type') }
    }))
    const stale = Promise.withResolvers<{ data: unknown }>()
    mockRequestPluginMarket.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({
      data: { available: true, plugin: { name: 'demo', version: '2.0.0' } }
    })
    const api = new PluginMarketAPI()
    const olderRequest = api.fetchLatestPlugin('demo', 'darwin')

    await expect(api.fetchPluginMarket()).resolves.toMatchObject({ success: true })
    await expect(api.fetchLatestPlugin('demo', 'darwin')).resolves.toMatchObject({
      plugin: { version: '2.0.0' }
    })
    stale.resolve({ data: { available: true, plugin: { name: 'demo', version: '1.0.0' } } })
    await olderRequest

    await expect(api.fetchLatestPlugin('demo', 'darwin')).resolves.toMatchObject({
      plugin: { version: '2.0.0' }
    })
    expect(mockRequestPluginMarket).toHaveBeenCalledTimes(2)
  })
})

describe('PluginMarketAPI.fetchReleaseHistory', () => {
  beforeEach(() => vi.clearAllMocks())

  it('uses the configured market endpoint and forwards pagination', async () => {
    mockRequestPluginMarket.mockResolvedValue({
      status: 200,
      data: JSON.stringify({ name: 'demo', currentVersion: '2.0.0', items: [], nextOffset: 40 })
    })
    await expect(new PluginMarketAPI().fetchReleaseHistory(' demo ', 20)).resolves.toMatchObject({
      currentVersion: '2.0.0',
      nextOffset: 40
    })
    expect(mockRequestPluginMarket).toHaveBeenCalledWith(
      '/plugins/releases?name=demo&limit=20&offset=20'
    )
  })

  it('rejects invalid input and invalid responses', async () => {
    const api = new PluginMarketAPI()
    await expect(api.fetchReleaseHistory('')).rejects.toThrow()
    await expect(api.fetchReleaseHistory('demo', -1)).rejects.toThrow()
    expect(mockRequestPluginMarket).not.toHaveBeenCalled()
    mockRequestPluginMarket.mockResolvedValue({ status: 200, data: {} })
    await expect(api.fetchReleaseHistory('demo')).rejects.toThrow('更新日志响应无效')
  })
})
