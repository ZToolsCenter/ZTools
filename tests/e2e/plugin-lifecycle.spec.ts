import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import fs from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')

interface LifecycleRecord {
  plugin: string
  instance: string
  event: 'enter' | 'out' | 'detach' | 'select'
  value: unknown
}

/**
 * 创建通过公开生命周期回调记录事件的本地页面插件。
 * @param pluginRoot 临时插件目录。
 * @param name 插件唯一名称。
 * @param eventFile 当前插件专用事件文件。
 * @returns 可写入隔离宿主注册表的插件信息。
 */
async function createLifecyclePlugin(
  pluginRoot: string,
  name: string,
  eventFile: string
): Promise<{ name: string; path: string }> {
  // 夹具只读写本次临时目录，回调落盘便于验证销毁前的最后一次通知。
  const plugin = {
    name,
    title: name,
    version: '1.0.0',
    main: 'index.html',
    preload: 'preload.js',
    features: [{ code: 'record', cmds: [name] }]
  }
  await fs.mkdir(pluginRoot, { recursive: true })
  await fs.writeFile(eventFile, '')
  await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify(plugin))
  await fs.writeFile(
    path.join(pluginRoot, 'index.html'),
    '<!doctype html><html><body><main>Lifecycle fixture ready</main></body></html>'
  )
  await fs.writeFile(
    path.join(pluginRoot, 'preload.js'),
    `const fs = require('node:fs')
const instance = require('node:crypto').randomUUID()
/**
 * 持久化插件实际收到的回调，实例标识用于区分缓存复用与重新加载。
 * @param event 生命周期事件名称。
 * @param value 生命周期回调参数。
 * @returns 无返回值。
 * @throws 临时事件文件不可写时抛出文件系统错误。
 */
function recordLifecycle(event, value = null) {
  fs.appendFileSync(${JSON.stringify(eventFile)}, JSON.stringify({
    plugin: ${JSON.stringify(name)}, instance, event, value
  }) + '\\n')
}
ztools.onPluginEnter(action => recordLifecycle('enter', action))
ztools.onPluginOut(isKill => recordLifecycle('out', isKill))
ztools.onPluginDetach(() => recordLifecycle('detach'))
`
  )
  return { ...plugin, path: pluginRoot }
}

/**
 * 读取插件公开回调产生的事件记录。
 * @param eventFile 当前插件专用事件文件。
 * @returns 按回调发生顺序排列的事件。
 * @throws 事件文件无法读取或记录格式错误时抛出错误。
 */
async function readLifecycleEvents(eventFile: string): Promise<LifecycleRecord[]> {
  const source = (await fs.readFile(eventFile, 'utf8')).trim()
  return source ? source.split('\n').map((line) => JSON.parse(line) as LifecycleRecord) : []
}

/**
 * 经由宿主实际启动入口进入插件并传入本次独立参数。
 * @param page 宿主主窗口页面。
 * @param pluginRoot 临时插件目录。
 * @param payload 本次进入的文本参数。
 * @returns 启动请求成功后结束的 Promise。
 */
async function launchLifecyclePlugin(
  page: Page,
  pluginRoot: string,
  payload: string
): Promise<void> {
  const result = await page.evaluate(
    ({ pluginRoot, payload }) =>
      window.ztools.launch({
        path: pluginRoot,
        type: 'plugin',
        featureCode: 'record',
        param: { type: 'text', payload, option: { label: payload } }
      }),
    { pluginRoot, payload }
  )
  expect(result).toMatchObject({ success: true })
}

/**
 * 从源码工程启动使用隔离数据目录的 Electron 宿主。
 * @param dataRoot 本次测试专用数据目录。
 * @returns 已启动的 Electron 测试实例。
 */
async function launchLifecycleHost(dataRoot: string): Promise<ElectronApplication> {
  // 旧数据目录也独立设置，禁止迁移真实用户数据。
  const legacyRoot = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacyRoot, { recursive: true })
  return electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => Boolean(entry[1]))
      ),
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      ZTOOLS_E2E: '1',
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
}

