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
const SETTINGS_ORIGIN = 'http://127.0.0.1:15177'
const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
const launchArgs = displayName
  ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
  : [projectRoot]

/**
 * 核对后台测试窗口的实际位置和系统焦点。
 * @param app 当前 Electron 实例。
 * @param page 窗口承载的页面。
 * @returns 断言结束后完成的 Promise。
 */
async function expectBackgroundWindow(app: ElectronApplication, page: Page): Promise<void> {
  if (!displayName) return

  // 根据实际窗口边界确定归属，并检查整扇窗口都位于目标显示器。
  const window = await app.browserWindow(page)
  const bounds = await window.evaluate((win) => win.getBounds())
  const display = await app.evaluate(({ screen }, rect) => screen.getDisplayMatching(rect), bounds)
  expect(display.label).toBe(displayName)
  expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
  expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
  expect(await window.evaluate((win) => win.isFocused())).toBe(false)
}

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

/**
 * 等待真实定时任务确认窗出现，并确保正文和操作按钮已经绘制。
 * @param host 搜索窗口或发起调用的插件页面
 * @returns 可操作的定时任务确认窗
 * @throws 弹窗没有出现时由 Playwright 抛出超时错误
 */
async function waitForScheduledTaskRequest(host: Page): Promise<Page> {
  const find = (): Page | undefined =>
    host
      .context()
      .pages()
      .find((view) => view.url().includes('ztools-scheduled-task-request'))
  await expect.poll(() => Boolean(find()), { timeout: 15_000 }).toBe(true)
  const popup = find()!
  await expect(popup.getByRole('button', { name: '创建任务' })).toBeVisible()
  return popup
}

test('指令目录按变更刷新，本地启动项立即出现在定时任务目标列表', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-scheduled-targets-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const targetPath = path.join(dataRoot, 'E2E Local Target.txt')
  let app: ElectronApplication | undefined
  try {
    await fs.mkdir(legacyRoot)
    await fs.writeFile(targetPath, 'local shortcut fixture')
    app = await electron.launch({
      args: launchArgs,
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: SETTINGS_ORIGIN
      }
    })
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeVisible()
    await host.locator('.search-input').fill('定时任务')
    await host.locator('.app-item, .list-item').filter({ hasText: '定时任务' }).first().click()
    await expect.poll(() => settingsText(app!)).toContain('暂无定时任务')

    await expectBackgroundWindow(app, host)

    const settings = host
      .context()
      .pages()
      .find((view) => view.url().startsWith(SETTINGS_ORIGIN))!
    const editor = settings.locator('.detail-panel')
    const localTargets = editor.locator('.plugin-selector-item').filter({
      has: settings.getByText('本地启动项', { exact: true })
    })
    await settings.getByRole('button', { name: '添加任务' }).click()
    await expect(editor.locator('.plugin-selector-item').first()).toBeVisible()
    await expect(localTargets).toHaveCount(0)

    // 目录已预热，仅观察两次读取期间发送给搜索线程的重建请求。
    const rebuilds = await app.evaluate(async ({ webContents }, origin) => {
      const settings = webContents
        .getAllWebContents()
        .find((view) => view.getURL().startsWith(origin))!
      const { Worker } = process.getBuiltinModule('node:worker_threads')!
      const postMessage = Worker.prototype.postMessage
      let count = 0
      Worker.prototype.postMessage = function (...args: Parameters<typeof postMessage>): void {
        if (args[0]?.type === 'catalog') count++
        return postMessage.apply(this, args)
      }
      try {
        await settings.executeJavaScript(
          '(async () => { await window.ztools.internal.getCommands(); await window.ztools.internal.getCommands() })()'
        )
        return count
      } finally {
        Worker.prototype.postMessage = postMessage
      }
    }, SETTINGS_ORIGIN)
    expect(rebuilds).toBe(0)

    // 通过本地启动页使用的 IPC 写入真实文件路径，检查成功后的第一次读取。
    const menu = settings.locator('.setting-hone-menu')
    await menu.getByText('本地启动', { exact: true }).click()
    await expect(editor).toHaveCount(0)
    expect(
      await executeInSettings(
        app,
        `window.ztools.internal.localShortcuts.addByPath(${JSON.stringify(targetPath)})`
      )
    ).toMatchObject({ success: true })
    expect(
      await executeInSettings(
        app,
        `window.ztools.internal.getCommands().then(({ commands }) =>
      commands.find((command) => command.subType === 'local-shortcut' && command.path === ${JSON.stringify(targetPath)}))`
      )
    ).toMatchObject({ name: 'E2E Local Target', path: targetPath })

    await menu.getByText('定时任务', { exact: true }).click()
    await expect(settings.getByText('暂无定时任务')).toBeVisible()
    await settings.getByRole('button', { name: '添加任务' }).click()
    await localTargets.click()
    const target = editor.locator('.command-selector-item').filter({ hasText: 'E2E Local Target' })
    await expect(target).toContainText(targetPath)
    await target.click()
    await expect(editor.getByRole('button', { name: '确定' })).toBeEnabled()
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})

