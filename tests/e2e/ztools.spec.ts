import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')

/**
 * 从设置插件菜单验证波纹的按压、释放和连续点击，并最终打开关于页。
 * @param settingsPage 设置插件 WebContentsView 对应的页面
 * @returns 菜单交互验证完成后结束的 Promise
 */
async function checkMenuRipple(settingsPage: Page): Promise<void> {
  await settingsPage.emulateMedia({ reducedMotion: 'no-preference' })
  const about = settingsPage.locator('.menu-item').filter({ hasText: '关于' })
  const ripple = about.locator('.menu-ripple')
  await about.scrollIntoViewIfNeeded()
  const bounds = (await about.boundingBox())!
  const y = bounds.y + bounds.height / 2

  // 从左边缘按住，等圆扩满后再移出松手，覆盖独立于导航的反馈路径。
  await settingsPage.mouse.move(bounds.x + 4, y)
  await settingsPage.mouse.down()
  await expect(ripple).toHaveCount(1)
  const circle = await ripple.evaluate(async (layer) => {
    const style = getComputedStyle(layer, '::before')
    const hasAnimation = style.animationName !== 'none'
    await Promise.all(layer.getAnimations({ subtree: true }).map((animation) => animation.finished))
    const radius = parseFloat(style.width) / 2
    return { hasAnimation, x: parseFloat(style.left) + radius, radius }
  })
  expect(circle.hasAnimation).toBe(true)
  expect(circle.x).toBeCloseTo(4, 0)
  expect(circle.radius).toBeGreaterThanOrEqual(bounds.width - 4)
  await expect(about).not.toHaveClass(/(?:^|\s)active(?:\s|$)/)
  await settingsPage.mouse.move(bounds.x + bounds.width + 10, y)
  await settingsPage.mouse.up()
  await expect(ripple).toHaveCount(0)
  await expect(about).not.toHaveClass(/(?:^|\s)active(?:\s|$)/)

  // 从右侧快速连点，页面可立即切换，释放后的所有波纹都应退出。
  await settingsPage.mouse.dblclick(bounds.x + bounds.width - 4, y)
  await expect(about).toHaveClass(/(?:^|\s)active(?:\s|$)/)
  await expect(ripple).toHaveCount(0)

  // 减少动态效果模式下，按住当前菜单也不应创建动画层。
  await settingsPage.emulateMedia({ reducedMotion: 'reduce' })
  await settingsPage.mouse.down()
  await expect(ripple).toHaveCount(0)
  await settingsPage.mouse.up()
}

test('可以启动主窗口、打开内置设置插件并截图', async ({}, testInfo) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-playwright-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const searchScreenshotPath = testInfo.outputPath('search-window.png')
  const settingsPluginScreenshotPath = testInfo.outputPath('settings-plugin.png')
  let electronApp: ElectronApplication | null = null

  await fs.mkdir(legacyRoot, { recursive: true })

  try {
    // 使用完全隔离的数据目录启动真实 Electron 主进程。
    electronApp = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] =>
            Boolean(entry[1])
          )
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })

    const page = await electronApp.firstWindow()
    const searchInput = page.locator('.search-input')

    // 等待 Vue 完成挂载，并确认测试模式确实展示了主窗口。
    await expect(searchInput).toBeVisible()
    const isVisible = await electronApp.evaluate(async ({ BrowserWindow }) => {
      // 为 Electron 34 的 Node inspector 保留待完成的求值，直到主进程进入下一轮事件循环。
      await new Promise<void>((resolve) => setImmediate(resolve))
      return BrowserWindow.getAllWindows().some((window) => window.isVisible())
    })
    expect(isVisible).toBe(true)

    // 通过 Playwright Locator 驱动真实输入事件并校验渲染状态。
    await searchInput.fill('ZTools E2E 可行性验证')
    await expect(searchInput).toHaveValue('ZTools E2E 可行性验证')

    const searchScreenshot = await page.screenshot({ path: searchScreenshotPath })
    await testInfo.attach('search-window', {
      body: searchScreenshot,
      contentType: 'image/png'
    })

    // 搜索并点击内置设置指令，验证插件 WebContentsView 能被真实启动。
    await searchInput.fill('通用设置')
    const settingsResult = page
      .locator('.app-item, .list-item')
      .filter({ hasText: '通用设置' })
      .first()
    await expect(settingsResult).toBeVisible()
    await settingsResult.click()

    await expect
      .poll(
        () =>
          electronApp!.evaluate(async ({ webContents }) => {
            const pluginContents = webContents
              .getAllWebContents()
              .find((contents) => contents.getURL().startsWith('http://127.0.0.1:15177'))
            if (!pluginContents || pluginContents.isLoading()) return ''
            return pluginContents.executeJavaScript('document.body.innerText')
          }),
        { timeout: 15_000 }
      )
      .toContain('开机自动启动')

    // 单独截取设置插件视图，确认 WebContentsView 本身存在可见内容。
    const settingsPluginBase64 = await electronApp.evaluate(async ({ webContents }) => {
      const pluginContents = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith('http://127.0.0.1:15177'))
      if (!pluginContents) throw new Error('未找到设置插件 WebContentsView')
      return (await pluginContents.capturePage()).toPNG().toString('base64')
    })
    const settingsPluginScreenshot = Buffer.from(settingsPluginBase64, 'base64')
    await fs.writeFile(settingsPluginScreenshotPath, settingsPluginScreenshot)
    await testInfo.attach('settings-plugin', {
      body: settingsPluginScreenshot,
      contentType: 'image/png'
    })

    // 在插件自身的页面发送真实鼠标事件，并核对切换后关于页的正文。
    const settingsPage = page
      .context()
      .pages()
      .find((target) => target.url().startsWith('http://127.0.0.1:15177'))
    if (!settingsPage) throw new Error('未找到设置插件 WebContentsView')
    await checkMenuRipple(settingsPage)
    const runtimeElectronVersion = await electronApp.evaluate(() => process.versions.electron)
    await expect(settingsPage.locator('.about-techs .tech-tag').first()).toHaveText(
      `Electron ${runtimeElectronVersion}`
    )
  } finally {
    // 无论断言是否成功，都关闭测试实例并清理明确创建的临时数据目录。
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
