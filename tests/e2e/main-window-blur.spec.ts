import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('macOS 主窗口唤出期间的一次失焦会在保护期结束后隐藏窗口', async () => {
  test.skip(process.platform !== 'darwin', '覆盖 macOS 主窗口唤出路径')
  const projectRoot = path.resolve(__dirname, '../..')
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-summon-blur-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let instance: ElectronApplication | undefined

  try {
    // 启动独立宿主，后台运行时使用非激活窗口。
    await fs.mkdir(legacyRoot)
    instance = await electron.launch({
      args: displayName
        ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
        : [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await instance.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    const host = await instance.browserWindow(page)
    await expect.poll(() => host.evaluate((window) => window.isVisible())).toBe(true)
    const id = await host.evaluate((window) => window.id)

    const dismissed = await instance.evaluate(async ({ app, BrowserWindow, screen }, windowId) => {
      const host = BrowserWindow.fromId(windowId)!
      host.hide()
      host.setFocusable(false)
      host.show = () => host.showInactive()
      // 只为本次事件开启产品的失焦逻辑，保留隔离实例和非激活显示。
      delete process.env.ZTOOLS_E2E
      try {
        app.emit('second-instance', {}, [])
        const bounds = host.getBounds()
        const display = screen.getDisplayMatching(bounds)
        const visibleBeforeBlur = host.isVisible()
        const focused = host.isFocused()
        const hidden = new Promise<boolean>((resolve) => {
          const timeout = setTimeout(() => resolve(false), 1500)
          host.once('hide', () => {
            clearTimeout(timeout)
            resolve(true)
          })
        })

        // 注入一次 blur，等原生窗口隐藏，避免占用真实鼠标或切换前台应用。
        host.emit('blur')
        const visibleImmediatelyAfterBlur = host.isVisible()
        return {
          bounds,
          display,
          focused,
          visibleBeforeBlur,
          visibleImmediatelyAfterBlur,
          hidden: await hidden
        }
      } finally {
        process.env.ZTOOLS_E2E = '1'
      }
    }, id)

    expect(dismissed.visibleBeforeBlur).toBe(true)
    expect(dismissed.visibleImmediatelyAfterBlur).toBe(true)
    expect(dismissed.hidden).toBe(true)
    if (displayName) {
      const { bounds, display, focused } = dismissed
      expect(display.label).toBe(displayName)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(focused).toBe(false)
    }
  } finally {
    await instance?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
