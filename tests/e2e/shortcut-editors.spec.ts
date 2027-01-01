import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'

test('快捷键和别名添加页共享紧凑布局，支持选择目标和窄窗口操作', async ({
  browserName: _browserName
}, testInfo) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-shortcut-editors-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined

  try {
    // 从隔离的宿主启动设置插件，以实际的 WebContentsView 验证滚动条和视口。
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
    const host = await app.firstWindow()
    await host.locator('.search-input').fill('快捷键')
    await host.locator('.app-item, .list-item').filter({ hasText: '快捷键' }).first().click()
    const pages = host.context()
    await expect.poll(() => pages.pages().some((p) => p.url().startsWith(settingsUrl))).toBe(true)
    const settings = pages.pages().find((p) => p.url().startsWith(settingsUrl))!
    const list = settings.locator('.scrollable-content')
    const editor = settings.locator('.detail-panel')
    // 等待宿主完成插件视图初始尺寸分配后再记录原始视口，避免抢在 setExpendHeight 前读到 0x0。
    await expect.poll(() => settings.evaluate(() => innerWidth)).toBeGreaterThan(0)
    const originalSize = await settings.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    await settings.emulateMedia({ reducedMotion: 'no-preference' })
    const slides = await settings.evaluateHandle(() => {
      const panels: string[] = []
      document.addEventListener('transitionstart', (event) => {
        if (event.propertyName === 'transform' && event.target instanceof HTMLElement) {
          if (event.target.matches('.detail-panel')) panels.push('editor')
          if (event.target.matches('.scrollable-content')) panels.push('list')
        }
      })
      return panels
    })

    for (const tab of ['全局快捷键', '应用快捷键', '指令别名']) {
      await test.step(tab, async () => {
        const isAlias = tab === '指令别名'
        await list.getByRole('tab', { name: tab, exact: true }).click()
        await slides.evaluate((items) => {
          items.length = 0
        })
        await list.getByRole('button', { name: isAlias ? '添加映射' : '添加快捷键' }).click()
        await expect(editor.locator('.topbar-title')).toHaveText('添加' + tab)
        await expect(list).toBeHidden()
        await expect
          .poll(() => slides.evaluate((items) => [...items].sort()))
          .toEqual(['editor', 'list'])
        await expect(editor.locator('.editor-main')).toHaveCSS('display', 'grid')
        const group = editor
          .locator('.plugin-selector-item')
          .filter({ has: settings.getByText('设置', { exact: true }) })
        await expect(group).toBeVisible()
        await expect(editor.locator('.target-card')).toHaveCount(0)

        // 等正文就绪、上一页的保存提示消失后，截取各自的添加初始态。
        await expect(settings.locator('.toast')).toBeHidden()
        const png = await app!.evaluate(async ({ webContents }, url) => {
          const plugin = webContents
            .getAllWebContents()
            .find((view) => view.getURL().startsWith(url))!
          return (await plugin.capturePage()).toPNG().toString('base64')
        }, settingsUrl)
        await fs.writeFile(testInfo.outputPath(tab + '.png'), Buffer.from(png, 'base64'))

        // 录制快捷键或输入别名后，实际进入分组选择指令。
        if (isAlias) {
          const alias = editor.getByLabel('自定义别名')
          await expect(alias).toBeFocused()
          await alias.fill('测试设置别名')
        } else {
          const recorder = editor.locator('.hotkey-input')
          await recorder.click()
          await expect(recorder).toHaveClass(/recording/)
          // 应用快捷键使用物理数字键，只有 macOS 将 Alt 录为 Option。
          const isApp = tab === '应用快捷键'
          const altDigit = process.platform === 'darwin' ? 'Option+1' : 'Alt+1'
          await expect(async () => {
            await settings.keyboard.press(isApp ? 'Alt+Digit1' : 'Control+Shift+K')
            await expect(recorder).toContainText(isApp ? altDigit : 'K', { timeout: 500 })
          }).toPass({ timeout: 5000 })
        }
        await group.click()
        const command = editor.locator('.command-selector-item').last()
        await command.scrollIntoViewIfNeeded()
        const targets = editor.locator('.selector-list')
        expect(await targets.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
        await expect(targets).toHaveCSS('padding-inline-end', '12px')
        await expect(targets).toHaveCSS('scrollbar-width', 'auto')
        expect(
          await targets.evaluate(
            (el) => getComputedStyle(el, '::-webkit-scrollbar-track').backgroundColor
          )
        ).toBe('rgba(0, 0, 0, 0)')
        await command.click()
        await expect(editor.locator('.target-card')).toBeVisible()
        const save = editor.getByRole('button', { name: '确定', exact: true })
        await expect(save).toBeEnabled()

        // 收窄后可以滚动到目标，底部操作始终留在视口内。
        await settings.setViewportSize({ width: 520, height: 420 })
        await expect(editor.locator('.editor-main')).toHaveCSS('flex-direction', 'column')
        await editor.getByPlaceholder('搜索该分组的指令').scrollIntoViewIfNeeded()
        await expect(editor.getByPlaceholder('搜索该分组的指令')).toBeInViewport({ ratio: 1 })
        await expect(save).toBeInViewport({ ratio: 1 })
        await settings.setViewportSize(originalSize)
        // 全局快捷键验到录制完成即取消，应用快捷键与别名则写入临时测试库。
        if (tab === '全局快捷键') await editor.getByRole('button', { name: '取消' }).click()
        else await save.click()
        await expect(editor).toHaveCount(0)
        await expect
          .poll(() => slides.evaluate((items) => [...items].sort()))
          .toEqual(['editor', 'editor', 'list', 'list'])
        if (isAlias) await expect(list.getByText('测试设置别名', { exact: true })).toBeVisible()
      })
    }
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