test('生命周期直接通知在切换、缓存重入、分离和终止时保持顺序及参数', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-lifecycle-'))
  const pluginRoot = path.join(dataRoot, 'lifecycle-a')
  const otherRoot = path.join(dataRoot, 'lifecycle-b')
  const eventFile = path.join(dataRoot, 'lifecycle-a.jsonl')
  const otherEventFile = path.join(dataRoot, 'lifecycle-b.jsonl')
  let electronApp: ElectronApplication | undefined

  try {
    // 源码 Electron 和两个插件都使用隔离目录，不依赖服务端或真实用户数据。
    const plugin = await createLifecyclePlugin(pluginRoot, 'Lifecycle A', eventFile)
    const otherPlugin = await createLifecyclePlugin(otherRoot, 'Lifecycle B', otherEventFile)
    electronApp = await launchLifecycleHost(dataRoot)
    const page = await electronApp.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    await page.evaluate(
      async (plugins) => {
        const current = (await window.ztools.dbGet('plugins')) || []
        await window.ztools.dbPut('plugins', [...current, ...plugins])
      },
      [plugin, otherPlugin]
    )

    // 首次加载收到一次进入；切换插件后，旧实例收到普通退出并保留缓存。
    await launchLifecyclePlugin(page, pluginRoot, 'first')
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(1)
    await launchLifecyclePlugin(page, otherRoot, 'other')
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(2)
    await expect.poll(() => readLifecycleEvents(otherEventFile)).toHaveLength(1)
    await page.locator('.plugin-tag-close').click()
    await expect(page.locator('.plugin-tag')).toHaveCount(0)
    await expect.poll(() => readLifecycleEvents(otherEventFile)).toHaveLength(2)
    expect(
      (await readLifecycleEvents(otherEventFile)).map(({ event, value }) => ({ event, value }))
    ).toEqual([
      { event: 'enter', value: expect.objectContaining({ code: 'record', payload: 'other' }) },
      { event: 'out', value: false }
    ])

    // 缓存重入必须保持原实例，并使用本次参数而非另一插件或上次进入的参数。
    await launchLifecyclePlugin(page, pluginRoot, 'second')
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(3)
    const reentered = await readLifecycleEvents(eventFile)
    expect(new Set(reentered.map(({ instance }) => instance)).size).toBe(1)
    expect(reentered.map(({ event, value }) => ({ event, value }))).toEqual([
      {
        event: 'enter',
        value: expect.objectContaining({
          code: 'record',
          type: 'text',
          payload: 'first',
          option: { label: 'first' }
        })
      },
      { event: 'out', value: false },
      {
        event: 'enter',
        value: expect.objectContaining({
          code: 'record',
          type: 'text',
          payload: 'second',
          option: { label: 'second' }
        })
      }
    ])

    // 分离继续复用同一实例；终止前的宽限时间应允许退出回调实际执行。
    expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({ success: true })
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(4)
    expect(
      await page.evaluate((root) => window.ztools.killPluginAndReturn(root), pluginRoot)
    ).toMatchObject({ success: true })
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(5)
    await expect
      .poll(() =>
        electronApp!.evaluate(({ webContents }) =>
          webContents
            .getAllWebContents()
            .some((contents) => contents.getURL().includes('/lifecycle-a/index.html'))
        )
      )
      .toBe(false)
    const completed = await readLifecycleEvents(eventFile)
    expect(completed.slice(0, 3)).toEqual(reentered)
    expect(completed.slice(3)).toEqual([
      { plugin: plugin.name, instance: reentered[0].instance, event: 'detach', value: null },
      { plugin: plugin.name, instance: reentered[0].instance, event: 'out', value: true }
    ])
  } finally {
    // 只销毁本次测试实例及其临时文件。
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})

