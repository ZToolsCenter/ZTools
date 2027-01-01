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
    notifyPluginLoadError: vi.fn()
  }
}))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/pluginWindowManager', () => ({
  default: { getContentsByPlugin: vi.fn(() => []), closeByPlugin: vi.fn() }
}))
vi.mock('../../src/main/core/aiRequestStatusTracker', () => ({ default: {} }))
vi.mock('../../src/main/core/pluginLifecycle', () => ({ sendPluginLifecycle: vi.fn() }))
vi.mock('../../src/main/utils/devToolsShortcut', () => ({}))
vi.mock('../../src/main/managers/plugin/pluginViewFactory', () => ({
  applyPluginViewStyles: vi.fn(),
  createPluginWebContentsView: vi.fn(),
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
