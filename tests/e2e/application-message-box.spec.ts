import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')

test('更新提示使用独立确认窗，支持默认按钮及无可见宿主时安全关闭', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-message-box-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined
  try {
    // 源码 Electron 实例同时隔离当前与旧版数据目录。
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const runningApp = app
    const hostPage = await runningApp.firstWindow()
    const host = await runningApp.browserWindow(hostPage)
    const hostId = await host.evaluate((window) => window.id)
    await expect(hostPage.locator('.search-input')).toBeVisible()
    await expect.poll(() => host.evaluate((window) => window.isVisible())).toBe(true)

    for (const hasVisibleHost of [true, false]) {
      if (!hasVisibleHost) await host.evaluate((window) => window.hide())
      // 使用真实更新 IPC，开发环境会显示提示而不会触发安装。
      const result = hostPage.evaluate(() => window.ztools.updater.installDownloadedUpdate())
      void result.catch(() => {})
      await expect
        .poll(() =>
          runningApp.windows().some((page) => page.url().includes('floating-dialog.html'))
        )
        .toBe(true)
      const page = runningApp.windows().find((page) => page.url().includes('floating-dialog.html'))!
      const alert = page.getByRole('alertdialog', { name: 'ZTools' })
      const action = alert.getByRole('button', { name: '知道了' })
      await expect(alert.getByText('开发环境不支持升级')).toBeVisible()
      await expect(action).toBeFocused()
      const dialog = await runningApp.browserWindow(page)
      await expect.poll(() => dialog.evaluate((window) => window.isVisible())).toBe(true)
      expect(await dialog.evaluate((window) => window.getParentWindow()?.id ?? null)).toBe(
        hasVisibleHost ? hostId : null
      )
      await expect(hostPage.getByRole('alertdialog')).toHaveCount(0)
      expect(await page.evaluate(() => 'ztools' in window || 'require' in window)).toBe(false)

      // 有宿主时使用键盘默认按钮，独立窗口用原生关闭路径取消。
      if (hasVisibleHost) {
        // Chromium 在回车激活按钮后立即销毁页面，松键可能已找不到原页面。
        await page.keyboard.press('Enter').catch((error) => {
          if (!page.isClosed() || !String(error).includes('has been closed')) throw error
        })
      } else {
        await dialog.evaluate((window) => window.close())
      }
      await expect.poll(() => page.isClosed()).toBe(true)
      await expect(result).resolves.toEqual({ success: false, error: '开发环境不支持升级' })
    }
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
