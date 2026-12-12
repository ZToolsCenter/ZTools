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

test('Windows 和 macOS 共用按主题预览、保存和重置窗口背景色的设置', async () => {
  const isWindows = process.platform === 'win32'
  test.skip(!isWindows && process.platform !== 'darwin', 'Windows 和 macOS 窗口背景色')
  const acrylic = isWindows && Number(os.release().split('.')[2]) >= 22000
  const lightDefault = acrylic ? 'rgba(245, 245, 247, 0.72)' : isWindows ? '#f4f4f4' : '#f4f4f45c'
  const darkDefault = acrylic ? 'rgba(22, 22, 22, 0.72)' : isWindows ? '#303133' : '#3031335c'
  const root = path.resolve(__dirname, '../..')
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-window-background-'))
  const legacy = path.join(data, 'legacy')
  let instance: ElectronApplication | undefined
  try {
    // 使用独立设备数据库验证默认外观和旧版色值，避免读取或修改真实配置。
    await fs.mkdir(legacy)
    const app = await electron.launch({
      args: [root],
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
    const page = await app.firstWindow()
    if (isWindows) {
      await expect(page.locator('html')).toHaveAttribute(
        'data-material',
        acrylic ? 'acrylic' : 'none'
      )
    }

    /**
     * 在 Electron 的设置插件视图中读取或操作表单。
     * @param source 设置视图内执行的脚本。
     * @returns 设置视图的脚本执行结果。
     */
    const settingsScript = (source: string): Promise<unknown> =>
      app.evaluate(async ({ webContents }, script) => {
        const view = webContents.getAllWebContents().find((contents) => {
          return contents.getURL().startsWith('http://127.0.0.1:15177')
        })
        return view?.executeJavaScript(script)
      }, source)

    /**
     * 模拟选色或移动滑块，可选择停留在预览阶段。
     * @param fieldId 色盘或滑块的元素 ID。
     * @param value 对应输入值。
     * @param confirm 是否同时确认输入并触发保存。
     * @returns 输入事件处理完成后结束的 Promise。
     */
    const changePickerInput = async (
      fieldId: string,
      value: string,
      confirm = true
    ): Promise<void> => {
      await settingsScript(`(() => {
        const field = document.getElementById(${JSON.stringify(fieldId)})
        field.value = ${JSON.stringify(value)}
        field.dispatchEvent(new Event('input', { bubbles: true }))
        if (${confirm}) field.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }

    /**
     * 读取设备数据库中已确认保存的主题背景色。
     * @returns 原有设备字段中的自定义背景色。
     */
    const readSavedBackground = (): Promise<unknown> =>
      page.evaluate(async () => {
        const settings = await window.ztools.dbGet('settings-general')
        return settings?.macWindowBackground
      })

    /**
     * 检查宿主实际绘制的 RGBA，而不是只检查配置变量。
     * @param host 主搜索窗口或分离标题栏页面。
     * @param color 预期的 CSS 色值。
     * @returns 背景色生效后结束的 Promise。
     */
    const expectTint = async (host: Page, color: string): Promise<void> => {
      const expected = await host.evaluate((value) => {
        const probe = document.createElement('span')
        probe.style.backgroundColor = value
        return probe.style.backgroundColor
      }, color)
      await expect(host.locator('body')).toHaveCSS('background-color', expected)
    }

    // 固定每个页面的媒体环境，分别检查浅色和深色的绘制值。
    await page.emulateMedia({ colorScheme: 'light' })
    await expectTint(page, lightDefault)
    await page.emulateMedia({ colorScheme: 'dark' })
    await expectTint(page, darkDefault)

    // 旧版只保存六位色值，读取时仍应保留原先的默认 Alpha。
    await page.evaluate(async () => {
      const settings = await window.ztools.dbGet('settings-general')
      await window.ztools.dbPut('settings-general', {
        ...settings,
        macWindowBackground: { dark: '#293846' }
      })
    })
    await expectTint(page, '#293846ab')

    await page.locator('.search-input').fill('通用设置')
    await page.locator('.app-item,.list-item').filter({ hasText: '通用设置' }).first().click()
    const lightColor = acrylic ? '#f5f5f7' : '#f4f4f4'
    await expect
      .poll(() => settingsScript("document.getElementById('window-background-light')?.value"))
      .toBe(lightColor)
    expect(await settingsScript("document.getElementById('window-background-dark')?.value")).toBe(
      '#293846'
    )
    expect(
      await settingsScript("document.getElementById('window-background-dark-alpha')?.value")
    ).toBe('171')

    // 正文和侧栏都能透出宿主，避免在设置页预览时遮住背景色。
    const settingsPage = page
      .context()
      .pages()
      .find((view) => view.url().startsWith('http://127.0.0.1:15177'))!
    for (const colorScheme of ['light', 'dark'] as const) {
      await settingsPage.emulateMedia({ colorScheme })
      await expect(settingsPage.locator('.content-panel')).toHaveCSS(
        'background-color',
        'rgba(0, 0, 0, 0)'
      )
    }
    await settingsPage.emulateMedia({ colorScheme: null })

    // 分离后操作同一张设置表单，两个宿主需同时响应。
    const [detached] = await Promise.all([
      app.waitForEvent('window'),
      page.evaluate(() => window.ztools.detachPlugin())
    ])
    if (isWindows) {
      await expect(detached.locator('html')).toHaveAttribute(
        'data-material',
        acrylic ? 'acrylic' : 'none'
      )
    }
    await detached.emulateMedia({ colorScheme: 'dark' })
    await expectTint(detached, '#293846ab')
    await changePickerInput('window-background-dark', '#142638')
    await expect.poll(readSavedBackground).toEqual({ dark: '#142638ab' })

    // 持续移动滑块，确认前只更新窗口，随后保存最后一次预览值。
    await changePickerInput('window-background-dark-alpha', '64', false)
    await expectTint(page, '#14263840')
    await changePickerInput('window-background-dark-alpha', '128', false)
    await expectTint(page, '#14263880')
    await expectTint(detached, '#14263880')
    expect(await readSavedBackground()).toEqual({ dark: '#142638ab' })
    await settingsScript(`
      document.getElementById('window-background-dark-alpha')
        .dispatchEvent(new Event('change', { bubbles: true }))
    `)
    await expect.poll(readSavedBackground).toEqual({ dark: '#14263880' })

    await page.emulateMedia({ colorScheme: 'light' })
    await detached.emulateMedia({ colorScheme: 'light' })
    await expectTint(page, lightDefault)
    await changePickerInput('window-background-light-alpha', '0')
    await changePickerInput('window-background-light', '#f0e0d0')
    await expectTint(page, '#f0e0d000')
    await expectTint(detached, '#f0e0d000')

    // 重新加载宿主文档后，仅靠持久化配置恢复两种颜色。
    await page.reload()
    await expectTint(page, '#f0e0d000')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expectTint(page, '#14263880')

    // 保留无边框透明重置按钮，且重置暗色不影响亮色配置。
    const resetButtonStyle = {
      border: '0px',
      background: 'rgba(0, 0, 0, 0)',
      hasSvgMask: true,
      iconWidth: 20
    }
    expect(
      await settingsScript(`
        Array.from(document.querySelectorAll('.window-background-opacity + button'), (button) => {
          const style = getComputedStyle(button)
          const icon = button.querySelector('.i-z-reset')
          return {
            border: style.borderWidth,
            background: style.backgroundColor,
            hasSvgMask: icon && getComputedStyle(icon).maskImage.includes('data:image/svg+xml'),
            iconWidth: icon?.getBoundingClientRect().width
          }
        })
      `)
    ).toEqual([resetButtonStyle, resetButtonStyle])
    await detached.emulateMedia({ colorScheme: 'dark' })
    await settingsPage
      .getByRole('button', { name: '恢复暗黑模式窗口背景色默认值' })
      .evaluate((button) => (button as HTMLButtonElement).click())
    await expectTint(page, darkDefault)
    await expectTint(detached, darkDefault)
    await expect.poll(readSavedBackground).toEqual({ light: '#f0e0d000' })

    await page.emulateMedia({ colorScheme: 'light' })
    await detached.emulateMedia({ colorScheme: 'light' })
    await expectTint(page, '#f0e0d000')
    await settingsPage
      .getByRole('button', { name: '恢复明亮模式窗口背景色默认值' })
      .evaluate((button) => (button as HTMLButtonElement).click())
    await expectTint(page, lightDefault)
    await expectTint(detached, lightDefault)
    await expect.poll(readSavedBackground).toEqual({})
    const defaultPercent = acrylic ? '72%' : isWindows ? '100%' : '36%'
    expect(
      await settingsScript(
        "Array.from(document.querySelectorAll('.window-background-opacity span:last-child'), (span) => span.textContent.trim())"
      )
    ).toEqual([defaultPercent, defaultPercent])
  } finally {
    await instance?.close()
    await fs.rm(data, { recursive: true, force: true })
  }
})
