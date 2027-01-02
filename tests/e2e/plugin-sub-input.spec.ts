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
import { pathToFileURL } from 'node:url'

const projectRoot = path.resolve(__dirname, '../..')

interface SearchPlugin {
  name: string
  url: string
}

interface SearchState {
  instance: string
  enterCount: number
  focusRequests: number
  outCount: number
  query: string
  changes: string[]
  items: string[]
  body: string
}

interface SearchHost {
  app: ElectronApplication
  page: Page
  addPlugin: (name: string) => Promise<SearchPlugin>
  close: () => Promise<void>
}

/**
 * 创建源码 Electron 宿主，以及按剪贴板插件方式处理搜索和进入回调的夹具。
 * @returns 使用独立数据目录的宿主及插件安装、清理方法。
 * @throws 临时目录、插件文件或 Electron 启动失败时抛出错误。
 */
async function createSearchHost(): Promise<SearchHost> {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-sub-input-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  let app: ElectronApplication | undefined

  /**
   * 关闭本次测试实例并删除隔离数据，保留真实用户目录。
   * @returns 清理完成后的 Promise。
   */
  async function close(): Promise<void> {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }

  try {
    // 当前和旧数据目录都隔离，禁止测试启动迁移真实用户数据。
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: displayName
        ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
        : [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] =>
            Boolean(entry[1])
          )
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await app.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()

    /**
     * 安装使用公开搜索及退出 API 的独立插件，记录过滤结果和退出次数。
     * @param name 本次测试中唯一的插件与指令名称。
     * @returns 供启动及定位 WebContents 使用的插件身份。
     * @throws 插件文件或隔离注册表写入失败时抛出错误。
     */
    async function addPlugin(name: string): Promise<SearchPlugin> {
      const pluginRoot = path.join(dataRoot, name)
      const manifest = {
        name,
        title: name,
        version: '1.0.0',
        main: 'index.html',
        features: [{ code: 'search', cmds: [name] }]
      }
      await fs.mkdir(pluginRoot)
      await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify(manifest))
      await fs.writeFile(
        path.join(pluginRoot, 'index.html'),
        `<!doctype html><html><body><main id="results"></main><script>
const state = window.__searchState = {
  instance: crypto.randomUUID(), enterCount: 0, focusRequests: 0, outCount: 0, query: '', changes: [], items: []
}
/**
 * 根据插件内部关键词刷新正文，独立于宿主输入框的可见值。
 * @returns 无返回值。
 */
function refresh() {
  state.items = ['apple', 'banana'].filter(item => item.includes(state.query))
  document.querySelector('#results').textContent = state.items.join(', ') || '没有匹配记录'
}
/**
 * 消费宿主搜索通知并更新插件过滤条件。
 * @param details 宿主提供的搜索词。
 * @returns 无返回值。
 */
function onSearchChange(details) {
  state.query = details.text
  state.changes.push(details.text)
  refresh()
}
/**
 * 与剪贴板插件一致，在每次进入时重置搜索、刷新列表并聚焦搜索框。
 * @returns 操作完成后的 Promise。
 */
async function onEnter() {
  state.enterCount++
  state.query = ''
  await ztools.setSubInputValue('')
  refresh()
  ztools.subInputFocus()
  state.focusRequests++
}
/**
 * 记录插件退出，验证编辑输入期间没有意外触发生命周期切换。
 * @returns 无返回值。
 */
function onOut() {
  state.outCount++
}
ztools.setSubInput(onSearchChange, '搜索记录...', true)
ztools.onPluginEnter(onEnter)
ztools.onPluginOut(onOut)
refresh()
</script></body></html>`
      )
      await page.evaluate(
        async (plugin) => {
          const current = (await window.ztools.dbGet('plugins')) || []
          await window.ztools.dbPut('plugins', [...current, plugin])
        },
        { ...manifest, path: pluginRoot }
      )
      return { name, url: pathToFileURL(path.join(pluginRoot, 'index.html')).href }
    }

    return { app, page, addPlugin, close }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * 通过宿主指令入口以指定来源启动插件，避免依赖系统按键权限。
 * @param host 当前隔离宿主。
 * @param plugin 目标插件。
 * @param source 本次模拟的启动来源。
 * @returns 宿主接受启动请求后的 Promise。
 */
async function launchPlugin(
  host: SearchHost,
  plugin: SearchPlugin,
  source: 'global-shortcut' | 'search' = 'global-shortcut'
): Promise<void> {
  const result = await host.page.evaluate(
    ({ target, source }) =>
      window.ztools.commands.execute({
        target,
        source,
        context: { searchQuery: '', pastedImage: null, pastedFiles: null, pastedText: null }
      }),
    { target: plugin.name, source }
  )
  expect(result).toMatchObject({ success: true })
}

