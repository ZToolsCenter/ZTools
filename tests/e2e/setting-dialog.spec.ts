import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dismissSettingDialog, waitForSettingDialog } from './fixtures/setting-dialog'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'

test('设置登录使用独立原生模态窗，按钮和 ESC 均可关闭并将焦点交回宿主', async () => {
  test.setTimeout(60_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-setting-dialog-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined

  try {
    // 使用设置插件开发页和全新的账号目录，仅测试表单交互。
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })
    const host = await app.firstWindow()
    const nativeHost = await app.browserWindow(host)
    await host.locator('.search-input').fill('通用设置')
    await host.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    const context = host.context()
    await expect
      .poll(() => context.pages().some((page) => page.url().startsWith(settingsUrl)))
      .toBe(true)
    const settings = context.pages().find((page) => page.url().startsWith(settingsUrl))!
    const generalSettings = settings.getByText('开机自动启动', { exact: true })
    await expect(generalSettings).toBeVisible()
    const account = settings.locator('.account-dock')
    const hostId = await nativeHost.evaluate((win) => win.id)
    const hostSize = await nativeHost.evaluate((win) => win.getSize())

    // 同时确认浏览器页面归属和原生窗口状态，防止页内遮罩通过验证。
    await account.click()
    const login = await waitForSettingDialog(app, 'dialog', '注册/登录')
    const nativeLogin = await app.browserWindow(login)
    const form = login.getByRole('dialog')
    const username = form.getByRole('textbox', { name: '用户名', exact: true })
    await expect(username).toBeVisible()
    await expect(settings.getByRole('dialog')).toHaveCount(0)
    await expect
      .poll(() => nativeLogin.evaluate((win) => win.isVisible() && win.isFocused()))
      .toBe(true)
    const nativeState = await app.evaluate(({ screen }, win) => {
      const parent = win.getParentWindow()
      const bounds = win.getBounds()
      const area = screen.getDisplayMatching(parent?.getBounds() ?? bounds).workArea
      return {
        parentId: parent?.id,
        modal: win.isModal(),
        contentSize: win.getContentSize(),
        bounds,
        area
      }
    }, nativeLogin)
    expect(nativeState).toMatchObject({ parentId: hostId, modal: true })
    const { bounds, area } = nativeState
    expect(bounds.width).toBeGreaterThan(0)
    expect(bounds.height).toBeGreaterThan(0)
    // 混合缩放下客户区与外框分别取整，允许至多 1 DIP 的误差。
    expect(Math.abs(nativeState.contentSize[0] - bounds.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(nativeState.contentSize[1] - bounds.height)).toBeLessThanOrEqual(1)
    expect(bounds.x).toBeGreaterThanOrEqual(area.x)
    expect(bounds.y).toBeGreaterThanOrEqual(area.y)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(area.x + area.width)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(area.y + area.height)
    expect(await nativeHost.evaluate((win) => win.isVisible())).toBe(true)
    expect(await nativeHost.evaluate((win) => win.getSize())).toEqual(hostSize)

    // 通过子窗输入和点击；取消后原设置仍可进行下一次操作。
    await username.fill('e2e-native-dialog')
    await expect(username).toHaveValue('e2e-native-dialog')
    await form.getByRole('button', { name: '取消', exact: true }).click()
    await expect.poll(() => login.isClosed()).toBe(true)
    await expect.poll(() => nativeHost.evaluate((win) => win.isFocused())).toBe(true)
    await account.click()
    const reopened = await waitForSettingDialog(app, 'dialog', '注册/登录')
    await reopened.getByRole('textbox', { name: '用户名', exact: true }).focus()
    await dismissSettingDialog(app, reopened)
    await expect.poll(() => nativeHost.evaluate((win) => win.isFocused())).toBe(true)
    await expect(generalSettings).toBeVisible()
    expect(await nativeHost.evaluate((win) => win.isVisible())).toBe(true)
    expect(await nativeHost.evaluate((win) => win.getSize())).toEqual(hostSize)
  } finally {
    // 先关闭 Electron，再清理本次创建的数据目录。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
