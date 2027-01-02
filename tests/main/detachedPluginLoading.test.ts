import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import detachedWindowManager from '../../src/main/core/detachedWindowManager'
import { sendPluginLifecycle } from '../../src/main/core/pluginLifecycle'
import {
  applyPluginViewStyles,
  createPluginWebContentsView,
  setupPluginSession
} from '../../src/main/managers/plugin/pluginViewFactory'
import { PluginManager } from '../../src/main/managers/pluginManager'

vi.mock('../../src/main/api/shared/database', () => ({ default: { dbGet: () => null } }))
vi.mock('../../src/main/core/detachedWindowManager', () => ({
  default: {
    getViewByPlugin: vi.fn(() => null),
    getAllWindows: vi.fn(() => []),
    createDetachedWindow: vi.fn(() => ({})),
    canDispatchPluginEnter: vi.fn(() => true),
    notifyPluginLoadError: vi.fn()
  }
}))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { closeForWebContents: vi.fn() }
}))
vi.mock('../../src/main/core/pluginWindowManager', () => ({
  default: { getContentsByPlugin: vi.fn(() => []), closeByPlugin: vi.fn() }
}))
vi.mock('../../src/main/core/aiRequestStatusTracker', () => ({ default: { get: vi.fn() } }))
vi.mock('../../src/main/core/pluginLifecycle', () => ({ sendPluginLifecycle: vi.fn() }))
vi.mock('../../src/main/utils/devToolsShortcut', () => ({}))
vi.mock('../../src/main/managers/plugin/pluginViewFactory', () => ({
  applyPluginViewStyles: vi.fn(),
  createPluginWebContentsView: vi.fn(),
  getSettingDialogs: vi.fn(),
  setupPluginSession: vi.fn().mockResolvedValue({})
}))
vi.mock('../../src/main/managers/plugin/pluginConfigAndPermissions', () => ({
  buildPluginLogoUrl: vi.fn(),
  fetchPluginInfoFromDB: vi.fn(),
  readPluginConfig: () => ({ name: 'demo' }),
  resolvePluginUrl: () => ({
    pluginUrl: 'file:///plugins/demo/index.html',
    isConfigHeadless: false
  })
}))

const pluginPath = '/plugins/demo'
const pluginUrl = 'file:///plugins/demo/index.html'
const launchSnapshot = { code: 'main', type: 'text', payload: 'hello' } as const

class MockPluginContents extends EventEmitter {
  readonly id = 42
  readonly loadURL = vi.fn<(url: string) => Promise<void>>()
  readonly isDestroyed = vi.fn(() => false)
}

/**
 * 创建分离插件视图替身并从生产入口启动插件。
 * @returns 启动结果和可独立触发导航事件的插件视图。
 */
function startDetachedPlugin(): {
  started: ReturnType<PluginManager['createPluginInDetachedWindow']>
  contents: MockPluginContents
  view: { webContents: MockPluginContents }
} {
  const contents = new MockPluginContents()
  const view = { webContents: contents }
  vi.mocked(createPluginWebContentsView).mockReturnValue(
    view as unknown as Electron.WebContentsView
  )
  const started = new PluginManager().createPluginInDetachedWindow(
    pluginPath,
    'main',
    launchSnapshot
  )
  return { started, contents, view }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each([
  { platform: 'win32', success: true, visible: true, shouldHide: true },
  { platform: 'win32', success: true, visible: false, shouldHide: false },
  { platform: 'win32', success: false, visible: true, shouldHide: false },
  { platform: 'darwin', success: true, visible: true, shouldHide: true },
  { platform: 'darwin', success: true, visible: false, shouldHide: false },
  { platform: 'darwin', success: false, visible: true, shouldHide: false },
  { platform: 'linux', success: true, visible: true, shouldHide: false }
])(
  '$platform 手动分离：成功=$success，主窗口可见=$visible，补充隐藏=$shouldHide',
  async ({ platform, success, visible, shouldHide }) => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...original, value: platform })
    try {
      const manager = new PluginManager()
      const hideWindow = vi.fn()
      const notifyBackToSearch = vi.fn()
      const bounds = { x: 0, y: 52, width: 800, height: 315 }
      const view = {
        getBounds: () => bounds,
        setBounds: vi.fn(),
        setVisible: vi.fn(),
        webContents: {
          id: 42,
          isDestroyed: () => false,
          sendInputEvent: vi.fn(),
          focus: vi.fn(),
          executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue(true)
        }
      }
      const contentView = { removeChildView: vi.fn(), addChildView: vi.fn(), children: [view] }
      manager.init({
        isVisible: () => visible,
        isDestroyed: () => false,
        isFocused: () => true,
        contentView,
        webContents: { isFocused: () => true, executeJavaScript: async () => false, send: vi.fn() }
      } as unknown as Electron.BrowserWindow)
      Object.assign(manager, {
        host: { mainWindow: { notifyBackToSearch, hideWindow } },
        currentPluginPath: pluginPath,
        pluginView: view,
        pluginViews: [{ path: pluginPath, name: 'demo', view }]
      })
      if (!success) vi.mocked(detachedWindowManager.createDetachedWindow).mockReturnValueOnce(null)

      // 等待首帧或菜单抑制失焦时，须先收起主窗再返回搜索，避免显示搜索页。
      await expect(manager.detachCurrentPlugin()).resolves.toMatchObject({ success })
      if (shouldHide) {
        expect(hideWindow).toHaveBeenCalledExactlyOnceWith(false)
        expect(hideWindow).toHaveBeenCalledBefore(notifyBackToSearch)
      } else {
        expect(hideWindow).not.toHaveBeenCalled()
      }
      expect(contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(view)
      if (success) {
        expect(contentView.addChildView).not.toHaveBeenCalled()
        expect(sendPluginLifecycle).toHaveBeenCalledWith(view, 'PluginDetach')
      } else {
        // 失败后仍是原实例，正文布局、焦点和 Windows 可见性均应恢复。
        expect(contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view)
        expect(manager.getCurrentPluginView()).toBe(view)
        expect(view.setBounds).toHaveBeenCalledWith(bounds)
        if (platform === 'win32') expect(view.setVisible).toHaveBeenLastCalledWith(true)
        expect(notifyBackToSearch).not.toHaveBeenCalled()
        expect(view.webContents.focus).toHaveBeenCalledOnce()
        expect(sendPluginLifecycle).not.toHaveBeenCalled()
      }
    } finally {
      Object.defineProperty(process, 'platform', original)
    }
  }
)