// eslint-disable-next-line no-empty-pattern
test('插件退出或主窗口隐藏后延时关闭，重新使用时保留原实例', async ({}, testInfo) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-close-delay-'))
  const eventFile = path.join(dataRoot, 'events.jsonl')
  let app: ElectronApplication | undefined
  try {
    const plugin = await createLifecyclePlugin(
      path.join(dataRoot, 'idle-plugin'),
      'Idle Plugin',
      eventFile
    )
    app = await launchLifecycleHost(dataRoot)
    const page = await app.firstWindow()
    const hostWindow = await app.browserWindow(page)
    /**
     * 读取本次实例在插件页面中记录的生命周期事件。
     * @returns 顺序排列的事件列表。
     * @throws 事件文件无法读取时抛出错误。
     */
    const events = (): Promise<LifecycleRecord[]> => readLifecycleEvents(eventFile)

    /**
     * 读取或操作源码设置视图中的延时关闭控件。
     * @param script 要执行的设置页脚本。
     * @returns 脚本结果，尚未打开时返回 null。
     */
    function settings(script: string): Promise<any> {
      return app!.evaluate(({ webContents }, source) => {
        const view = webContents
          .getAllWebContents()
          .find((item) => item.getURL().startsWith('http://127.0.0.1:15177'))
        return view?.executeJavaScript(source) ?? null
      }, script)
    }

    const search = page.locator('.search-input')
    await expect(search).toBeVisible()
    await search.fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    const input = 'document.querySelector("input[aria-label=插件延时关闭时间]")'
    const select = 'document.querySelector("button[role=combobox][aria-label=插件延时关闭单位]")'
    await expect.poll(() => settings(input + '?.value')).toBe('30')
    expect(await settings(select + '?.textContent?.trim()')).toBe('秒')
    // 两个紧凑控件需要给标题保留足够宽度，避免全局输入框最小宽度压缩说明。
    expect(await settings(input + '.getBoundingClientRect().width')).toBeLessThanOrEqual(100)
    expect(await settings(select + '.getBoundingClientRect().width')).toBeLessThanOrEqual(100)

    await settings(
      `(async () => {
        ${input}.closest('.setting-item').scrollIntoView({ block: 'center' })
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })()`
    )
    const screenshot = await app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:15177'))!
      return (await view.capturePage()).toPNG().toString('base64')
    })
    await fs.writeFile(
      testInfo.outputPath('plugin-close-delay.png'),
      Buffer.from(screenshot, 'base64')
    )

    /**
     * 通过真实的 ZSelect 跨窗菜单切换延时关闭单位。
     * @param label 目标选项的显示文案。
     * @returns 选项点击完成后结束的 Promise。
     */
    const chooseCloseDelayUnit = async (label: '分钟' | '秒'): Promise<void> => {
      // 点击 ZSelect 触发器并等待菜单真正展开，避免复用池窗口的旧 DOM 被提前点击。
      const settingsView = page
        .context()
        .pages()
        .find((item) => item.url().startsWith('http://127.0.0.1:15177'))!
      const combobox = settingsView.getByRole('combobox', { name: '插件延时关闭单位' })
      await combobox.click()
      await expect(combobox).toHaveAttribute('aria-expanded', 'true')
      // 在独立的可见且已定位的右键/下拉菜单窗口中点击对应选项。
      await expect
        .poll(
          () =>
            app!.evaluate(async ({ BrowserWindow }, optionLabel) => {
              const menuWin = BrowserWindow.getAllWindows().find(
                (win) =>
                  !win.isDestroyed() &&
                  win.isVisible() &&
                  win.webContents.getURL().endsWith('/floating-overlay.html')
              )
              if (!menuWin) return false
              return menuWin.webContents.executeJavaScript(`(() => {
                const menu = document.querySelector('.glass-context-menu')
                if (!menu || menu.classList.contains('is-preparing')) return false
                const option = [...menu.querySelectorAll('[role="option"]')].find(
                  (node) => node.textContent?.trim() === ${JSON.stringify(optionLabel)}
                )
                if (!option) return false
                option.click()
                return true
              })()`)
            }, label),
          { timeout: 5_000 }
        )
        .toBe(true)
      await expect(combobox).toHaveAttribute('aria-expanded', 'false')
    }

    const readDelay =
      "ztools.internal.dbGet('settings-general').then(data => data?.pluginCloseDelay)"
    await chooseCloseDelayUnit('分钟')
    await expect.poll(() => settings(readDelay)).toEqual({ value: 30, unit: 'minutes' })
    await chooseCloseDelayUnit('秒')
    await expect.poll(() => settings(readDelay)).toEqual({ value: 30, unit: 'seconds' })
    // 通过真实 spinbutton 输入并回车提交，触发 ZNumberInput 的标准确认与持久化链路。
    const settingsView = page
      .context()
      .pages()
      .find((item) => item.url().startsWith('http://127.0.0.1:15177'))!
    const closeDelayInput = settingsView.getByRole('spinbutton', { name: '插件延时关闭时间' })
    await closeDelayInput.fill('2')
    await closeDelayInput.press('Enter')
    await expect.poll(() => settings(readDelay)).toEqual({ value: 2, unit: 'seconds' })
    await page.locator('.plugin-tag-close').click()
    await page.evaluate(async (plugin) => {
      const plugins = (await window.ztools.dbGet('plugins')) || []
      await window.ztools.dbPut('plugins', [...plugins, plugin])
    }, plugin)

    // 退出后在期限内重新打开，原实例会再次收到进入事件。
    await launchLifecyclePlugin(page, plugin.path, 'first')
    await expect.poll(events).toHaveLength(1)
    await page.locator('.plugin-tag-close').click()
    await expect.poll(events).toHaveLength(2)
    await launchLifecyclePlugin(page, plugin.path, 'reopen')
    await expect.poll(events).toHaveLength(3)
    const original = (await events())[0].instance
    expect((await events())[2]).toMatchObject({ instance: original, event: 'enter' })

    // 隐藏后立即恢复，以计时期限为条件验证原实例仍存活。
    await hostWindow.evaluate((win) => win.hide())
    await hostWindow.evaluate((win) => win.show())
    const deadline = Date.now() + 2_100
    await expect.poll(() => Date.now() >= deadline).toBe(true)
    expect(await events()).toHaveLength(3)
    await expect(page.locator('.plugin-tag')).toBeVisible()

    // 再次隐藏并等到期，窗口下次显示时回到搜索页。
    await hostWindow.evaluate((win) => win.hide())
    await expect
      .poll(async () => (await events()).at(-1))
      .toMatchObject({
        instance: original,
        event: 'out',
        value: true
      })
    await hostWindow.evaluate((win) => win.show())
    await expect(page.locator('.plugin-tag')).toHaveCount(0)
    await launchLifecyclePlugin(page, plugin.path, 'cold')
    await expect.poll(events).toHaveLength(5)
    expect((await events())[4].instance).not.toBe(original)

    // 保持主窗口显示，退出该插件也会让缓存到期。
    await page.locator('.plugin-tag-close').click()
    await expect.poll(events).toHaveLength(7)
    expect((await events()).slice(-2)).toMatchObject([
      { event: 'out', value: false },
      { event: 'out', value: true }
    ])
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})

