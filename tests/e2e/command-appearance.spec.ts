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
 * 在主搜索结果上打开原生浮层菜单并进入外观编辑器。
 * @param app 使用隔离目录启动的 Electron 实例。
 * @param title 当前界面显示的指令名称。
 * @returns 正文已挂载的独立编辑窗口页面。
 * @throws 无法定位结果、菜单或对话框时抛出断言错误。
 */
async function editAppearance(app: ElectronApplication, title: string): Promise<Page> {
  const page = await app.firstWindow()
  const item = page.locator('.app-item').filter({ hasText: title }).first()
  await expect(item).toBeVisible()
  await item.click({ button: 'right' })

  // 浮层窗口独立于主页面，等待菜单内容装载完毕再点击。
  await expect
    .poll(() => app.windows().some((win) => win.url().includes('floating-overlay.html')))
    .toBe(true)
  const menu = app.windows().find((win) => win.url().includes('floating-overlay.html'))!
  await menu.getByText('自定义外观', { exact: true }).click()
  // 验证弹窗正文出现在独立页面，并等待原生窗口真正显示。
  await expect
    .poll(() => app.windows().some((win) => win.url().includes('floating-dialog.html')))
    .toBe(true)
  const dialog = app.windows().find((win) => win.url().includes('floating-dialog.html'))!
  await expect(dialog.getByRole('dialog').getByRole('textbox')).toBeVisible()
  const dialogWindow = await app.browserWindow(dialog)
  await expect.poll(() => dialogWindow.evaluate((win) => win.isVisible())).toBe(true)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  return dialog
}

test('指令外观使用独立模态窗口，取消回焦且保存后可恢复默认', async () => {
  test.setTimeout(60_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-appearance-'))
  const legacy = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined
  try {
    // 将当前与旧版数据目录一并隔离，避免测试修改本机的指令外观。
    await fs.mkdir(legacy)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await app.firstWindow()
    const hostWindow = await app.browserWindow(page)
    const search = page.locator('.search-input')
    const original = '通用设置'
    const custom = '我的偏好设置'
    await search.fill(original)
    const resultId = await page.evaluate(async (name) => {
      const catalog = await window.ztools.commands.getCatalog()
      return catalog.find((item) => item.name === name && item.pluginName === 'setting')?.resultId
    }, original)
    expect(resultId).toBeTruthy()
    // 记录真实执行请求，不进入插件页，以便继续验证恢复默认。
    const executions = await app.evaluateHandle(({ ipcMain }) => {
      const ids: string[] = []
      ipcMain.removeHandler('commands:execute')
      ipcMain.handle('commands:execute', (_event, request: { resultId: string }) => {
        ids.push(request.resultId)
        return { success: true }
      })
      return ids
    })
    // 打开原生子窗前记录搜索结果已渲染的宿主尺寸。
    await expect(page.locator('.app-item').filter({ hasText: original }).first()).toBeVisible()
    const hostSize = await hostWindow.evaluate((win) => win.getSize())
    const cancelled = await editAppearance(app, original)
    const cancelledWindow = await app.browserWindow(cancelled)
    const child = await app.evaluate(({ screen }, win) => {
      const parent = win.getParentWindow()
      const workArea = screen.getDisplayMatching(parent!.getBounds()).workArea
      return { modal: win.isModal(), parentId: parent?.id, bounds: win.getBounds(), workArea }
    }, cancelledWindow)
    expect(child.modal).toBe(true)
    expect(child.parentId).toBe(await hostWindow.evaluate((win) => win.id))
    const { bounds, workArea } = child
    expect(bounds.width).toBe(Math.min(440, workArea.width))
    expect(bounds.height).toBe(Math.min(360, workArea.height))
    expect(Math.abs(bounds.x - (workArea.x + (workArea.width - bounds.width) / 2))).toBeLessThan(2)
    expect(Math.abs(bounds.y - (workArea.y + (workArea.height - bounds.height) / 2))).toBeLessThan(
      2
    )
    expect(await hostWindow.evaluate((win) => win.getSize())).toEqual(hostSize)
    expect(await hostWindow.evaluate((win) => win.isVisible())).toBe(true)
    await cancelled.getByRole('textbox').fill('未保存的标题')
    await cancelled.getByRole('button', { name: '取消', exact: true }).click()
    await expect.poll(() => cancelled.isClosed()).toBe(true)
    await expect.poll(() => hostWindow.evaluate((win) => win.isFocused())).toBe(true)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue(original)

    // 保存图标后，通过原指令结果 ID 验证搜索执行目标保持原样。
    const editor = await editAppearance(app, original)
    const dialog = editor.getByRole('dialog')
    await dialog.getByRole('textbox').fill(custom)
    await dialog
      .locator('input[type="file"]')
      .setInputFiles(path.join(projectRoot, 'src/shared/assets/icons/ztools-logo.png'))
    await expect(dialog.getByText('已自定义', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => editor.isClosed()).toBe(true)
    const renamed = page.locator('.app-item').filter({ hasText: custom }).first()
    await expect(renamed).toBeVisible()
    await expect(renamed.locator('img').first()).toHaveAttribute('src', /^data:image/)
    await expect(renamed).toHaveClass(/\bselected\b/)
    await search.press('Enter')
    await expect.poll(() => executions.jsonValue()).toEqual([resultId])

    // 重载后仍用原关键词检索，确认外观没有替换指令目录中的原始名称。
    const beforeReload = await editAppearance(app, custom)
    await page.reload()
    await expect.poll(() => beforeReload.isClosed()).toBe(true)
    await search.fill(original)
    await expect(renamed).toBeVisible()
    const names = await page.evaluate(async () =>
      (await window.ztools.commands.getCatalog()).map((command) => command.name)
    )
    expect(names).toContain(original)
    expect(names).not.toContain(custom)
    const reopened = await editAppearance(app, custom)
    await reopened.getByRole('button', { name: '恢复默认', exact: true }).click()
    await expect.poll(() => reopened.isClosed()).toBe(true)
    await expect(renamed).toHaveCount(0)
    await expect(page.locator('.app-item').filter({ hasText: original }).first()).toBeVisible()
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
