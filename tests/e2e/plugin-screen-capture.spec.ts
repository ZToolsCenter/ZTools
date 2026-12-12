import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const projectRoot = path.resolve(__dirname, '../..')

test('插件通过 screenCapture 隐藏主窗口并取新帧，取消后保持隐藏', async () => {
  test.skip(process.platform !== 'win32', '需要 Windows 原生截图模块')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-plugin-capture-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const pluginRoot = path.join(dataRoot, 'capture-fixture')
  const indexPath = path.join(pluginRoot, 'index.html')
  const pluginUrl = pathToFileURL(indexPath).href
  const plugin = {
    name: 'capture-fixture',
    title: '截图测试',
    version: '1.0.0',
    main: 'index.html',
    path: pluginRoot,
    features: [{ code: 'capture', cmds: ['截图测试'] }]
  }
  let app: ElectronApplication | undefined
  try {
    // 使用隔离数据和真实插件 preload 覆盖截图 IPC。
    await fs.mkdir(legacyRoot)
    await fs.mkdir(pluginRoot)
    await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify(plugin))
    await fs.writeFile(indexPath, '<!doctype html><main>Capture fixture</main>')
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const host = app
    const page = await host.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    const launched = await page.evaluate(async (fixture) => {
      await window.ztools.dbPut('plugins', [fixture])
      return window.ztools.launch({ path: fixture.path, type: 'plugin', featureCode: 'capture' })
    }, plugin)
    expect(launched).toMatchObject({ success: true })

    await expect
      .poll(() =>
        host.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .find((item) => item.getURL() === url)
              ?.executeJavaScript('document.querySelector("main")?.textContent'),
          pluginUrl
        )
      )
      .toBe('Capture fixture')

    const result = await host.evaluate(
      async ({ BrowserWindow, webContents }, { root, url }) => {
        const contents = webContents.getAllWebContents().find((item) => item.getURL() === url)!
        const win = BrowserWindow.fromWebContents(contents)!
        const load = process.getBuiltinModule('node:module')!.createRequire(root + '/package.json')
        const native = load(root + '/resources/lib/win/ztools_native.node')
        const before = win.isVisible()
        let visibleAtCapture: boolean | undefined
        let usePrimedFrame: boolean | undefined

        // 只替换最终取帧，隔离测试不触发屏幕选区或修改系统剪贴板。
        native.startRegionCaptureWithPrimedFrame = (
          options: { usePrimedFrame?: boolean },
          complete: (result: { success: boolean }) => void
        ) => {
          visibleAtCapture = win.isVisible()
          usePrimedFrame = options.usePrimedFrame
          complete({ success: false })
        }
        const callback = await contents.executeJavaScript(`(async () => {
        let response
        await window.ztools.screenCapture((image, bounds) => { response = { image, bounds } })
        return response
      })()`)
        return { before, visibleAtCapture, usePrimedFrame, callback, after: win.isVisible() }
      },
      { root: projectRoot, url: pluginUrl }
    )
    expect(result).toEqual({
      before: true,
      visibleAtCapture: false,
      usePrimedFrame: false,
      callback: { image: '', bounds: undefined },
      after: false
    })
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
