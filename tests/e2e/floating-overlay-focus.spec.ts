import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('跨窗多选同步新值时保留键盘焦点和下一次 Enter 的操作目标', async () => {
  const root = path.resolve(__dirname, '../..')
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-focus-'))
  const legacy = path.join(data, 'legacy')
  let app: ElectronApplication | undefined
  try {
    // 通过真实预加载桥接打开独立窗口，验证焦点和 Reka 内部高亮指向同一选项。
    await fs.mkdir(legacy)
    app = await electron.launch({
      args: [root],
      cwd: root,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: data,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await app.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    const payload = {
      kind: 'multi-select' as const,
      values: ['B'],
      options: ['A', 'B', 'C'].map((value) => ({ value, label: value }))
    }
    await page.evaluate(async (payload) => {
      await window.ztools.commands.getCatalog()
      await window.ztools.openFloatingPopover({
        sessionId: 'keyboard',
        anchor: { left: 20, top: 8, right: 90, bottom: 32 },
        payload
      })
    }, payload)
    await expect
      .poll(() => app!.windows().some((w) => w.url().includes('floating-overlay.html')))
      .toBe(true)
    const overlay = app.windows().find((w) => w.url().includes('floating-overlay.html'))!
    const options = overlay.getByRole('option')
    await expect(options.nth(1)).toBeFocused()
    await overlay.keyboard.press('ArrowDown')
    await expect(options.nth(2)).toBeFocused()

    // 等选中态确实从 B 切到 A 后再校验，防止在跨窗同步前过早通过。
    await page.evaluate((payload) => window.ztools.syncFloatingPopover('keyboard', payload), {
      ...payload,
      values: ['A']
    })
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true')
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'false')
    await expect(options.nth(2)).toBeFocused()
    await overlay.keyboard.press('Enter')
    await expect(options.nth(2)).toHaveAttribute('aria-selected', 'true')
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true')
  } finally {
    await app?.close()
    await fs.rm(data, { recursive: true, force: true })
  }
})
