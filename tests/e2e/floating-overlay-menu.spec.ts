import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { visibleOverlays } from './fixtures/floating-overlay'

const projectRoot = path.resolve(__dirname, '../..')

/**
 * 向隔离实例的全局输入分发器回放点击，不启动系统钩子或移动鼠标。
 * @param instance Playwright 启动的源码实例。
 * @param point 本次按下的 macOS 屏幕坐标。
 * @returns 按下与松开分发完成后结束的 Promise。
 */
async function replayClick(
  instance: ElectronApplication,
  point: { x: number; y: number }
): Promise<void> {
  await instance.evaluate(
    (_, { root, point }) => {
      // 仅复用主进程已订阅的 EventEmitter，验证真实鼠标回调的执行顺序。
      const load = process.getBuiltinModule('node:module')!.createRequire(root + '/package.json')
      const { uIOhook } = load('uiohook-napi')
      uIOhook.emit('mousedown', { ...point, button: 1 })
      uIOhook.emit('mouseup', { ...point, button: 1 })
    },
    { root: projectRoot, point }
  )
}

test('搜索结果右键菜单在加载期间、未失焦和展开子菜单时均响应菜单外点击', async () => {
  test.skip(process.platform !== 'darwin', '覆盖 macOS 非激活面板与全局按下坐标')
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-menu-dismiss-'))
  const legacy = path.join(data, 'legacy')
  let instance: ElectronApplication | undefined
  try {
    // 复用源码工程和独立数据目录，后台模式在首个原生窗口创建前禁用激活。
    await fs.mkdir(legacy)
    const app = await electron.launch({
      args: displayName
        ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
        : [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: data,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    instance = app
    const page = await app.firstWindow()
    const host = await app.browserWindow(page)
    const input = page.locator('.search-input')
    await expect(input).toBeVisible()
    await expect.poll(() => host.evaluate((win) => win.isVisible())).toBe(true)
    const item = page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first()
    // 首次唤出可能清空早于 focus-search 到达的查询，等待实际搜索结果出现后再发起右键。
    await expect
      .poll(async () => {
        if (!(await input.inputValue())) await input.fill('通用设置')
        return item.isVisible()
      })
      .toBe(true)
    const origin = await host.evaluate((win) => win.getContentBounds())
    const area = await item.boundingBox()
    const rightClick = {
      button: 2,
      screenX: origin.x + area!.x + 15,
      screenY: origin.y + area!.y + 15
    }

    // 同一轮事件中立刻点击搜索框，在读取插件配置完成前取消请求。
    await item.evaluate((element, event) => {
      element.dispatchEvent(new MouseEvent('contextmenu', { ...event, bubbles: true }))
      document
        .querySelector('.search-input')!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    }, rightClick)
    await page.waitForTimeout(350)
    expect(await visibleOverlays(app)).toHaveLength(0)

    // Playwright 的合成右键缺少副屏偏移，显式传入目标窗口内的屏幕坐标。
    await item.dispatchEvent('contextmenu', rightClick)
    await expect.poll(() => visibleOverlays(app)).toHaveLength(1)
    await input.click({ modifiers: ['Meta'] })
    await expect.poll(() => visibleOverlays(app)).toHaveLength(0)
    expect(await host.evaluate((win) => win.isVisible())).toBe(true)

    // 只投递渲染层的按下，模拟原生输入已先于打开 IPC 到达，验证定向取消能独立生效。
    await item.dispatchEvent('contextmenu', rightClick)
    await expect.poll(() => visibleOverlays(app)).toHaveLength(1)
    await input.dispatchEvent('pointerdown')
    await expect.poll(() => visibleOverlays(app)).toHaveLength(0)

    // 复用根窗口并展开真实子菜单，点击父子菜单内部均不能误关。
    await item.dispatchEvent('contextmenu', rightClick)
    await expect.poll(() => visibleOverlays(app)).toHaveLength(1)
    const menu = app.windows().find((win) => win.url().includes('floating-overlay.html'))!
    await menu.getByText('插件设置', { exact: true }).click()
    await expect.poll(() => visibleOverlays(app)).toHaveLength(2)
    for (const bounds of await visibleOverlays(app)) {
      await replayClick(app, { x: bounds.x + 10, y: bounds.y + 10 })
      expect(await visibleOverlays(app)).toHaveLength(2)
    }

    // 主窗口失焦保护仍然生效时，回放窗外点击，确认整组菜单立即收起。
    const outside = await app.evaluate(({ screen }, bounds) => {
      const area = screen.getDisplayMatching(bounds).workArea
      return { x: area.x + 1, y: area.y + 1 }
    }, origin)
    await replayClick(app, outside)
    await expect.poll(() => visibleOverlays(app)).toHaveLength(0)

    // 整组关闭后仍可复用根窗口，并通过键盘取消下一次右键。
    await item.dispatchEvent('contextmenu', rightClick)
    await expect.poll(() => visibleOverlays(app)).toHaveLength(1)
    await menu.keyboard.press('Escape')
    await expect.poll(() => visibleOverlays(app)).toHaveLength(0)
  } finally {
    await instance?.close()
    await fs.rm(data, { recursive: true, force: true })
  }
})
