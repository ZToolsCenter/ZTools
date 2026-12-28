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
 * 在真实设置插件视图中执行脚本，视图未就绪时返回空值供轮询。
 * @param electronApp 隔离的 Electron 测试实例。
 * @param script 设置插件页面中执行的脚本。
 * @returns 脚本结果，或视图未就绪时的 null。
 */
async function executeInSettings(electronApp: ElectronApplication, script: string): Promise<any> {
  return electronApp.evaluate(async ({ webContents }, source) => {
    const contents = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('http://127.0.0.1:15177'))
    if (!contents || contents.isLoading()) return null
    return contents.executeJavaScript(source)
  }, script)
}

/**
 * 验证 Markdown 的有序、无序和嵌套列表各自留出了缩进。
 * @param content 当前标签页的 Markdown 正文。
 * @returns 所有列表的布局验证完成后结束的 Promise。
 * @throws 列表缺失或列表项未向内缩进时断言失败。
 */
async function expectListIndentation(content: Locator): Promise<void> {
  // 逐层比较列表项和所属列表的实际位置，避免父级缩进掩盖子列表的回归。
  for (const selector of [':scope > ul', ':scope > ol', 'ul > li > ul']) {
    const item = content.locator(`${selector} > li`)
    await expect(item).toBeVisible()
    const indent = await item.evaluate(
      (li) => li.getBoundingClientRect().left - li.parentElement!.getBoundingClientRect().left
    )
    expect(indent, selector).toBeGreaterThan(0)
  }
}

test('插件 README 会消毒，详情与更新日志中的 Markdown 列表逐层缩进', async ({
  browserName: _browserName
}) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-readme-sanitize-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let electronApp: ElectronApplication | null = null
  await fs.mkdir(legacyRoot, { recursive: true })

  try {
    // 只使用源码入口和临时数据，插件列表与 README 使用可控夹具，避免访问真实市场。
    electronApp = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] =>
            Boolean(entry[1])
          )
        ),
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await electronApp.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    await electronApp.evaluate(({ ipcMain }) => {
      // 两个标签页共用列表夹具，覆盖顶层有序、无序列表和第二层缩进。
      const lists = ['- 无序项', '  - 嵌套项', '', '1. 有序项'].join('\n')
      // README 同时覆盖事件属性、脚本标签、javascript 链接与正常 Markdown 内容。
      const readme = [
        '# README 消毒验证',
        '',
        '正常段落与 **加粗** 文本。',
        '',
        '<img src="x" onerror="window.__readmeXss = (window.__readmeXss || 0) + 1">',
        '',
        '<script>window.__readmeXss = (window.__readmeXss || 0) + 1</script>',
        '',
        '<a href="javascript:window.__readmeXss = 1" id="evil-link">恶意链接</a>',
        '',
        '[正常链接](https://example.com/safe)',
        '',
        lists
      ].join('\n')
      const plugin = {
        name: 'readme-sanitize-fixture',
        title: 'README 消毒夹具',
        description: '验证 README 消毒',
        version: '1.0.0'
      }
      for (const channel of [
        'internal:get-plugins',
        'internal:fetch-plugin-market',
        'internal:get-plugin-readme',
        'internal:get-plugin-release-history'
      ]) {
        ipcMain.removeHandler(channel)
      }
      ipcMain.handle('internal:get-plugins', () => [])
      ipcMain.handle('internal:fetch-plugin-market', () => ({
        success: true,
        data: [plugin],
        storefront: { sections: [{ type: 'fixed', title: '消毒验证', plugins: [plugin] }] }
      }))
      ipcMain.handle('internal:get-plugin-readme', () => ({ success: true, content: readme }))
      ipcMain.handle('internal:get-plugin-release-history', () => ({
        currentVersion: plugin.version,
        items: [{ version: plugin.version, releaseNotes: lists }]
      }))
    })

    await page.locator('.search-input').fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(() => executeInSettings(electronApp!, 'document.body.innerText'))
      .toContain('开机自动启动')
    await executeInSettings(
      electronApp,
      `Array.from(document.querySelectorAll('.menu-item'))
      .find((item) => item.textContent.includes('插件市场')).click()`
    )
    await expect
      .poll(() =>
        executeInSettings(electronApp!, `document.querySelector('.plugin-card')?.textContent || ''`)
      )
      .toContain('README 消毒夹具')
    await executeInSettings(electronApp, `document.querySelector('.plugin-card').click()`)

    // 等待 README 正文中的稳定特征出现后再检查，避免只命中标题或侧栏。
    await expect
      .poll(() =>
        executeInSettings(
          electronApp!,
          `document.querySelector('.markdown-content')?.textContent || ''`
        )
      )
      .toContain('README 消毒验证')
    // 给 img 的 onerror 留出触发时间，未消毒时它会在加载失败后异步执行。
    await new Promise((resolve) => setTimeout(resolve, 800))

    const result = await executeInSettings(
      electronApp,
      `(() => {
      const root = document.querySelector('.markdown-content')
      return {
        xssFlag: window.__readmeXss ?? null,
        scripts: root.querySelectorAll('script').length,
        inlineHandlers: root.querySelectorAll('[onerror], [onclick], [onload]').length,
        jsLinks: Array.from(root.querySelectorAll('a')).filter((item) =>
          /^\\s*javascript:/i.test(item.getAttribute('href') || '')
        ).length,
        safeLink: root.querySelector('a[href="https://example.com/safe"]')?.textContent || '',
        bold: root.querySelector('strong')?.textContent || ''
      }
    })()`
    )
    expect(result).toEqual({
      xssFlag: null,
      scripts: 0,
      inlineHandlers: 0,
      jsLinks: 0,
      safeLink: '正常链接',
      bold: '加粗'
    })

    // 切换后限定在更新日志区域内，避免误把尚未卸载的 README 当作日志正文。
    const settings = page
      .context()
      .pages()
      .find((item) => item.url().startsWith('http://127.0.0.1:15177'))!
    await expectListIndentation(settings.locator('.markdown-content'))
    await settings.getByText('更新日志', { exact: true }).click()
    await expectListIndentation(
      settings.locator('section[aria-label="更新日志"] .markdown-content')
    )
  } finally {
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
