import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dismissSettingDialog, waitForSettingDialog } from './fixtures/setting-dialog'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'

test('设置登录独立窗支持按钮和 ESC 关闭，缓存视图强制销毁子窗后可重开', async () => {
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

    // 缓存设置页时走主进程的强制销毁路径，覆盖子窗 pagehide 无法清理的情况。
    await account.click()
    const forced = await waitForSettingDialog(app, 'dialog', '注册/登录')
    const forcedName = await forced.evaluate(() => {
      window.addEventListener('pagehide', (event) => event.stopImmediatePropagation(), {
        capture: true
      })
      return window.name
    })
    /**
     * 读取实际挂载到宿主的设置视图身份，区分缓存重进与页面重建。
     * @returns 已挂载的设置 WebContents ID，未挂载时返回 undefined。
     */
    const attachedSettingId = (): Promise<number | undefined> =>
      nativeHost.evaluate((win, url) => {
        const view = win.contentView.children.find(
          (child): child is Electron.WebContentsView =>
            'webContents' in child &&
            (child as Electron.WebContentsView).webContents.getURL() === url
        )
        return view?.webContents.id
      }, settings.url())
    const settingId = await attachedSettingId()
    expect(settingId).toBeDefined()
    const exited = await settings.evaluate(() => {
      const pluginApi = window.ztools as unknown as { outPlugin: () => Promise<boolean> }
      return pluginApi.outPlugin()
    })
    expect(exited).toBe(true)
    await expect.poll(() => forced.isClosed()).toBe(true)
    await expect.poll(attachedSettingId).toBeUndefined()
    expect(settings.isClosed()).toBe(false)

    await host.locator('.search-input').fill('通用设置')
    await host.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect.poll(attachedSettingId).toBe(settingId)
    await expect(generalSettings).toBeVisible()
    await account.click()
    const recovered = await waitForSettingDialog(app, 'dialog', '注册/登录')
    expect(await recovered.evaluate(() => window.name)).not.toBe(forcedName)

    // 模拟清理完成后的重复关闭通知，重开的窗口应继续接受输入并正常关闭。
    await settings.evaluate((name) => {
      const event = new CustomEvent('ztools-setting-dialog-closed', { detail: name })
      window.dispatchEvent(event)
      window.dispatchEvent(event)
    }, forcedName)
    const recoveredUsername = recovered.getByRole('textbox', { name: '用户名', exact: true })
    await recoveredUsername.fill('e2e-reopened-dialog')
    await expect(recoveredUsername).toHaveValue('e2e-reopened-dialog')
    await dismissSettingDialog(app, recovered)
  } finally {
    // 先关闭 Electron，再清理本次创建的数据目录。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
