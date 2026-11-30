import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'

/**
 * 等待设置插件就绪，更新自定义 ⌘Q，再用插件的内置 ⌘Q 返回搜索页。
 * @param application 当前测试的 Electron 实例。
 * @param enabled 是否注册自定义应用快捷键。
 * @returns 设置插件视图销毁后结束的 Promise。
 * @throws 找不到设置插件视图时抛出错误。
 */
async function configureShortcutAndLeaveSettings(
  application: ElectronApplication,
  enabled: boolean
): Promise<void> {
  // 视图已显示标题不代表插件 API 已就绪，需等待设置正文。
  await expect
    .poll(() =>
      application.evaluate(async ({ webContents }, url) => {
        const plugin = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith(url))
        if (!plugin || plugin.isLoading()) return ''
        return await plugin.executeJavaScript('document.body?.innerText || ""')
      }, settingsUrl)
    )
    .toContain('插件内 ESC 直接隐藏')

  const { pluginId, result } = await application.evaluate(
    async ({ webContents }, { url, enabled }) => {
      const plugin = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith(url))
      if (!plugin) throw new Error('未找到设置插件视图')
      const pluginId = plugin.id
      // 通过设置插件的真实接口配置快捷键，随后验证插件内仍优先执行结束操作。
      const result = await plugin.executeJavaScript(
        enabled
          ? 'window.ztools.internal.registerAppShortcut("Command+Q", "通用设置")'
          : 'window.ztools.internal.unregisterAppShortcut("Command+Q")'
      )
      plugin.sendInputEvent({ type: 'keyDown', keyCode: 'Q', modifiers: ['meta'] })
      return { pluginId, result }
    },
    { url: settingsUrl, enabled }
  )
  expect(result).toMatchObject({ success: true })

  // 等待旧视图完成退出，下次打开设置时才能按 URL 唯一定位新视图。
  await expect
    .poll(() => application.evaluate(({ webContents }, id) => !!webContents.fromId(id), pluginId))
    .toBe(false)
}

test('macOS 保留自定义 ⌘Q，并支持窗口快捷键和原生退出', async () => {
  test.skip(process.platform !== 'darwin', '仅验证 macOS 的菜单快捷键和原生退出')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-mac-quit-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let child: ChildProcess | undefined

  try {
    await fs.mkdir(legacyRoot)
    const electronApp = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })
    child = electronApp.process()
    const page = await electronApp.firstWindow()
    const searchInput = page.locator('.search-input')
    await expect(searchInput).toBeVisible()

    // 默认菜单仍保留退出项，⌘Q 由搜索窗口或插件接收。
    const quitAccelerator = await electronApp.evaluate(({ Menu }) => {
      return Menu.getApplicationMenu()?.items[0]?.submenu?.items.find(
        (item) => item.role === 'quit'
      )?.accelerator
    })
    expect(quitAccelerator).toBe('')
    const mainWindow = await electronApp.evaluateHandle(({ BrowserWindow }, url) => {
      const window = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL() === url)
      if (!window) throw new Error('未找到主窗口')
      return window
    }, page.url())

    // 先验证插件内的 ⌘Q 结束插件，再验证搜索页的同键自定义指令。
    await searchInput.fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect(page.locator('.plugin-tag')).toBeVisible()
    await configureShortcutAndLeaveSettings(electronApp, true)
    await expect(page.locator('.plugin-tag')).toHaveCount(0)
    expect(await mainWindow.evaluate((window) => window.isVisible())).toBe(true)

    await mainWindow.evaluate((window) => {
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Q', modifiers: ['meta'] })
    })
    await expect(page.locator('.plugin-tag')).toBeVisible()
    await configureShortcutAndLeaveSettings(electronApp, false)
    await expect(page.locator('.plugin-tag')).toHaveCount(0)
    expect(await mainWindow.evaluate((window) => window.isVisible())).toBe(true)

    // 再按 ⌘Q 隐藏搜索窗口，覆盖应用留在后台时收到退出请求的场景。
    expect(
      await mainWindow.evaluate(async (window) => {
        const hidden = new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('⌘Q 未隐藏主窗口')), 5_000)
          window.once('hide', () => {
            clearTimeout(timeout)
            resolve()
          })
        })
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Q', modifiers: ['meta'] })
        await hidden
        return window.isVisible()
      })
    ).toBe(false)

    // 通过 AppKit 的 terminate: 退出隔离实例并检查退出码。
    await electronApp.evaluate(({ Menu }) => {
      // 恢复主窗口在正常模式下的关闭拦截，验证退出路径确实放行。
      delete process.env.ZTOOLS_E2E
      setImmediate(() => Menu.sendActionToFirstResponder('terminate:'))
    })
    await expect.poll(() => child?.exitCode).toBe(0)
    expect(child.signalCode).toBeNull()
  } finally {
    // 测试失败时只回收自己启动的隔离进程。
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
    }
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
