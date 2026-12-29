import {
  expect,
  test as base,
  _electron as electron,
  type ElectronApplication,
  type JSHandle
} from '@playwright/test'
import type { BrowserWindow } from 'electron'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * 为悬停用例启动隔离的宿主窗口。
 * @param fixtures Playwright 提供的夹具上下文。
 * @param use 使用实例和临时数据目录运行测试。
 * @returns 测试及清理完成后的 Promise。
 */
async function provideHost(
  { browserName: _browserName }: { browserName: string },
  use: (host: { app: ElectronApplication; data: string }) => Promise<void>
): Promise<void> {
  const root = path.resolve(__dirname, '../..')
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-window-hover-'))
  const legacy = path.join(data, 'legacy')
  let instance: ElectronApplication | undefined
  try {
    // 在源码实例创建首个窗口前加载后台屏幕夹具。
    await fs.mkdir(legacy)
    const args = displayName
      ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), root]
      : [root]
    const app = await electron.launch({
      args,
      cwd: root,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: data,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    instance = app
    await use({ app, data })
  } finally {
    await instance?.close()
    await fs.rm(data, { recursive: true, force: true })
  }
}

const test = base.extend<{ hoverHost: { app: ElectronApplication; data: string } }>({
  hoverHost: provideHost
})
test.skip(process.platform !== 'darwin', '覆盖 macOS 主窗口唤出路径')

/**
 * 检查后台测试窗口完整位于目标屏幕并保持非激活。
 * @param app 当前使用的隔离测试实例。
 * @param host 待验证的原生窗口。
 * @returns 断言完成后的 Promise。
 */
async function expectBackgroundWindow(
  app: ElectronApplication,
  host: JSHandle<BrowserWindow>
): Promise<void> {
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  if (!displayName) return

  // 在同一轮事件中读取窗口位置和焦点，避免启动期 inspector 回收独立的求值 Promise。
  const { bounds, display, focused } = await app.evaluate(async ({ screen }, win) => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    const bounds = win.getBounds()
    return { bounds, display: screen.getDisplayMatching(bounds), focused: win.isFocused() }
  }, host)
  expect(display.label).toBe(displayName)
  expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
  expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
  expect(focused).toBe(false)
}

test('鼠标移到窗口外后再次唤出，清除旧悬停并仍可悬停', async ({ hoverHost: { app } }) => {
  const page = await app.firstWindow()
  await expect(page.locator('.search-input')).toBeVisible()

  // 固定两个内置指令，在未选中的第二项上检查悬停背景。
  await page.evaluate(async () => {
    const names = ['通用设置', '快捷键']
    const catalog = await window.ztools.commands.getCatalog()
    for (const name of names) {
      await window.ztools.pinApp(catalog.find((command) => command.name === name))
    }
  })
  const pinned = page.locator('.collapsible-section').filter({ hasText: '已固定' })
  const selected = page.locator('.app-item.selected')
  const card = pinned.locator('.app-item').filter({ hasText: '快捷键' })
  await expect(selected).toHaveText('通用设置')
  // 等搜索页初始化完成，再检查窗口并发送鼠标、键盘事件。
  const host = await app.browserWindow(page)
  await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)
  await expectBackgroundWindow(app, host)
  await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await card.hover()
  await expect(card).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')

  // 用 Playwright 发送 Esc，窗口隐藏后只修改隔离进程读取的指针位置。
  await page.keyboard.press('Escape')
  await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(false)
  await app.evaluate(({ screen }) => {
    const { x, y, width } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    screen.getCursorScreenPoint = () => ({ x: x + Math.floor(width / 2), y: y + 1 })
  })
  await app.evaluate(({ app }) => app.emit('second-instance', {}, [], '', {}))
  await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)
  await expectBackgroundWindow(app, host)
  await expect(selected).toHaveText('通用设置')
  await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await card.hover()
  await expect(card).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})

