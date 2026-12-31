import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Locator
} from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')

/**
 * 在主搜索结果上打开原生浮层菜单并进入外观编辑器。
 * @param app 使用隔离目录启动的 Electron 实例。
 * @param title 当前界面显示的指令名称。
 * @returns 已显示的编辑对话框。
 * @throws 无法定位结果、菜单或对话框时抛出断言错误。
 */
async function editAppearance(app: ElectronApplication, title: string): Promise<Locator> {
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
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

test('自定义指令标题和图标在重载后保留，原始指令不变且可以恢复默认', async () => {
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
    const dialog = await editAppearance(app, original)
    await dialog.getByRole('textbox').fill(custom)
    await dialog
      .locator('input[type="file"]')
      .setInputFiles(path.join(projectRoot, 'src/shared/assets/icons/ztools-logo.png'))
    await expect(dialog.getByText('已自定义', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(dialog).toBeHidden()
    const renamed = page.locator('.app-item').filter({ hasText: custom }).first()
    await expect(renamed).toBeVisible()
    await expect(renamed.locator('img').first()).toHaveAttribute('src', /^data:image/)
    await expect(renamed).toHaveClass(/\bselected\b/)
    await search.press('Enter')
    await expect.poll(() => executions.jsonValue()).toEqual([resultId])

    // 重载后仍用原关键词检索，确认外观没有替换指令目录中的原始名称。
    await page.reload()
    await search.fill(original)
    await expect(renamed).toBeVisible()
    const names = await page.evaluate(async () =>
      (await window.ztools.commands.getCatalog()).map((command) => command.name)
    )
    expect(names).toContain(original)
    expect(names).not.toContain(custom)
    const reopened = await editAppearance(app, custom)
    await reopened.getByRole('button', { name: '恢复默认', exact: true }).click()
    await expect(reopened).toBeHidden()
    await expect(renamed).toHaveCount(0)
    await expect(page.locator('.app-item').filter({ hasText: original }).first()).toBeVisible()
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
