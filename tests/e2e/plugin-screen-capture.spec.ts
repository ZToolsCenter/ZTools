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

for (const kind of ['分离插件窗口', '插件子窗口'] as const) {
  test(`${kind}调用截图时隐藏，取消后保持隐藏且分离单例可重新打开`, async () => {
    test.skip(!['win32', 'darwin'].includes(process.platform), '需要 Windows 或 macOS 原生截图模块')
    const isDetached = kind === '分离插件窗口'
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-capture-caller-'))
    const legacyRoot = path.join(dataRoot, 'legacy')
    const pluginRoot = path.join(dataRoot, 'capture-caller')
    const pluginUrl = pathToFileURL(path.join(pluginRoot, 'index.html')).href
    const childUrl = pathToFileURL(path.join(pluginRoot, 'child.html')).href
    const plugin = {
      name: 'capture-caller',
      title: '截图调用方',
      version: '1.0.0',
      main: 'index.html',
      path: pluginRoot,
      pluginSetting: { single: true },
      features: [{ code: 'capture', cmds: ['截图调用方'] }]
    }
    const command = { path: pluginRoot, type: 'plugin' as const, featureCode: 'capture' }
    let app: ElectronApplication | undefined
    try {
      // 插件、当前数据和旧数据均使用本次测试独有的目录。
      await fs.mkdir(legacyRoot)
      await fs.mkdir(pluginRoot)
      await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify(plugin))
      await fs.writeFile(
        path.join(pluginRoot, 'index.html'),
        '<!doctype html><main>Capture plugin</main>'
      )
      await fs.writeFile(
        path.join(pluginRoot, 'child.html'),
        '<!doctype html><main>Capture child</main>'
      )
      app = await electron.launch({
        args: [projectRoot],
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
      await expect(page.locator('.search-input')).toBeVisible()
      const main = await host.browserWindow(page)
      expect(
        await page.evaluate(
          async ({ fixture, target }) => {
            await window.ztools.dbPut('plugins', [fixture])
            return window.ztools.launch(target)
          },
          { fixture: plugin, target: command }
        )
      ).toMatchObject({ success: true })
      await expect
        .poll(() =>
          host.evaluate(
            ({ webContents }, url) =>
              webContents
                .getAllWebContents()
                .find((contents) => contents.getURL() === url)
                ?.executeJavaScript('document.querySelector("main")?.textContent'),
            pluginUrl
          )
        )
        .toBe('Capture plugin')

      // 通过真实插件 API 分离现有视图，或创建具有插件 preload 的子窗口。
      if (isDetached) {
        expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({
          success: true
        })
      } else {
        await host.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .find((contents) => contents.getURL() === url)!
              .executeJavaScript(
                "window.ztools.createBrowserWindow('child.html', { show: true, width: 420, height: 280 }).id"
              ),
          pluginUrl
        )
      }
      const callerUrl = isDetached ? pluginUrl : childUrl
      await expect
        .poll(() =>
          host.evaluate(
            ({ webContents }, url) =>
              webContents
                .getAllWebContents()
                .find((contents) => contents.getURL() === url)
                ?.executeJavaScript('document.querySelector("main")?.textContent'),
            callerUrl
          )
        )
        .toBe(isDetached ? 'Capture plugin' : 'Capture child')
      let callerId = 0
      await expect
        .poll(async () => {
          callerId =
            (await host.evaluate(
              ({ BrowserWindow }, { detached, url }) =>
                BrowserWindow.getAllWindows().find(
                  (win) =>
                    win.isVisible() &&
                    (detached
                      ? win.webContents.getURL().endsWith('/detached-titlebar.html') &&
                        win.contentView.children.some(
                          (view) =>
                            'webContents' in view &&
                            (view as Electron.WebContentsView).webContents.getURL() === url
                        )
                      : win.webContents.getURL() === url)
                )?.id,
              { detached: isDetached, url: callerUrl }
            )) ?? 0
          return callerId
        })
        .toBeGreaterThan(0)
      await main.evaluate((win) => win.showInactive())

      // 保留真实窗口隐藏和合成逻辑，在原生取帧入口记录可见性并模拟取消。
      const requests = await main.evaluateHandle(
        async (win, { root, id }) => {
          await new Promise<void>((resolve) => setImmediate(resolve))
          const load = process
            .getBuiltinModule('node:module')!
            .createRequire(root + '/package.json')
          const { BrowserWindow } = load('electron') as typeof Electron
          const platform = process.platform === 'darwin' ? 'mac' : 'win'
          const native = load(root + '/resources/lib/' + platform + '/ztools_native.node')
          const calls: unknown[] = []
          native.startRegionCaptureWithPrimedFrame = (
            options: object,
            complete: (result: { success: boolean }) => void
          ) => {
            calls.push({
              mainVisible: win.isVisible(),
              callerVisible: BrowserWindow.fromId(id)?.isVisible(),
              ...options
            })
            complete({ success: false })
          }
          return calls
        },
        { root: projectRoot, id: callerId }
      )
      expect(
        await host.evaluate(
          ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isVisible(),
          callerId
        )
      ).toBe(true)
      const response = await host.evaluate(
        ({ webContents }, url) =>
          webContents.getAllWebContents().find((contents) => contents.getURL() === url)!
            .executeJavaScript(`(async () => {
            let response
            await window.ztools.screenCapture((image, bounds) => { response = { image, bounds } })
            return response
          })()`),
        callerUrl
      )
      expect(response).toEqual({ image: '', bounds: undefined })
      expect(await requests.jsonValue()).toEqual([
        { mainVisible: false, callerVisible: false, usePrimedFrame: false }
      ])
      expect(
        await host.evaluate(
          ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isVisible(),
          callerId
        )
      ).toBe(false)

      if (isDetached) {
        // 使用原插件指令重新打开，并按窗口 ID 验证复用的是截图前的单例。
        expect(
          await page.evaluate((target) => window.ztools.launch(target), command)
        ).toMatchObject({ success: true })
        await expect
          .poll(() =>
            host.evaluate(
              ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isVisible(),
              callerId
            )
          )
          .toBe(true)
      }
    } finally {
      await app?.close()
      await fs.rm(dataRoot, { recursive: true, force: true })
    }
  })
}

