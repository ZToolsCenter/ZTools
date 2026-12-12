import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

test('FFmpeg 集成允许取消、重新打开并报告当前平台不可用', async () => {
  test.skip(process.platform !== 'linux', 'Linux 当前没有配置自动下载包')
  const root = path.resolve(__dirname, '../..')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-ffmpeg-e2e-'))
  const pluginPath = path.join(dataRoot, 'plugin')
  const plugin = {
    path: pluginPath,
    name: 'ffmpeg-e2e',
    title: 'FFmpeg E2E',
    version: '1.0.0',
    main: 'index.html',
    features: [{ code: 'open', cmds: ['FFmpeg E2E'] }]
  }
  let app: ElectronApplication | undefined
  try {
    const legacyRoot = path.join(dataRoot, 'legacy')
    await fs.mkdir(legacyRoot)
    await fs.mkdir(pluginPath)
    await fs.writeFile(path.join(pluginPath, 'plugin.json'), JSON.stringify(plugin))
    await fs.writeFile(
      path.join(pluginPath, 'index.html'),
      '<!doctype html><main>FFmpeg ready</main>'
    )
    app = await electron.launch({
      args: [root],
      cwd: root,
      env: {
        ...process.env,
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeVisible()
    await host.evaluate(async (plugin) => {
      const plugins = (await window.ztools.dbGet('plugins')) || []
      await window.ztools.dbPut('plugins', [...plugins, plugin])
      await window.ztools.launch({
        type: 'plugin',
        path: plugin.path,
        featureCode: 'open',
        param: { type: 'text', payload: '' }
      })
    }, plugin)

    const pageURL = pathToFileURL(path.join(pluginPath, 'index.html')).href
    const pluginPage =
      app
        .context()
        .pages()
        .find((page) => page.url() === pageURL) ??
      (await app.context().waitForEvent('page', { predicate: (page) => page.url() === pageURL }))
    await expect(pluginPage.getByText('FFmpeg ready')).toBeVisible()

    /**
     * 通过插件公开 API 启动一次 FFmpeg 安装请求。
     * @returns 安装对话框已显示时完成。
     */
    async function requestFFmpeg() {
      const opened = app!.waitForEvent('window')
      await pluginPage.evaluate(() => {
        delete document.body.dataset.ffmpegError
        void window.ztools.runFFmpeg(['-version']).catch((error: Error) => {
          document.body.dataset.ffmpegError = error.message
        })
      })
      const dialog = await opened
      await expect(dialog.getByRole('button', { name: '下载并集成' })).toBeVisible()
      return dialog
    }

    const first = await requestFFmpeg()
    await first.close()
    await expect(pluginPage.locator('body')).toHaveAttribute('data-ffmpeg-error', /用户取消下载/)

    const second = await requestFFmpeg()
    // 主进程会拦截确认操作发起的导航，在关闭窗口前读取弹窗反馈。
    const message = await second.locator('#downloadBtn').evaluate(
      (button: HTMLButtonElement) =>
        new Promise<string>((resolve) => {
          const observer = new MutationObserver(() => {
            if (!button.classList.contains('error')) return
            observer.disconnect()
            resolve(button.textContent ?? '')
          })
          observer.observe(button, { attributes: true })
          button.click()
        })
    )
    expect(message).toContain('不支持自动下载 FFmpeg')
    await expect(pluginPage.locator('body')).toHaveAttribute(
      'data-ffmpeg-error',
      /不支持自动下载 FFmpeg/
    )
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