/**
 * 从插件自己的 WebContents 读取内部搜索状态及可见正文。
 * @param host 当前隔离宿主。
 * @param plugin 目标插件。
 * @returns 插件状态；实例尚未创建时返回 null。
 * @throws 插件脚本执行失败时抛出错误。
 */
async function readSearchState(
  host: SearchHost,
  plugin: SearchPlugin
): Promise<SearchState | null> {
  return host.app.evaluate(async ({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find((item) => item.getURL() === url)
    return contents
      ? contents.executeJavaScript(
          '({ ...window.__searchState, body: document.querySelector("#results").textContent })'
        )
      : null
  }, plugin.url)
}

/**
 * 等待宿主隐藏，覆盖失焦处理共用的隐藏入口而不受 E2E 失焦抑制影响。
 * @param host 当前隔离宿主。
 * @returns 确认窗口隐藏后的 Promise。
 */
async function hideHost(host: SearchHost): Promise<void> {
  await host.page.evaluate(() => window.ztools.hideWindow())
  await expect
    .poll(() =>
      host.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((window) => window.getTitle() === 'ZTools')
          ?.isVisible()
      )
    )
    .toBe(false)
}

/**
 * 从搜索页面进入夹具，并等待进入回调清空搜索的通知送达后再操作键盘。
 * @param host 当前隔离宿主。
 * @param plugin 目标插件。
 * @returns 插件搜索初始化完成后的 Promise。
 */
async function enterSearchPlugin(host: SearchHost, plugin: SearchPlugin): Promise<void> {
  const previous = await readSearchState(host, plugin)
  await launchPlugin(host, plugin)
  await expect
    .poll(() => readSearchState(host, plugin))
    .toMatchObject({
      enterCount: (previous?.enterCount ?? 0) + 1,
      query: '',
      changes: [...(previous?.changes ?? []), ''],
      body: 'apple, banana'
    })
}

test('自动分离时保留插件在标题栏加载前发出的搜索框聚焦请求', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-detached')
    await host.page.evaluate(
      (name) => window.ztools.dbPut('auto-detach-plugin', [name]),
      plugin.name
    )

    // 让插件的进入回调先执行，稳定覆盖新标题栏尚未接收 IPC 的竞态。
    const probe = await host.app.evaluateHandle(({ app }) => {
      const focusCalls: number[] = []
      const state = { focusCalls, releaseTitlebar: (): void => {} }
      app.on('web-contents-created', (_event, contents) => {
        const focus = contents.focus.bind(contents)
        contents.focus = () => {
          focusCalls.push(contents.id)
          focus()
        }
      })
      app.once('browser-window-created', (_event, window) => {
        const loadURL = window.loadURL.bind(window)
        window.loadURL = (url, options) =>
          new Promise<void>((resolve, reject) => {
            state.releaseTitlebar = () => {
              loadURL(url, options).then(resolve, reject)
            }
          })
      })
      return state
    })

    await enterSearchPlugin(host, plugin)
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ focusRequests: 1 })
    // 标题栏导航尚未开始，正文仍应收到每次赋值，标题栏只恢复最后一份状态。
    await host.app.evaluate(async ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find((item) => item.getURL() === url)!
      await contents.executeJavaScript("ztools.setSubInputValue('banana')")
      await contents.executeJavaScript("ztools.setSubInputValue('app')")
    }, plugin.url)
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({ changes: ['', 'banana', 'app'] })
    await probe.evaluate((state) => state.releaseTitlebar())
    await expect
      .poll(() => host.app.windows().some((page) => page.url().includes('/detached-titlebar.html')))
      .toBe(true)
    const titlebar = host.app
      .windows()
      .find((page) => page.url().includes('/detached-titlebar.html'))!
    const detached = await host.app.browserWindow(titlebar)
    const titlebarId = await detached.evaluate((win) => win.webContents.id)
    const input = titlebar.locator('.search-input')
    await expect.poll(() => detached.evaluate((win) => win.isVisible())).toBe(true)
    await expect(input).toBeFocused()

    const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
    if (displayName) {
      const bounds = await detached.evaluate((win) => win.getBounds())
      const display = await host.app.evaluate(
        ({ screen }, rect) => screen.getDisplayMatching(rect),
        bounds
      )
      expect(display.label).toBe(displayName)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(await detached.evaluate((win) => win.isFocused())).toBe(false)
    }

    // 输入不经过点击或 locator 自动聚焦，确保宿主已经把搜索框设为输入目标。
    await expect(input).toHaveValue('app')
    await expect(input).toHaveAttribute('placeholder', '搜索记录...')
    await titlebar.keyboard.press('End')
    await titlebar.keyboard.type('le')
    await expect(input).toHaveValue('apple')
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({ body: 'apple', changes: ['', 'banana', 'app', 'appl', 'apple'] })
    expect(await probe.evaluate((state) => state.focusCalls.at(-1))).toBe(titlebarId)

    // 后续导航不能用初始值覆盖用户输入，也不能重复触发插件回调。
    await titlebar.reload()
    await expect(input).toHaveValue('apple')
    await expect(input).toHaveAttribute('placeholder', '搜索记录...')
    expect((await readSearchState(host, plugin))?.changes).toEqual([
      '',
      'banana',
      'app',
      'appl',
      'apple'
    ])
  } finally {
    await host.close()
  }
})