test('超级面板默认配置下通过面板启动截图会等面板隐藏完成后抓帧且不含面板画面', async () => {
  test.skip(!['win32', 'darwin'].includes(process.platform), '需要 Windows 或 macOS 原生截图模块')
  test.setTimeout(60_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-super-panel-capture-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined

  try {
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] =>
              !!entry[1] && entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[0] !== 'NODE_OPTIONS'
          )
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const host = app
    const main = await host.firstWindow()
    await expect(main.locator('.search-input')).toBeVisible()

    // 拦截原生鼠标监听与键盘模拟，避免测试向用户桌面发送真实全局事件。
    await host.evaluate(({ BrowserWindow, screen, desktopCapturer }, root) => {
      ;(globalThis as any).__electronApis = { BrowserWindow, screen, desktopCapturer }
      const platform = process.platform === 'darwin' ? 'mac' : 'win'
      const load = process.getBuiltinModule('node:module')!.createRequire(root + '/package.json')
      const native = load(root + '/resources/lib/' + platform + '/ztools_native.node')
      native.startMouseMonitor = (_button: string, _time: number, trigger: () => void) => {
        ;(globalThis as any).__triggerPanel = trigger
      }
      native.stopMouseMonitor = () => {}
      native.simulateKeyboardTap = () => true
      native.getActiveWindow = () => null
      ;(globalThis as any).__captureCalls = []

      /**
       * 统计超级面板内框区域在桌面缩略图中的纯品红像素数（R 与 B 相等，不受 BGRA/RGBA 顺序影响）。
       * @returns 面板可见内框中的品红像素数量。
       */
      ;(globalThis as any).__countPanelMagentaPixels = async () => {
        const { BrowserWindow, screen, desktopCapturer } = (globalThis as any).__electronApis
        const panelWin = BrowserWindow.getAllWindows().find((w: any) =>
          w.webContents.getURL().endsWith('/super-panel.html')
        )
        if (!panelWin || panelWin.isDestroyed()) return -1
        const display = screen.getDisplayMatching(panelWin.getBounds())
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: display.size.width, height: display.size.height }
        })
        const source =
          sources.find((s: any) => String(s.display_id) === String(display.id)) || sources[0]
        if (!source) return -1
        const image = source.thumbnail
        const size = image.getSize()
        const bitmap = image.toBitmap()
        const b = panelWin.getBounds()
        const db = display.bounds
        // 只统计面板内部 60% 区域，避开圆角与阴影边缘。
        const x0 = Math.floor(size.width * ((b.x - db.x) / db.width + (b.width / db.width) * 0.2))
        const x1 = Math.floor(size.width * ((b.x - db.x) / db.width + (b.width / db.width) * 0.8))
        const y0 = Math.floor(
          size.height * ((b.y - db.y) / db.height + (b.height / db.height) * 0.2)
        )
        const y1 = Math.floor(
          size.height * ((b.y - db.y) / db.height + (b.height / db.height) * 0.8)
        )
        let count = 0
        for (let y = Math.max(0, y0); y < Math.min(size.height, y1); y++) {
          for (let x = Math.max(0, x0); x < Math.min(size.width, x1); x++) {
            const idx = (y * size.width + x) * 4
            const c0 = bitmap[idx]
            const c1 = bitmap[idx + 1]
            const c2 = bitmap[idx + 2]
            // 纯品红（255, 0, 255）无论 BGRA 还是 RGBA 都是首尾通道高、中间通道低。
            if (c0 > 200 && c2 > 200 && c1 < 60 && Math.abs(c0 - c2) < 40) count++
          }
        }
        return count
      }

      native.startRegionCaptureWithPrimedFrame = (
        options: Record<string, unknown>,
        complete: (result: { success: boolean }) => void
      ) => {
        const { BrowserWindow } = (globalThis as any).__electronApis
        const panelWin = BrowserWindow.getAllWindows().find((w: any) =>
          w.webContents.getURL().endsWith('/super-panel.html')
        )
        const record: Record<string, unknown> = {
          at: performance.now(),
          autoConfirm: options?.autoConfirm,
          hasUsePrimedFrame: Object.prototype.hasOwnProperty.call(options || {}, 'usePrimedFrame'),
          usePrimedFrame: options?.usePrimedFrame,
          panelIsVisible: panelWin ? panelWin.isVisible() : null,
          hideAt: (globalThis as any).__panelHideAt ?? null,
          platform: process.platform
        }
        const target: Record<string, unknown> = { pending: true }
        ;(globalThis as any).__captureCalls.push(target)
        if (process.platform === 'win32') {
          ;(globalThis as any)
            .__countPanelMagentaPixels()
            .then((magentaPixels: number) => {
              Object.assign(target, record, { magentaPixels, pending: false })
              complete({ success: false })
            })
            .catch(() => {
              Object.assign(target, record, { magentaPixels: -2, pending: false })
              complete({ success: false })
            })
        } else {
          Object.assign(target, record, { pending: false })
          complete({ success: false })
        }
      }
    }, projectRoot)

    // 通过真实设置插件开启超级面板，保持默认关闭预截图优化与自动复制。
    await main.locator('.search-input').fill('通用设置')
    await main.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(() =>
        host.evaluate(({ webContents }) =>
          webContents
            .getAllWebContents()
            .some((w) => w.getURL().startsWith('http://127.0.0.1:15177'))
        )
      )
      .toBe(true)
    await host.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getURL().startsWith('http://127.0.0.1:15177'))!
        .executeJavaScript(
          "window.ztools.internal.updateSuperPanelConfig({enabled:true, mouseButton:'middle', longPressMs:500})"
        )
    )
    await main.locator('.plugin-tag-close').click()

    // 固定系统「截图」指令到超级面板，确保面板宫格内只有这一个指令。
    await main.evaluate(async () => {
      const catalog = await window.ztools.commands.getCatalog()
      const screenshot = catalog.find((item: any) => item.featureCode === 'screenshot') as any
      if (!screenshot) throw new Error('未在指令目录中找到系统截图指令')
      await window.ztools.pinToSuperPanel(screenshot)
    })

    // 通过鼠标触发链打开超级面板。
    await host.evaluate(() => (globalThis as any).__triggerPanel())
    await expect
      .poll(() =>
        host.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some(
            (w) => w.webContents.getURL().endsWith('/super-panel.html') && w.isVisible()
          )
        )
      )
      .toBe(true)
    const panelPage = host.windows().find((p) => p.url().endsWith('/super-panel.html'))!
    const screenshotItem = panelPage.locator('.grid-item').filter({ hasText: '截图' }).first()
    await expect(screenshotItem).toBeVisible()
    const panelWin = await host.browserWindow(panelPage)

    // 给面板铺一层不拦截点击的纯品红遮罩，用真实桌面像素证明截图抓帧时面板已消失。
    await panelPage.evaluate(() => {
      const cover = document.createElement('div')
      cover.id = 'capture-magenta-cover'
      cover.style.cssText =
        'position:fixed;inset:0;background:rgb(255, 0, 255);z-index:2147483647;pointer-events:none;'
      document.body.appendChild(cover)
    })
    await host.evaluate(({ BrowserWindow }) => {
      const panelWin = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith('/super-panel.html')
      )!
      panelWin.showInactive()
      const origHide = panelWin.hide.bind(panelWin)
      ;(globalThis as any).__panelHideAt = null
      ;(panelWin as any).hide = (...args: unknown[]) => {
        if ((globalThis as any).__panelHideAt === null) {
          ;(globalThis as any).__panelHideAt = performance.now()
        }
        return (origHide as (...a: unknown[]) => void)(...args)
      }
    })

    // 抓帧前对照检查：桌面像素里必须能看到品红面板，确保后续“为 0”不是采样失效造成的假阳性。
    if (process.platform === 'win32') {
      await expect
        .poll(() => host.evaluate(() => (globalThis as any).__countPanelMagentaPixels()), {
          timeout: 10_000
        })
        .toBeGreaterThan(500)
    }

    // 通过超级面板真实点击链路启动「截图」。
    await screenshotItem.click()

    await expect
      .poll(
        () =>
          host.evaluate(() => {
            const calls = (globalThis as any).__captureCalls as Array<Record<string, unknown>>
            return calls.filter((c) => !c.pending).length
          }),
        { timeout: 15_000 }
      )
      .toBe(1)

    const [call] = await host.evaluate(
      () => (globalThis as any).__captureCalls as Array<Record<string, unknown>>
    )
    expect(call.autoConfirm).toBe(false)
    expect(call.hasUsePrimedFrame).toBe(true)
    expect(call.usePrimedFrame).toBe(false)
    expect(call.panelIsVisible).toBe(false)
    expect(typeof call.hideAt).toBe('number')
    // 抓帧入口调用时间必须落在面板 hide() 至少 240ms 之后（覆盖系统关闭淡出动画窗口期）。
    expect(Number(call.at) - Number(call.hideAt)).toBeGreaterThanOrEqual(240)
    if (process.platform === 'win32') {
      // 原生抓帧入口触发那一刻，桌面像素中不再有任何品红面板残留。
      expect(call.magentaPixels).toBe(0)
    }
    expect(await panelWin.evaluate((win) => win.isVisible())).toBe(false)
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
