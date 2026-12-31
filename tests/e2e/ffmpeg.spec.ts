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
import { pathToFileURL } from 'node:url'

test('FFmpeg 集成支持取消、重试和安装失败后的清理', async () => {
  test.skip(!['linux', 'win32'].includes(process.platform), '覆盖 Linux 未支持和 Windows 解包流程')
  const windows = process.platform === 'win32'
  const archive = windows && process.env.ZTOOLS_E2E_FFMPEG_ARCHIVE
  if (archive) test.setTimeout(180_000)
  const root = path.resolve(__dirname, '../..')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-ffmpeg-e2e-'))
  const extendsDir = path.join(dataRoot, 'extends')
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

    if (windows) {
      // 首次确认返回损坏内容；指定真实镜像包时，下一次通过本地文件流重试。
      await app.evaluate(
        ({ session }, archiveUrl) => {
          const current = session.defaultSession
          const fetch = current.fetch.bind(current)
          let failedOnce = false
          current.fetch = (url, options) => {
            if (!String(url).startsWith('https://registry.npmmirror.com/-/binary/ffmpeg-builds/')) {
              return fetch(url, options)
            }
            if (failedOnce && archiveUrl) return fetch(archiveUrl, options)
            failedOnce = true
            return Promise.resolve(new Response('invalid archive'))
          }
        },
        archive ? pathToFileURL(archive).href : ''
      )
    }

    /**
     * 通过插件公开 API 启动一次 FFmpeg 安装请求。
     * @returns 已显示的安装对话框。
     */
    async function requestFFmpeg(): Promise<Page> {
      const opened = app!.waitForEvent('window')
      await pluginPage.evaluate(() => {
        delete document.body.dataset.ffmpegError
        void window.ztools.runFFmpeg(['-version']).then(
          () => {
            document.body.dataset.ffmpegReady = 'true'
          },
          (error: Error) => {
            document.body.dataset.ffmpegError = error.message
          }
        )
      })
      const dialog = await opened
      await expect(dialog.getByRole('button', { name: '下载并集成' })).toBeVisible()
      return dialog
    }

    const first = await requestFFmpeg()
    await first.getByRole('button', { name: '取消', exact: true }).click()
    await expect(pluginPage.locator('body')).toHaveAttribute('data-ffmpeg-error', /用户取消下载/)

    const second = await requestFFmpeg()
    // 主进程会拦截确认操作发起的导航，在关闭窗口前读取弹窗反馈。
    const feedback = await second.locator('#downloadBtn').evaluate(
      (button: HTMLButtonElement) =>
        new Promise<{ message: string; action: string; status: string }>((resolve) => {
          // 在模拟下载立即失败前，记录用户确认后实际看到的操作和后台提示。
          let action = ''
          let status = ''
          const observer = new MutationObserver(() => {
            if (!button.classList.contains('error')) return
            observer.disconnect()
            resolve({ message: button.textContent ?? '', action, status })
          })
          observer.observe(button, { attributes: true })
          button.click()
          action = document.getElementById('cancelBtn')?.textContent ?? ''
          status = document.getElementById('installStatus')?.textContent ?? ''
        })
    )
    const failure = windows ? /SHA-256 校验失败/ : /不支持自动下载 FFmpeg/
    expect(feedback.action).toBe('关闭')
    expect(feedback.status).toContain('后台继续')
    expect(feedback.message).toMatch(failure)
    await expect(pluginPage.locator('body')).toHaveAttribute('data-ffmpeg-error', failure)
    if (windows) expect(await fs.readdir(extendsDir)).toEqual([])

    // 真实大包按需提供，验证发布、清理及下次调用无需重新下载。
    if (archive) {
      const retry = await requestFFmpeg()
      // 确认按钮的导航被主进程拦截，以插件 API 的执行结果作为完成信号。
      await retry.locator('#downloadBtn').evaluate((button: HTMLButtonElement) => button.click())
      const body = pluginPage.locator('body')
      await expect(
        pluginPage.locator('body[data-ffmpeg-ready], body[data-ffmpeg-error]')
      ).toHaveCount(1, { timeout: 120_000 })
      expect(await body.getAttribute('data-ffmpeg-error')).toBeNull()
      expect(await fs.readdir(extendsDir)).toEqual(['ffmpeg.exe'])
      await pluginPage.evaluate(() => window.ztools.runFFmpeg(['-version']))
    }
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
