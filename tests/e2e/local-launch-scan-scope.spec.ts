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
const SETTING_PLUGIN_ROOT = path.join(projectRoot, 'internal-plugins', 'setting', 'dist')
const DATA_PREFIX = 'ztools-local-launch-scan-'
// 夹具目录名不能包含扫描范围文案，否则行内文案断言会同时命中名称。
const SCOPE_NAME = 'Launch Fixture'
const OVERFLOW_SCOPE_NAME = 'Overflow Fixture'

// 设置页文案与主项目保持一致，统一使用中文硬编码。
const SCAN_SCOPE_LABEL = '扫描范围'
const ADD_SCAN_SCOPE_LABEL = '添加扫描范围'
const SCAN_SCOPE_ICON_TIP = '扫描范围：收录该文件夹下的一级文件和目录'
const SCAN_SCOPE_COUNT = '包含 3 项'
const SCAN_SCOPE_UNREADABLE = '—'
const SCAN_SCOPE_UNREADABLE_TIP = '目录暂时不可读，已保留上次收录结果'
const SCAN_SCOPE_LIMIT_TIP = '按名称排序取前 500 项，超出的条目不会收录'
// 与主进程签名校验节流保持一致，等待窗口后才能由主窗口显示事件触发重扫。
const SIGNATURE_CHECK_INTERVAL_MS = 10_000
const SIGNATURE_WAIT_MS = SIGNATURE_CHECK_INTERVAL_MS + 500
// 单范围收录上限，与主进程 SCAN_SCOPE_CHILD_LIMIT 一致。
const SCAN_SCOPE_CHILD_LIMIT = 500
const OVERFLOW_FILE_COUNT = SCAN_SCOPE_CHILD_LIMIT + 5

/** 本地启动项在指令目录中的精简视图。 */
interface LocalLaunchCommand {
  name: string
  path: string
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
 * 读取指令目录中属于指定扫描范围的本地启动项。
 * @param app 当前 Electron 实例。
 * @param scopePath 扫描范围目录路径。
 * @returns 父条目与收录子项的名称与路径。
 */
async function readLocalLaunchCommands(
  app: ElectronApplication,
  scopePath: string
): Promise<LocalLaunchCommand[]> {
  const result = await executeInSettings(
    app,
    `(async () => {
      const { commands } = await window.ztools.internal.getCommands()
      return commands
        .filter((command) => command.subType === 'local-shortcut')
        .filter((command) => command.path.startsWith(${JSON.stringify(scopePath)}))
        .map((command) => ({ name: command.name, path: command.path }))
    })()`
  )
  return result as LocalLaunchCommand[]
}

/**
 * 读取设置页当前渲染出的所有 tooltip 文本。
 * @param app 当前 Electron 实例。
 * @returns 已打开 tooltip 的文本内容。
 */
async function readOpenTooltips(app: ElectronApplication): Promise<string[]> {
  const result = await executeInSettings(
    app,
    `Array.from(document.querySelectorAll('[role="tooltip"]')).map((element) => (element.textContent || '').trim())`
  )
  return result as string[]
}

/**
 * 触发主窗口的显示事件，模拟用户唤出窗口。
 * @param app 当前 Electron 实例。
 * @returns 主窗口显示事件派发完成后结束的 Promise。
 */
async function triggerMainWindowShow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const main =
      BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().includes('/index.html')
      ) ?? BrowserWindow.getAllWindows()[0]
    // 先隐藏再显示，确保 show 事件真实触发一次扫描范围签名校验。
    main.hide()
    main.show()
  })
}

/**
 * 在主窗口中搜索指定关键词并返回命中结果数量。
 * @param host 主搜索窗口页面。
 * @param keyword 搜索关键词。
 * @returns 当前结果列表中命中该关键词的条目数量。
 */
async function countSearchResults(host: Page, keyword: string): Promise<number> {
  const input = host.locator('.search-input')
  // 先清空再输入，确保每轮轮询都会触发一次新的查询。
  await input.fill('')
  await input.fill(keyword)
  return host.locator('.app-item, .list-item').filter({ hasText: keyword }).count()
}

/**
 * 打开设置插件并进入本地启动页。
 * @param app 当前 Electron 实例。
 * @param host 主搜索窗口页面。
 * @returns 已进入本地启动页的设置插件页面。
 */
async function openLocalLaunchSetting(app: ElectronApplication, host: Page): Promise<Page> {
  await expect(host.locator('.search-input')).toBeVisible()

  // 直接按插件路径启动设置插件，避免依赖指令目录的异步装载顺序。
  await host.evaluate(async (pluginPath) => {
    await window.ztools.launch({
      path: pluginPath,
      type: 'plugin',
      featureCode: 'ui.router?router=LocalLaunch',
      name: '本地启动'
    })
  }, SETTING_PLUGIN_ROOT)

  // 设置插件是独立的 WebContentsView，等正文渲染出本地启动页的添加入口。
  await expect
    .poll(
      () =>
        executeInSettings(app, 'document.body.innerText').then(
          (text) => String(text),
          () => ''
        ),
      { timeout: 60_000 }
    )
    .toMatch(ADD_SCAN_SCOPE_LABEL)

  const settings = host
    .context()
    .pages()
    .find((view) => view.url().startsWith(SETTINGS_ORIGIN))
  expect(settings, '未找到设置插件 WebContentsView').toBeTruthy()

  await expect(settings!.getByRole('button', { name: ADD_SCAN_SCOPE_LABEL })).toBeVisible()
  return settings!
}