test('手动分离后正文的快捷键和搜索写入不影响主窗口另一插件', async () => {
  const host = await createSearchHost()
  try {
    const { app, page } = host
    const main = await app.browserWindow(page)
    const first = await host.addPlugin('input-first')
    const second = await host.addPlugin('input-second')
    await enterSearchPlugin(host, first)
    const opened = app.waitForEvent('window')
    expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({ success: true })
    const titlebar = await opened
    await expect(titlebar.locator('.search-input')).toBeVisible()
    const detached = await app.browserWindow(titlebar)
    await app.evaluate(({ app }) => app.emit('second-instance', {}, [], '', {}))
    await expect.poll(() => main.evaluate((w) => w.isVisible())).toBe(true)
    await enterSearchPlugin(host, second)
    await page.locator('.search-input').fill('apple')
    await expect.poll(() => readSearchState(host, second)).toMatchObject({ body: 'apple' })

    // A 主动改值时只更新自己的标题栏和正文；B 真正分离后才能看出其缓存有无被覆盖。
    await detached.evaluate(async (w) => {
      const view = w.contentView.children[0] as Electron.WebContentsView
      await view.webContents.executeJavaScript("ztools.setSubInputValue('banana')")
    })
    await expect(titlebar.locator('.search-input')).toHaveValue('banana')
    await expect.poll(() => readSearchState(host, first)).toMatchObject({ body: 'banana' })
    await expect(page.locator('.search-input')).toHaveValue('apple')

    // 从已迁移的 WebContents 送入按键，等待插件页面收到按键，避免未触发监听时误判通过。
    await detached.evaluate(async (w) => {
      const contents = (w.contentView.children[0] as Electron.WebContentsView).webContents
      w.focus()
      contents.focus()
      await contents.executeJavaScript(
        `window.received = []; window.addEventListener('keydown', e => window.received.push(e.key.toLowerCase()))`
      )
      for (const keyCode of ['D', 'Q', 'Escape']) {
        for (const type of ['keyDown', 'keyUp'] as const)
          contents.sendInputEvent({
            type,
            keyCode,
            modifiers: keyCode === 'Escape' ? [] : ['control']
          })
      }
    })
    await expect
      .poll(() =>
        detached.evaluate((w) =>
          (w.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(
            'window.received'
          )
        )
      )
      .toEqual(['d', 'q', 'escape'])
    await expect
      .poll(() =>
        main.evaluate((w) =>
          (w.contentView.children[0] as Electron.WebContentsView)?.webContents.getURL()
        )
      )
      .toBe(second.url)
    const next = app.waitForEvent('window')
    expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({ success: true })
    await expect((await next).locator('.search-input')).toHaveValue('apple')
    expect((await readSearchState(host, second))?.body).toBe('apple')
  } finally {
    await host.close()
  }
})

test('分离宿主初始化失败后原正文可继续搜索和重试，只有成功才触发分离事件', async () => {
  const host = await createSearchHost()
  try {
    const { app, page } = host
    const main = await app.browserWindow(page)
    const plugin = await host.addPlugin('retry-detach')
    await enterSearchPlugin(host, plugin)
    const input = page.locator('.search-input')
    await input.fill('apple')
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ body: 'apple' })
    const original = await main.evaluate(async (w) => {
      const view = w.contentView.children[0] as Electron.WebContentsView
      await view.webContents.executeJavaScript(
        'window.detaches = 0; ztools.onPluginDetach(() => window.detaches++)'
      )
      return { id: view.webContents.id, bounds: view.getBounds() }
    })

    // 只阻断下个宿主同步启动标题栏的步骤，验证真实窗口、映射和正文的回滚。
    const failure = await app.evaluateHandle(({ app }) => {
      const state = { closed: false }
      app.once('browser-window-created', (_, win) => {
        win.once('closed', () => {
          state.closed = true
        })
        win.loadURL = () => {
          throw new Error('模拟标题栏启动失败')
        }
      })
      return state
    })
    expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({
      success: false
    })
    await expect.poll(() => failure.evaluate((state) => state.closed)).toBe(true)
    expect(
      await main.evaluate((w) => {
        const view = w.contentView.children[0] as Electron.WebContentsView
        return { id: view.webContents.id, bounds: view.getBounds(), visible: w.isVisible() }
      })
    ).toEqual({ ...original, visible: true })
    await expect(input).toHaveValue('apple')
    await input.fill('banana')
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ body: 'banana' })

    // 不重启插件，第二次分离应沿用原实例、最新输入，并且仅有一次分离通知。
    const opened = app.waitForEvent('window')
    expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({ success: true })
    await expect((await opened).locator('.search-input')).toHaveValue('banana')
    await expect
      .poll(() =>
        app.evaluate(
          ({ webContents }, id) => webContents.fromId(id)?.executeJavaScript('window.detaches'),
          original.id
        )
      )
      .toBe(1)
  } finally {
    await host.close()
  }
})