test('runs a scheduled command in the background at its time', async ({
  browserName: _browserName
}, testInfo) => {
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
      args: launchArgs,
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
    await expectBackgroundWindow(app, page)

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

    // 默认窗口应能一行展示五种频率，两栏都要在内容与滚动条之间留白。
    await expect(editor.locator('.plugin-selector-item').first()).toBeVisible()
    const kinds = editor.locator('.kind-group button')
    await expect(kinds).toHaveCount(5)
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
    await editor.getByRole('tab', { name: 'Cron' }).click()
    await editor.getByLabel('Cron 表达式').fill('0 9 * * 1-5')
    await expect(editor.getByLabel('时区', { exact: true })).toHaveCount(0)
    await expect(editor.locator('.cron-preview li')).toHaveCount(3)
    await editor.getByRole('tab', { name: '每周' }).click()
    await expect(editor.locator('.weekday-group button')).toHaveCount(7)
    await expect(editor.locator('.weekday-group')).toBeInViewport({ ratio: 1 })

    // 验证时间选择器在独立跨窗浮层中完整渲染，不被 541px 宿主视口底边裁切且支持实时更新。
    await editor.getByRole('button', { name: '打开时间选择器' }).click()
    await expect
      .poll(
        () =>
          app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows().find(
              (item) =>
                !item.isDestroyed() &&
                item.isVisible() &&
                item.webContents.getURL().endsWith('/floating-overlay.html')
            )
            return win ? win.getContentBounds().height : 0
          }),
        { timeout: 5_000 }
      )
      .toBeGreaterThanOrEqual(240)
    const timePopoverState = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(
        (item) =>
          !item.isDestroyed() &&
          item.isVisible() &&
          item.webContents.getURL().endsWith('/floating-overlay.html')
      )!
      const bounds = win.getContentBounds()
      const metrics = await win.webContents.executeJavaScript(`(() => {
        const surface = document.querySelector('.floating-popover-surface')
        const confirmBtn = [...document.querySelectorAll('button')].find(
          (btn) => btn.textContent?.trim() === '确定'
        )
        const hourBtn = document.querySelector('[aria-label="选择小时"] [data-time-value="14"]')
        const minBtn = document.querySelector('[aria-label="选择分钟"] [data-time-value="35"]')
        if (!surface || !confirmBtn || !hourBtn || !minBtn) return null
        hourBtn.click()
        minBtn.click()
        const sRect = surface.getBoundingClientRect()
        const cRect = confirmBtn.getBoundingClientRect()
        return {
          surfaceHeight: Math.ceil(sRect.height),
          confirmBottom: Math.ceil(cRect.bottom)
        }
      })()`)
      return { winHeight: bounds.height, metrics }
    })
    expect(timePopoverState.metrics).not.toBeNull()
    expect(timePopoverState.winHeight).toBeGreaterThanOrEqual(
      timePopoverState.metrics.confirmBottom
    )
    await expect(editor.getByLabel('运行时间', { exact: true })).toContainText('14')
    await expect(editor.getByLabel('运行时间', { exact: true })).toContainText('35')
    // 点击独立浮层中的「确定」按钮后浮层关闭。
    await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(
        (item) =>
          !item.isDestroyed() &&
          item.isVisible() &&
          item.webContents.getURL().endsWith('/floating-overlay.html')
      )
      await win?.webContents.executeJavaScript(`(() => {
        const confirmBtn = [...document.querySelectorAll('button')].find(
          (btn) => btn.textContent?.trim() === '确定'
        )
        confirmBtn?.click()
      })()`)
    })
    await expect
      .poll(
        () =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some(
              (item) =>
                !item.isDestroyed() &&
                item.isVisible() &&
                item.webContents.getURL().endsWith('/floating-overlay.html')
            )
          ),
        { timeout: 5_000 }
      )
      .toBe(false)

    // 切到「仅一次」验证日期时间独立跨窗浮层同样完整渲染不被裁切。
    await editor.getByRole('tab', { name: '仅一次' }).click()
    await editor.getByRole('button', { name: '打开日期时间选择器' }).click()
    await expect
      .poll(
        () =>
          app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows().find(
              (item) =>
                !item.isDestroyed() &&
                item.isVisible() &&
                item.webContents.getURL().endsWith('/floating-overlay.html')
            )
            return win ? win.getContentBounds().width : 0
          }),
        { timeout: 5_000 }
      )
      .toBeGreaterThanOrEqual(300)
    await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(
        (item) =>
          !item.isDestroyed() &&
          item.isVisible() &&
          item.webContents.getURL().endsWith('/floating-overlay.html')
      )
      await win?.webContents.executeJavaScript(`(() => {
        const confirmBtn = [...document.querySelectorAll('button')].find(
          (btn) => btn.textContent?.trim() === '确定'
        )
        confirmBtn?.click()
      })()`)
    })
    await expect
      .poll(
        () =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some(
              (item) =>
                !item.isDestroyed() &&
                item.isVisible() &&
                item.webContents.getURL().endsWith('/floating-overlay.html')
            )
          ),
        { timeout: 5_000 }
      )
      .toBe(false)
    await editor.getByRole('tab', { name: '每周' }).click()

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
    await expect(list.locator('.task-item').filter({ hasText: '定时 Ping' })).toContainText(
      '手动添加'
    )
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
    await reopenedSettings.getByRole('button', { name: '编辑', exact: true }).click()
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

