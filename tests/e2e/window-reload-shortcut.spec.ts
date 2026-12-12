import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'
const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME

test('刷新快捷键保留搜索状态，内嵌插件仍可接收按键', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-reload-shortcut-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined

  try {
    // 在独立数据目录启动宿主，后台运行时使用非激活窗口。
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: displayName
        ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
        : [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })

    const page = await app.firstWindow()
    const host = await app.browserWindow(page)
    const search = page.locator('.search-input')
    await expect(search).toBeVisible()
    await expect.poll(() => host.evaluate((window) => window.isVisible())).toBe(true)

    // 核对真实应用菜单中的刷新绑定、开发者工具和退出设置。
    const menu = await app.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu()?.items.flatMap(({ submenu }) => submenu?.items ?? [])
      return {
        roles: items?.map(({ role }) => role).filter(Boolean),
        quitAccelerator: items?.find(({ role }) => role === 'quit')?.accelerator
      }
    })
    expect(menu.roles).toContain('toggledevtools')
    expect(menu.roles).not.toContain('reload')
    expect(menu.roles).not.toContain('forcereload')
    if (process.platform === 'darwin') expect(menu.quitAccelerator).toBe('')

    // 使用现有查询检查按键前后是否仍为同一个搜索页面。
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    const hostTimeOrigin = await page.evaluate(() => performance.timeOrigin)
    await search.fill('通用设置')
    await page.keyboard.press(`${modifier}+r`)
    await page.keyboard.press(`${modifier}+Shift+r`)
    await expect(search).toHaveValue('通用设置')
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(hostTimeOrigin)

    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect(page.locator('.plugin-tag')).toBeVisible()
    await expect
      .poll(() =>
        app!.evaluate(async ({ webContents }, url) => {
          const settings = webContents
            .getAllWebContents()
            .find((item) => item.getURL().startsWith(url))
          if (!settings || settings.isLoading()) return ''
          return settings.executeJavaScript('document.body.innerText')
        }, settingsUrl)
      )
      .toContain('开机自动启动')

    // 将按键发送给实际挂载的 WebContentsView，验证两种组合都到达插件页面。
    const settings = await host.evaluateHandle((window, url) => {
      const view = window.contentView.children.find(
        (item): item is Electron.WebContentsView =>
          'webContents' in item &&
          (item as Electron.WebContentsView).webContents.getURL().startsWith(url)
      )
      if (!view) throw new Error('未找到内嵌设置视图')
      return view.webContents
    }, settingsUrl)
    await settings.evaluate(async (contents) => {
      await contents.executeJavaScript(`
        document.body.dataset.testReloadKeys = ''
        document.addEventListener('keydown', (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r') {
            document.body.dataset.testReloadKeys += event.shiftKey ? 'R' : 'r'
          }
        })
      `)
      const modifier = process.platform === 'darwin' ? 'meta' : 'control'
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'R', modifiers: [modifier] })
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'R', modifiers: [modifier] })
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'R', modifiers: [modifier, 'shift'] })
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'R', modifiers: [modifier, 'shift'] })
    })
    await expect
      .poll(() =>
        settings.evaluate((contents) =>
          contents.executeJavaScript('document.body.dataset.testReloadKeys')
        )
      )
      .toBe('rR')
    await expect(page.locator('.plugin-tag')).toBeVisible()
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(hostTimeOrigin)

    if (displayName) {
      // 根据实际窗口边界和焦点状态确认测试在后台屏幕上运行。
      const { bounds, focused } = await host.evaluate((window) => ({
        bounds: window.getBounds(),
        focused: window.isFocused()
      }))
      const display = await app.evaluate(
        ({ screen }, rect) => screen.getDisplayMatching(rect),
        bounds
      )
      expect(display.label).toBe(displayName)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(focused).toBe(false)
    }
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