test('macOS 在分离窗口加载后立即终止插件仍可正常退出', async () => {
  test.skip(process.platform !== 'darwin', '使用 macOS 原生退出请求')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-detach-quit-'))
  let child: ReturnType<ElectronApplication['process']> | undefined
  try {
    const eventFile = path.join(dataRoot, 'events.jsonl')
    const plugin = await createLifecyclePlugin(
      path.join(dataRoot, 'plugin'),
      'Detach Quit',
      eventFile
    )
    const application = await launchLifecycleHost(dataRoot)
    child = application.process()
    const page = await application.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    await page.evaluate((plugin) => window.ztools.dbPut('plugins', [plugin]), plugin)
    await launchLifecyclePlugin(page, plugin.path, 'detach')
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(1)

    // 在标题栏加载的同一轮事件后销毁窗口，固定“已安排聚焦、插件先终止”的顺序。
    const outcome = await application.evaluate(
      async ({ app, webContents }, { hostUrl, pluginUrl }) => {
        const host = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL() === hostUrl)!
        const contents = webContents.getAllWebContents().find((item) => item.getURL() === pluginUrl)
        if (!contents) throw new Error('找不到待分离的插件页面')
        const failures: string[] = []
        /**
         * 记录异步异常，避免 Electron 的原生错误弹窗阻塞失败报告。
         * @param error 隔离主进程抛出的异常。
         * @returns 无返回值。
         */
        const capture = (error: Error): void => {
          failures.push(error.message)
        }
        process.on('uncaughtException', capture)
        try {
          const closed = new Promise<void>((resolve) => {
            app.once('browser-window-created', (_event, win) => {
              win.once('closed', resolve)
              win.webContents.once('did-finish-load', () => setImmediate(() => win.destroy()))
            })
          })
          const result = await host.executeJavaScript('window.ztools.detachPlugin()')
          if (!result.success) throw new Error('分离插件失败')
          await closed
          // 覆盖 v3.3.0 的 100ms 延时回调，断言主进程没有被销毁后的聚焦操作抛错。
          await new Promise((resolve) => setTimeout(resolve, 200))
          return { failures, destroyed: contents.isDestroyed() }
        } finally {
          process.removeListener('uncaughtException', capture)
        }
      },
      { hostUrl: page.url(), pluginUrl: pathToFileURL(path.join(plugin.path, 'index.html')).href }
    )
    expect(outcome).toEqual({ failures: [], destroyed: true })

    // 从测试进程请求 macOS 退出此 PID，验证正常模式下的退出码。
    await application.evaluate(() => {
      delete process.env.ZTOOLS_E2E
    })
    expect(
      execFileSync(
        '/usr/bin/osascript',
        [
          '-l',
          'JavaScript',
          '-e',
          'function run(args) { ObjC.import("AppKit"); return $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(args[0])).terminate }',
          String(child.pid)
        ],
        { encoding: 'utf8', timeout: 5000 }
      ).trim()
    ).toBe('true')
    await expect.poll(() => child?.exitCode).toBe(0)
    expect(child.signalCode).toBeNull()
  } finally {
    // 仅在失败时回收本用例的进程，避免错误对话框阻塞后续测试。
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
    }
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})

