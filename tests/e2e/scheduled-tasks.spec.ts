import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const SETTINGS_ORIGIN = 'http://127.0.0.1:15177'

/**
 * 在设置插件 WebContentsView 内执行一段页面脚本。
 * @param app 当前 Electron 实例。
 * @param script 要在设置插件页面中执行的 JavaScript。
 * @returns 页面脚本返回值。
 * @throws 未找到设置插件 WebContentsView 时抛出错误。
 */
async function executeInSettings(app: ElectronApplication, script: string): Promise<unknown> {
  return app.evaluate(
    async ({ webContents }, { source, origin }) => {
      const contents = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith(origin))
      if (!contents) throw new Error('未找到设置插件 WebContentsView')
      return contents.executeJavaScript(source)
    },
    { source: script, origin: SETTINGS_ORIGIN }
  )
}

/**
 * 读取设置插件当前显示的文本。
 * @param app 当前 Electron 实例。
 * @returns 页面文本，设置插件尚未打开时为空字符串。
 */
async function settingsText(app: ElectronApplication): Promise<string> {
  return executeInSettings(app, 'document.body.innerText').then(
    (text) => String(text),
    () => ''
  )
}

test('runs a scheduled command in the background at its time', async ({}, testInfo) => {
  test.setTimeout(90_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-scheduled-tasks-'))
  const pluginRoot = path.join(dataRoot, 'schedule-fixture')
  const payloadFile = path.join(dataRoot, 'payload.json')
  const plugin = {
    name: 'schedule-fixture',
    title: 'Schedule Fixture',
    version: '1.0.0',
    preload: 'preload.js',
    features: [{ code: 'ping', cmds: ['Scheduled Ping'] }]
  }
  let app: ElectronApplication | undefined
  await fs.mkdir(pluginRoot, { recursive: true })
  await fs.mkdir(path.join(dataRoot, 'legacy'), { recursive: true })
  await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify(plugin))
  // 无界面功能直接把进入参数写到文件，便于确认指令确实被调度器运行。
  await fs.writeFile(
    path.join(pluginRoot, 'preload.js'),
    `const save = action => require('node:fs').writeFileSync(${JSON.stringify(payloadFile)}, JSON.stringify(action))
window.exports = { ping: { mode: 'none', args: { enter: save } } }
`
  )

  try {
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => !!entry[1])
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: path.join(dataRoot, 'legacy'),
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: SETTINGS_ORIGIN
      }
    })
    const page = await app.firstWindow()
    const searchInput = page.locator('.search-input')
    await expect(searchInput).toBeVisible()
    await page.evaluate(
      async (plugin) => {
        const current = (await window.ztools.dbGet('plugins')) || []
        await window.ztools.dbPut('plugins', [...current, plugin])
      },
      { ...plugin, path: pluginRoot }
    )

    // 从搜索框直达设置插件的定时任务页面。
    await searchInput.fill('定时任务')
    await page.locator('.app-item, .list-item').filter({ hasText: '定时任务' }).first().click()
    await expect.poll(() => settingsText(app!), { timeout: 30_000 }).toContain('暂无定时任务')

    const settings = page
      .context()
      .pages()
      .find((view) => view.url().startsWith(SETTINGS_ORIGIN))!
    const list = settings.locator('.scrollable-content')
    const editor = settings.locator('.detail-panel')
    await settings.emulateMedia({ reducedMotion: 'no-preference' })

    // 在插件视图里记录浏览器实际启动的位移动画，分别验证进入和返回两侧都参与。
    const transitions = await settings.evaluateHandle(() => {
      const panels: string[] = []
      document.addEventListener(
        'transitionstart',
        (event) => {
          if (event.propertyName !== 'transform' || !(event.target instanceof HTMLElement)) return
          if (event.target.matches('.scrollable-content')) panels.push('list')
          if (event.target.matches('.detail-panel')) panels.push('editor')
        },
        true
      )
      return panels
    })
    await list.getByRole('button', { name: '添加任务' }).click()
    await expect(editor.locator('.topbar-title')).toHaveText('添加定时任务')
    await expect(list).toBeHidden()
    await expect
      .poll(() => transitions.evaluate((panels) => [...panels].sort()))
      .toEqual(['editor', 'list'])

    // 默认窗口应能一行展示四种频率，两栏都要在内容与滚动条之间留白。
    await expect(editor.locator('.plugin-selector-item').first()).toBeVisible()
    const kinds = editor.locator('.kind-group button')
    await expect(kinds).toHaveCount(4)
    expect(
      await kinds.evaluateAll(
        (items) => new Set(items.map((item) => item.getBoundingClientRect().top)).size
      )
    ).toBe(1)
    // 直接截取可见的设置插件，保留默认添加页的布局供核对。
    const screenshot = await app.evaluate(async ({ webContents }, origin) => {
      const pluginView = webContents
        .getAllWebContents()
        .find((view) => view.getURL().startsWith(origin))!
      return (await pluginView.capturePage()).toPNG().toString('base64')
    }, SETTINGS_ORIGIN)
    await fs.writeFile(
      testInfo.outputPath('scheduled-task-editor.png'),
      Buffer.from(screenshot, 'base64')
    )
    await editor.getByRole('button', { name: '每周' }).click()
    await expect(editor.locator('.weekday-group button')).toHaveCount(7)
    await expect(editor.locator('.weekday-group')).toBeInViewport({ ratio: 1 })

    // 在长指令列表滚动到底部，再测量扣除滚动条宽度后的实际留白。
    await editor
      .locator('.plugin-selector-item')
      .filter({ has: settings.getByText('设置', { exact: true }) })
      .click()
    await editor.locator('.command-selector-item').last().scrollIntoViewIfNeeded()
    expect(
      await editor.locator('.selector-list').evaluate((pane) => pane.scrollTop)
    ).toBeGreaterThan(0)
    for (const [container, child] of [
      ['.editor-form', 'input'],
      ['.selector-list', '.command-selector-item']
    ]) {
      const gap = await editor.locator(container).evaluate((pane, selector) => {
        const right = pane.querySelector(selector)!.getBoundingClientRect().right
        return pane.getBoundingClientRect().left + pane.clientWidth - right
      }, child)
      expect(gap).toBeGreaterThanOrEqual(11)
    }

    // 在有溢出的列表上检查宿主滚动条，避免原生白色轨道盖住窗口材质。
    const targets = editor.locator('.selector-list')
    await expect(targets).toHaveCSS('scrollbar-width', 'auto')
    for (const colorScheme of ['light', 'dark'] as const) {
      await settings.emulateMedia({ colorScheme })
      const track = await targets.evaluate(
        (pane) => getComputedStyle(pane, '::-webkit-scrollbar-track').backgroundColor
      )
      expect(track).toBe('rgba(0, 0, 0, 0)')
    }
    await settings.emulateMedia({ colorScheme: null })

    // 收窄插件视口后，用户仍能滚动到目标选择区并随时访问底部操作。
    const originalViewport = await settings.evaluate(() => ({
      width: innerWidth,
      height: innerHeight
    }))
    await settings.setViewportSize({ width: 520, height: 420 })
    await expect(editor.locator('.editor-main')).toHaveCSS('flex-direction', 'column')
    await editor.locator('.selector-title').scrollIntoViewIfNeeded()
    await expect(editor.locator('.selector-title')).toBeInViewport({ ratio: 1 })
    await expect(editor.getByRole('button', { name: '确定' })).toBeInViewport({ ratio: 1 })
    await settings.setViewportSize(originalViewport)
    await editor.getByRole('button', { name: '取消' }).click()
    await expect(editor).toHaveCount(0)
    await expect
      .poll(() => transitions.evaluate((panels) => [...panels].sort()))
      .toEqual(['editor', 'editor', 'list', 'list'])

    const saved = await executeInSettings(
      app,
      `window.ztools.internal.saveScheduledTask({
        name: '定时 Ping',
        target: 'schedule-fixture/Scheduled Ping',
        enabled: true,
        schedule: { kind: 'once', at: Date.now() + 3000 },
        catchUp: false
      })`
    )
    expect(saved).toMatchObject({ success: true })
    await expect.poll(() => settingsText(app!)).toContain('定时 Ping')
    await expect(fs.readFile(payloadFile, 'utf8')).rejects.toThrow()

    await expect
      .poll(
        async () => {
          try {
            return JSON.parse(await fs.readFile(payloadFile, 'utf8'))
          } catch {
            return null
          }
        },
        { timeout: 20_000 }
      )
      .toMatchObject({ code: 'ping', type: 'text' })

    // 单次任务运行后自动停用，结果写回任务记录。
    await expect
      .poll(() => executeInSettings(app!, 'window.ztools.internal.getScheduledTasks()'))
      .toMatchObject([
        { name: '定时 Ping', enabled: false, nextRunAt: null, lastRun: { status: 'success' } }
      ])

    // 定时启动与全局快捷键一样会切换到目标插件，返回搜索后重新进入页面确认列表展示本次结果。
    await page.locator('.plugin-tag-close').click()
    await searchInput.fill('定时任务')
    await page.locator('.app-item, .list-item').filter({ hasText: '定时任务' }).first().click()
    await expect.poll(() => settingsText(app!)).toMatch(/未计划 · 上次 .+ 成功/)

    // 编辑既有任务同样支持返回；减少动态效果时直接进入表单并响应 Esc。
    const reopenedSettings = page
      .context()
      .pages()
      .find((view) => view.url().startsWith(SETTINGS_ORIGIN))!
    await reopenedSettings.emulateMedia({ reducedMotion: 'reduce' })
    await reopenedSettings.getByTitle('编辑', { exact: true }).click()
    const form = reopenedSettings.locator('.detail-panel')
    await expect(form.locator('.topbar-title')).toHaveText('编辑定时任务')
    await expect(form.getByPlaceholder('可选，默认显示目标指令')).toHaveValue('定时 Ping')
    await expect(form).toHaveCSS('transition-duration', '0s')
    await reopenedSettings.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