test('快捷键从隐藏状态重入时同步清空搜索并刷新列表，保持同一插件实例', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-reentry')
    const input = host.page.locator('.search-input')
    await launchPlugin(host, plugin)
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({
        enterCount: 1,
        query: '',
        changes: [''],
        body: 'apple, banana'
      })
    const instance = (await readSearchState(host, plugin))!.instance

    // 同时覆盖有搜索结果和无结果的情况，重入都应回到完整列表并且只进入一次。
    for (const [index, keyword] of ['apple', 'missing'].entries()) {
      await input.fill(keyword)
      await expect
        .poll(() => readSearchState(host, plugin))
        .toMatchObject({
          query: keyword,
          body: keyword === 'apple' ? 'apple' : '没有匹配记录'
        })
      await hideHost(host)
      await launchPlugin(host, plugin)
      await expect(input).toHaveValue('')
      await expect(input).toBeFocused()
      await expect
        .poll(() => readSearchState(host, plugin))
        .toMatchObject({
          instance,
          enterCount: index + 2,
          query: '',
          items: ['apple', 'banana'],
          body: 'apple, banana'
        })
    }
  } finally {
    await host.close()
  }
})

test('首次进入插件时可从空搜索框的占位文字处拖动主窗口', async () => {
  const host = await createSearchHost()
  try {
    const { app, page } = host
    const plugin = await host.addPlugin('search-drag')
    await enterSearchPlugin(host, plugin)
    const input = page.locator('.search-input')
    const placeholder = page.locator('.placeholder-text')
    await expect(input).toBeFocused()
    await expect(placeholder).toHaveText('搜索记录...')

    // 从占位文字中间按下，确认空输入框未拦截窗口拖拽。
    const box = (await placeholder.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const mainWindow = await app.browserWindow(page)
    const beforeX = await mainWindow.evaluate((win) => win.getBounds().x)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.evaluate(() => window.ztools.getWindowPosition())
    await page.mouse.move(x + 32, y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(() => mainWindow.evaluate((win) => win.getBounds().x)).not.toBe(beforeX)

    // 拖拽结束后仍能直接输入，并将搜索词送达插件。
    await expect(input).toBeFocused()
    await page.keyboard.type('apple')
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ body: 'apple' })
  } finally {
    await host.close()
  }
})

test('前台重复选择同一搜索结果保留状态，切换插件不向旧插件发送空搜索', async () => {
  const host = await createSearchHost()
  try {
    const first = await host.addPlugin('search-first')
    const second = await host.addPlugin('search-second')
    const input = host.page.locator('.search-input')
    await launchPlugin(host, first, 'search')
    await expect
      .poll(() => readSearchState(host, first))
      .toMatchObject({
        enterCount: 1,
        changes: ['']
      })
    await input.fill('apple')
    await expect
      .poll(() => readSearchState(host, first))
      .toMatchObject({
        query: 'apple',
        body: 'apple'
      })
    const before = await readSearchState(host, first)

    // 前台重复启动保持宿主搜索词、插件状态和实例，不能重复进入或重置过滤条件。
    await launchPlugin(host, first, 'search')
    await expect(input).toHaveValue('apple')
    expect(await readSearchState(host, first)).toEqual(before)

    // 切换到另一个插件时，清空宿主输入不能被广播给仍持有搜索词的旧插件。
    await launchPlugin(host, second, 'search')
    await expect
      .poll(() => readSearchState(host, second))
      .toMatchObject({
        enterCount: 1,
        query: '',
        body: 'apple, banana'
      })
    await expect(input).toHaveValue('')
    await expect.poll(() => readSearchState(host, first)).toEqual({ ...before, outCount: 1 })

    // 真正切换回缓存插件仍需进入，不能因文本功能相同误当成前台聚焦。
    await launchPlugin(host, first, 'search')
    await expect(input).toHaveValue('')
    await expect
      .poll(() => readSearchState(host, first))
      .toMatchObject({
        instance: before!.instance,
        enterCount: 2,
        query: '',
        body: 'apple, banana'
      })
  } finally {
    await host.close()
  }
})

