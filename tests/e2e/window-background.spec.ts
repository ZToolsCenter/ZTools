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
     * 通过真实的 Reka UI 跨窗 ZColorPicker 输入并确认十六进制颜色。
     * @param fieldId ZColorPicker 触发按钮的元素 ID。
     * @param value 目标 6 位十六进制颜色值。
     * @param confirm 是否点击「确定」关闭并持久化保存。
     * @returns 颜色更新与提交完成后结束的 Promise。
     */
    const changePickerInput = async (
      fieldId: string,
      value: string,
      confirm = true
    ): Promise<void> => {
      // 在设置插件视图中先滚入可见区域并等待滚动事件落地，再点击 ZColorPicker 触发按钮。
      await settingsScript(`(() => {
        const trigger = document.getElementById(${JSON.stringify(fieldId)})
        if (!(trigger instanceof HTMLElement)) throw new Error('未找到颜色选择器: ' + ${JSON.stringify(fieldId)})
        trigger.scrollIntoView({ block: 'center' })
      })()`)
      await new Promise((resolve) => setTimeout(resolve, 60))
      await settingsScript(`(() => {
        const trigger = document.getElementById(${JSON.stringify(fieldId)})
        if (!(trigger instanceof HTMLElement)) throw new Error('未找到颜色选择器: ' + ${JSON.stringify(fieldId)})
        trigger.click()
      })()`)
      // 在独立的 floating-overlay.html 窗口中写入 HEX 并按需确认关闭。
      await expect
        .poll(
          () =>
            app.evaluate(
              async ({ BrowserWindow }, payload) => {
                const win = BrowserWindow.getAllWindows().find(
                  (item) =>
                    !item.isDestroyed() &&
                    item.isVisible() &&
                    item.webContents.getURL().includes('floating-overlay.html')
                )
                if (!win) return false
                return win.webContents.executeJavaScript(`(() => {
                  const input = document.querySelector('input[aria-label="十六进制颜色值"]')
                  if (!(input instanceof HTMLInputElement)) return false
                  input.value = ${JSON.stringify(payload.value)}
                  input.dispatchEvent(new Event('input', { bubbles: true }))
                  if (${payload.confirm}) {
                    const confirmBtn = [...document.querySelectorAll('button')].find(
                      (btn) => btn.textContent?.trim() === '确定'
                    )
                    confirmBtn?.click()
                  }
                  return true
                })()`)
              },
              { value, confirm }
            ),
          { timeout: 5_000 }
        )
        .toBe(true)
      if (confirm) {
        await expect
          .poll(
            () =>
              app.evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows().some(
                  (item) =>
                    !item.isDestroyed() &&
                    item.isVisible() &&
                    item.webContents.getURL().includes('floating-overlay.html')
                )
              ),
            { timeout: 5_000 }
          )
          .toBe(false)
      }
    }

    /**
     * 计算 Reka UI 水平滑块上对应目标数值的视口坐标。
     * @param settingsView 设置插件视图页面。
     * @param thumbId 滑块手柄元素 ID。
     * @param value 目标 Alpha 数值。
     * @returns 对应的视口坐标。
     */
    const resolveSliderPoint = async (
      settingsView: Page,
      thumbId: string,
      value: number
    ): Promise<{ x: number; y: number }> => {
      const thumb = settingsView.locator(`#${thumbId}`)
      await thumb.scrollIntoViewIfNeeded()
      return thumb.evaluate((el, target) => {
        // Reka UI 默认 contain 对齐，轨道有效行程为总宽减去手柄宽度。
        const root = el.closest('[data-slider-impl]') as HTMLElement
        const rect = root.getBoundingClientRect()
        const thumbWidth = el.clientWidth || 16
        const min = Number(el.getAttribute('aria-valuemin') ?? '0')
        const max = Number(el.getAttribute('aria-valuemax') ?? '255')
        const ratio = max > min ? (target - min) / (max - min) : 0
        return {
          x: rect.left + thumbWidth / 2 + ratio * (rect.width - thumbWidth),
          y: rect.top + rect.height / 2
        }
      }, value)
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
      .poll(() =>
        settingsScript(
          "document.getElementById('window-background-light')?.getAttribute('data-color-value')"
        )
      )
      .toBe(lightColor)
    expect(
      await settingsScript(
        "document.getElementById('window-background-dark')?.getAttribute('data-color-value')"
      )
    ).toBe('#293846')
    expect(
      await settingsScript(
        "document.getElementById('window-background-dark-alpha')?.getAttribute('aria-valuenow')"
      )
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

    // 持续拖动 Reka UI 滑块，松手前只更新窗口预览，松手后保存最后一次预览值。
    const darkAlpha64 = await resolveSliderPoint(settingsPage, 'window-background-dark-alpha', 64)
    const darkAlpha128 = await resolveSliderPoint(settingsPage, 'window-background-dark-alpha', 128)
    await settingsPage.mouse.move(darkAlpha64.x, darkAlpha64.y)
    await settingsPage.mouse.down()
    const firstAlpha = Number(
      await settingsScript(
        "document.getElementById('window-background-dark-alpha')?.getAttribute('aria-valuenow')"
      )
    )
    expect(Math.abs(firstAlpha - 64)).toBeLessThanOrEqual(3)
    const firstColor = `#142638${firstAlpha.toString(16).padStart(2, '0')}`
    await expectTint(page, firstColor)
    // 先沿纵向轻移 1px 触发一次 pointermove 以固定手柄水平偏移，再拖到 128 附近。
    await settingsPage.mouse.move(darkAlpha64.x, darkAlpha64.y + 1)
    await settingsPage.mouse.move(darkAlpha128.x, darkAlpha128.y)
    const finalAlpha = Number(
      await settingsScript(
        "document.getElementById('window-background-dark-alpha')?.getAttribute('aria-valuenow')"
      )
    )
    expect(Math.abs(finalAlpha - 128)).toBeLessThanOrEqual(3)
    const finalDarkColor = `#142638${finalAlpha.toString(16).padStart(2, '0')}`
    await expectTint(page, finalDarkColor)
    await expectTint(detached, finalDarkColor)
    expect(await readSavedBackground()).toEqual({ dark: '#142638ab' })
    await settingsPage.mouse.up()
    await expect.poll(readSavedBackground).toEqual({ dark: finalDarkColor })

    await page.emulateMedia({ colorScheme: 'light' })
    await detached.emulateMedia({ colorScheme: 'light' })
    await expectTint(page, lightDefault)
    const lightAlpha0 = await resolveSliderPoint(settingsPage, 'window-background-light-alpha', 0)
    await settingsPage.mouse.move(lightAlpha0.x, lightAlpha0.y)
    await settingsPage.mouse.down()
    await settingsPage.mouse.up()
    await changePickerInput('window-background-light', '#f0e0d0')
    await expectTint(page, '#f0e0d000')
    await expectTint(detached, '#f0e0d000')

    // 重新加载宿主文档后，仅靠持久化配置恢复两种颜色。
    await page.reload()
    await expectTint(page, '#f0e0d000')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expectTint(page, finalDarkColor)

    // 保留无边框透明重置按钮，且重置暗色不影响亮色配置。
    const resetButtonStyle = {
      border: '0px',
      background: 'rgba(0, 0, 0, 0)',
      hasSvgIcon: true,
      iconWidth: 14
    }
    expect(
      await settingsScript(`
        Array.from(document.querySelectorAll('.window-background-opacity + button'), (button) => {
          const style = getComputedStyle(button)
          const icon = button.querySelector('svg')
          return {
            border: style.borderWidth,
            background: style.backgroundColor,
            hasSvgIcon: Boolean(icon),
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
    // 亮暗两种背景色均恢复默认后，隐藏对应的重置按钮。
    expect(
      await settingsScript(
        "document.querySelectorAll('.window-background-opacity + button').length"
      )
    ).toBe(0)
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