test('无搜索框列表插件缓存恢复后保留键盘焦点并可选择第二项', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-list-focus-'))
  const pluginRoot = path.join(dataRoot, 'list-focus')
  const otherRoot = path.join(dataRoot, 'other')
  const eventFile = path.join(dataRoot, 'list.jsonl')
  const otherEventFile = path.join(dataRoot, 'other.jsonl')
  let electronApp: ElectronApplication | undefined

  try {
    const plugin = await createLifecyclePlugin(pluginRoot, 'List focus', eventFile)
    const other = await createLifecyclePlugin(otherRoot, 'Other plugin', otherEventFile)
    await fs.appendFile(
      path.join(pluginRoot, 'preload.js'),
      `window.exports = {
  record: {
    mode: 'list',
    args: {
      /**
       * 渲染无搜索框的列表并记录本次进入。
       * @param action 本次启动参数。
       * @param setList 宿主列表渲染回调。
       * @returns 无返回值。
       */
      enter(action, setList) {
        setList([{ title: 'First choice', id: 'first' }, { title: 'Second choice', id: 'second' }])
        recordLifecycle('enter', action)
      },
      /**
       * 记录由真实键盘事件选中的项目。
       * @param action 本次启动参数。
       * @param item 当前选中项。
       * @returns 无返回值。
       */
      select(action, item) {
        recordLifecycle('select', { payload: action.payload, id: item.id })
      }
    }
  }
}
`
    )
    electronApp = await launchLifecycleHost(dataRoot)
    const page = await electronApp.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    await page.evaluate(
      async (plugins) => {
        const current = (await window.ztools.dbGet('plugins')) || []
        await window.ztools.dbPut('plugins', [...current, ...plugins])
      },
      [plugin, other]
    )

    // 先把焦点交给另一插件，再恢复同一个缓存列表实例。
    await launchLifecyclePlugin(page, pluginRoot, 'initial')
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(1)
    await launchLifecyclePlugin(page, otherRoot, 'other')
    await expect.poll(() => readLifecycleEvents(otherEventFile)).toHaveLength(1)
    await launchLifecyclePlugin(page, pluginRoot, 'restored')
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(3)
    const events = await readLifecycleEvents(eventFile)
    expect(new Set(events.map(({ instance }) => instance)).size).toBe(1)

    // 只向当前实际获得焦点的 WebContents 发按键，避免直接定位列表掩盖焦点丢失。
    await expect
      .poll(() =>
        electronApp!.evaluate(({ webContents }) =>
          webContents.getFocusedWebContents()?.getURL().includes('/list-focus/index.html')
        )
      )
      .toBe(true)
    await electronApp.evaluate(({ webContents }) => {
      const contents = webContents.getFocusedWebContents()
      if (!contents?.getURL().includes('/list-focus/index.html')) {
        throw new Error('List plugin did not retain keyboard focus')
      }
      for (const keyCode of ['Down', 'Return']) {
        contents.sendInputEvent({ type: 'keyDown', keyCode })
        contents.sendInputEvent({ type: 'keyUp', keyCode })
      }
    })
    await expect.poll(() => readLifecycleEvents(eventFile)).toHaveLength(4)
    expect((await readLifecycleEvents(eventFile))[3]).toMatchObject({
      event: 'select',
      value: { payload: 'restored', id: 'second' }
    })
  } finally {
    // 仅关闭本次源码 Electron，并释放测试夹具和隔离数据。
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
