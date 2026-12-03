import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('鼠标移到窗口外后再次唤出，清除旧悬停并仍可悬停', async () => {
  test.skip(process.platform !== 'darwin', '覆盖 macOS 主窗口唤出路径')
  const root = path.resolve(__dirname, '../..')
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-window-hover-'))
  const legacy = path.join(data, 'legacy')
  let instance: ElectronApplication | undefined
  try {
    // 在源码实例创建首个窗口前加载后台屏幕夹具。
    await fs.mkdir(legacy)
    const args = displayName
      ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), root]
      : [root]
    const app = await electron.launch({
      args,
      cwd: root,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: data,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    instance = app
    const page = await app.firstWindow()
    const host = await app.browserWindow(page)
    /**
     * 验证后台实例的实际窗口边界和系统焦点。
     * @returns 断言完成后的 Promise。
     */
    const expectBackgroundWindow = async (): Promise<void> => {
      if (!displayName) return

      // 以原生窗口边界为准，防止定位参数正确但实际显示跨屏。
      const bounds = await host.evaluate((win) => win.getBounds())
      const display = await app.evaluate(
        ({ screen }, rect) => screen.getDisplayMatching(rect),
        bounds
      )
      expect(display.label).toBe(displayName)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(await host.evaluate((win) => win.isFocused())).toBe(false)
    }
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)
    await expectBackgroundWindow()

    // 固定两个内置指令，在未选中的第二项上检查悬停背景。
    await page.evaluate(async () => {
      const names = ['通用设置', '快捷键']
      const catalog = await window.ztools.commands.getCatalog()
      for (const name of names) {
        await window.ztools.pinApp(catalog.find((command) => command.name === name))
      }
    })
    const pinned = page.locator('.collapsible-section').filter({ hasText: '已固定' })
    const selected = page.locator('.app-item.selected')
    const card = pinned.locator('.app-item').filter({ hasText: '快捷键' })
    await expect(selected).toHaveText('通用设置')
    await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await card.hover()
    await expect(card).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')

    // 用 Playwright 发送 Esc，窗口隐藏后只修改隔离进程读取的指针位置。
    await page.keyboard.press('Escape')
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(false)
    await app.evaluate(({ screen }) => {
      const { x, y, width } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      screen.getCursorScreenPoint = () => ({ x: x + Math.floor(width / 2), y: y + 1 })
    })
    await app.evaluate(({ app }) => app.emit('second-instance', {}, [], '', {}))
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)
    await expectBackgroundWindow()
    await expect(selected).toHaveText('通用设置')
    await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await card.hover()
    await expect(card).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  } finally {
    await instance?.close()
    await fs.rm(data, { recursive: true, force: true })
  }
})