for (const phase of ['等待显示', '已显示']) {
  test(`最近使用的提示${phase}时隐藏主窗口，立即唤出后不残留且可再次悬停`, async ({
    hoverHost: { app }
  }) => {
    const page = await app.firstWindow()
    const host = await app.browserWindow(page)
    await expect(page.locator('.search-input')).toBeVisible()

    // 在隔离的历史记录里放入两个指令，避免键盘选中态干扰第二项的悬停。
    await page.evaluate(async () => {
      const catalog = await window.ztools.commands.getCatalog()
      const history = ['通用设置', '快捷键'].map((name, index) => ({
        ...catalog.find((command) => command.name === name),
        lastUsed: Date.now() - index * 1000,
        useCount: 1
      }))
      await window.ztools.dbPut('command-history', history)
    })
    const recent = page.locator('.collapsible-section').filter({ hasText: '最近使用' })
    const card = recent.locator('.app-item').filter({ hasText: '快捷键' })
    const tooltip = page.locator('[role="tooltip"]')
    await expect(card).toBeVisible()
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)
    await expectBackgroundWindow(app, host)

    // 只统计这张卡片的提示触发器，检查补发和正常移出都没有重复派发。
    const leaves = await card.evaluateHandle((element) => {
      const log = { count: 0 }
      element.firstElementChild!.addEventListener('pointerleave', () => log.count++)
      return log
    })

    // 从页面移入，避免用 Electron 合成的 mouseMove 掩盖 pointerleave 缺失。
    await card.hover()
    if (phase === '已显示') {
      await expect(tooltip).toContainText('快捷键')
    } else {
      expect(await tooltip.count()).toBe(0)
    }

    // 按 macOS 快捷键的顺序收起，避免 Escape 被提示层先消费。
    await host.evaluate((win) => {
      win.blur()
      win.hide()
    })
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(false)
    await app.evaluate(({ app }) => app.emit('second-instance', {}, [], '', {}))
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)

    // 首次检查不等待退场动画，再跨过卡片的 450ms 延迟，排除后台定时器重开。
    expect(await tooltip.count()).toBe(0)
    await expectBackgroundWindow(app, host)
    await page.waitForTimeout(550)
    expect(await tooltip.count()).toBe(0)
    expect(await leaves.jsonValue()).toEqual({ count: 1 })

    // 同一触发器应能再次打开，正常移到搜索框时也应关闭。
    await card.hover()
    await expect(tooltip).toContainText('快捷键')
    await page.locator('.search-input').hover()
    await expect(tooltip).toHaveCount(0)
    expect(await leaves.jsonValue()).toEqual({ count: 2 })
    await leaves.dispose()
  })
}

