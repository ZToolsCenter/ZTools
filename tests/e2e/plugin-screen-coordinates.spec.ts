import { expect, test, _electron as electron } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const projectRoot = path.resolve(__dirname, '../..')

test('插件点坐标转换在 Electron 缺少接口时返回原坐标', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-screen-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'coordinate-fixture')
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const plugin = {
    name: 'coordinate-fixture',
    title: '坐标测试',
    version: '1.0.0',
    main: 'index.html',
    path: pluginRoot,
    features: [{ code: 'coordinates', cmds: ['坐标测试'] }]
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined

  try {
    // 使用隔离数据和测试插件，直接覆盖插件 preload 到宿主的同步 IPC。
    await fs.mkdir(legacyRoot)
    await fs.mkdir(pluginRoot)
    await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify(plugin))
    const indexPath = path.join(pluginRoot, 'index.html')
    await fs.writeFile(indexPath, '<!doctype html><main>Coordinate fixture</main>')
    app = await electron.launch({
      args: displayName
        ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
        : [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await app.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    const launched = await page.evaluate(async (fixture) => {
      await window.ztools.dbPut('plugins', [fixture])
      return window.ztools.launch({
        path: fixture.path,
        type: 'plugin',
        featureCode: 'coordinates'
      })
    }, plugin)
    expect(launched).toMatchObject({ success: true })

    const url = pathToFileURL(indexPath).href
    const host = app
    const expected = await host.evaluate(({ screen }) => {
      const point = screen.getCursorScreenPoint()
      return {
        point,
        dip: screen.screenToDipPoint?.(point) ?? point,
        physical: screen.dipToScreenPoint?.(point) ?? point,
        displayId: screen.getDisplayNearestPoint(point).id
      }
    })
    await expect
      .poll(() =>
        host.evaluate(
          ({ webContents }, { pluginUrl, point }) =>
            webContents.getAllWebContents().find((item) => item.getURL() === pluginUrl)
              ?.executeJavaScript(`(() => {
              const point = ${JSON.stringify(point)}
              return {
                point,
                dip: ztools.screenToDipPoint(point),
                physical: ztools.dipToScreenPoint(point),
                displayId: ztools.getDisplayNearestPoint(point).id
              }
            })()`),
          { pluginUrl: url, point: expected.point }
        )
      )
      .toEqual(expected)

    if (displayName) {
      const window = await host.browserWindow(page)
      const bounds = await window.evaluate((win) => win.getBounds())
      const display = await host.evaluate(
        ({ screen }, rect) => screen.getDisplayMatching(rect),
        bounds
      )
      expect(display.label).toBe(displayName)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(await window.evaluate((win) => win.isFocused())).toBe(false)
    }
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
