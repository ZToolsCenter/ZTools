import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'

test('插件市场加载时按首页和搜索布局展示骨架，响应后显示真实结果', async ({}, testInfo) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-market-skeleton-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let electronApp: ElectronApplication | undefined

  try {
    // 使用独立数据目录，通过宿主正常打开设置插件。
    await fs.mkdir(legacyRoot)
    electronApp = await electron.launch({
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
    const host = await electronApp.firstWindow()
    const input = host.locator('.search-input')
    await input.fill('通用设置')
    await host.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(() =>
        host
          .context()
          .pages()
          .some((p) => p.url().startsWith(settingsUrl))
      )
      .toBe(true)
    const settings = host
      .context()
      .pages()
      .find((p) => p.url().startsWith(settingsUrl))!
    await expect(settings.getByText('开机自动启动', { exact: true }).first()).toBeVisible()

    // 主动控制市场响应时机，使两种加载布局都能在真实插件视图中稳定观测。
    await electronApp.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('internal:fetch-plugin-market')
      ipcMain.handle('internal:fetch-plugin-market', async () => {
        await new Promise<void>((resolve) => ipcMain.once('e2e:release-market', resolve))
        return { success: true, data: [{ name: 'test-plugin', title: '配色工具', version: '1.0' }] }
      })
    })
    await settings.emulateMedia({ reducedMotion: 'no-preference' })
    await settings.locator('.menu-item').filter({ hasText: '插件市场' }).click()
    const status = settings.getByRole('status').filter({ hasText: '正在加载插件市场' })
    const banner = status.locator('.banner-stage')
    await expect(banner).toBeVisible()
    await expect(banner).toHaveCSS('background-image', /linear-gradient/)
    await expect(banner).not.toHaveCSS('animation-name', 'none')
    await expect(status.locator('.skeleton-categories .card').first()).toBeVisible()
    await expect(status.locator('.skeleton-icon').first()).not.toHaveCSS('animation-name', 'none')
    const screenshot = await electronApp.evaluate(async ({ webContents }, url) => {
      const plugin = webContents.getAllWebContents().find((item) => item.getURL().startsWith(url))!
      return (await plugin.capturePage()).toPNG().toString('base64')
    }, settingsUrl)
    const screenshotPath = testInfo.outputPath('market-skeleton.png')
    await fs.writeFile(screenshotPath, Buffer.from(screenshot, 'base64'))
    await testInfo.attach('市场首页骨架屏', { path: screenshotPath, contentType: 'image/png' })

    // 减少动态效果时，横幅仍须保留可见的静态占位底色。
    await settings.emulateMedia({ reducedMotion: 'reduce' })
    await expect(banner).toHaveCSS('animation-name', 'none')
    await expect(banner).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')

    // 搜索时保留插件卡片占位，开启减少动态效果后仍能识别加载状态。
    await expect(host.locator('.placeholder-text')).toHaveText('搜索插件市场...')
    await input.fill('配色')
    await expect(status.locator('.banner-stage')).toHaveCount(0)
    await expect(status.locator('.skeleton-categories')).toHaveCount(0)
    await expect(status.locator('.skeleton-card').first()).toBeVisible()
    await expect(status.locator('.skeleton-icon').first()).toHaveCSS('animation-name', 'none')

    // 释放市场请求后，验证真实搜索结果和空结果均会替换骨架屏。
    await electronApp.evaluate(({ ipcMain }) => ipcMain.emit('e2e:release-market'))
    await expect(settings.locator('.plugin-card')).toContainText('配色工具')
    await expect(status).toHaveCount(0)
    await input.fill('无匹配结果')
    await expect(settings.getByText('未找到匹配的插件')).toBeVisible()
  } finally {
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