test('隐藏、复用和分离插件后，清除旧悬停并响应新的鼠标输入', async ({
  hoverHost: { app, data }
}) => {
  const page = await app.firstWindow()
  const host = await app.browserWindow(page)

  // 通过真实插件入口加载普通 CSS 悬停样式，避免依赖插件主动清理状态。
  const pluginPath = path.join(data, 'hover-plugin')
  const plugin = {
    name: 'e2e-hover-plugin',
    title: '悬停测试插件',
    version: '1.0.0',
    main: 'index.html',
    features: [{ code: 'hover', cmds: ['悬停测试插件'] }]
  }
  await fs.mkdir(pluginPath)
  await fs.writeFile(path.join(pluginPath, 'plugin.json'), JSON.stringify(plugin))
  await fs.writeFile(
    path.join(pluginPath, 'index.html'),
    `<style>button { position: absolute; top: 8px; width: 80px; background: white }
button:hover { background: red } #card { left: 8px } #other { left: 120px }</style>
<button id="card">插件正文</button><button id="other">另一个按钮</button>`
  )
  await expect(page.locator('.search-input')).toBeVisible()
  await page.evaluate(
    ({ plugin, pluginPath }) => window.ztools.dbPut('plugins', [{ ...plugin, path: pluginPath }]),
    { plugin, pluginPath }
  )

  /**
   * 读取宿主当前挂载的测试插件页面。
   * @returns 页面 ID，插件退出时返回 undefined。
   */
  const attachedId = (): Promise<number | undefined> =>
    host.evaluate((win) => {
      const view = win.contentView.children.find(
        (child): child is Electron.WebContentsView =>
          'webContents' in child &&
          (child as Electron.WebContentsView).webContents
            .getURL()
            .endsWith('/hover-plugin/index.html')
      )
      return view?.webContents.id
    })

  /**
   * 通过真实 IPC 打开测试插件。
   * @returns 宿主接收启动请求后的 Promise。
   */
  const launchPlugin = async (): Promise<void> => {
    expect(
      await page.evaluate(
        (path) => window.ztools.launch({ path, type: 'plugin', featureCode: 'hover' }),
        pluginPath
      )
    ).toMatchObject({ success: true })
  }

  await launchPlugin()
  await expect.poll(attachedId).toBeDefined()
  await expectBackgroundWindow(app, host)
  const pluginId = (await attachedId())!

  /**
   * 读取实际插件里的两个按钮样式。
   * @returns 两个按钮当前的背景色。
   */
  const backgrounds = (): Promise<string[]> =>
    app.evaluate(
      ({ webContents }, id) =>
        webContents
          .fromId(id)!
          .executeJavaScript(
            "Array.from(document.querySelectorAll('button'), button => getComputedStyle(button).backgroundColor)"
          ),
      pluginId
    )

  const hovered = 'rgb(255, 0, 0)'
  const idle = 'rgb(255, 255, 255)'

  /**
   * 在插件页面中悬停指定按钮。
   * @param button 指针移入的按钮。
   * @returns 鼠标输入派发完成后的 Promise。
   */
  const hoverButton = async (button: 'card' | 'other' = 'card'): Promise<void> => {
    const x = button === 'card' ? 16 : 128
    await app.evaluate(
      ({ webContents }, { id, x }) => {
        webContents.fromId(id)!.sendInputEvent({ type: 'mouseMove', x, y: 16 })
      },
      { id: pluginId, x }
    )
    await expect.poll(backgrounds).toEqual(button === 'card' ? [hovered, idle] : [idle, hovered])
  }
  const bounds = await host.evaluate((win) => win.getContentBounds())
  /**
   * 隐藏主窗口后在隔离实例中读取新的光标坐标，再走实际唤出入口。
   * @param point 唤出时的屏幕坐标。
   * @returns 原生窗口重新显示后的 Promise。
   */
  const wakeAt = async (point: Electron.Point): Promise<void> => {
    await page.evaluate(() => window.ztools.hideWindow())
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(false)
    await app.evaluate(({ app, screen }, cursor) => {
      screen.getCursorScreenPoint = () => cursor
      app.emit('second-instance', {}, [], '', {})
    }, point)
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)
    await expectBackgroundWindow(app, host)
  }

  // 唤出时不合成移动事件，实际鼠标输入到达后才高亮新按钮。
  await hoverButton()
  const pluginBounds = await host.evaluate(
    (win: BrowserWindow, id) =>
      win.contentView.children
        .find((view) => (view as Electron.WebContentsView).webContents?.id === id)!
        .getBounds(),
    pluginId
  )
  await wakeAt({ x: bounds.x + pluginBounds.x + 128, y: bounds.y + pluginBounds.y + 16 })
  await expect.poll(backgrounds).toEqual([idle, idle])
  await hoverButton('other')

  // 光标移到顶部栏时依然在主窗口内，插件视图需要收到离开事件。
  await wakeAt({ x: bounds.x + 16, y: bounds.y + 12 })
  await expect.poll(backgrounds).toEqual([idle, idle])

  // 缓存插件在主窗口保持可见时也能退出和重新挂载。
  await hoverButton()
  await page.evaluate(() => window.ztools.hidePlugin())
  await expect.poll(attachedId).toBeUndefined()
  await launchPlugin()
  await expect.poll(attachedId).toBe(pluginId)
  await expect.poll(backgrounds).toEqual([idle, idle])
  await hoverButton()

  // 分离会迁移同一页面，挂到新宿主后也应清除旧高亮。
  const firstShow = await app.evaluateHandle(({ app, screen }, id) => {
    const { x, y, width } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    screen.getCursorScreenPoint = () => ({ x: x + Math.floor(width / 2), y: y + 1 })

    const observed = { pluginAttached: false }
    app.once('browser-window-created', (_event, window) => {
      const show = window.show.bind(window)
      window.show = () => {
        observed.pluginAttached = window.contentView.children.some(
          (view) => (view as Electron.WebContentsView).webContents?.id === id
        )
        window.show = show
        show()
      }
    })
    return observed
  }, pluginId)
  expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({ success: true })
  await expect
    .poll(() => app.windows().some((item) => item.url().includes('/detached-titlebar.html')))
    .toBe(true)
  const titlebar = app.windows().find((item) => item.url().includes('/detached-titlebar.html'))!
  const detached = await app.browserWindow(titlebar)
  await expect
    .poll(() =>
      detached.evaluate(
        (win, id) =>
          win.contentView.children.some(
            (view: Electron.View) => (view as Electron.WebContentsView).webContents?.id === id
          ),
        pluginId
      )
    )
    .toBe(true)
  await expect.poll(() => detached.evaluate((win) => win.isVisible())).toBe(true)
  await expectBackgroundWindow(app, detached)
  expect(await firstShow.jsonValue()).toEqual({ pluginAttached: true })
  await expect.poll(attachedId).toBeUndefined()
  await expect.poll(backgrounds).toEqual([idle, idle])

  // 分离窗口再次显示时也要处理插件页的旧悬停。
  await hoverButton()
  await detached.evaluate((win) => win.hide())
  await expect.poll(() => detached.evaluate((win) => win.isVisible())).toBe(false)
  await launchPlugin()
  await expect.poll(() => detached.evaluate((win) => win.isVisible())).toBe(true)
  await expectBackgroundWindow(app, detached)
  await expect.poll(backgrounds).toEqual([idle, idle])

  // 最小化由原生窗口事件报告，恢复后也应清除旧高亮。
  await hoverButton()
  await detached.evaluate((win) => win.minimize())
  await expect.poll(() => detached.evaluate((win) => win.isMinimized())).toBe(true)
  await launchPlugin()
  await expect.poll(() => detached.evaluate((win) => win.isMinimized())).toBe(false)
  await expectBackgroundWindow(app, detached)
  await expect.poll(backgrounds).toEqual([idle, idle])

  // 关闭先隐藏原生窗口，插件表面在退场开始时仍然存在。
  const closing = await detached.evaluate((win) => {
    const contents = (win.contentView.children[0] as Electron.WebContentsView).webContents
    win.close()
    return {
      visible: !win.isDestroyed() && win.isVisible(),
      windowDestroyed: win.isDestroyed(),
      pluginDestroyed: contents.isDestroyed()
    }
  })
  expect(closing).toEqual({ visible: false, windowDestroyed: false, pluginDestroyed: false })
  await expect.poll(() => titlebar.isClosed()).toBe(true)
  await expect
    .poll(() => app.evaluate(({ webContents }, id) => !webContents.fromId(id), pluginId))
    .toBe(true)
})
