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

interface KeyRecord {
  type: 'down' | 'up'
  key: string
  shift: boolean
  ctrl: boolean
  alt: boolean
  meta: boolean
}

interface TestPlugin {
  name: string
  url: string
}

interface Host {
  app: ElectronApplication
  page: Page
  addPlugin: (name: string) => Promise<TestPlugin>
  close: () => Promise<void>
}

/**
 * 启动使用隔离数据目录的源码 Electron 宿主。
 * @returns 宿主、主页面与插件安装方法。
 * @throws 临时目录、插件文件或 Electron 启动失败时抛出错误。
 */
async function createHost(): Promise<Host> {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-modifier-keys-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined

  /**
   * 关闭测试实例并清理隔离数据。
   * @returns 清理完成后的 Promise。
   */
  async function close(): Promise<void> {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }

  try {
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([, value]) => Boolean(value))),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1'
      }
    })
    const page = await app.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()

    /**
     * 安装记录键盘事件并自动聚焦子输入框的插件。
     * @param name 本次测试中唯一的插件名称。
     * @param pageHtml 可选的自定义页面脚本，默认记录所有按键事件。
     * @returns 插件名称和页面地址。
     * @throws 插件目录或文件写入失败时抛出错误。
     */
    async function addPlugin(name: string, pageHtml?: string): Promise<TestPlugin> {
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
        pageHtml ??
          `<!doctype html><html><body><main>ready</main><script>
window.__keys = []
/**
 * 记录插件页面收到的按键及其修饰键状态。
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function record(event) {
  window.__keys.push({
    type: event.type === 'keydown' ? 'down' : 'up',
    key: event.key,
    shift: event.shiftKey, ctrl: event.ctrlKey,
    alt: event.altKey, meta: event.metaKey
  })
}
document.addEventListener('keydown', record)
document.addEventListener('keyup', record)
ztools.setSubInput(() => {}, '按键记录', true)
</script></body></html>`
      )
      await page.evaluate(
        async (entry) => {
          const current = (await window.ztools.dbGet('plugins')) || []
          await window.ztools.dbPut('plugins', [...current, entry])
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
 * 启动插件并等待其页面就绪。
 * @param host 当前隔离宿主。
 * @param plugin 目标插件。
 * @returns 插件页面就绪后的 Promise。
 */
async function launch(host: Host, plugin: TestPlugin): Promise<void> {
  await host.page.evaluate(
    (target) =>
      window.ztools.commands.execute({
        target,
        source: 'global-shortcut',
        context: { searchQuery: '' }
      }),
    plugin.name
  )
  await expect.poll(() => readKeys(host, plugin)).not.toBeNull()
}

/**
 * 读取插件页面记录的按键。
 * @param host 当前隔离宿主。
 * @param plugin 目标插件。
 * @returns 按键记录；插件页面尚未创建时返回 null。
 */
async function readKeys(host: Host, plugin: TestPlugin): Promise<KeyRecord[] | null> {
  return host.app.evaluate(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find((item) => item.getURL() === url)
    return contents ? contents.executeJavaScript('window.__keys') : null
  }, plugin.url)
}

test('主窗口子输入框将修饰键按下和抬起转发给插件', async () => {
  const host = await createHost()
  try {
    const plugin = await host.addPlugin('modifier-main')
    await launch(host, plugin)
    const input = host.page.locator('.search-input')
    await expect(input).toBeFocused()

    for (const key of ['Shift', 'Control', 'Alt']) {
      await host.page.keyboard.press(key)
      await expect
        .poll(async () => (await readKeys(host, plugin))?.filter((item) => item.key === key))
        .toEqual([
          {
            type: 'down',
            key,
            shift: key === 'Shift',
            ctrl: key === 'Control',
            alt: key === 'Alt',
            meta: false
          },
          { type: 'up', key, shift: false, ctrl: false, alt: false, meta: false }
        ])
    }

    // 修饰键状态仍需附着在原有的导航键转发事件上。
    await input.press('Shift+ArrowDown')
    await expect
      .poll(async () => (await readKeys(host, plugin))?.filter((item) => item.key === 'ArrowDown'))
      .toEqual([
        { type: 'down', key: 'ArrowDown', shift: true, ctrl: false, alt: false, meta: false },
        { type: 'up', key: 'ArrowDown', shift: true, ctrl: false, alt: false, meta: false }
      ])
  } finally {
    await host.close()
  }
})

test('分离窗口标题栏将修饰键按下和抬起转发给插件', async () => {
  const host = await createHost()
  try {
    const plugin = await host.addPlugin('modifier-detached')
    await launch(host, plugin)
    expect(await host.page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({
      success: true
    })
    await expect
      .poll(() => host.app.windows().some((page) => page.url().includes('detached-titlebar.html')))
      .toBe(true)
    const titlebar = host.app
      .windows()
      .find((page) => page.url().includes('detached-titlebar.html'))!
    const input = titlebar.locator('.search-input')

    // 手动分离时标题栏输入框未必自动聚焦，显式聚焦后再验证转发。
    await input.focus()
    await expect(input).toBeFocused()

    await titlebar.keyboard.press('Shift')
    await expect
      .poll(async () => (await readKeys(host, plugin))?.filter((item) => item.key === 'Shift'))
      .toEqual([
        { type: 'down', key: 'Shift', shift: true, ctrl: false, alt: false, meta: false },
        { type: 'up', key: 'Shift', shift: false, ctrl: false, alt: false, meta: false }
      ])
  } finally {
    await host.close()
  }
})

test('插件主动收回子输入框焦点时不会触发按下与抬起循环', async () => {
  const host = await createHost()
  try {
    // 模拟 snap-memo：修饰键 keydown 时把焦点交给插件，keyup 时再把焦点还给子输入框。
    const plugin = await host.addPlugin(
      'modifier-focus-loop',
      `<!doctype html><html><body><main>ready</main><script>
window.__keys = []
document.addEventListener('keydown', (event) => {
  window.__keys.push({ type: 'down', key: event.key, shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey })
  if (event.key === 'Alt') ztools.subInputBlur()
})
document.addEventListener('keyup', (event) => {
  window.__keys.push({ type: 'up', key: event.key, shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey })
  if (event.key === 'Alt') ztools.subInputFocus()
})
ztools.setSubInput(() => {}, '焦点循环', true)
</script></body></html>`
    )
    await launch(host, plugin)
    await expect(host.page.locator('.search-input')).toBeFocused()

    await host.page.keyboard.down('Alt')
    // 留出 IPC 与焦点切换的时间，合成 keyup 若存在会在这个窗口内触发回焦。
    await host.page.waitForTimeout(250)

    expect((await readKeys(host, plugin))?.filter((item) => item.key === 'Alt')).toEqual([
      { type: 'down', key: 'Alt', shift: false, ctrl: false, alt: true, meta: false }
    ])

    await host.page.keyboard.up('Alt')
  } finally {
    await host.close()
  }
})
