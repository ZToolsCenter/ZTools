import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'
const tagPath = '/api/market/plugin-tags'

test('插件市场一次加载所有可见标签，并保留每个标签的插件顺序', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-market-essentials-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const requests: Array<{ platform: string | null; encoding?: string }> = []
  const platformChecks: string[] = []
  const plugins = [
    { name: 'z-last', title: '乙插件', version: '1.0.0', downloadCount: 1 },
    { name: 'a-first', title: '甲插件', version: '1.0.0', downloadCount: 100 }
  ]
  const api = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    // 用缺少平台字段的列表模拟真实市场，只有详情页才应逐平台检查可用版本。
    if (
      url.pathname === '/api/market/plugins/latest' &&
      url.searchParams.get('name') === 'z-last'
    ) {
      const platform = url.searchParams.get('platform') ?? ''
      platformChecks.push(platform)
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(
        JSON.stringify(
          platform === 'linux'
            ? { available: false, reason: 'unsupported_platform' }
            : { available: true, plugin: plugins[0] }
        )
      )
      return
    }
    if (url.pathname !== tagPath) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ type: url.searchParams.get('type'), items: [] }))
      return
    }
    requests.push({
      platform: url.searchParams.get('platform'),
      encoding: request.headers['accept-encoding']
    })
    response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
    response.end(
      gzipSync(
        JSON.stringify({
          items: [
            { id: 1, name: '必备', description: '后台配置的常用插件', logo: '', plugins },
            {
              id: 2,
              name: '开发工具',
              description: '后台配置的开发工具',
              logo: '/custom-tag.png',
              plugins: [plugins[1]]
            },
            { id: 3, name: '写作', description: '', logo: '', plugins: [] }
          ]
        })
      )
    )
  })
  let app: ElectronApplication | undefined

  try {
    // 使用独立数据目录，市场请求通过真实主进程请求本地夹具。
    await fs.mkdir(legacyRoot)
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
    const fixtureOrigin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] =>
            Boolean(entry[1])
          )
        ),
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })
    const host = await app.firstWindow()
    await host.locator('.search-input').fill('通用设置')
    await host.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(() =>
        host
          .context()
          .pages()
          .some((page) => page.url().startsWith(settingsUrl))
      )
      .toBe(true)
    const settings = host
      .context()
      .pages()
      .find((page) => page.url().startsWith(settingsUrl))!
    await expect(settings.getByText('开机自动启动', { exact: true }).first()).toBeVisible()
    await app.evaluate(
      ({ session }, { tagPath, fixtureOrigin }) => {
        session.defaultSession.webRequest.onBeforeRequest(
          { urls: [`*://*${tagPath}*`, '*://*/api/market/plugins*'] },
          (details, callback) => {
            const url = new URL(details.url)
            callback(
              url.origin === fixtureOrigin
                ? {}
                : { redirectURL: fixtureOrigin + url.pathname + url.search }
            )
          }
        )
      },
      { tagPath, fixtureOrigin }
    )
    await settings.locator('.menu-item').filter({ hasText: '插件市场' }).click()

    // 「必备」是排行榜第二行左侧的分类卡片，尺寸与「最受欢迎」一致。
    const ranking = settings.locator('.storefront-section').filter({ hasText: '排行榜' })
    const cards = ranking.locator('.category-card')
    await expect(cards.locator('.category-title')).toHaveText([
      '最受欢迎',
      '最近更新',
      '必备',
      '开发工具',
      '写作'
    ])
    const entry = ranking.getByRole('button', { name: /^必备/ })
    await expect(entry).toBeVisible()
    await expect(entry.locator('.category-description')).toHaveText('后台配置的常用插件')
    await expect(entry.locator('img')).toHaveJSProperty('naturalWidth', 64)
    await expect(ranking.getByRole('button', { name: /^开发工具/ }).locator('img')).toHaveAttribute(
      'src',
      '/custom-tag.png'
    )
    const [popular, recent, essential] = await cards.evaluateAll((elements) =>
      elements.map((element) => {
        const { left, top, bottom, width, height } = element.getBoundingClientRect()
        return { left, top, bottom, width, height }
      })
    )
    expect(popular.top).toBe(recent.top)
    expect(essential.top).toBeGreaterThanOrEqual(popular.bottom)
    expect(essential.left).toBe(popular.left)
    expect(essential.width).toBe(popular.width)
    expect(essential.height).toBe(popular.height)

    // 标签聚合只请求一次，点击不同入口直接使用该标签的数据。
    expect(requests).toEqual([
      { platform: process.platform, encoding: expect.stringContaining('gzip') }
    ])
    await entry.click()
    await expect(settings.locator('.category-detail-content .plugin-name')).toHaveText([
      '乙插件',
      '甲插件'
    ])
    await settings.getByRole('button', { name: '返回' }).click()
    await ranking.getByRole('button', { name: /^开发工具/ }).click()
    await expect(settings.locator('.category-detail-content .plugin-name')).toHaveText(['甲插件'])
    await settings.getByRole('button', { name: '返回' }).click()
    await ranking.getByRole('button', { name: '写作' }).click()
    await expect(settings.getByText('暂无插件', { exact: true })).toBeVisible()
    expect(requests).toHaveLength(1)

    // 从分类进入详情，核对真实的设置插件鉴权和主进程平台请求。
    expect(platformChecks).toHaveLength(0)
    await settings.getByRole('button', { name: '返回' }).click()
    await entry.click()
    await settings
      .locator('.category-detail-content .plugin-name')
      .filter({ hasText: '乙插件' })
      .click()
    await expect.poll(() => [...platformChecks].sort()).toEqual(['darwin', 'linux', 'win32'])
    const platforms = settings.locator('.plugin-platforms-row')
    await expect(platforms).toContainText('市场可用平台')
    await expect(platforms).toContainText('Windows')
    await expect(platforms).toContainText('macOS')
    await expect(platforms).not.toContainText('Linux')
  } finally {
    await app?.close()
    api.closeAllConnections()
    await new Promise<void>((resolve) => api.close(() => resolve()))
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