test('前台重复快捷键重新进入同一插件实例并清空子输入', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-active-shortcut')
    const input = host.page.locator('.search-input')
    await launchPlugin(host, plugin, 'global-shortcut')
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ enterCount: 1 })
    await input.fill('apple')
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({ query: 'apple', body: 'apple' })
    const before = await readSearchState(host, plugin)

    // 窗口保持在前台，再次执行同一快捷键仍需交付进入事件并刷新结果。
    await launchPlugin(host, plugin, 'global-shortcut')
    await expect(input).toHaveValue('')
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({
        instance: before!.instance,
        enterCount: 2,
        outCount: before!.outCount,
        query: '',
        body: 'apple, banana'
      })
  } finally {
    await host.close()
  }
})

test('插件搜索中的空白按字符删除，输入已经为空时再次退格才退出', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-backspace')
    const input = host.page.locator('.search-input')

    // 覆盖普通空格、全角空格、不换行空格及混合文本，均通过真实键盘编辑输入。
    for (const [index, text] of ['   ', '\u3000\u3000', '\u00a0\u00a0', 'a  ', 'a'].entries()) {
      await enterSearchPlugin(host, plugin)
      await input.pressSequentially(text)
      await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ query: text })

      for (let remaining = text.length - 1; remaining >= 0; remaining--) {
        const before = (await readSearchState(host, plugin))!
        const expected = text.slice(0, remaining)
        await input.press('Backspace')
        await expect(input).toHaveValue(expected)
        await expect(host.page.locator('.plugin-tag')).toHaveCount(1)
        await expect
          .poll(() => readSearchState(host, plugin))
          .toMatchObject({
            enterCount: index + 1,
            outCount: index,
            query: expected,
            changes: [...before.changes, expected]
          })
      }

      // 删掉最后一个字符只刷新搜索；另一次空输入退格才触发退出回调。
      await expect
        .poll(() => readSearchState(host, plugin))
        .toMatchObject({
          body: 'apple, banana'
        })
      await input.press('Backspace')
      await expect(host.page.locator('.plugin-tag')).toHaveCount(0)
      await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ outCount: index + 1 })
    }
  } finally {
    await host.close()
  }
})

test('空白选区、光标位置、修饰键和输入法组合态保持原生编辑与退出边界', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-editing')
    const input = host.page.locator('.search-input')
    await enterSearchPlugin(host, plugin)
    await input.pressSequentially('   ')
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ query: '   ' })
    const before = (await readSearchState(host, plugin))!

    // 光标在开头时退格不能删除右侧空格，更不能把纯空白当作空输入退出。
    await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(0, 0))
    await input.press('Backspace')
    await expect(input).toHaveValue('   ')
    expect(await readSearchState(host, plugin)).toEqual(before)

    // 全选删除只清空选区，并且只向插件发送一次空搜索通知。
    await input.selectText()
    await input.press('Backspace')
    await expect(input).toHaveValue('')
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({
        outCount: 0,
        changes: [...before.changes, ''],
        body: 'apple, banana'
      })

    // 带修饰键的退格保持文本编辑语义，不触发裸退格的退出路径。
    for (const modifier of ['Control', 'Meta', 'Alt', 'Shift']) {
      await input.press(`${modifier}+Backspace`)
      await expect(host.page.locator('.plugin-tag')).toHaveCount(1)
    }

    // 用组合事件驱动宿主真实的输入法状态，组合期间退格和 ESC 都不能退出插件。
    await input.dispatchEvent('compositionstart')
    await input.press('Backspace')
    await input.press('Escape')
    await expect(host.page.locator('.plugin-tag')).toHaveCount(1)
    await input.dispatchEvent('compositionend')
    await input.press('Backspace')
    await expect(host.page.locator('.plugin-tag')).toHaveCount(0)
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ outCount: 1 })
  } finally {
    await host.close()
  }
})

test('空白退格先编辑输入，再处理粘贴内容，最后才退出插件', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-pasted-text')
    const input = host.page.locator('.search-input')
    await enterSearchPlugin(host, plugin)

    // 通过现有二次筛选快捷键建立粘贴态，无需读取或修改系统剪贴板。
    await input.pressSequentially('filter')
    await input.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
    await expect(host.page.locator('.pasted-text')).toContainText('filter')
    await expect(input).toHaveValue('')
    await input.pressSequentially('  ')
    await input.press('Backspace')
    await expect(input).toHaveValue(' ')
    await expect(host.page.locator('.pasted-text')).toHaveCount(1)
    await input.press('Backspace')
    await expect(input).toHaveValue('')
    await expect(host.page.locator('.pasted-text')).toHaveCount(1)

    // 空输入退格由 SearchBox 消费并还原粘贴文本，宿主不能重复处理同一个按键。
    await input.press('Backspace')
    await expect(input).toHaveValue('filter')
    await expect(host.page.locator('.pasted-text')).toHaveCount(0)
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({
        query: 'filter',
        outCount: 0
      })
    await input.press('Backspace')
    await expect(input).toHaveValue('')
    await expect(host.page.locator('.plugin-tag')).toHaveCount(1)
    await input.press('Backspace')
    await expect(host.page.locator('.plugin-tag')).toHaveCount(0)
  } finally {
    await host.close()
  }
})

