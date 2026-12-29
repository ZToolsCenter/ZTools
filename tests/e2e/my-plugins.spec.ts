import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import AdmZip from 'adm-zip'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * 在真实设置 WebContentsView 中读取界面或触发用户操作。
 * @param app 隔离的源码 Electron 实例。
 * @param script 设置页中运行的脚本。
 * @returns 脚本结果，视图尚未就绪时返回 null。
 */
function settings(app: ElectronApplication, script: string): Promise<any> {
  return app.evaluate(({ webContents }, source) => {
    const view = webContents
      .getAllWebContents()
      .find((wc) => wc.getURL().startsWith('http://127.0.0.1:15177'))
    return view && !view.isLoading() ? view.executeJavaScript(source) : null
  }, script)
}

test('个人中心保留市场安装历史，支持批量重装以及删除未安装插件记录', async ({
  browserName: _browserName
}, testInfo) => {
  const root = path.resolve(__dirname, '../..')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-history-'))
  const items = ['甲', '乙', '丙', '异平台', '旧版', '本地包', '待重试'].map((title, i) => ({
    name: 'history-' + i,
    title: '历史插件' + title,
    logo:
      'http://127.0.0.1:15177/src/assets/market/' +
      ['text', 'media', 'system', 'network'][i % 4] +
      '.png',
    version: '1.0.0',
    platform: [i === 3 ? (process.platform === 'win32' ? 'darwin' : 'win32') : process.platform]
  }))
  const packages = new Map<string, Buffer>()
  for (const item of items) {
    const zip = new AdmZip()
    zip.addFile(
      'plugin.json',
      Buffer.from(
        JSON.stringify({
          ...item,
          main: 'index.html',
          features: [{ code: 'open', cmds: [item.title] }]
        })
      )
    )
    zip.addFile('index.html', Buffer.from(item.name))
    packages.set('/' + item.name, zip.toBuffer())
  }
  // 仅替换商店目录和账号资料响应，下载、安装、卸载和账号库均走真实代码。
  let pauseDownload = false
  let failLatestLookup = true
  const checkedNames: string[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    if (url.pathname === '/api/market/plugins/latest') {
      const name = url.searchParams.get('name') || ''
      checkedNames.push(name)
      if (name === 'history-6' && failLatestLookup) {
        res.writeHead(503).end()
        return
      }
      const platform = url.searchParams.get('platform')
      const plugin = items.find(
        (item) => item.name === name && item.platform.some((value) => value === platform)
      )
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(plugin ? { available: true, plugin } : { available: false }))
      return
    }
    const body = packages.get(req.url || '')
    // 暂停在可测量的中间进度，直到测试通过界面取消下载。
    if (pauseDownload && req.url === '/history-2' && body) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length
      })
      res.write(body.subarray(0, Math.floor(body.length / 2)))
      return
    }
    res.end(body)
  })
  let app: ElectronApplication | undefined
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const catalog = items.map((item) => ({ ...item, downloadUrl: base + '/' + item.name }))
    const legacy = path.join(dataRoot, 'legacy')
    await fs.mkdir(legacy)
    app = await electron.launch({
      cwd: root,
      args: [root],
      env: {
        ...(process.env as Record<string, string>),
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }, data) => {
      for (const [channel, result] of Object.entries({
        'internal:fetch-plugin-market': { success: true, data },
        'sync:get-account-profile': { success: true, profile: { uid: 'history-user' } },
        'sync:get-account-stats': { success: true, stats: {} }
      })) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => result)
      }
    }, catalog)
    await page.locator('.search-input').fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect.poll(() => settings(app!, 'document.body.innerText')).toContain('开机自动启动')
    const api = 'window.ztools.internal'
    expect(
      await settings(app, api + '.accountSaveSession({username:"history-user",token:"fixture"})')
    ).toMatchObject({ success: true })
    await settings(app, 'window.dispatchEvent(new Event("ztools-account-changed"))')
    await expect.poll(() => settings(app!, 'document.body.innerText')).toContain('查看个人中心')
    for (const item of catalog.slice(0, 3)) {
      const result = await settings(
        app,
        api + '.installPluginFromMarket(' + JSON.stringify(item) + ')'
      )
      expect(result).toMatchObject({ success: true })
      if (item !== catalog[0]) {
        expect(
          await settings(app, api + '.deletePlugin(' + JSON.stringify(result.plugin.path) + ')')
        ).toMatchObject({ success: true })
      }
    }
    // 模拟另一平台同步而来的记录，包括不适用于本机的市场插件。
    await settings(
      app,
      api +
        '.dbPut("market-install-history/history-3",' +
        JSON.stringify({
          ...items[3],
          installedOn: items[3].platform[0],
          installedAt: new Date().toISOString()
        }) +
        ')'
    )
    await settings(app, 'document.querySelector(".account-dock").click()')
    await expect.poll(() => settings(app!, 'document.body.innerText')).toContain('我的插件')
    // 仅拦截首次进入列表的目录请求，放行时模拟失败，重试及后续访问恢复正常目录。
    await app.evaluate(({ ipcMain }, data) => {
      const channel = 'internal:fetch-plugin-market'
      ipcMain.removeHandler(channel)
      ipcMain.handleOnce(channel, async () => {
        await new Promise<void>((resolve) =>
          ipcMain.once('e2e:release-history-market', () => resolve())
        )
        ipcMain.handle(channel, () => ({ success: true, data }))
        return { success: false, error: '插件市场暂时不可用' }
      })
    }, catalog)
    await settings(app, 'document.querySelector(".plugins-entry").click()')
    await expect
      .poll(() =>
        app!.evaluate(({ ipcMain }) => ipcMain.listenerCount('e2e:release-history-market'))
      )
      .toBe(1)
    const actions = `Array.from(document.querySelectorAll('.history .download-btn, .history .open-btn'), b => b.disabled ? '禁用' : b.getAttribute('aria-label')).sort()`
    /**
     * 验证目录尚未成功返回时，列表只展示本机兼容记录并允许打开已安装插件。
     * @returns 本机列表及可用操作核对完毕后结束的 Promise。
     */
    async function expectLocalHistory(): Promise<void> {
      // 按标题核对全部记录，防止混入异平台插件或丢失未安装项。
      const titles = `Array.from(document.querySelectorAll('.history li strong'), el => el.innerText).sort()`
      await expect
        .poll(() => settings(app!, titles))
        .toEqual([items[0].title, items[1].title, items[2].title].sort())
      expect(await settings(app!, actions)).toEqual(['打开'])
      // 未确认市场状态时，正常显示本地记录，避免整列短暂变灰。
      expect(
        await settings(app!, 'getComputedStyle(document.querySelector(".history-detail")).opacity')
      ).toBe('1')
      expect(await settings(app!, 'document.querySelector(".history").innerText')).not.toContain(
        '已下架'
      )
    }
    await expectLocalHistory()
    await app.evaluate(({ ipcMain }) => ipcMain.emit('e2e:release-history-market'))
    const retry = 'document.querySelector(".history [role=alert] button:enabled")'
    await expect.poll(() => settings(app!, retry + '?.innerText')).toContain('重试')
    await expectLocalHistory()
    // 本机列表先于目录可见，等待重试成功后才能操作下载和市场详情。
    await settings(app, retry + '.click()')
    await expect.poll(() => settings(app!, actions)).toEqual(['下载', '下载', '打开'])
    expect(await settings(app, 'document.querySelectorAll(".history li time").length')).toBe(3)
    expect(await settings(app, 'document.querySelector(".history").innerText')).not.toContain(
      '异平台'
    )
    // 勾选框独立操作；点击同一行的插件图标才进入对应的市场详情。
    await settings(app, 'document.querySelector(".history li [role=checkbox]").click()')
    const batchInstallButton = 'document.querySelector(".install-selected-button")'
    expect(await settings(app, batchInstallButton + '.innerText')).toContain('1')
    await settings(app, 'document.querySelector(".history li .logo").click()')
    await expect
      .poll(() =>
        settings(app!, 'document.querySelector(".plugin-market .detail-title")?.textContent')
      )
      .toContain('历史插件丙')
    await settings(app, 'document.querySelector(".account-dock").click()')
    await expect.poll(() => settings(app!, '!!document.querySelector(".plugins-entry")')).toBe(true)
    await settings(app, 'document.querySelector(".plugins-entry").click()')
    await expect.poll(() => settings(app!, actions)).toEqual(['下载', '下载', '打开'])
    const originalTimes = await settings(
      app,
      'Array.from(document.querySelectorAll(".history time"), t => t.dateTime)'
    )
    await expect
      .poll(() =>
        settings(
          app!,
          'Array.from(document.querySelectorAll(".history img")).filter(img => img.naturalWidth > 0).length'
        )
      )
      .toBe(3)
    await settings(app, 'document.querySelector(".toolbar [role=checkbox]").click()')
    await expect.poll(() => settings(app!, batchInstallButton + '.innerText')).toContain('2')
    const screenshot = await app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().startsWith('http://127.0.0.1:15177'))!
      return (await view.capturePage()).toPNG().toString('base64')
    })
    await fs.writeFile(testInfo.outputPath('my-plugins.png'), Buffer.from(screenshot, 'base64'))
    // 单项下载必须显示宿主上报的具体进度；取消后恢复图标且保留首次安装时间。
    pauseDownload = true
    await settings(app, 'document.querySelector(".history .download-btn").click()')
    const ring = `document.querySelector('.history button[aria-label="取消下载"] .progress-value')`
    await expect
      .poll(() =>
        settings(app!, 'Math.round(Number(' + ring + '?.getAttribute("stroke-dashoffset")))')
      )
      .toBe(31)
    await settings(app, `document.querySelector('.history button[aria-label="取消下载"]').click()`)
    await expect.poll(() => settings(app!, actions)).toEqual(['下载', '下载', '打开'])
    pauseDownload = false
    // 损坏一个夹具包，验证部分失败时仍处理后续插件，并能独立重试。
    const goodPackage = packages.get('/history-2')!
    packages.set('/history-2', Buffer.from('invalid package'))
    await settings(app, batchInstallButton + '.click()')
    await expect.poll(() => settings(app!, actions)).toEqual(['下载', '打开', '打开'])
    await expect
      .poll(() => settings(app!, 'document.querySelector(".history li [role=alert]")?.innerText'))
      .toContain('无效')
    packages.set('/history-2', goodPackage)
    await settings(app, `document.querySelector('.history button[aria-label="下载"]').click()`)
    await expect.poll(() => settings(app!, actions)).toEqual(['打开', '打开', '打开'])
    expect(await settings(app, api + '.getMarketInstallHistory()')).toHaveLength(4)
    expect(
      await settings(app, 'Array.from(document.querySelectorAll(".history time"), t => t.dateTime)')
    ).toEqual(originalTimes)
    const history = await settings(app, api + '.getMarketInstallHistory()')
    expect(
      await settings(app, api + '.installPluginFromMarket(' + JSON.stringify(catalog[0]) + ')')
    ).toMatchObject({ success: true })
    expect(await settings(app, api + '.getMarketInstallHistory()')).toEqual(history)

    // 模拟收到另一台设备更早的记录，停留在列表页即可看到合并后的时间。
    const oldTime = '2024-03-01T12:00:00.000Z'
    const synced = {
      ...history.find((entry: { name: string }) => entry.name === 'history-0'),
      installedAt: oldTime
    }
    await settings(
      app,
      api +
        '.dbPut("market-install-history/history-0/' +
        oldTime +
        '",' +
        JSON.stringify(synced) +
        ')'
    )
    await app.evaluate(({ webContents }) => {
      const contents = webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().startsWith('http://127.0.0.1:15177'))!
      contents.send('sync:status-changed', { marketInstallHistoryChanged: true })
    })
    await expect
      .poll(() =>
        settings(app!, 'Array.from(document.querySelectorAll(".history time"), t => t.dateTime)')
      )
      .toContain(oldTime)

    // 通过真实账号空间切换，验证其他账号看不到原账号的历史。
    await settings(
      app,
      api + '.accountSaveSession({username:"other-history-user",token:"fixture"})'
    )
    expect(await settings(app, api + '.getMarketInstallHistory()')).toEqual([])
    await settings(app, api + '.accountSaveSession({username:"history-user",token:"fixture"})')
    expect(await settings(app, api + '.getMarketInstallHistory()')).toHaveLength(4)

    // 真实安装本机包，并模拟升级前注册表缺少来源字段的旧数据。
    for (const item of catalog.slice(4)) {
      const filename = path.join(dataRoot, item.name + '.zip')
      await fs.writeFile(filename, packages.get('/' + item.name)!)
      expect(
        await settings(app, api + '.installPluginFromPath(' + JSON.stringify(filename) + ')')
      ).toMatchObject({ success: true })
    }
    await settings(
      app,
      `(async () => {
        const registry = await ${api}.dbGet('plugins');
        const legacy = registry.find(p => p.name === 'history-4');
        const unknownTime = registry.find(p => p.name === 'history-6');
        delete legacy.installedFrom;
        legacy.installedAt = '2021-05-01T12:00:00.000Z';
        delete unknownTime.installedFrom;
        delete unknownTime.installedAt;
        await ${api}.dbPut('plugins', registry);
      })()`
    )
    await app.evaluate(
      ({ session }, stub) => {
        session.defaultSession.webRequest.onBeforeRequest(
          { urls: [stub.official + '/api/market/plugins/latest*'] },
          (details, callback) => {
            const query = new URL(details.url).search
            callback({ redirectURL: stub.local + '/api/market/plugins/latest' + query })
          }
        )
      },
      {
        official: (
          process.env.ZTOOLS_OFFICIAL_SYNC_SERVER_URL?.trim() || 'https://z-tools.top'
        ).replace(/\/$/, ''),
        local: base
      }
    )

    // 点击后直接写入，网络失败项可重试，已有记录和明确的本地包均被跳过。
    const mergeButton = 'document.querySelector(".history .merge-button")'
    const mergeNotice = 'document.querySelector(".history .merge-notice")?.textContent'
    await settings(app, mergeButton + '.click()')
    await expect
      .poll(() => settings(app!, mergeNotice))
      .toContain('已合并 1 个插件，1 个插件合并失败')
    await expect.poll(() => settings(app!, mergeButton + '.disabled')).toBe(false)
    expect(checkedNames.sort()).toEqual(['history-4', 'history-6'])
    expect(await settings(app, 'document.querySelector(".history").innerText')).toContain(
      '本机安装于'
    )
    expect(await settings(app, 'document.querySelector(".history").innerText')).not.toContain(
      '历史插件本地包'
    )
    expect(await settings(app, api + '.getMarketInstallHistory()')).toContainEqual(
      expect.objectContaining({
        name: 'history-4',
        installedAt: '2021-05-01T12:00:00.000Z',
        source: 'local-merge'
      })
    )
    failLatestLookup = false
    await settings(app, mergeButton + '.click()')
    await expect.poll(() => settings(app!, mergeButton + '.disabled')).toBe(false)
    await expect
      .poll(() => settings(app!, 'document.querySelectorAll(".record-origin").length'))
      .toBe(2)
    expect(await settings(app, 'document.querySelectorAll(".history li time").length')).toBe(4)
    await settings(app, mergeButton + '.click()')
    await expect.poll(() => settings(app!, mergeNotice)).toContain('没有可合并的插件')
    const confirmed = await settings(
      app,
      api + '.installPluginFromMarket(' + JSON.stringify(catalog[4]) + ')'
    )
    expect(confirmed).toMatchObject({ success: true })
    const mergedHistory = await settings(app, api + '.getMarketInstallHistory()')
    expect(mergedHistory.filter((record: { name: string }) => record.name === 'history-4')).toEqual(
      [expect.objectContaining({ installedAt: confirmed.plugin.installedAt })]
    )

    // 准备可下载和已下架的历史，本机仍安装的插件应保留记录。
    for (const item of [catalog[1], catalog[2]]) {
      const registry = await settings(app, api + '.getPlugins()')
      const plugin = registry.find((record: { name: string }) => record.name === item.name)
      expect(
        await settings(app, api + '.deletePlugin(' + JSON.stringify(plugin.path) + ')')
      ).toMatchObject({ success: true })
    }
    const removedFromStore = {
      ...items[1],
      name: 'unlisted',
      title: '已下架插件',
      installedOn: process.platform,
      installedAt: oldTime
    }
    await settings(
      app,
      api + '.dbPut("market-install-history/unlisted",' + JSON.stringify(removedFromStore) + ')'
    )
    /**
     * 通过账号入口重新读取插件历史。
     * @returns 列表加载完成后结束的 Promise。
     */
    async function reopenHistory(): Promise<void> {
      await settings(app!, 'document.querySelector(".detail-panel .back-btn").click()')
      await expect.poll(() => settings(app!, '!document.querySelector(".detail-panel")')).toBe(true)
      await settings(app!, 'document.querySelector(".plugins-entry").click()')
      await expect
        .poll(() => settings(app!, '!!document.querySelector(".history .toolbar")'))
        .toBe(true)
    }
    await reopenHistory()
    expect(
      await settings(app, api + '.deleteMarketInstallHistory("other-history-user", ["history-1"])')
    ).toMatchObject({ removed: 0, error: expect.stringContaining('账号已变化') })
    expect(
      await settings(app, api + '.deleteMarketInstallHistory("history-user", ["history-0"])')
    ).toMatchObject({ removed: 0, installed: 1 })
    const deleteSingle = `document.querySelector('[aria-label="删除历史插件乙的安装记录"]')`
    const prompt = 'document.querySelector("[role=alertdialog] .dialog-message")?.textContent'
    const confirmButton = 'document.querySelector("[role=alertdialog] .btn-danger")'
    await settings(app, deleteSingle + '.click()')
    await expect.poll(() => settings(app!, prompt)).toContain('历史插件乙')
    await settings(app, 'document.querySelector("[role=alertdialog] .btn-secondary").click()')
    await expect.poll(() => settings(app!, deleteSingle + '.disabled')).toBe(false)
    expect(await settings(app, api + '.getMarketInstallHistory()')).toContainEqual(
      expect.objectContaining({ name: 'history-1' })
    )
    await settings(app, deleteSingle + '.click()')
    await expect.poll(() => settings(app!, prompt)).toContain('历史插件乙')
    await settings(app, confirmButton + '.click()')
    await expect.poll(() => settings(app!, 'Boolean(' + deleteSingle + ')')).toBe(false)

    // 单项删除会刷新列表，等剩余插件可下载后再验证全选计数。
    await expect
      .poll(() => settings(app!, '!!document.querySelector(".history .download-btn:enabled")'))
      .toBe(true)
    await settings(app, 'document.querySelector(".toolbar [role=checkbox]").click()')
    const batchDeleteButton = 'document.querySelector(".delete-selected-button")'
    await expect.poll(() => settings(app!, batchDeleteButton + '.innerText')).toContain('2')
    expect(await settings(app, batchInstallButton + '.innerText')).toContain('1')
    await expect
      .poll(() =>
        settings(
          app!,
          'Boolean(document.querySelector("[role=alertdialog], [role=dialog], .toast-content"))'
        )
      )
      .toBe(false)
    const deletionScreenshot = await app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().startsWith('http://127.0.0.1:15177'))!
      return (await view.capturePage()).toPNG().toString('base64')
    })
    await fs.writeFile(
      testInfo.outputPath('my-plugins-delete.png'),
      Buffer.from(deletionScreenshot, 'base64')
    )
    await settings(app, batchDeleteButton + '.click()')
    await expect.poll(() => settings(app!, prompt)).toContain('2 个插件')
    await settings(app, confirmButton + '.click()')
    await expect
      .poll(() =>
        settings(
          app!,
          api + '.getMarketInstallHistory().then(rows => rows.map(row => row.name).sort())'
        )
      )
      .toEqual(['history-0', 'history-3', 'history-4', 'history-6'])
    expect(await settings(app, api + '.dbGet("market-install-history/unlisted")')).toBeFalsy()

    // 重新打开列表后仍看不到已删除项，重新安装则生成新记录。
    await reopenHistory()
    expect(await settings(app, 'document.querySelector(".history").innerText')).not.toContain(
      '历史插件丙'
    )
    const reinstalled = await settings(
      app,
      api + '.installPluginFromMarket(' + JSON.stringify(catalog[2]) + ')'
    )
    expect(reinstalled).toMatchObject({ success: true })
    expect(await settings(app, api + '.getMarketInstallHistory()')).toContainEqual(
      expect.objectContaining({ name: 'history-2', installedAt: reinstalled.plugin.installedAt })
    )

    // 点击已安装项并检查真正启动的插件正文。
    await settings(
      app,
      `document.querySelector('[aria-label="查看历史插件甲的市场详情"]').closest('li').querySelector('.open-btn').click()`
    )
    await expect
      .poll(() =>
        app!.evaluate(async ({ webContents }) => {
          const plugin = webContents
            .getAllWebContents()
            .find((wc) => /history-[012]\/index\.html/.test(wc.getURL()))
          return plugin && !plugin.isLoading()
            ? plugin.executeJavaScript('document.body.innerText')
            : null
        })
      )
      .toBe('history-0')
  } finally {
    await app?.close()
    server.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
