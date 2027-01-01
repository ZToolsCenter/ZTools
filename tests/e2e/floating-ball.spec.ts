import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'
const execFileAsync = promisify(execFile)

/**
 * 在悬浮球的屏幕坐标发出真实鼠标点击，让 Windows 决定重叠窗口的输入目标。
 * @param app 当前隔离的 Electron 实例。
 * @returns 点击派发后结束的 Promise。
 * @throws 球窗口未找到、命中其他窗口或输入派发失败时抛出错误。
 */
async function clickFloatingBall(app: ElectronApplication): Promise<void> {
  const { x, y, hwnd } = await app.evaluate(({ BrowserWindow, screen }) => {
    const ball = BrowserWindow.getAllWindows().find((win) =>
      /floatingBall/i.test(win.webContents.getURL())
    )
    if (!ball) throw new Error('未找到悬浮球窗口')
    const bounds = ball.getBounds()
    const handle = ball.getNativeWindowHandle()
    return {
      ...screen.dipToScreenPoint({
        x: bounds.x + Math.floor(bounds.width / 2),
        y: bounds.y + Math.floor(bounds.height / 2)
      }),
      hwnd: handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE()
    }
  })

  // CDP 会绕过系统窗口命中测试；先校验根 HWND，再点击，避免将输入发给被遮挡时的其他窗口。
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FloatingBallInput {
  [StructLayout(LayoutKind.Sequential)]
  public struct Point { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  public static void Click(int x, int y, long hwnd) {
    SetProcessDPIAware();
    var point = new Point { X = x, Y = y };
    var target = GetAncestor(WindowFromPoint(point), 2).ToInt64();
    if (target != hwnd) throw new InvalidOperationException("Expected floating ball HWND " + hwnd + ", hit " + target);
    Point original;
    if (!GetCursorPos(out original) || !SetCursorPos(x, y)) throw new InvalidOperationException("Could not move pointer");
    try {
      mouse_event(2, 0, 0, 0, UIntPtr.Zero);
      mouse_event(4, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(75);
    } finally {
      SetCursorPos(original.X, original.Y);
    }
  }
}
'@
[FloatingBallInput]::Click(${x}, ${y}, ${hwnd})
`
  await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')
    ],
    { windowsHide: true, timeout: 10_000 }
  )
}

/**
 * 读取宿主可见性、焦点、重叠区域及当前插件视图数量。
 * @param app 当前隔离的 Electron 实例。
 * @returns 主窗口和悬浮球的当前状态。
 * @throws 未找到主窗口时抛出错误。
 */
async function readWindowState(app: ElectronApplication): Promise<{
  visible: boolean
  focused: boolean
  ballVisible: boolean
  overlaps: boolean
  pluginViewCount: number
}> {
  return await app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows()
    const main = windows.find((win) => win.getTitle() === 'ZTools')
    if (!main) throw new Error('未找到 ZTools 主窗口')
    const ball = windows.find((win) => /floatingBall/i.test(win.webContents.getURL()))
    const bounds = main.getBounds()
    const ballBounds = ball?.getBounds()
    const x = ballBounds ? ballBounds.x + Math.floor(ballBounds.width / 2) : Infinity
    const y = ballBounds ? ballBounds.y + Math.floor(ballBounds.height / 2) : Infinity
    const overlaps =
      x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height
    return {
      visible: main.isVisible(),
      focused: main.isFocused(),
      ballVisible: ball?.isVisible() === true,
      overlaps,
      pluginViewCount: main.contentView.children.length
    }
  })
}

test('悬浮球覆盖插件正文时，连续点击可隐藏、唤出并再次隐藏主窗口', async () => {
  test.skip(process.platform !== 'win32', '通过 Win32 命中测试验证真实窗口层级和点击')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-floating-ball-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined

  try {
    await fs.mkdir(legacyRoot)
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })
    const page = await app.firstWindow()

    // 打开真实插件视图，等待设置开关可用后在原插件中启用悬浮球。
    await page.locator('.search-input').fill('通用设置')
    await page.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    await expect
      .poll(() =>
        app!.evaluate(async ({ webContents }, url) => {
          const settings = webContents
            .getAllWebContents()
            .find((contents) => contents.getURL().startsWith(url))
          return settings?.executeJavaScript(
            `document.querySelector('[role="switch"][aria-label="悬浮球"]')?.getAttribute('aria-checked')`
          )
        }, settingsUrl)
      )
      .toBe('false')
    await app.evaluate(async ({ webContents }, url) => {
      const settings = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith(url))
      if (!settings) throw new Error('未找到通用设置插件视图')
      await settings.executeJavaScript(
        `document.querySelector('[role="switch"][aria-label="悬浮球"]').click()`
      )
    }, settingsUrl)
    await expect
      .poll(() => app!.windows().some((win) => /floatingBall/i.test(win.url())))
      .toBe(true)
    const ballPage = app.windows().find((win) => /floatingBall/i.test(win.url()))!
    await expect(ballPage.locator('#ball')).toBeVisible()

    // 让球心覆盖插件正文，确保后续点击依赖系统层级。
    await app.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows()
      const main = windows.find((win) => win.getTitle() === 'ZTools')!
      const ball = windows.find((win) => /floatingBall/i.test(win.webContents.getURL()))!
      const bounds = main.getBounds()
      const [width, height] = ball.getSize()
      ball.setPosition(
        bounds.x + Math.floor((bounds.width - width) / 2),
        bounds.y + 110 - Math.floor(height / 2)
      )
    })
    await expect
      .poll(() => readWindowState(app!))
      .toMatchObject({
        visible: true,
        ballVisible: true,
        overlaps: true,
        pluginViewCount: 1
      })

    await clickFloatingBall(app)
    await expect
      .poll(() => readWindowState(app!))
      .toMatchObject({ visible: false, ballVisible: true })
    await clickFloatingBall(app)
    await expect
      .poll(() => readWindowState(app!))
      .toEqual({
        visible: true,
        focused: true,
        ballVisible: true,
        overlaps: true,
        pluginViewCount: 1
      })
    await clickFloatingBall(app)
    await expect
      .poll(() => readWindowState(app!))
      .toMatchObject({ visible: false, ballVisible: true })
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
