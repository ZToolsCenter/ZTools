import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const projectRoot = path.resolve(__dirname, '../..')

test('系统指令和插件截图都隐藏主窗口并取新帧，取消后保持隐藏', async () => {
  test.skip(!['win32', 'darwin'].includes(process.platform), '需要 Windows 或 macOS 原生截图模块')
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-capture-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'capture-fixture')
  const indexPath = path.join(pluginRoot, 'index.html')
  const pluginUrl = pathToFileURL(indexPath).href
  const plugin = {
    name: 'capture-fixture',
    title: '截图测试',
    version: '1.0.0',
    main: 'index.html',
    path: pluginRoot,
    features: [{ code: 'capture', cmds: ['截图测试'] }]
  }
  let app: ElectronApplication | undefined
  try {
    // 使用隔离数据和真实插件 preload 覆盖截图 IPC。
    await fs.mkdir(legacyRoot)
    await fs.mkdir(pluginRoot)
    await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify(plugin))
    await fs.writeFile(indexPath, '<!doctype html><main>Capture fixture</main>')
    app = await electron.launch({
      args: displayName
        ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
        : [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const host = app
    const page = await host.firstWindow()
    // 搜索结果就绪后再验证 Esc，以免窗口刚创建时全局键盘监听还未注册。
    const input = page.locator('.search-input')
    const screenshot = page.locator('.app-item, .list-item').filter({ hasText: '截图' }).first()
    await input.fill('截图')
    await expect(screenshot).toBeVisible()
    const main = await host.browserWindow(page)
    await expect.poll(() => main.evaluate((win) => win.isVisible())).toBe(true)
    if (displayName) {
      const { rect, display, focused } = await host.evaluate(async ({ screen }, win) => {
        await new Promise<void>((resolve) => setImmediate(resolve))
        const rect = win.getBounds()
        return { rect, display: screen.getDisplayMatching(rect), focused: win.isFocused() }
      }, main)
      expect(display.label).toBe(displayName)
      expect(rect.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(rect.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(rect.x + rect.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(rect.y + rect.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(focused).toBe(false)
    }

    // 只替换最终取帧，隔离测试不触发全屏蒙版、系统焦点切换或剪贴板写入。
    const requests = await main.evaluateHandle(async (win, root) => {
      // 让主进程先处理一轮事件，避免 Electron 在 inspector 返回句柄前回收求值 Promise。
      await new Promise<void>((resolve) => setImmediate(resolve))
      const load = process.getBuiltinModule('node:module')!.createRequire(root + '/package.json')
      const platform = process.platform === 'darwin' ? 'mac' : 'win'
      const native = load(root + '/resources/lib/' + platform + '/ztools_native.node')
      const calls: unknown[] = []
      native.startRegionCaptureWithPrimedFrame = (
        options: object,
        complete: (result: { success: boolean }) => void
      ) => {
        calls.push({ visible: win.isVisible(), ...options })
        complete({ success: false })
      }
      return calls
    }, projectRoot)
    const expected = {
      visible: false,
      usePrimedFrame: false
    }
    // 记录调用 hide 的瞬间。截图结束后透明度和阴影已经恢复，单查最终值无法发现 Esc 的回归。
    const macHides =
      process.platform === 'darwin'
        ? await main.evaluateHandle((win) => {
            const states: { opacity: number; shadow: boolean }[] = []
            const hide = win.hide.bind(win)
            win.setOpacity(0.75)
            win.hide = () => {
              states.push({ opacity: win.getOpacity(), shadow: win.hasShadow() })
              hide()
            }
            return states
          })
        : null
    if (macHides) {
      // 第一次 Esc 清空输入，第二次才会隐藏主窗口。
      await page.keyboard.press('Escape')
      await expect(input).toHaveValue('')
      await page.keyboard.press('Escape')
      await expect.poll(() => main.evaluate((win) => win.isVisible())).toBe(false)
      expect(await macHides.jsonValue()).toEqual([{ opacity: 0.75, shadow: true }])
      await main.evaluate((win) => win.showInactive())
      await input.fill('截图')
    }

    // 从搜索框执行系统指令，确认进入手动编辑路径。
    await screenshot.click()
    await expect.poll(() => requests.jsonValue()).toEqual([{ ...expected, autoConfirm: false }])
    expect(await main.evaluate((win) => win.isVisible())).toBe(false)
    await main.evaluate((win) => win.showInactive())
    if (process.platform === 'darwin') {
      expect(await main.evaluate((win) => win.getOpacity())).toBeCloseTo(0.75)
      expect(await main.evaluate((win) => win.hasShadow())).toBe(true)
    }
    const launched = await page.evaluate(async (fixture) => {
      await window.ztools.dbPut('plugins', [fixture])
      return window.ztools.launch({ path: fixture.path, type: 'plugin', featureCode: 'capture' })
    }, plugin)
    expect(launched).toMatchObject({ success: true })

    await expect
      .poll(() =>
        host.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .find((item) => item.getURL() === url)
              ?.executeJavaScript('document.querySelector("main")?.textContent'),
          pluginUrl
        )
      )
      .toBe('Capture fixture')

    expect(await main.evaluate((win) => win.isVisible())).toBe(true)
    const callback = await host.evaluate(async ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find((item) => item.getURL() === url)!
      return contents.executeJavaScript(`(async () => {
        let response
        await window.ztools.screenCapture((image, bounds) => { response = { image, bounds } })
        return response
      })()`)
    }, pluginUrl)
    expect(callback).toEqual({ image: '', bounds: undefined })
    expect(await requests.jsonValue()).toEqual([{ ...expected, autoConfirm: false }, expected])
    expect(await main.evaluate((win) => win.isVisible())).toBe(false)
    if (macHides) {
      expect(await macHides.jsonValue()).toEqual([
        { opacity: 0.75, shadow: true },
        { opacity: 0, shadow: false },
        { opacity: 0, shadow: false }
      ])
    }
    if (displayName) expect(await main.evaluate((win) => win.isFocused())).toBe(false)
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
