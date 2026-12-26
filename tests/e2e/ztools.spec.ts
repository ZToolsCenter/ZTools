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

/**
 * 从设置插件菜单验证波纹的按压、释放和连续点击，并最终打开关于页。
 * @param settingsPage 设置插件 WebContentsView 对应的页面
 * @returns 菜单交互验证完成后结束的 Promise
 */
async function checkMenuRipple(settingsPage: Page): Promise<void> {
  await settingsPage.emulateMedia({ reducedMotion: 'no-preference' })
  const about = settingsPage.locator('.menu-item').filter({ hasText: '关于' })
  const ripple = about.locator('.menu-ripple')
  await about.scrollIntoViewIfNeeded()
  const bounds = (await about.boundingBox())!
  const y = bounds.y + bounds.height / 2

  // 从左边缘按住，等圆扩满后再移出松手，覆盖独立于导航的反馈路径。
  await settingsPage.mouse.move(bounds.x + 4, y)
  await settingsPage.mouse.down()
  await expect(ripple).toHaveCount(1)
  const circle = await ripple.evaluate(async (layer) => {
    const style = getComputedStyle(layer, '::before')
    const hasAnimation = style.animationName !== 'none'
    await Promise.all(layer.getAnimations({ subtree: true }).map((animation) => animation.finished))
    const radius = parseFloat(style.width) / 2
    return { hasAnimation, x: parseFloat(style.left) + radius, radius }
  })
  expect(circle.hasAnimation).toBe(true)
  expect(circle.x).toBeCloseTo(4, 0)
  expect(circle.radius).toBeGreaterThanOrEqual(bounds.width - 4)
  await expect(about).not.toHaveClass(/(?:^|\s)active(?:\s|$)/)
  await settingsPage.mouse.move(bounds.x + bounds.width + 10, y)
  await settingsPage.mouse.up()
  await expect(ripple).toHaveCount(0)
  await expect(about).not.toHaveClass(/(?:^|\s)active(?:\s|$)/)

  // 从右侧快速连点，页面可立即切换，释放后的所有波纹都应退出。
  await settingsPage.mouse.dblclick(bounds.x + bounds.width - 4, y)
  await expect(about).toHaveClass(/(?:^|\s)active(?:\s|$)/)
  await expect(ripple).toHaveCount(0)

  // 减少动态效果模式下，按住当前菜单也不应创建动画层。
  await settingsPage.emulateMedia({ reducedMotion: 'reduce' })
  await settingsPage.mouse.down()
  await expect(ripple).toHaveCount(0)
  await settingsPage.mouse.up()
}

