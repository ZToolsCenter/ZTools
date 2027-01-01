import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import AdmZip from 'adm-zip'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * 创建可读写本地存储和 IndexedDB 的测试插件包。
 * @param root 隔离的临时目录
 * @param name 插件名称
 * @returns 插件 ZIP 文件路径
 */
function createPackage(root: string, name: string): string {
  const archive = new AdmZip()
  archive.addFile(
    'plugin.json',
    Buffer.from(
      JSON.stringify({
        name,
        title: name,
        version: '1.0.0',
        main: 'index.html',
        features: [{ code: 'open', cmds: [name] }]
      })
    )
  )
  // 等待事务提交后才返回，重启验证可以直接读取持久化结果。
  archive.addFile(
    'index.html',
    Buffer.from(`
    <main id="fixture-ready">Partition storage fixture</main>
    <script>
      window.exerciseStorage = async (value) => {
        const database = await new Promise((resolve, reject) => {
          const request = indexedDB.open('cleanup-fixture', 1)
          request.onupgradeneeded = () => request.result.createObjectStore('values')
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        try {
          const result = await new Promise((resolve, reject) => {
            const transaction = database.transaction('values', value === null ? 'readonly' : 'readwrite')
            const store = transaction.objectStore('values')
            let previous = null
            const request = store.get('value')
            request.onsuccess = () => {
              previous = request.result ?? null
              if (value !== null) store.put(value, 'value')
            }
            transaction.oncomplete = () => resolve(previous)
            transaction.onabort = () => reject(transaction.error)
          })
          const local = localStorage.getItem('value')
          if (value !== null) localStorage.setItem('value', value)
          return { local, indexed: result }
        } finally {
          database.close()
        }
      }
    </script>
  `)
  )
  const filename = path.join(root, `${name}.zip`)
  archive.writeZip(filename)
  return filename
}

/**
 * 在对应插件的 WebContentsView 上执行测试操作。
 * @param app 隔离的 Electron 实例
 * @param url URL 匹配片段
 * @param script 待执行脚本
 * @returns 页面执行结果，页面未就绪时为空
 */
function evaluatePlugin(app: ElectronApplication, url: string, script: string): Promise<any> {
  return app.evaluate(
    ({ webContents }, args) => {
      const view = webContents.getAllWebContents().find((item) => item.getURL().includes(args.url))
      return view && !view.isLoading() ? view.executeJavaScript(args.script) : null
    },
    { url, script }
  )
}

test('卸载清空插件会话，立即重装后的新数据可跨进程保留', async () => {
  const root = path.resolve(__dirname, '../..')
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-uninstall-cleanup-'))
  const legacy = path.join(data, 'legacy')
  const live = 'cleanup-live'
  const unopened = 'cleanup-unopened'
  const settingURL = 'http://127.0.0.1:15177'
  const api = 'window.ztools.internal'
  let app: ElectronApplication | undefined

  /**
   * 启动隔离的源码 Electron 实例。
   * @returns 新的 Electron 连接
   */
  const launch = (): Promise<ElectronApplication> =>
    electron.launch({
      cwd: root,
      args: [root],
      env: {
        ...(process.env as Record<string, string>),
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: data,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: settingURL
      }
    })

  /**
   * 打开待测试的真实插件入口并等待页面正文。
   * @param electronApp 当前 Electron 实例
   * @param entityPath 安装返回的插件目录
   * @returns 插件正文就绪后结束的 Promise
   */
  const open = async (electronApp: ElectronApplication, entityPath: string): Promise<void> => {
    const page = await electronApp.firstWindow()
    expect(
      await page.evaluate(
        (pluginPath) =>
          window.ztools.launch({ path: pluginPath, type: 'plugin', featureCode: 'open' }),
        entityPath
      )
    ).toMatchObject({ success: true })
    await expect
      .poll(() =>
        evaluatePlugin(
          electronApp,
          `/${live}/index.html`,
          'document.querySelector("#fixture-ready")?.textContent'
        )
      )
      .toBe('Partition storage fixture')
  }

  try {
    await fs.mkdir(legacy)
    const liveZip = createPackage(data, live)
    const unopenedZip = createPackage(data, unopened)
    app = await launch()
    const page = await app.firstWindow()
    await page.locator('.search-input').fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(() => evaluatePlugin(app!, settingURL, 'document.body.innerText'))
      .toContain('开机自动启动')

    const first = await evaluatePlugin(
      app,
      settingURL,
      `${api}.installPluginFromPath(${JSON.stringify(liveZip)})`
    )
    expect(first).toMatchObject({ success: true })
    const cold = await evaluatePlugin(
      app,
      settingURL,
      `${api}.installPluginFromPath(${JSON.stringify(unopenedZip)})`
    )
    expect(cold).toMatchObject({ success: true })

    // 模拟旧进程留下的分区文件。本进程始终不打开这个插件页面。
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    expect(path.resolve(userData)).toBe(path.resolve(data))
    const coldPartition = path.join(userData, 'Partitions', unopened)
    await fs.mkdir(coldPartition, { recursive: true })
    await fs.writeFile(path.join(coldPartition, 'unused'), 'old data')
    expect(
      await evaluatePlugin(
        app,
        settingURL,
        `${api}.deletePlugin(${JSON.stringify(cold.plugin.path)})`
      )
    ).toMatchObject({ success: true })
    await expect(fs.access(coldPartition)).rejects.toMatchObject({ code: 'ENOENT' })

    await open(app, first.plugin.path)
    expect(
      await evaluatePlugin(app, `/${live}/index.html`, 'window.exerciseStorage("old")')
    ).toEqual({ local: null, indexed: null })
    expect(
      await evaluatePlugin(app, `/${live}/index.html`, 'window.exerciseStorage(null)')
    ).toEqual({ local: 'old', indexed: 'old' })

    // 设置页保持已加载，在同一进程中依次卸载、重装并写入新值。
    expect(
      await evaluatePlugin(
        app,
        settingURL,
        `${api}.deletePlugin(${JSON.stringify(first.plugin.path)})`
      )
    ).toMatchObject({ success: true })
    const second = await evaluatePlugin(
      app,
      settingURL,
      `${api}.installPluginFromPath(${JSON.stringify(liveZip)})`
    )
    expect(second).toMatchObject({ success: true })
    await open(app, second.plugin.path)
    expect(
      await evaluatePlugin(app, `/${live}/index.html`, 'window.exerciseStorage("fresh")')
    ).toEqual({ local: null, indexed: null })
    await app.close()
    app = await launch()
    await open(app, second.plugin.path)
    expect(
      await evaluatePlugin(app, `/${live}/index.html`, 'window.exerciseStorage(null)')
    ).toEqual({ local: 'fresh', indexed: 'fresh' })
  } finally {
    await app?.close()
    await fs.rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
