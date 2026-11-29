import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const settingsUrl = 'http://127.0.0.1:15177'
const root = path.resolve(__dirname, '../..')

/**
 * 在已加载的通用设置插件视图中读取或操作 GPU 开关。
 * @param app 源码 Electron 实例。
 * @param action 在设置页面执行的表达式，可使用开关 input。
 * @returns 表达式的结果；设置或开关尚未就绪时返回 undefined。
 */
function inGpuSetting<T>(app: ElectronApplication, action: string): Promise<T | undefined> {
  return app.evaluate(
    ({ webContents }, { url, action }) => {
      const view = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith(url))
      return view?.executeJavaScript(`(async () => {
        if (!document.body?.innerText.includes('开机自动启动')) return undefined
        const input = document.querySelector('input[aria-labelledby="gpu-acceleration-label"]')
        if (!input) return undefined
        return (${action})
      })()`)
    },
    { url: settingsUrl, action }
  )
}

/**
 * 确认两个模式都使用软件合成，且完整禁用模式还关闭 WebGL 硬件加速。
 * @param app 源码 Electron 实例。
 * @param fullyDisabled 是否从设备设置启用了完整禁用模式。
 * @returns 启动策略和运行时状态通过检查后结束的 Promise。
 */
async function expectGpuMode(app: ElectronApplication, fullyDisabled: boolean): Promise<void> {
  expect(
    await app.evaluate(({ app }) => app.commandLine.hasSwitch('disable-gpu-compositing'))
  ).toBe(!fullyDisabled)
  await expect
    .poll(() => app.evaluate(({ app }) => app.getGPUFeatureStatus().gpu_compositing))
    .toBe('disabled_software')
  // 默认模式的 WebGL 硬件支持取决于测试机器的 GPU 和驱动，不作为通用 CI 前置条件。
  if (fullyDisabled) {
    await expect
      .poll(() => app.evaluate(({ app }) => app.getGPUFeatureStatus().webgl))
      .toBe('unavailable_software')
  }
}

test('Windows 完全禁用 GPU 加速开关在重启后切换启动策略', async () => {
  test.skip(process.platform !== 'win32', 'Windows 专属启动策略')
  test.setTimeout(60_000)
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-win-gpu-'))
  const legacy = path.join(data, 'legacy')
  let app: ElectronApplication | undefined
  try {
    await fs.mkdir(legacy)
    // 每次退出后重用同一隔离目录，由新进程从真实设备设置读取下一次启动策略。
    for (const [fullyDisabled, next] of [
      [false, true],
      [true, false],
      [false, undefined]
    ] as const) {
      app = await electron.launch({
        args: [root],
        cwd: root,
        env: {
          ...process.env,
          ZTOOLS_E2E: '1',
          ZTOOLS_DATA_ROOT: data,
          ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
          ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
        }
      })
      const page = await app.firstWindow()
      await expectGpuMode(app, fullyDisabled)
      await page.locator('.search-input').fill('通用设置')
      await page.locator('.app-item,.list-item').filter({ hasText: '通用设置' }).first().click()
      await expect
        .poll(() =>
          inGpuSetting(
            app!,
            `({ label: document.getElementById('gpu-acceleration-label')?.textContent.trim(), checked: input.checked })`
          )
        )
        .toEqual({ label: '完全禁用 GPU 加速', checked: fullyDisabled })
      if (next !== undefined) {
        // 触发真实控件的保存逻辑，而不是从测试直接写数据库。
        await inGpuSetting(app, 'input.click()')
        await expect
          .poll(() =>
            inGpuSetting(
              app!,
              `window.ztools.internal.dbGet('settings-general').then(settings => settings?.disableGpuAcceleration)`
            )
          )
          .toBe(next)
        await expectGpuMode(app, fullyDisabled)
      }
      await app.close()
      app = undefined
    }
  } finally {
    await app?.close()
    await fs.rm(data, { recursive: true, force: true })
  }
})