it('卸载取消正在配置 Session 的独立窗口启动', async () => {
  const pluginManager = new PluginManager()
  const session = Promise.withResolvers<Electron.Session>()
  vi.mocked(setupPluginSession).mockReturnValueOnce(session.promise)
  const started = pluginManager.createPluginInDetachedWindow(pluginPath, 'main', launchSnapshot)
  await vi.advanceTimersByTimeAsync(0)
  expect(setupPluginSession).toHaveBeenCalledWith('demo', pluginPath)

  await pluginManager.stopPluginForUninstall(pluginPath)
  session.resolve({} as Electron.Session)

  await expect(started).resolves.toEqual({ success: false, error: '插件启动已取消' })
  expect(createPluginWebContentsView).not.toHaveBeenCalled()
  expect(detachedWindowManager.createDetachedWindow).not.toHaveBeenCalled()
})

it('忽略子框架与取消导航，只对主框架错误重试并在成功后派发进入事件', async () => {
  const first = Promise.withResolvers<void>()
  const retry = Promise.withResolvers<void>()
  const { started, contents, view } = startDetachedPlugin()
  contents.loadURL.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
  await expect(started).resolves.toEqual({ success: true })

  contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', pluginUrl, false)
  contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', pluginUrl, true)
  expect(vi.getTimerCount()).toBe(0)

  // Electron 可能同时发送失败事件、错误页加载完成和 Promise 拒绝。
  contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', pluginUrl, true)
  contents.emit('did-finish-load')
  first.reject(Object.assign(new Error('ERR_FILE_NOT_FOUND'), { errno: -6 }))
  expect(sendPluginLifecycle).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(199)
  expect(contents.loadURL).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(contents.loadURL.mock.calls).toEqual([[pluginUrl], [pluginUrl]])
  contents.emit('did-finish-load')
  retry.resolve()
  await retry.promise

  expect(applyPluginViewStyles).toHaveBeenCalledExactlyOnceWith(view)
  expect(sendPluginLifecycle).toHaveBeenCalledExactlyOnceWith(view, 'PluginEnter', launchSnapshot)
  expect(detachedWindowManager.notifyPluginLoadError).not.toHaveBeenCalled()
})

it('两次加载失败后提示正文错误，不派发 PluginEnter 或继续重试', async () => {
  const rejected = Object.assign(new Error('无法连接插件服务'), { errno: -102 })
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const { started, contents } = startDetachedPlugin()
  contents.loadURL.mockRejectedValueOnce(rejected).mockRejectedValueOnce(rejected)
  await expect(started).resolves.toEqual({ success: true })
  await vi.advanceTimersByTimeAsync(200)
  contents.emit('did-finish-load')
  await vi.advanceTimersByTimeAsync(1000)

  expect(contents.loadURL).toHaveBeenCalledTimes(2)
  expect(sendPluginLifecycle).not.toHaveBeenCalled()
  expect(errorLog).toHaveBeenCalledWith('[Plugin] 独立窗口插件加载失败:', {
    pluginPath,
    pluginUrl,
    errorCode: -102,
    errorDescription: rejected.message
  })
  expect(detachedWindowManager.notifyPluginLoadError).toHaveBeenCalledExactlyOnceWith(
    42,
    `插件加载失败：${rejected.message}`
  )
})

it('视图在崩溃重试前销毁时取消计时器', async () => {
  const { started, contents } = startDetachedPlugin()
  contents.loadURL.mockReturnValue(Promise.withResolvers<void>().promise)
  await expect(started).resolves.toEqual({ success: true })

  contents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  expect(vi.getTimerCount()).toBe(1)
  contents.isDestroyed.mockReturnValue(true)
  contents.emit('destroyed')
  expect(vi.getTimerCount()).toBe(0)
  expect(contents.loadURL).toHaveBeenCalledOnce()
})