test('插件通过 scheduledTasks.on 接收试运行和到期任务，支持后台冷启动', async ({
  browserName: _browserName
}, testInfo) => {
  test.setTimeout(60_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-scheduled-'))
  const pluginPath = path.join(dataRoot, 'schedule-source')
  const payloadFile = path.join(dataRoot, 'scheduled-action.json')
  const manifest = {
    name: 'schedule-source',
    title: '报表插件',
    version: '1.0.0',
    main: 'index.html',
    preload: 'preload.js',
    features: [{ code: 'open', cmds: ['打开报表插件'] }]
  }
  let app: ElectronApplication | undefined
  try {
    // 真实插件视图通过公开 preload API 请求，测试直接操作确认窗。
    await fs.mkdir(pluginPath)
    await fs.mkdir(path.join(dataRoot, 'legacy'))
    await fs.writeFile(path.join(pluginPath, 'plugin.json'), JSON.stringify(manifest))
    await fs.writeFile(path.join(pluginPath, 'index.html'), '<main>报表任务测试插件</main>')
    await fs.writeFile(
      path.join(pluginPath, 'preload.js'),
      `window.registerScheduledHandler = () => {
        window.unregisterScheduledHandler = ztools.scheduledTasks.on(async trigger => {
          await require('node:fs/promises').writeFile(${JSON.stringify(payloadFile)}, JSON.stringify(trigger))
        })
      }
      window.registerScheduledHandler()`
    )
    app = await electron.launch({
      args: launchArgs,
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: path.join(dataRoot, 'legacy'),
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: SETTINGS_ORIGIN
      }
    })
    const page = await app.firstWindow()
    await page.evaluate(
      async (record) => {
        const installed = (await window.ztools.dbGet('plugins')) || []
        await window.ztools.dbPut('plugins', [...installed, record])
      },
      { ...manifest, path: pluginPath }
    )
    const search = page.locator('.search-input')
    await search.fill('打开报表插件')
    await page.locator('.app-item, .list-item').filter({ hasText: '打开报表插件' }).first().click()
    await expect
      .poll(() =>
        page
          .context()
          .pages()
          .some((view) => view.url().includes('/schedule-source/index.html'))
      )
      .toBe(true)
    const plugin = page
      .context()
      .pages()
      .find((view) => view.url().includes('/schedule-source/index.html'))!
    await expect(plugin.getByText('报表任务测试插件')).toBeVisible()
    await expectBackgroundWindow(app, page)

    const options = {
      code: 'daily-report',
      title: '定时报表',
      schedule: { kind: 'cron' as const, expression: '0 9 * * 1-5' }
    }
    const create = (value: typeof options): Promise<{ success: boolean; reason?: string }> =>
      plugin.evaluate((options) => (window.ztools as any).scheduledTasks.create(options), value)
    // 未订阅时创建应失败。重新注册后才能弹出宿主确认窗。
    await plugin.evaluate('window.unregisterScheduledHandler()')
    expect(await create(options)).toMatchObject({
      success: false,
      error: expect.stringContaining('scheduledTasks.on')
    })
    await plugin.evaluate('window.registerScheduledHandler()')
    const rejected = create(options)
    const rejectedPopup = await waitForScheduledTaskRequest(page)
    await expectBackgroundWindow(app, rejectedPopup)
    await expect(rejectedPopup.getByRole('button', { name: '取消' })).toBeFocused()
    // Escape 在按下时关闭窗口，已关闭的页面无需接收抬键事件。
    await rejectedPopup.keyboard.down('Escape')
    expect(await rejected).toMatchObject({ success: false, reason: 'cancelled' })
    expect(await plugin.evaluate(() => (window.ztools as any).scheduledTasks.list())).toEqual([])

    const creation = create(options)
    const popup = await waitForScheduledTaskRequest(page)
    await expectBackgroundWindow(app, popup)
    await expect(popup.getByText('报表插件', { exact: true })).toBeVisible()
    await expect(popup.getByText('定时报表', { exact: true })).toBeVisible()
    await expect(popup.getByText('daily-report', { exact: true })).toBeVisible()
    await expect(popup.getByText('Cron 0 9 * * 1-5', { exact: true })).toBeVisible()
    await expect(
      popup.locator('.task-details > div').filter({ hasText: '下次执行' }).locator('dd')
    ).toHaveText(/09:00:00$/)
    await expect(popup.getByText('错过后补执行')).toBeVisible()
    const screenshot = await app.evaluate(async ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find((view) => view.getURL() === url)!
      return (await contents.capturePage()).toPNG().toString('base64')
    }, popup.url())
    await fs.writeFile(
      testInfo.outputPath('scheduled-task-request.png'),
      Buffer.from(screenshot, 'base64')
    )
    await popup.getByRole('button', { name: '创建任务' }).click()
    const created = await creation
    expect(created).toEqual({ success: true })
    const tasks = await plugin.evaluate(() => (window.ztools as any).scheduledTasks.list())
    expect(tasks).toEqual([
      {
        code: options.code,
        title: options.title,
        enabled: true,
        schedule: options.schedule,
        catchUp: false,
        nextRunAt: expect.any(Number)
      }
    ])
    expect(await create(options)).toEqual(created)
    expect(await create({ ...options, title: '其他计划' })).toMatchObject({
      reason: 'key_conflict'
    })
    expect(
      page
        .context()
        .pages()
        .some((view) => view.url().includes('ztools-scheduled-task-request'))
    ).toBe(false)

    // 保持设置页可见，结束插件实例后试运行，验证后台加载不切换视图。
    await page.locator('.plugin-tag-close').click()
    await search.fill('定时任务')
    await page.locator('.app-item, .list-item').filter({ hasText: '定时任务' }).first().click()
    await expect.poll(() => settingsText(app!)).toContain('插件：报表插件')
    const settings = page
      .context()
      .pages()
      .find((view) => view.url().startsWith(SETTINGS_ORIGIN))!
    const task = settings.locator('.task-item').filter({ hasText: '定时报表' })
    await expect(task.getByText('Cron 0 9 * * 1-5', { exact: true })).toBeVisible()
    await executeInSettings(app, `window.ztools.internal.killPlugin(${JSON.stringify(pluginPath)})`)
    await expect.poll(() => plugin.isClosed()).toBe(true)
    await task.getByRole('button', { name: '立即运行', exact: true }).click()
    await expect
      .poll(
        () =>
          fs
            .readFile(payloadFile, 'utf8')
            .then(JSON.parse)
            .catch(() => null),
        { timeout: 20_000 }
      )
      .toEqual({
        code: 'daily-report',
        title: '定时报表',
        scheduledAt: expect.any(Number)
      })
    await expect(task.getByText(/上次.*成功/)).toBeVisible()
    await expect(task).toBeVisible()

    // 再验证插件 API 创建的一次性计划能到点后台执行，回传准确的计划时间。
    const onceAt = Date.now() + 8000
    const onceCreation = app.evaluate(({ webContents }, at) => {
      const contents = webContents
        .getAllWebContents()
        .find((view) => view.getURL().includes('/schedule-source/index.html'))!
      return contents.executeJavaScript(`window.ztools.scheduledTasks.create({
        code: 'once-report', title: '一次性报表',
        schedule: { kind: 'once', at: ${at} }
      })`)
    }, onceAt)
    const oncePopup = await waitForScheduledTaskRequest(page)
    await expectBackgroundWindow(app, oncePopup)
    await expect(oncePopup.getByText('仅运行一次', { exact: true })).toBeVisible()
    await oncePopup.getByRole('button', { name: '创建任务' }).click()
    const once = await onceCreation
    expect(once).toEqual({ success: true })
    await executeInSettings(app, `window.ztools.internal.killPlugin(${JSON.stringify(pluginPath)})`)
    await expect
      .poll(
        () =>
          fs
            .readFile(payloadFile, 'utf8')
            .then(JSON.parse)
            .catch(() => null),
        { timeout: 20_000 }
      )
      .toEqual({ code: 'once-report', title: '一次性报表', scheduledAt: onceAt })
    const onceTask = settings.locator('.task-item').filter({ hasText: '一次性报表' })
    await expect(onceTask.getByText(/上次.*成功/)).toBeVisible()
    await expect(onceTask.getByRole('switch')).not.toBeChecked()
    const removed = await app.evaluate(({ webContents }) => {
      const contents = webContents
        .getAllWebContents()
        .find((view) => view.getURL().includes('/schedule-source/index.html'))!
      return contents.executeJavaScript("window.ztools.scheduledTasks.remove('once-report')")
    })
    expect(removed).toEqual({ success: true })
    await expect(onceTask).toHaveCount(0)
    await expect(task).toBeVisible()
    await executeInSettings(
      app,
      `window.ztools.internal.setPluginDisabled(${JSON.stringify(pluginPath)}, true)`
    )
    await expect(task).toContainText('插件已禁用')
    await expect(task.getByRole('switch')).not.toBeChecked()
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
