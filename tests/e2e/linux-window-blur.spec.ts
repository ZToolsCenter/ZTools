import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// 仅在 Linux X11 会话下验证截屏式毛玻璃：Wayland 下 X11 截屏拿不到真实桌面。
const isLinuxX11 =
  process.platform === 'linux' &&
  !!process.env.DISPLAY &&
  process.env.XDG_SESSION_TYPE !== 'wayland' &&
  process.env.ZTOOLS_NATIVE_WAYLAND !== '1'

test('Linux X11 主窗口唤出后预置毛玻璃快照，调低不透明度即时生效', async () => {
  test.skip(!isLinuxX11, '仅在 Linux X11 桌面验证截屏式毛玻璃')

  const projectRoot = path.resolve(__dirname, '../..')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-linux-blur-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let instance: ElectronApplication | undefined

  try {
    // 使用独立设备数据库，避免读写真实配置。
    await fs.mkdir(legacyRoot)
    instance = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await instance.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    // 固定为暗色主题，让着色层使用 --window-background-dark（半透明深色）。
    await page.emulateMedia({ colorScheme: 'dark' })

    // 先写入半透明深色背景，再隐藏并重新唤出，触发唤出前的截屏与快照下发。
    await page.evaluate(async () => {
      const settings = await window.ztools.dbGet('settings-general')
      await window.ztools.dbPut('settings-general', {
        ...settings,
        macWindowBackground: { dark: '#30313380' }
      })
      window.ztools.hideWindow()
    })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.windowBlur))
      .toBe(undefined)

    // 通过第二实例事件重新唤出主窗口，走 Linux 唤出前截屏分支。
    await instance.evaluate(({ app }) => app.emit('second-instance', {}, []))

    // 快照下发后，根元素应带上 on 标记与背景图变量。
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.windowBlur), {
        timeout: 15_000
      })
      .toBe('on')
    const snapshot = await page.evaluate(() => {
      const root = document.documentElement
      const style = getComputedStyle(root)
      const tintLayer = document.querySelector<HTMLElement>('.window-tint-layer')
      return {
        imageSet: style.getPropertyValue('--window-blur-image').trim().startsWith('url('),
        radius: style.getPropertyValue('--window-blur-radius').trim(),
        size: style.getPropertyValue('--window-blur-size').trim(),
        tintBackground: tintLayer ? getComputedStyle(tintLayer).backgroundColor : 'missing'
      }
    })
    expect(snapshot.imageSet).toBe(true)
    expect(snapshot.radius).toBe('24px')
    expect(snapshot.size).toMatch(/^\d+px \d+px$/)
    // 着色层承载半透明叠色，模糊层在其下透出。
    expect(snapshot.tintBackground).toBe('rgba(48, 49, 51, 0.5)')
    // 模糊层带 0.12s 淡入过渡，等其收敛到完全可见。
    await expect
      .poll(() =>
        page.evaluate(() => {
          const blurLayer = document.querySelector<HTMLElement>('.window-blur-layer')
          return blurLayer ? Number(getComputedStyle(blurLayer).opacity) : 0
        })
      )
      .toBe(1)

    // 截图留存证据（输出到 test-results/playwright 下的附件）。
    await test.info().attach('linux-main-window-blur', {
      body: await page.screenshot(),
      contentType: 'image/png'
    })

    // 不重新唤出，直接把不透明度调到 60%，验证着色层即时变化且快照仍在。
    await page.evaluate(async () => {
      const settings = await window.ztools.dbGet('settings-general')
      await window.ztools.dbPut('settings-general', {
        ...settings,
        macWindowBackground: { dark: '#30313399' }
      })
    })
    await expect
      .poll(() =>
        page.evaluate(() => {
          const tint = document.querySelector<HTMLElement>('.window-tint-layer')
          return tint ? getComputedStyle(tint).backgroundColor : 'missing'
        })
      )
      .toBe('rgba(48, 49, 51, 0.6)')
    // 模糊层标记与背景图在调色后仍保留，说明无需重新截屏即可保持毛玻璃。
    expect(await page.evaluate(() => document.documentElement.dataset.windowBlur)).toBe('on')
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--window-blur-image')
          .trim()
          .startsWith('url(')
      )
    ).toBe(true)
  } finally {
    await instance?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
