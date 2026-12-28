import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'
const credential = 'ztools-windows-setting:Classic_%7B1BDB99DF-3832-49D6-9AE0-52105DB568DA%7D'

test('Windows 设置支持系统关键词、本机图标和列表分批渲染', async ({
  playwright: _playwright
}, testInfo) => {
  test.skip(process.platform !== 'win32', '需要 Windows 的本地设置索引')
  test.setTimeout(60000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-system-settings-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined
  try {
    // 与本机正在运行的 ZTools 隔离，使用源码 Electron 和真实 Windows 目录。
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => !!entry[1])
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })
    const page = await app.firstWindow()
    const search = page.locator('.search-input')
    await expect(search).toBeVisible()
    await expect
      .poll(
        async () =>
          page.evaluate(() =>
            window.ztools.commands
              .getCatalog()
              .then(
                (catalog) =>
                  catalog.filter((item) => item.path.startsWith('ztools-windows-setting:')).length
              )
          ),
        { timeout: 20000 }
      )
      .toBeGreaterThan(0)
    const report = await page.evaluate(async (credential) => {
      const catalog = await window.ztools.commands.getCatalog()
      const settings = catalog.filter((item) => item.subType === 'system-setting')
      const web = catalog.find((item) => item.path.toLowerCase() === credential.toLowerCase())
      const zh = web?.searchKeywords?.some((term) => term.includes('密码'))
      const query = zh ? '密码' : 'password'
      const missingTargets: string[] = []
      const searches = {} as Record<
        string,
        Array<{
          name: string
          path: string
          targetId?: string
          icon?: string
          ranges?: Array<[number, number]>
        }>
      >
      let requestId = 0
      for (const word of zh
        ? [
            query,
            '网卡',
            '防火墙',
            '显示',
            '指纹',
            '触摸板',
            '电源',
            '设置',
            '蓝牙',
            '登录',
            '网络',
            'xianshi',
            'pinyin'
          ]
        : [query, 'network', 'firewall', 'display']) {
        const result = await window.ztools.commands.query({
          sessionId: 'windows-settings-e2e',
          requestId: ++requestId,
          context: { searchQuery: word, pastedText: null, pastedFiles: null, pastedImage: null }
        })
        if (result.error) throw new Error(result.error)
        searches[word] = result.bestSearchResults
          .filter((item) => item.subType === 'system-setting')
          .map((item) => ({
            name: item.name,
            path: item.path,
            targetId: item.targetId,
            icon: item.icon,
            ranges: item.highlightRanges
          }))
        // 独立从完整目录检查字面命中覆盖；拼音可以增加结果，但不能丢失其他功能。
        const apps = new Set(
          result.bestSearchResults
            .filter((item) => item.subType === 'app')
            .map((item) => item.name.toLowerCase())
        )
        const targets = new Set(searches[word].map((item) => item.targetId))
        for (const task of settings) {
          if (apps.has(task.name.toLowerCase()) || targets.has(task.targetId)) continue
          if (
            [task.name, ...(task.searchKeywords || [])].some((text) =>
              text.toLowerCase().includes(word)
            )
          ) {
            missingTargets.push(`${word}: ${task.name}`)
          }
        }
        window.ztools.commands.releaseSearch(result.sessionId, result.requestId)
      }
      // 使用本机目录验证跨来源去重，未装同名应用的系统仍应搜到内置入口。
      const cleanupName = '磁盘清理'
      const cleanupApp = catalog.find((item) => item.subType === 'app' && item.name === cleanupName)
      const cleanup = await window.ztools.commands.query({
        sessionId: 'windows-settings-e2e',
        requestId: ++requestId,
        context: {
          searchQuery: cleanupName,
          pastedText: null,
          pastedFiles: null,
          pastedImage: null
        }
      })
      if (cleanup.error) throw new Error(cleanup.error)
      const cleanupPaths = cleanup.bestSearchResults
        .filter((item) => item.name === cleanupName)
        .map((item) => item.path)
      window.ztools.commands.releaseSearch(cleanup.sessionId, cleanup.requestId)

      const expectedIcons = [
        web?.icon,
        catalog.find((item) => item.path === 'netplwiz.exe')?.icon,
        catalog.find((item) => item.path === 'ms-settings:display')?.icon
      ]
      const icons = await Promise.all(
        expectedIcons.map(async (icon) => {
          if (!icon) return null
          const response = await fetch(icon)
          if (!response.ok) throw new Error('设置图标请求失败 ' + response.status)
          const bytes = [...new Uint8Array(await response.arrayBuffer())]
          return { png: bytes.slice(0, 4).join(',') === '137,80,78,71', contents: bytes.join(',') }
        })
      )
      return {
        query,
        web,
        searches,
        cleanupAppPath: cleanupApp?.path,
        cleanupPaths,
        icons,
        missingTargets,
        systemCount: settings.length,
        featureCount: new Set(settings.map((item) => item.targetId)).size,
        displayCount: settings.filter((item) => item.path === 'ms-settings:display').length
      }
    }, credential)
    expect(report.missingTargets).toEqual([])
    expect(report.featureCount).toBeLessThan(report.systemCount)
    expect(report.displayCount).toBeGreaterThan(1)
    expect(report.web).toBeDefined()
    const passwords = report.searches[report.query]
    expect(passwords.find((item) => item.path === report.web?.path)?.ranges).toEqual([])
    expect(passwords.some((item) => item.path === 'netplwiz.exe')).toBeTruthy()
    if (report.cleanupAppPath) {
      expect(report.cleanupPaths).toContain(report.cleanupAppPath)
      expect(report.cleanupPaths).not.toContain('cleanmgr.exe')
    } else {
      expect(report.cleanupPaths).toContain('cleanmgr.exe')
    }
    for (const [word, results] of Object.entries(report.searches)) {
      expect(results.length, `「${word}」应返回设置项`).toBeGreaterThan(0)
      expect(results.every((item) => !!item.targetId)).toBe(true)
      expect(new Set(results.map((item) => item.targetId)).size, word).toBe(results.length)
    }
    expect(report.icons.every((icon) => icon?.png)).toBeTruthy()
    expect(new Set(report.icons.map((icon) => icon?.contents)).size).toBe(3)

    // 等待查询正文和结果内的 PNG 实际显示，再记录可见窗口。
    await search.fill(report.query)
    const result = page
      .locator('.app-item, .list-item')
      .filter({ hasText: passwords[0].name })
      .first()
    await expect(result).toBeVisible()
    await expect
      .poll(() => result.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0)
    await page.screenshot({ path: testInfo.outputPath('windows-settings-password.png') })
    await fs.writeFile(
      testInfo.outputPath('windows-settings-results.json'),
      JSON.stringify(
        {
          systemCount: report.systemCount,
          featureCount: report.featureCount,
          searches: report.searches,
          diskCleanupPaths: report.cleanupPaths
        },
        null,
        2
      )
    )

    await test.step('所有指令分批挂载，并在窄窗口保持分类标签单行', async () => {
      await search.fill('所有指令')
      await page.locator('.app-item, .list-item').filter({ hasText: '所有指令' }).first().click()
      const context = page.context()
      await expect
        .poll(() => context.pages().some((p) => p.url().startsWith(settingsUrl)))
        .toBe(true)
      const settings = context.pages().find((p) => p.url().startsWith(settingsUrl))!
      // 「系统」入口和停止指令同组，卡片应优先显示功能图标，且不与清除记录共用。
      await settings.getByRole('button', { name: /^系统\s*\d+$/ }).click()
      for (const [title, icon] of [
        ['停止所有插件', '/clear.png'],
        ['清除使用记录', '/clear-history.png'],
        ['清空回收站', 'ztools-icon://system-trash']
      ]) {
        const card = settings.locator('.feature-card').filter({
          has: settings.getByText(title, { exact: true })
        })
        const image = card.locator('.feature-icon img')
        await image.scrollIntoViewIfNeeded()
        await expect
          .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
          .toBeGreaterThan(0)
        expect((await image.getAttribute('src'))?.endsWith(icon)).toBe(true)
      }
      const source = settings.getByRole('button', { name: /^系统设置/ })
      const cards = settings.locator('.command-card')
      const list = settings.locator('div.overflow-y-auto').filter({ has: cards }).last()
      await source.click()
      await expect(cards).toHaveCount(40)
      await expect(source.getByText(String(report.systemCount), { exact: true })).toBeVisible()
      await expect(settings.locator('.tab-btn.active .tab-count')).toHaveText(
        String(report.systemCount)
      )

      // 默认仅挂载功能首项，手动展开后每个子项都有自己的操作菜单。
      const display = list.locator('.command-card[data-command-path="ms-settings:display"]')
      const toggle = display.getByRole('button', { name: /相关指令$/ })
      await expect(display).toHaveCount(1)
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(toggle).toContainText(`${report.displayCount} 条`)
      await toggle.click()
      await expect(display).toHaveCount(report.displayCount)
      await expect(display.nth(1).locator('.command-title')).not.toHaveText('')
      await expect(display.nth(1).locator('.command-icon img')).toBeVisible()
      const screenshot = await app!.evaluate(async ({ webContents }, url) => {
        const view = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(url))
        if (!view) throw new Error('未找到设置插件视图')
        return (await view.capturePage()).toPNG().toString('base64')
      }, settingsUrl)
      await fs.writeFile(
        testInfo.outputPath('windows-settings-group.png'),
        Buffer.from(screenshot, 'base64')
      )

      // 在独立菜单窗口逐条验证隔离测试库中的禁用状态，并在测试结束前恢复。
      const childMenu = display.nth(1).getByRole('button', { name: '更多操作' })
      await childMenu.click()
      await expect(childMenu).toHaveAttribute('data-state', 'open')
      await expect
        .poll(() => app!.windows().some((p) => p.url().endsWith('/floating-overlay.html')))
        .toBe(true)
      const menu = app!.windows().find((p) => p.url().endsWith('/floating-overlay.html'))!
      const disable = menu.getByRole('menuitem', { name: '禁用指令', exact: true })
      await disable.click()
      await expect(childMenu).toHaveAttribute('aria-expanded', 'false')
      const firstMenu = display.first().getByRole('button', { name: '更多操作' })
      await firstMenu.click()
      await expect(disable).toBeVisible()
      await menu.keyboard.press('Escape')
      await expect(firstMenu).toHaveAttribute('aria-expanded', 'false')
      await childMenu.click()
      await menu.getByRole('menuitem', { name: '启用指令', exact: true }).click()
      await expect(childMenu).toHaveAttribute('aria-expanded', 'false')
      await toggle.click()
      await expect(cards).toHaveCount(40)

      // 只滚动右侧面板，验证达到底部前已追加下一批。
      const first = await cards.first().locator('.command-title').textContent()
      await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight - el.clientHeight - 120
      })
      await expect(cards).toHaveCount(80)
      await expect(cards.first().locator('.command-title')).toHaveText(first!)

      // 用尚未挂载的内置项验证搜索仍覆盖完整目录，清空后恢复首批。
      const cleanup = cards.filter({ hasText: 'cleanmgr.exe' })
      await expect(cleanup).toHaveCount(0)
      await search.fill('cleanmgr.exe')
      await expect(cleanup).toBeVisible()
      await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0)
      // 搜索自动展开命中组，清空后回到首批折叠状态。
      await search.fill('ms-settings:display')
      await expect(display).toHaveCount(report.displayCount)
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await search.fill('')
      await expect(cards).toHaveCount(40)
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')

      // 收窄视口并检查发生溢出的 URI，以及标签文字的实际行数。
      await search.fill('ms-settings:display-advancedgraphics')
      const graphics = cards.filter({ has: settings.getByText('显示卡', { exact: true }) })
      await settings.setViewportSize({ width: 580, height: 420 })
      await expect(graphics.locator('.meta-path')).toHaveText(
        'ms-settings:display-advancedgraphics'
      )
      expect(
        await graphics.locator('.meta-path').evaluate((el) => el.scrollWidth > el.clientWidth)
      ).toBe(true)
      const tag = graphics.locator('.meta-tag')
      await expect(tag).toHaveText('系统')
      expect(
        await tag.evaluate((el) => {
          const text = document.createRange()
          text.selectNodeContents(el)
          return text.getClientRects().length
        })
      ).toBe(1)
    })
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
