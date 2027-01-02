import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dismissSettingDialog, waitForSettingDialog } from './fixtures/setting-dialog'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'

test('设置登录框支持按钮和 ESC 关闭，缓存视图强制销毁原生子窗后可重开', async () => {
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
    const isLinux = process.platform === 'linux'

    // Linux 登录框应在设置页内接受输入、取消和 ESC，不创建原生模态子窗。
    if (isLinux) {
      await account.click()
      const login = settings.getByRole('dialog', { name: 'ZTools 账号注册/登录' })
      const username = login.getByRole('textbox', { name: '用户名', exact: true })
      await username.fill('e2e-inline-dialog')
      await expect(username).toHaveValue('e2e-inline-dialog')
      const hasModal = await nativeHost.evaluate((win) =>
        win.getChildWindows().some((child) => child.isModal())
      )
      expect(hasModal).toBe(false)
      await login.getByRole('button', { name: '取消', exact: true }).click()
      await expect(login).toHaveCount(0)
      await account.click()
      await expect(username).toHaveValue('')
      await username.press('Escape')
      await expect(login).toHaveCount(0)
      await expect(generalSettings).toBeVisible()
    }

    // Linux 改用同样经过 BaseDialog 的手动授权表单，继续验证完整的原生子窗生命周期。
    const permissions = settings.getByRole('button', { name: '高级权限', exact: true })
    const trigger = isLinux ? settings.getByTestId('manual-grant-open') : account
    const content = isLinux ? '授予全部高级 API' : '注册/登录'
    const field = { name: isLinux ? '插件 name' : '用户名', exact: true }
    if (isLinux) await permissions.click()

    // 同时确认浏览器页面归属和原生窗口状态，防止页内遮罩通过验证。
    await trigger.click()
    const dialog = await waitForSettingDialog(app, 'dialog', content)
    const nativeDialog = await app.browserWindow(dialog)
    const form = dialog.getByRole('dialog')
    const input = form.getByRole('textbox', field)
    await expect(input).toBeVisible()
    await expect(settings.getByRole('dialog')).toHaveCount(0)
    await expect
      .poll(() => nativeDialog.evaluate((win) => win.isVisible() && win.isFocused()))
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
    }, nativeDialog)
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

    // 子文档独立切换触摸保护，不将标记写到父设置页，也能在鼠标移动时复位。
    const cancel = form.getByRole('button', { name: '取消', exact: true })
    await cancel.dispatchEvent('pointerdown', { pointerType: 'touch' })
    await cancel.dispatchEvent('pointerup', { pointerType: 'touch' })
    await expect(dialog.locator('html')).toHaveAttribute('data-z-touch', '')
    await expect(settings.locator('html')).not.toHaveAttribute('data-z-touch', '')
    await cancel.dispatchEvent('pointermove', { pointerType: 'mouse' })
    await expect(dialog.locator('html')).not.toHaveAttribute('data-z-touch', '')

    // 通过子窗输入和点击；取消后原设置仍可进行下一次操作。
    await input.fill('e2e-native-dialog')
    await expect(input).toHaveValue('e2e-native-dialog')
    await cancel.click()
    await expect.poll(() => dialog.isClosed()).toBe(true)
    await expect.poll(() => nativeHost.evaluate((win) => win.isFocused())).toBe(true)
    await trigger.click()
    const reopened = await waitForSettingDialog(app, 'dialog', content)
    await reopened.getByRole('textbox', field).focus()
    await dismissSettingDialog(app, reopened)
    await expect.poll(() => nativeHost.evaluate((win) => win.isFocused())).toBe(true)
    await expect(isLinux ? trigger : generalSettings).toBeVisible()
    expect(await nativeHost.evaluate((win) => win.isVisible())).toBe(true)
    expect(await nativeHost.evaluate((win) => win.getSize())).toEqual(hostSize)

    // 缓存设置页时走主进程的强制销毁路径，覆盖子窗 pagehide 无法清理的情况。
    await trigger.click()
    const forced = await waitForSettingDialog(app, 'dialog', content)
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
    if (isLinux) await permissions.click()
    await trigger.click()
    const recovered = await waitForSettingDialog(app, 'dialog', content)
    expect(await recovered.evaluate(() => window.name)).not.toBe(forcedName)

    // 模拟清理完成后的重复关闭通知，重开的窗口应继续接受输入并正常关闭。
    await settings.evaluate((name) => {
      const event = new CustomEvent('ztools-setting-dialog-closed', { detail: name })
      window.dispatchEvent(event)
      window.dispatchEvent(event)
    }, forcedName)
    const recoveredInput = recovered.getByRole('textbox', field)
    await recoveredInput.fill('e2e-reopened-dialog')
    await expect(recoveredInput).toHaveValue('e2e-reopened-dialog')
    await dismissSettingDialog(app, recovered)
  } finally {
    // 先关闭 Electron，再清理本次创建的数据目录。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