test('主搜索组合方向键逐字移动光标，Shift 扩选文字，裸方向键切换结果', async () => {
  test.skip(!['darwin', 'win32'].includes(process.platform), '覆盖 macOS 和 Windows 的组合键')
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  const host = await createSearchHost()
  try {
    const { app, page } = host
    await host.addPlugin('caret-alpha')
    await host.addPlugin('caret-beta')
    const input = page.locator('.search-input')
    const selected = page.locator('.app-item.selected .app-name')

    // 用两个实际搜索结果同时覆盖光标编辑和结果导航。
    await input.fill('caret')
    await expect(page.locator('.app-item').filter({ hasText: /caret-(alpha|beta)/ })).toHaveCount(2)
    await expect(selected).toHaveText(/caret-(alpha|beta)/)
    const initialSelection = (await selected.textContent())!
    const nextSelection = initialSelection === 'caret-alpha' ? 'caret-beta' : 'caret-alpha'
    await input.press(`${modifier}+ArrowLeft`)
    await expect(input).toHaveJSProperty('selectionStart', 4)
    await input.press(`${modifier}+ArrowLeft`)
    await expect(input).toHaveJSProperty('selectionStart', 3)
    await input.press(`${modifier}+ArrowRight`)
    await expect(input).toHaveJSProperty('selectionStart', 4)
    await expect(selected).toHaveText(initialSelection)

    // 从没有选区的光标处开始扩选，再缩回到原位置，全程不应切换应用。
    await input.press('Shift+ArrowLeft')
    await expect(input).toHaveJSProperty('selectionStart', 3)
    await expect(input).toHaveJSProperty('selectionEnd', 4)
    await expect(selected).toHaveText(initialSelection)
    await input.press('Shift+ArrowRight')
    await expect(input).toHaveJSProperty('selectionStart', 4)
    await expect(input).toHaveJSProperty('selectionEnd', 4)
    await expect(selected).toHaveText(initialSelection)

    await input.press('ArrowRight')
    await expect(selected).toHaveText(nextSelection)
    await expect(input).toHaveJSProperty('selectionStart', 4)
    await input.press('ArrowLeft')
    await expect(selected).toHaveText(initialSelection)

    const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
    if (displayName) {
      // 用原生边界确认键盘操作一直在目标屏幕的非激活窗口中完成。
      const window = await app.browserWindow(page)
      const bounds = await window.evaluate((win) => win.getBounds())
      const display = await app.evaluate(
        ({ screen }, rect) => screen.getDisplayMatching(rect),
        bounds
      )
      expect(display.label).toBe(displayName)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(await window.evaluate((win) => win.isFocused())).toBe(false)
    }

    // 一次跳过整个 Emoji，插入文字时保持字符完整。
    await input.fill('a👩‍💻b')
    await input.press(`${modifier}+ArrowLeft`)
    await expect(input).toHaveJSProperty('selectionStart', 'a👩‍💻'.length)
    await input.press(`${modifier}+ArrowLeft`)
    await expect(input).toHaveJSProperty('selectionStart', 1)
    await page.keyboard.type('!')
    await expect(input).toHaveValue('a!👩‍💻b')

    // 有文本选区时按方向收起选区，下次按键再移动一格。
    await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(1, 2))
    await input.press(`${modifier}+ArrowRight`)
    await expect(input).toHaveJSProperty('selectionStart', 2)
    await expect(input).toHaveJSProperty('selectionEnd', 2)
  } finally {
    await host.close()
  }
})

test('插件及主搜索页面的 ESC 先清空纯空白，再执行退出或隐藏', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-escape')
    const input = host.page.locator('.search-input')
    await enterSearchPlugin(host, plugin)
    await input.pressSequentially(' \u3000\u00a0')
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ query: ' \u3000\u00a0' })
    const before = (await readSearchState(host, plugin))!

    // 插件搜索清空时发送一次变更通知，留在当前插件并恢复完整结果。
    await input.press('Escape')
    await expect(input).toHaveValue('')
    await expect(host.page.locator('.plugin-tag')).toHaveCount(1)
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({
        query: '',
        changes: [...before.changes, ''],
        outCount: 0,
        body: 'apple, banana'
      })
    await input.press('Escape')
    await expect(host.page.locator('.plugin-tag')).toHaveCount(0)
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ outCount: 1 })

    // 主搜索页面也要先清除空白，再由下一次 ESC 隐藏窗口。
    await input.pressSequentially(' \u3000\u00a0')
    await input.press('Escape')
    await expect(input).toHaveValue('')
    expect(
      await host.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(true)
    await input.press('Escape')
    await expect
      .poll(() =>
        host.app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((window) => window.isVisible())
        )
      )
      .toBe(false)
  } finally {
    await host.close()
  }
})