/**
 * 注册内置设置插件并从开发服务器加载页面。
 * @param host 主搜索窗口页面。
 * @returns 注册完成后结束的 Promise。
 */
async function registerSettingPlugin(host: Page): Promise<void> {
  const settingPlugin = JSON.parse(
    await fs.readFile(path.join(SETTING_PLUGIN_ROOT, 'plugin.json'), 'utf-8')
  )
  await host.evaluate(
    async ({ plugin, pluginPath }) => {
      const plugins = ((await window.ztools.dbGet('plugins')) || []) as Array<{ path?: string }>
      await window.ztools.dbPut('plugins', [
        ...plugins.filter((item) => item.path !== pluginPath),
        { ...plugin, path: pluginPath, isDevelopment: true }
      ])
    },
    { plugin: settingPlugin, pluginPath: SETTING_PLUGIN_ROOT }
  )
}

/**
 * 让真实添加流程直接返回指定目录，避免依赖系统文件选择器的人工交互。
 * @param app 当前 Electron 实例。
 * @param filePaths 文件选择器要返回的路径。
 * @returns 桩替换完成后结束的 Promise。
 */
async function stubOpenDialog(app: ElectronApplication, filePaths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, paths) => {
    ;(dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({
      canceled: false,
      filePaths: paths
    })
  }, filePaths)
}

/**
 * 启动隔离数据目录下的 Electron 实例。
 * @param dataRoot 本次测试使用的数据根目录。
 * @param legacyRoot 旧数据目录，指向空目录避免数据迁移弹窗。
 * @returns 已启动的 Electron 实例。
 */
async function launchApp(dataRoot: string, legacyRoot: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...process.env,
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      ZTOOLS_E2E: '1',
      ZTOOLS_SETTING_DEV_SERVER_URL: SETTINGS_ORIGIN
    }
  })
}

test('添加扫描范围会收录一级文件与目录并在文件变化后可搜索', async () => {
  test.setTimeout(180_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), DATA_PREFIX))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const scopeRoot = path.join(dataRoot, SCOPE_NAME)
  let app: ElectronApplication | undefined

  try {
    // 夹具只包含一级文件和目录，子目录内部文件不应成为启动项。
    await fs.mkdir(legacyRoot)
    await fs.mkdir(path.join(scopeRoot, 'nested'), { recursive: true })
    await fs.writeFile(path.join(scopeRoot, 'alpha.txt'), 'scan scope fixture')
    await fs.writeFile(path.join(scopeRoot, 'zeta.md'), 'scan scope fixture')
    await fs.writeFile(path.join(scopeRoot, 'nested', 'deep.txt'), 'inner fixture')

    app = await launchApp(dataRoot, legacyRoot)
    const host = await app.firstWindow()
    await registerSettingPlugin(host)

    const settings = await openLocalLaunchSetting(app, host)
    await stubOpenDialog(app, [scopeRoot])
    await settings.getByRole('button', { name: ADD_SCAN_SCOPE_LABEL }).click()

    // 条目外观与文件夹一致，但类型标签、扫描图标与收录数量都按扫描范围展示。
    const scanRow = settings.locator('.z-card').filter({ hasText: SCOPE_NAME })
    await expect(scanRow).toBeVisible()
    await expect(scanRow.getByText(SCAN_SCOPE_LABEL)).toBeVisible()
    await expect(scanRow.getByText(SCAN_SCOPE_COUNT)).toBeVisible()
    await scanRow.locator('.scan-scope-icon').hover()
    await expect(settings.getByText(SCAN_SCOPE_ICON_TIP)).toBeVisible()

    // 一级文件与目录都要出现在指令目录里，子目录内部文件保持不可见。
    expect(await readLocalLaunchCommands(app, scopeRoot)).toEqual([
      { name: SCOPE_NAME, path: scopeRoot },
      { name: 'alpha', path: path.join(scopeRoot, 'alpha.txt') },
      { name: 'nested', path: path.join(scopeRoot, 'nested') },
      { name: 'zeta', path: path.join(scopeRoot, 'zeta.md') }
    ])

    // 关闭设置插件回到搜索页，后续用真实搜索验证目录变化是否生效。
    await triggerMainWindowShow(app)
    await host.getByRole('button', { name: '返回搜索' }).click()
    await expect(host.locator('.search-input')).toBeVisible()
    await expect
      .poll(() => countSearchResults(host, 'alpha'), { timeout: 30_000 })
      .toBeGreaterThan(0)

    // 目录新增文件后，等过签名节流窗口再唤出主窗口，搜索应能命中新文件。
    const betaPath = path.join(scopeRoot, 'beta.txt')
    await fs.writeFile(betaPath, 'new fixture')
    await host.waitForTimeout(SIGNATURE_WAIT_MS)
    await triggerMainWindowShow(app)
    await expect
      .poll(() => countSearchResults(host, 'beta'), { timeout: 30_000 })
      .toBeGreaterThan(0)

    // 删除文件后再次唤出窗口，新文件应从搜索结果消失。
    await fs.rm(betaPath)
    await host.waitForTimeout(SIGNATURE_WAIT_MS)
    await triggerMainWindowShow(app)
    await expect.poll(() => countSearchResults(host, 'beta'), { timeout: 30_000 }).toBe(0)
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})

