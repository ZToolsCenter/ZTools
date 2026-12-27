import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { visibleOverlays } from './fixtures/floating-overlay'

const projectRoot = path.resolve(__dirname, '../..')
const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME

/**
 * 在设置插件 WebContentsView 中执行脚本，视图未就绪时返回 null。
 * @param electronApp 隔离的 Electron 测试实例。
 * @param script 设置插件页面内执行的脚本。
 * @returns 脚本返回值，或视图未就绪时的 null。
 */
async function executeInSettings(electronApp: ElectronApplication, script: string): Promise<any> {
  return electronApp.evaluate(async ({ webContents }, source) => {
    const contents = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('http://127.0.0.1:15177'))
    if (!contents || contents.isLoading()) return null
    return contents.executeJavaScript(source)
  }, script)
}

/**
 * 查询独立浮层窗口（floating-overlay.html）当前是否处于可见状态。
 * @param electronApp 隔离的 Electron 测试实例。
 * @returns 浮层窗口可见时返回 true。
 */
async function isFloatingOverlayVisible(electronApp: ElectronApplication): Promise<boolean> {
  return (await visibleOverlays(electronApp)).length > 0
}

test('设置页滚动鼠标滚轮时，主进程统一自动关闭已展开的 ZDropdown 与 ZSelect 浮层', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-overlay-scroll-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let electronApp: ElectronApplication | null = null
  await fs.mkdir(legacyRoot, { recursive: true })

  try {
    // 使用源码入口与隔离临时数据目录启动 Electron，避免触碰真实 ~/.ztools。
    electronApp = await electron.launch({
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
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })

    const page = await electronApp.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()

    // 打开设置插件并等待通用设置正文渲染稳定。
    await page.locator('.search-input').fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(() => executeInSettings(electronApp!, 'document.body.innerText'), { timeout: 15_000 })
      .toContain('开机自动启动')

    // 1. 在「通用设置」展开 ZSelect（主题设置），确认浮层可见后在浮层内部滚轮不会关闭它。
    const selectClicked = await executeInSettings(
      electronApp,
      `(() => {
        const trigger = document.querySelector('button[role="combobox"]')
        if (!(trigger instanceof HTMLElement)) return false
        trigger.click()
        return true
      })()`
    )
    expect(selectClicked).toBe(true)
    await expect.poll(() => isFloatingOverlayVisible(electronApp!)).toBe(true)

    await electronApp.evaluate(({ BrowserWindow }) => {
      const overlay = BrowserWindow.getAllWindows().find(
        (win) =>
          !win.isDestroyed() &&
          win.isVisible() &&
          win.webContents.getURL().includes('floating-overlay.html')
      )
      overlay?.webContents.sendInputEvent({
        type: 'mouseWheel',
        x: 40,
        y: 40,
        deltaX: 0,
        deltaY: -120
      })
    })
    await page.waitForTimeout(150)
    expect(await isFloatingOverlayVisible(electronApp)).toBe(true)

    // 2. 向底层设置插件 WebContents 发送真实 mouseWheel，确认主进程自动关闭 ZSelect 浮层。
    await electronApp.evaluate(({ webContents }) => {
      const settings = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:15177'))
      settings?.sendInputEvent({
        type: 'mouseWheel',
        x: 420,
        y: 300,
        deltaX: 0,
        deltaY: -120
      })
    })
    await expect.poll(() => isFloatingOverlayVisible(electronApp!)).toBe(false)

    // 同一触发器的防重开时间过后，验证插件正文的普通按下也能关闭下拉菜单。
    await page.waitForTimeout(220)
    await executeInSettings(
      electronApp,
      `document.querySelector('button[role="combobox"]').click()`
    )
    await expect.poll(() => isFloatingOverlayVisible(electronApp!)).toBe(true)
    await electronApp.evaluate(({ webContents }) => {
      const settings = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:15177'))!
      for (const type of ['mouseDown', 'mouseUp'] as const) {
        settings.sendInputEvent({ type, x: 420, y: 300, button: 'left', clickCount: 1 })
      }
    })
    await expect.poll(() => isFloatingOverlayVisible(electronApp!)).toBe(false)

    // 3. 切换到「已安装插件」展开「更多」ZDropdown，向设置视图发送真实 mouseWheel 后确认立即关闭。
    await executeInSettings(
      electronApp,
      `Array.from(document.querySelectorAll('.menu-item')).find((el) => el.textContent?.includes('已安装插件'))?.click()`
    )
    // 等待「已安装插件」正文和顶栏子输入框同步，后台实例必须保持非激活。
    await expect
      .poll(() => executeInSettings(electronApp!, 'document.body.innerText'))
      .toContain('管理已安装插件与版本更新')
    await expect(page.getByText('搜索已安装插件...')).toBeVisible()
    await expect
      .poll(() =>
        electronApp!.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .find((w) => !w.webContents.getURL().includes('floating-overlay'))
            ?.isFocused()
        )
      )
      .toBe(!displayName)

    const moreClicked = await executeInSettings(
      electronApp,
      `(() => {
        const btn = document.querySelector('.btn-more')
        if (!(btn instanceof HTMLElement)) return false
        btn.click()
        return true
      })()`
    )
    expect(moreClicked).toBe(true)
    await expect.poll(() => isFloatingOverlayVisible(electronApp!)).toBe(true)

    await electronApp.evaluate(({ webContents }) => {
      const settings = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:15177'))
      settings?.sendInputEvent({
        type: 'mouseWheel',
        x: 420,
        y: 300,
        deltaX: 0,
        deltaY: -180
      })
    })
    await expect.poll(() => isFloatingOverlayVisible(electronApp!)).toBe(false)
  } finally {
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
