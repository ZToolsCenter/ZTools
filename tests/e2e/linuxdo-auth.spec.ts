import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { waitForSettingDialog } from './fixtures/setting-dialog'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'
const existingAccount = 'existing-member'

test('GitHub 登录先隐藏主窗口，打开失败可重试，隐藏时可完成登录', () => checkOAuthLogin('GitHub'))
test('LINUX DO 登录先隐藏主窗口，打开失败可重试，绑定账号时保留窗口', () =>
  checkOAuthLogin('LINUX DO'))

/**
 * 用隔离的 Electron 实例验证登录前后的窗口状态和本地会话。
 * @param provider 本次点击的登录入口。
 * @returns 测试和临时实例清理完成的 Promise。
 */
async function checkOAuthLogin(provider: 'GitHub' | 'LINUX DO'): Promise<void> {
  // 独立运行时设置页首次编译可能超过默认断言时限，登录交互仍沿用默认限时。
  test.setTimeout(60_000)
  const isGitHub = provider === 'GitHub'
  const loginAccount = isGitHub ? 'gh_810' : 'ld_810'
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const officialUrl = process.env.ZTOOLS_OFFICIAL_SYNC_SERVER_URL || ''
  test.skip(
    !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(officialUrl),
    '本地授权夹具需要使用回环地址构建桌面端'
  )
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-oauth-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined
  let polls = 0
  let bindingAuthorized = false
  const bindingRequests: Array<{ authorization?: string; sessionId: string; pollToken: string }> =
    []
  const api = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const input = body ? JSON.parse(body) : {}
      let output: object
      switch (request.url) {
        case '/api/auth/github/init-session':
          output = { success: true, sessionId: 'github-state', expiresIn: 30 }
          break
        case '/api/auth/linuxdo':
          output = { enabled: true }
          break
        case '/api/auth/linuxdo/init-session':
          output = {
            sessionId: input.bind ? 'bind-state' : 'login-state',
            pollToken: 'desktop-ticket',
            expiresIn: 30,
            authorizationUrl: 'https://connect.linux.do/oauth2/authorize?state=fixture'
          }
          break
        case '/api/auth/session/github-state/status':
        case '/api/auth/linuxdo/status':
          if (input.sessionId === 'bind-state') {
            output = bindingAuthorized
              ? { status: 'authorized', linuxDoUsername: 'forum-user' }
              : { status: 'pending' }
          } else {
            output =
              ++polls === 1
                ? { success: true, status: 'pending' }
                : {
                    success: true,
                    status: 'success',
                    username: loginAccount,
                    token: 'login-token',
                    refreshToken: 'refresh-token'
                  }
          }
          break
        case '/api/auth/linuxdo/bind':
          bindingRequests.push({ authorization: request.headers.authorization, ...input })
          output = { success: true }
          break
        default:
          response.writeHead(404).end()
          return
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(output))
    })
  })

  try {
    await fs.mkdir(legacyRoot)
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
    const apiOrigin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
    app = await electron.launch({
      args: displayName
        ? ['-r', path.join(__dirname, 'fixtures/background-display.cjs'), projectRoot]
        : [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] =>
            Boolean(entry[1])
          )
        ),
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })
    const host = await app.firstWindow()
    const mainWindow = await app.browserWindow(host)
    const windowId = await mainWindow.evaluate((win) => win.id)
    // 在请求和拉起浏览器的瞬间读取原生窗口状态，避免事后隐藏也通过断言。
    const launches = await app.evaluateHandle(
      ({ BrowserWindow, shell }, { apiOrigin, windowId }) => {
        const win = BrowserWindow.fromId(windowId)!
        const events: Array<[string, boolean]> = []
        let failFirstOpen = true
        const originalFetch = globalThis.fetch
        globalThis.fetch = (input, init) => {
          if (typeof input === 'string') {
            const { pathname } = new URL(input)
            if (pathname.startsWith('/api/auth/')) {
              if (pathname.endsWith('/init-session')) events.push([pathname, win.isVisible()])
              return originalFetch(apiOrigin + pathname, init)
            }
          }
          return originalFetch(input, init)
        }
        shell.openExternal = async (url) => {
          events.push([url, win.isVisible()])
          if (failFirstOpen) {
            failFirstOpen = false
            throw new Error('模拟浏览器启动失败')
          }
        }
        return events
      },
      { apiOrigin, windowId }
    )

    await host.locator('.search-input').fill('通用设置')
    await host.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(
        () =>
          host
            .context()
            .pages()
            .some((page) => page.url().startsWith(settingsUrl)),
        { timeout: 30_000 }
      )
      .toBe(true)
    const settings = host
      .context()
      .pages()
      .find((page) => page.url().startsWith(settingsUrl))!
    const account = settings.locator('.account-dock')
    await account.click()
    await expect.poll(() => mainWindow.evaluate((win) => win.isVisible())).toBe(true)
    if (displayName) {
      const bounds = await mainWindow.evaluate((win) => win.getBounds())
      const display = await app.evaluate(
        ({ screen }, rect) => screen.getDisplayMatching(rect),
        bounds
      )
      expect(display.label).toBe(displayName)
      expect(bounds.x).toBeGreaterThanOrEqual(display.bounds.x)
      expect(bounds.y).toBeGreaterThanOrEqual(display.bounds.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(display.bounds.x + display.bounds.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(display.bounds.y + display.bounds.height)
      expect(await mainWindow.evaluate((win) => win.isFocused())).toBe(false)
    }

    // Linux 在设置页内保留登录状态，其余平台仍需定位到独立原生子窗。
    const loginPage =
      process.platform === 'linux'
        ? settings
        : await waitForSettingDialog(app, 'dialog', '注册/登录')
    const dialog = loginPage.getByRole('dialog', { name: 'ZTools 账号注册/登录' })
    const username = dialog.getByRole('textbox', { name: '用户名', exact: true })
    await username.fill('oauth-retry')
    const login = dialog.getByRole('button', { name: `使用 ${provider} 登录` })
    if (!isGitHub) {
      const linuxDOIcon = login.locator('svg')
      await expect(linuxDOIcon).toBeVisible()
      await expect(linuxDOIcon.locator('path').first()).toBeAttached()
      await expect(linuxDOIcon).toHaveCSS('width', '16px')
      await expect(linuxDOIcon).toHaveCSS('height', '16px')
    }
    const initPath = isGitHub ? '/api/auth/github/init-session' : '/api/auth/linuxdo/init-session'
    const authUrl = isGitHub
      ? new URL('/api/auth/github/start?session=github-state', officialUrl).href
      : 'https://connect.linux.do/oauth2/authorize?state=fixture'
    const hiddenLaunch = [
      [initPath, false],
      [authUrl, false]
    ]

    // 首次浏览器启动失败，主窗口恢复后可以直接重试。
    await login.click()
    const error = isGitHub ? '模拟浏览器启动失败' : 'LINUX DO 登录暂时不可用，请稍后重试'
    await expect(dialog.getByText(error)).toBeVisible()
    await expect.poll(() => mainWindow.evaluate((win) => win.isVisible())).toBe(true)
    await expect(username).toHaveValue('oauth-retry')
    expect(await launches.jsonValue()).toEqual(hiddenLaunch)
    if (displayName) expect(await mainWindow.evaluate((win) => win.isFocused())).toBe(false)

    // 重试成功后，隐藏的窗口仍应完成轮询并保存会话。
    await login.click()
    const pending = isGitHub ? '等待 GitHub 授权完成...' : '请在浏览器中完成 LINUX DO 授权…'
    await expect(dialog.getByText(pending)).toBeVisible()
    await expect(account).toContainText(loginAccount)
    expect(polls).toBe(2)
    expect(await launches.jsonValue()).toEqual([...hiddenLaunch, ...hiddenLaunch])
    expect(await mainWindow.evaluate((win) => win.isVisible())).toBe(false)
    if (isGitHub) return

    // 模拟用户重新唤出窗口，切到已有 ZTools 账号，等待浏览器授权后自动绑定。
    await mainWindow.evaluate((win) => win.showInactive())
    await settings.evaluate(async (username) => {
      const { ztools } = window as any
      await ztools.internal.accountSaveSession({ username, token: 'member-token' })
      window.dispatchEvent(new CustomEvent('ztools-account-changed'))
    }, existingAccount)
    await expect(account).toContainText(existingAccount)
    await account.click()
    await settings.getByRole('button', { name: '绑定', exact: true }).click()
    await expect(settings.getByRole('button', { name: '等待授权…' })).toBeDisabled()
    await expect
      .poll(() => launches.evaluate((events) => events.slice(4)))
      .toEqual([
        [initPath, true],
        [authUrl, true]
      ])
    expect(bindingRequests).toHaveLength(0)
    bindingAuthorized = true
    await expect(
      settings.getByLabel('账号安全').getByText('@forum-user', { exact: true })
    ).toBeVisible()
    await expect(settings.getByRole('button', { name: '确认绑定' })).toHaveCount(0)
    expect(bindingRequests).toEqual([
      { authorization: 'Bearer member-token', sessionId: 'bind-state', pollToken: 'desktop-ticket' }
    ])
  } finally {
    await app?.close()
    api.closeAllConnections()
    await new Promise<void>((resolve) => api.close(() => resolve()))
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
}