test('扫描范围目录不可读时保留已收录子项并显示占位符', async () => {
  test.setTimeout(150_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), DATA_PREFIX))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const scopeRoot = path.join(dataRoot, SCOPE_NAME)
  const renamedScopeRoot = path.join(dataRoot, `${SCOPE_NAME} Moved`)
  let app: ElectronApplication | undefined

  try {
    await fs.mkdir(legacyRoot)
    await fs.mkdir(path.join(scopeRoot, 'nested'), { recursive: true })
    await fs.writeFile(path.join(scopeRoot, 'alpha.txt'), 'scan scope fixture')
    await fs.writeFile(path.join(scopeRoot, 'zeta.md'), 'scan scope fixture')

    app = await launchApp(dataRoot, legacyRoot)
    const host = await app.firstWindow()
    await registerSettingPlugin(host)

    const settings = await openLocalLaunchSetting(app, host)
    await stubOpenDialog(app, [scopeRoot])
    await settings.getByRole('button', { name: ADD_SCAN_SCOPE_LABEL }).click()

    const scanRow = settings.locator('.z-card').filter({ hasText: SCOPE_NAME })
    const scanCountBadge = scanRow.locator('.scan-scope-count')
    await expect(scanCountBadge).toContainText(SCAN_SCOPE_COUNT)

    // 目录改名后重新扫描：数量文案退化为不可读占位符。
    await fs.rename(scopeRoot, renamedScopeRoot)
    await scanRow.locator('.scan-scope-rescan').click()
    await expect(scanCountBadge).toContainText(SCAN_SCOPE_UNREADABLE, { timeout: 30_000 })
    await scanCountBadge.hover()
    await expect
      .poll(() => readOpenTooltips(app), { timeout: 10_000 })
      .toContain(SCAN_SCOPE_UNREADABLE_TIP)

    // 读取失败不能清空已收录子项，旧路径仍应留在指令目录中。
    const retained = await readLocalLaunchCommands(app, scopeRoot)
    expect(retained.map((item) => item.name)).toEqual(['Launch Fixture', 'alpha', 'nested', 'zeta'])
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})

test('扫描范围超过单范围上限时只收录前 500 项并提示截断', async () => {
  test.setTimeout(150_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), DATA_PREFIX))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const scopeRoot = path.join(dataRoot, OVERFLOW_SCOPE_NAME)
  let app: ElectronApplication | undefined

  try {
    await fs.mkdir(legacyRoot)
    await fs.mkdir(scopeRoot, { recursive: true })
    // 只造到略超上限的数量，避免 E2E 生成上万真实文件。
    await Promise.all(
      Array.from({ length: OVERFLOW_FILE_COUNT }, (_unused, index) =>
        fs.writeFile(
          path.join(scopeRoot, `item-${String(index).padStart(3, '0')}.txt`),
          'overflow fixture'
        )
      )
    )

    app = await launchApp(dataRoot, legacyRoot)
    const host = await app.firstWindow()
    await registerSettingPlugin(host)

    const settings = await openLocalLaunchSetting(app, host)
    await stubOpenDialog(app, [scopeRoot])
    await settings.getByRole('button', { name: ADD_SCAN_SCOPE_LABEL }).click()

    const scanRow = settings.locator('.z-card').filter({ hasText: OVERFLOW_SCOPE_NAME })
    const scanCountBadge = scanRow.locator('.scan-scope-count')
    // 超出上限时显示总量与实际收录量，而不是只显示收录数量。
    await expect(scanCountBadge).toContainText(
      `共 ${OVERFLOW_FILE_COUNT} 项，已收录 ${SCAN_SCOPE_CHILD_LIMIT} 项`
    )
    await scanCountBadge.hover()
    await expect
      .poll(() => readOpenTooltips(app), { timeout: 10_000 })
      .toContain(SCAN_SCOPE_LIMIT_TIP)

    // 指令目录里父条目之外最多收录 500 个一级子项。
    const commands = await readLocalLaunchCommands(app, scopeRoot)
    expect(commands).toHaveLength(SCAN_SCOPE_CHILD_LIMIT + 1)
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