test.describe('Windows 连续分离插件', () => {
  test('菜单和快捷键分离均收起主窗口，调整大小后各窗口仍显示原正文和输入状态', async () => {
    test.skip(process.platform !== 'win32', '仅验证 Windows 的视图迁移和桌面合成')
    test.setTimeout(60000)
    const host = await createSearchHost()
    try {
      const { app, page } = host
      const main = await app.browserWindow(page)
      const first = await host.addPlugin('detached-first')
      const second = await host.addPlugin('detached-second')
      const third = await host.addPlugin('detached-third')
      const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
      // 模拟紧凑标题栏和各插件不同的历史尺寸，不触碰用户设置。
      await page.evaluate(async () => {
        await window.ztools.dbPut('settings-general', {
          ...(await window.ztools.dbGet('settings-general')),
          compactMainWindowHeader: true
        })
        await window.ztools.dbPut('detached-window-sizes', {
          'detached-first': { width: 800, height: 541 },
          'detached-second': { width: 800, height: 525 }
        })
      })

      /**
       * 通过真实分离入口迁移正文，检查标题栏和插件仍对应分离前的实例。
       * @param plugin 已注册的测试插件。
       * @param index 分离顺序，决定插件颜色和桌面露出位置。
       * @returns 新宿主窗口标识。
       */
      async function detach(plugin: SearchPlugin, index: number): Promise<number> {
        if (index > 0) {
          await app.evaluate(({ app }) => app.emit('second-instance', {}, [], '', {}))
          await expect.poll(() => main.evaluate((win) => win.isVisible())).toBe(true)
        }
        await enterSearchPlugin(host, plugin)
        const input = page.locator('.search-input')
        await input.fill('apple')
        await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ body: 'apple' })
        const contentsId = await main.evaluate(async (win, color) => {
          const view = win.contentView.children[0] as Electron.WebContentsView
          // 只在迁移前绘制静态标记，避免检查阶段的 DOM 写入掩盖空白。
          await view.webContents.insertCSS(`html, body { background: ${color} !important; }`)
          return view.webContents.id
        }, ['#ff00ff', '#00ff00', '#00ffff'][index])
        // E2E 默认抑制失焦隐藏，稳定覆盖菜单保护吞掉 blur 的情况。不能由测试代替产品隐藏主窗。
        let menu: Page | undefined
        if (index === 0) {
          const opened = app.waitForEvent('window')
          await page.locator('.avatar-wrapper').click()
          menu = await opened
        }
        const next = app.waitForEvent('window')
        if (menu) {
          await menu.getByText('分离到独立窗口', { exact: true }).click()
        } else if (index === 1) {
          await input.press('Control+d')
        } else {
          expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({
            success: true
          })
        }
        const titlebar = await next
        await expect.poll(() => main.evaluate((win) => win.isVisible())).toBe(false)
        await expect(titlebar.locator('.search-input')).toHaveValue('apple')
        const detached = await app.browserWindow(titlebar)
        await expect
          .poll(() =>
            detached.evaluate((win) => {
              const view = win.contentView.children[0] as Electron.WebContentsView | undefined
              return { id: view?.webContents.id, throttled: view?.webContents.backgroundThrottling }
            })
          )
          .toEqual({ id: contentsId, throttled: false })
        // 每个窗口只定位一次，后续分离不得靠移动旧窗口或修改尺寸来恢复正文。
        return detached.evaluate(
          (win, point) => {
            win.setPosition(point.x, point.y)
            win.setAlwaysOnTop(true)
            return win.id
          },
          { x: area.x + index * Math.floor(area.width / 3), y: area.y + 10 }
        )
      }

      const left = await detach(first, 0)
      const before = await readSearchState(host, first)
      const middle = await detach(second, 1)
      const right = await detach(third, 2)
      /**
       * 只返回三个窗口各自露出的正文像素是否匹配，不保存桌面或通过 capturePage 触发重绘。
       * @returns 各窗口正文颜色均匹配后结束的 Promise。
       */
      async function expectBodies(): Promise<void> {
        await expect
          .poll(() =>
            app.evaluate(
              async ({ BrowserWindow, desktopCapturer, screen }, ids) => {
                const display = screen.getPrimaryDisplay()
                const sources = await desktopCapturer.getSources({
                  types: ['screen'],
                  thumbnailSize: display.size
                })
                const image = sources.find(
                  (source) => source.display_id === String(display.id)
                )?.thumbnail
                if (!image || image.isEmpty()) return []
                const { width, height } = image.getSize()
                const pixels = image.toBitmap()
                return ids.map((id, index) => {
                  const win = BrowserWindow.fromId(id)!
                  const area = win.getContentBounds()
                  const body = win.contentView.children[0].getBounds()
                  const x = Math.round(
                    ((area.x + 100 - display.bounds.x) * width) / display.size.width
                  )
                  const y = Math.round(
                    ((area.y + body.y + 120 - display.bounds.y) * height) / display.size.height
                  )
                  const offset = (y * width + x) * 4
                  // Windows 原生位图使用 BGRA，容许合成或 DPI 缩放造成的轻微色差。
                  const expected = [
                    [255, 0, 255],
                    [0, 255, 0],
                    [255, 255, 0]
                  ][index]
                  return expected.every(
                    (value, channel) => Math.abs(pixels[offset + channel] - value) < 40
                  )
                })
              },
              [left, middle, right]
            )
          )
          .toEqual([true, true, true])
      }
      await expectBodies()
      // 调整最上层窗口的高度，不应再挤掉其它窗口的插件画面。
      await app.evaluate(({ BrowserWindow }, id) => {
        const win = BrowserWindow.fromId(id)!
        const { width, height } = win.getContentBounds()
        win.setContentSize(width, height + 15)
      }, right)
      await expectBodies()
      expect(await readSearchState(host, first)).toEqual(before)
    } finally {
      // 分离窗口和插件随隔离实例一起销毁。
      await host.close()
    }
  })
})

