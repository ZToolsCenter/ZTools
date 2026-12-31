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
import type { CommandExecutionRequest } from '../../src/shared/commandService'
import { GRID_COLUMNS } from '../../src/renderer/src/components/search/navigationGrid'

const projectRoot = path.resolve(__dirname, '../..')

/**
 * 将搜索偏好保存到隔离数据库，重载主搜索页读取持久化设置。
 * @param page 主搜索页面。
 * @param searchMode 待验证的搜索视图模式。
 * @returns 设置写入并重载完成后的 Promise。
 * @throws 写入失败或页面重载失败时抛错。
 */
async function reloadWithSearchPreferences(
  page: Page,
  searchMode: 'list' | 'aggregate'
): Promise<void> {
  // 保留初始化写入的设置，避免无关的窗口行为随测试阶段变化。
  const saved = await page.evaluate(async (mode) => {
    const settings = await window.ztools.dbGet('settings-general')
    return window.ztools.dbPut('settings-general', {
      ...settings,
      searchMode: mode,
      listQuickLaunchModifier: 'alt',
      showSearchLogo: false,
      showSearchPlaceholder: false,
      gridRowWrap: true
    })
  }, searchMode)
  expect(saved).toMatchObject({ ok: true })
  await page.reload()
}

test('主搜索可隐藏 Logo 和提示，并支持列表 Alt 快捷启动及网格同行循环', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-search-shortcuts-'))
  const legacy = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined
  try {
    // 新旧数据目录均属于测试实例，源码入口与设置开发服务器沿用现有 E2E 配置。
    await fs.mkdir(legacy)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => !!entry[1])
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await app.firstWindow()
    const search = page.locator('.search-input')
    const logo = page.locator('.search-box .search-btn')
    const placeholder = page.locator('.search-box').getByText('搜索应用和指令 / 粘贴文件或图片', {
      exact: true
    })
    await expect(logo).toBeVisible()
    await expect(placeholder).toBeVisible()

    // 通过真实设置插件验证即时更新，避免仅测试重载后的数据库读取路径。
    await search.fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    const settingsUrl = 'http://127.0.0.1:15177'
    await expect
      .poll(() =>
        page
          .context()
          .pages()
          .some((p) => p.url().startsWith(settingsUrl))
      )
      .toBe(true)
    const settings = page
      .context()
      .pages()
      .find((p) => p.url().startsWith(settingsUrl))!
    for (const name of ['显示输入提示文字', '显示搜索框右侧 Logo']) {
      const control = settings.getByRole('switch', { name, exact: true })
      await expect(control).toBeChecked()
      await control.click()
      await expect(control).not.toBeChecked()
    }
    await expect
      .poll(() => page.evaluate(() => window.ztools.dbGet('settings-general')))
      .toMatchObject({
        showSearchLogo: false,
        showSearchPlaceholder: false
      })
    await expect(page.locator('.avatar-wrapper')).toBeVisible()
    await page.locator('.plugin-tag-close').click()
    await search.fill('')
    await expect(logo).toBeHidden()
    await expect(placeholder).toBeHidden()

    // 多放一项形成第二行，让用例能区分同行循环与跨行循环。
    const query = 'ZtoolsShortcutFixture'
    const shortcuts = Array.from({ length: GRID_COLUMNS + 1 }, (_, index) => ({
      name: `${query} ${index + 1}`,
      path: path.join(dataRoot, `${index + 1}.txt`),
      type: 'file'
    }))
    const seeded = await page.evaluate(
      (items) => window.ztools.dbPut('local-shortcuts', items),
      shortcuts
    )
    expect(seeded).toMatchObject({ ok: true })
    await reloadWithSearchPreferences(page, 'list')
    await expect(search).toHaveValue('')
    await expect(logo).toBeHidden()
    await expect(placeholder).toBeHidden()

    // 拦截普通启动与提权请求，保留真实搜索和键盘处理，避免启动外部程序或弹出 UAC。
    const executions = await app.evaluateHandle(({ ipcMain }) => {
      const requests: CommandExecutionRequest[] = []
      const elevated: { path: string; name: string }[] = []
      ipcMain.removeHandler('launch-as-admin')
      ipcMain.handle('launch-as-admin', (_event, path: string, name: string) => {
        elevated.push({ path, name })
      })
      ipcMain.removeHandler('commands:execute')
      ipcMain.handle('commands:execute', (_event, request: CommandExecutionRequest) => {
        requests.push(request)
        return { success: true }
      })
      return { requests, elevated }
    })
    await search.fill(query)
    const list = page.locator('.list-mode-results .list-item')
    const firstIcon = list.nth(0).locator('.item-icon')
    const secondIcon = list.nth(1).locator('.item-icon')
    const firstNumber = firstIcon.getByText('1', { exact: true })
    const secondNumber = secondIcon.getByText('2', { exact: true })
    const secondTitle = list.nth(1).locator('.item-title')
    await expect(secondTitle).toBeVisible()
    const secondName = await secondTitle.innerText()
    const secondResultId = await page.evaluate(async (name) => {
      const catalog = await window.ztools.commands.getCatalog()
      return catalog.find((item) => item.name === name)?.resultId
    }, secondName)
    expect(secondResultId).toBeTruthy()

    // 分别验证按住和松开时的图标区域，再从首项选中状态直接启动第二项。
    await expect(list.nth(0)).toHaveClass(/\bselected\b/)
    await expect(firstIcon.locator('.z-app-icon')).toBeVisible()
    await expect(secondIcon.locator('.z-app-icon')).toBeVisible()
    await expect(firstNumber).toBeHidden()
    await expect(secondNumber).toBeHidden()
    await page.keyboard.down('Alt')
    try {
      await expect(firstNumber).toBeVisible()
      await expect(secondNumber).toBeVisible()
    } finally {
      await page.keyboard.up('Alt')
    }
    await expect(firstNumber).toBeHidden()
    await expect(secondNumber).toBeHidden()
    await expect(firstIcon.locator('.z-app-icon')).toBeVisible()
    await expect(secondIcon.locator('.z-app-icon')).toBeVisible()
    await page.keyboard.press('Alt+Digit2')
    await expect
      .poll(() => executions.jsonValue())
      .toMatchObject({
        requests: [{ resultId: secondResultId }],
        elevated: []
      })

    // 两行结果都出现后，再用左右键检查首行的两个边界。
    await reloadWithSearchPreferences(page, 'aggregate')
    await search.fill(query)
    const grid = page.locator('.aggregate-view .app-grid .app-item').filter({ hasText: query })
    await expect(grid).toHaveCount(shortcuts.length)
    await expect(grid.nth(0)).toHaveClass(/\bselected\b/)
    await search.press('ArrowLeft')
    await expect(grid.nth(GRID_COLUMNS - 1)).toHaveClass(/\bselected\b/)
    await search.press('ArrowRight')
    await expect(grid.nth(0)).toHaveClass(/\bselected\b/)

    // 使用屏幕上的实际排序核对提权目标，且同一次按键不能再走普通启动。
    if (process.platform === 'win32') {
      const name = await grid.first().locator('.app-name').textContent()
      const target = shortcuts.find((item) => item.name === name)
      expect(target).toBeDefined()
      await search.press('Shift+Enter')
      await expect
        .poll(() => executions.jsonValue())
        .toMatchObject({
          requests: [{ resultId: secondResultId }],
          elevated: [{ path: target!.path, name }]
        })
    }
  } finally {
    // 先关闭 Electron，再清理该实例独占的数据目录。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