// eslint-disable-next-line no-empty-pattern
test('可以启动主窗口、打开内置设置插件并截图', async ({}, testInfo) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-playwright-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const searchScreenshotPath = testInfo.outputPath('search-window.png')
  const settingsPluginScreenshotPath = testInfo.outputPath('settings-plugin.png')
  let electronApp: ElectronApplication | null = null

  await fs.mkdir(legacyRoot, { recursive: true })

  try {
    // 使用完全隔离的数据目录启动真实 Electron 主进程。
    electronApp = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] =>
            Boolean(entry[1])
          )
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })

    const page = await electronApp.firstWindow()
    const searchInput = page.locator('.search-input')

    // 等待 Vue 完成挂载，并确认测试模式确实展示了主窗口。
    await expect(searchInput).toBeVisible()
    const isVisible = await electronApp.evaluate(async ({ BrowserWindow }) => {
      // 为 Electron 34 的 Node inspector 保留待完成的求值，直到主进程进入下一轮事件循环。
      await new Promise<void>((resolve) => setImmediate(resolve))
      return BrowserWindow.getAllWindows().some((window) => window.isVisible())
    })
    expect(isVisible).toBe(true)

    // 通过 Playwright Locator 驱动真实输入事件并校验渲染状态。
    await searchInput.fill('ZTools E2E 可行性验证')
    await expect(searchInput).toHaveValue('ZTools E2E 可行性验证')

    const searchScreenshot = await page.screenshot({ path: searchScreenshotPath })
    await testInfo.attach('search-window', {
      body: searchScreenshot,
      contentType: 'image/png'
    })

    // 搜索并点击内置设置指令，验证插件 WebContentsView 能被真实启动。
    await searchInput.fill('通用设置')
    const settingsResult = page
      .locator('.app-item, .list-item')
      .filter({ hasText: '通用设置' })
      .first()
    await expect(settingsResult).toBeVisible()
    await settingsResult.click()

    await expect
      .poll(
        () =>
          electronApp!.evaluate(async ({ webContents }) => {
            const pluginContents = webContents
              .getAllWebContents()
              .find((contents) => contents.getURL().startsWith('http://127.0.0.1:15177'))
            if (!pluginContents || pluginContents.isLoading()) return ''
            return pluginContents.executeJavaScript('document.body.innerText')
          }),
        { timeout: 15_000 }
      )
      .toContain('开机自动启动')

    // 单独截取设置插件视图，确认 WebContentsView 本身存在可见内容。
    const settingsPluginBase64 = await electronApp.evaluate(async ({ webContents }) => {
      const pluginContents = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith('http://127.0.0.1:15177'))
      if (!pluginContents) throw new Error('未找到设置插件 WebContentsView')
      return (await pluginContents.capturePage()).toPNG().toString('base64')
    })
    const settingsPluginScreenshot = Buffer.from(settingsPluginBase64, 'base64')
    await fs.writeFile(settingsPluginScreenshotPath, settingsPluginScreenshot)
    await testInfo.attach('settings-plugin', {
      body: settingsPluginScreenshot,
      contentType: 'image/png'
    })

    // 在插件自身的页面发送真实鼠标事件，并核对切换后关于页的正文。
    const settingsPage = page
      .context()
      .pages()
      .find((target) => target.url().startsWith('http://127.0.0.1:15177'))
    if (!settingsPage) throw new Error('未找到设置插件 WebContentsView')

    const settingsConsoleErrors: string[] = []
    settingsPage.on('console', (msg) => {
      if (msg.type() === 'error') {
        settingsConsoleErrors.push(msg.text())
      }
    })

    // 在主进程观测真实 clipboard:update-config IPC 调用，验证设置页不仅写库且同步更新了运行中的 clipboardManager。
    await electronApp.evaluate(({ ipcMain }) => {
      const invokeHandlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, any> })
        ._invokeHandlers
      const originalHandler = invokeHandlers?.get('clipboard:update-config')
      if (!invokeHandlers || typeof originalHandler !== 'function') {
        throw new Error('未找到主进程 clipboard:update-config IPC 处理器')
      }
      const updates: Array<{ config: any; result: any }> = []
      ;(globalThis as any).__e2eClipboardUpdates = updates
      ;(globalThis as any).__e2eRestoreClipboardHandler = () => {
        invokeHandlers.set('clipboard:update-config', originalHandler)
      }
      invokeHandlers.set('clipboard:update-config', async (event: any, config: any) => {
        const result = await originalHandler(event, config)
        updates.push({ config, result })
        return result
      })
    })

    try {
      // 确认 preload 暴露的是 window.ztools.clipboard.updateConfig，而非不存在的 internal.updateClipboardConfig。
      const bridgeShape = await settingsPage.evaluate(() => ({
        hasClipboardUpdateConfig: typeof window.ztools.clipboard?.updateConfig === 'function',
        hasClipboardGetStatus: typeof window.ztools.clipboard?.getStatus === 'function',
        hasPhantomInternalMethod:
          typeof (window.ztools.internal as Record<string, unknown>)?.updateClipboardConfig ===
          'function'
      }))
      expect(bridgeShape).toEqual({
        hasClipboardUpdateConfig: true,
        hasClipboardGetStatus: true,
        hasPhantomInternalMethod: false
      })

      const readRuntimeClipboardUpdates = async (): Promise<
        Array<{ config: { retentionDays?: number }; result: { success?: boolean } }>
      > =>
        electronApp!.evaluate(() => ((globalThis as any).__e2eClipboardUpdates ?? []) as Array<any>)

      // 回归校验剪贴板历史保存天数：合法修改同步落库与运行时配置，小数与 0 严禁四舍五入/钳制保存为 1 天。
      const retentionInput = settingsPage.getByRole('spinbutton', { name: '剪贴板历史保存天数' })
      await retentionInput.scrollIntoViewIfNeeded()
      await expect(retentionInput).toHaveValue('180')

      // 1. 合法输入 30：数据库与运行中 clipboardManager 均应同步为 30。
      await retentionInput.fill('30')
      await retentionInput.press('Enter')
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.ztools.dbGet('settings-general'))?.clipboardRetentionDays
          )
        )
        .toBe(30)
      await expect
        .poll(async () => (await readRuntimeClipboardUpdates()).at(-1))
        .toEqual({ config: { retentionDays: 30 }, result: { success: true } })

      // 2. 手动输入 1.0001：必须拒绝并回显 30，绝不能被 Reka UI 默认 3 位小数四舍五入成 1。
      await retentionInput.fill('1.0001')
      await retentionInput.press('Enter')
      await expect(retentionInput).toHaveValue('30')
      expect(
        await page.evaluate(
          async () => (await window.ztools.dbGet('settings-general'))?.clipboardRetentionDays
        )
      ).toBe(30)

      // 3. 手动输入 0.9999：识别为小于下限并恢复默认 180，同时同步运行时配置为 180（绝不保存为 1）。
      await retentionInput.fill('0.9999')
      await retentionInput.press('Enter')
      await expect(retentionInput).toHaveValue('180')
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.ztools.dbGet('settings-general'))?.clipboardRetentionDays
          )
        )
        .toBe(180)
      await expect
        .poll(async () => (await readRuntimeClipboardUpdates()).at(-1))
        .toEqual({ config: { retentionDays: 180 }, result: { success: true } })

      // 4. 先改回 30，再输入 0：数据库与运行中 clipboardManager 均应恢复并同步为 180。
      await retentionInput.fill('30')
      await retentionInput.press('Enter')
      await expect
        .poll(async () => (await readRuntimeClipboardUpdates()).at(-1))
        .toEqual({ config: { retentionDays: 30 }, result: { success: true } })

      await retentionInput.fill('0')
      await retentionInput.press('Enter')
      await expect(retentionInput).toHaveValue('180')
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.ztools.dbGet('settings-general'))?.clipboardRetentionDays
          )
        )
        .toBe(180)
      await expect
        .poll(async () => (await readRuntimeClipboardUpdates()).at(-1))
        .toEqual({ config: { retentionDays: 180 }, result: { success: true } })

      // 5. 含内部空白的超长小数 0.999999999 999999999：绝不得经 NumberParser 剥离空白舍入为 1。
      await retentionInput.fill('30')
      await retentionInput.press('Enter')
      await expect
        .poll(async () => (await readRuntimeClipboardUpdates()).at(-1))
        .toEqual({ config: { retentionDays: 30 }, result: { success: true } })

      await retentionInput.fill('0.999999999 999999999')
      await retentionInput.press('Enter')
      await expect(retentionInput).toHaveValue('180')
      await expect
        .poll(async () => (await readRuntimeClipboardUpdates()).at(-1))
        .toEqual({ config: { retentionDays: 180 }, result: { success: true } })

      // 6. 连续并发提交（30 成功、紧接着 7 失败）：第一次运行时同步必须为 30 而非 7，第二次失败回滚输入框为 30 且不同步 7。
      const updateCountBeforeConcurrent = (await readRuntimeClipboardUpdates()).length
      await electronApp.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: any[]) => any>
        const original = handlers.get('internal:patch-general-settings')
        if (!original) throw new Error('internal:patch-general-settings handler not registered')
        ;(globalThis as any).__e2eRestorePatchGeneralSettings = () => {
          handlers.set('internal:patch-general-settings', original)
        }
        let callIndex = 0
        handlers.set('internal:patch-general-settings', async (event: any, patch: any) => {
          callIndex += 1
          if (callIndex === 1) {
            // 故意延迟第一次写入，使第二次提交在第一次落库返回前发出。
            await new Promise((resolve) => setTimeout(resolve, 150))
            return await original(event, patch)
          }
          return {
            ok: false,
            error: true,
            message: 'mock db write failure'
          }
        })
      })
      try {
        await retentionInput.fill('30')
        await retentionInput.press('Enter')
        await retentionInput.fill('7')
        await retentionInput.press('Enter')
        await expect(
          settingsPage.getByText('保存剪贴板历史保存天数失败', { exact: true })
        ).toBeVisible()
        await expect(retentionInput).toHaveValue('30')
        const updatesAfterConcurrent = (await readRuntimeClipboardUpdates()).slice(
          updateCountBeforeConcurrent
        )
        expect(updatesAfterConcurrent).toEqual([
          { config: { retentionDays: 30 }, result: { success: true } }
        ])
        expect(
          await page.evaluate(
            async () => (await window.ztools.dbGet('settings-general'))?.clipboardRetentionDays
          )
        ).toBe(30)
      } finally {
        await electronApp.evaluate(() => {
          ;(globalThis as any).__e2eRestorePatchGeneralSettings?.()
        })
      }

      // 全程不得出现任何保存为 1 天的运行时更新或调用不存在 API 的错误日志。
      const allUpdates = await readRuntimeClipboardUpdates()
      expect(allUpdates.some((item) => item.config?.retentionDays === 1)).toBe(false)
      expect(settingsConsoleErrors.some((text) => text.includes('updateClipboardConfig'))).toBe(
        false
      )
    } finally {
      await electronApp.evaluate(() => {
        ;(globalThis as any).__e2eRestoreClipboardHandler?.()
      })
    }

    await checkMenuRipple(settingsPage)
    const runtimeElectronVersion = await electronApp.evaluate(() => process.versions.electron)
    await expect(settingsPage.locator('.about-techs .tech-tag').first()).toHaveText(
      `Electron ${runtimeElectronVersion}`
    )
  } finally {
    // 无论断言是否成功，都关闭测试实例并清理明确创建的临时数据目录。
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