/**
 * 模拟系统未报告悬停能力的设备，检查鼠标移入与移出时按钮的实际底色。
 * @param page 当前显示插件工具按钮的页面。
 * @param names 待验证的按钮名称。
 * @returns 按钮均完成悬停与复位检查后结束的 Promise。
 */
async function expectMouseHoverWithoutHoverMedia(page: Page, names: string[]): Promise<void> {
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await expect.poll(() => page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false)
  for (const name of names) {
    const button = page.getByRole('button', { name, exact: true })
    await button.hover()
    // Tooltip 正常弹出不代表按钮底色生效。
    await expect(button).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    if (name === '关闭') await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)')
    await page.mouse.move(0, 0)
    await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  }
}

test('Windows 主窗口和独立标题栏在系统未报告悬停能力时仍响应鼠标移入和移出', async () => {
  test.skip(process.platform !== 'win32', '覆盖 Windows 主窗口和独立标题栏')
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('detached-hover')
    await enterSearchPlugin(host, plugin)
    await expectMouseHoverWithoutHoverMedia(host.page, ['返回搜索'])

    const opened = host.app.waitForEvent('window')
    expect(await host.page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({
      success: true
    })
    const titlebar = await opened
    await expectMouseHoverWithoutHoverMedia(titlebar, [
      '插件设置',
      '置顶窗口',
      '开发者工具',
      '最小化',
      '最大化',
      '关闭'
    ])
  } finally {
    await host.close()
  }
})

test('分离窗口的 ESC 清空纯空白并通知插件，空输入再次 ESC 保持窗口', async () => {
  const host = await createSearchHost()
  try {
    const plugin = await host.addPlugin('search-detached')
    await enterSearchPlugin(host, plugin)
    expect(await host.page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({
      success: true
    })
    await expect
      .poll(() => host.app.windows().some((page) => page.url().includes('detached-titlebar.html')))
      .toBe(true)
    const detached = host.app
      .windows()
      .find((page) => page.url().includes('detached-titlebar.html'))!
    const input = detached.locator('.search-input')
    await expect(input).toBeVisible()
    await input.pressSequentially(' \u3000\u00a0')
    await expect.poll(() => readSearchState(host, plugin)).toMatchObject({ query: ' \u3000\u00a0' })
    const before = (await readSearchState(host, plugin))!

    // 标题栏输入清空与实际插件列表刷新必须同步，不能只清掉可见文本。
    await input.press('Escape')
    await expect(input).toHaveValue('')
    await expect
      .poll(() => readSearchState(host, plugin))
      .toMatchObject({
        query: '',
        changes: [...before.changes, ''],
        outCount: 0,
        body: 'apple, banana'
      })
    const cleared = await readSearchState(host, plugin)
    await input.press('Escape')
    await expect(input).toBeVisible()
    expect(await readSearchState(host, plugin)).toEqual(cleared)
  } finally {
    await host.close()
  }
})
