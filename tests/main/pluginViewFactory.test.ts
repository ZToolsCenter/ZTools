import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setupPluginSession } from '../../src/main/managers/plugin/pluginViewFactory'

const { session, applyProxyToSession, registerIconProtocolForSession } = vi.hoisted(() => ({
  session: { getPreloads: vi.fn(() => []), setPreloads: vi.fn() },
  applyProxyToSession: vi.fn(),
  registerIconProtocolForSession: vi.fn()
}))

vi.mock('electron', () => ({
  session: { fromPartition: () => session },
  WebContentsView: class {}
}))
vi.mock('../../src/main/api/shared/database', () => ({ default: {} }))
vi.mock('../../src/main/core/iconProtocol', () => ({ registerIconProtocolForSession }))
vi.mock('../../src/main/core/internalPlugins', () => ({ isBundledInternalPlugin: () => true }))
vi.mock('../../src/main/core/pluginExternalLinks', () => ({}))
vi.mock('../../src/main/core/settingDialogWindow', () => ({}))
vi.mock('../../src/main/core/pluginTheme', () => ({}))
vi.mock('../../src/main/managers/proxyManager', () => ({ default: { applyProxyToSession } }))
vi.mock('../../src/main/utils/devToolsShortcut', () => ({}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('代理配置卡住时 3 秒内解除等待，并继续注册插件图标协议', async () => {
  const proxy = Promise.withResolvers<void>()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  applyProxyToSession.mockReturnValue(proxy.promise)
  const setup = setupPluginSession('setting', '/plugins/setting')

  await vi.advanceTimersByTimeAsync(2999)
  expect(registerIconProtocolForSession).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await expect(setup).resolves.toBe(session)
  expect(registerIconProtocolForSession).toHaveBeenCalledExactlyOnceWith(session)
  expect(warning).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)

  // 超时后代理请求仍可能返回，迟到的拒绝应由原等待处理。
  proxy.reject(new Error('代理配置最终失败'))
  await vi.advanceTimersByTimeAsync(0)
  expect(warning).toHaveBeenCalledOnce()
})

it.each([false, true])('代理及时结束时清理计时器（失败 %s）', async (failed) => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  if (failed) applyProxyToSession.mockRejectedValue(new Error('代理不可用'))
  else applyProxyToSession.mockResolvedValue(undefined)

  await expect(setupPluginSession('setting', '/plugins/setting')).resolves.toBe(session)
  expect(registerIconProtocolForSession).toHaveBeenCalledExactlyOnceWith(session)
  expect(warning).toHaveBeenCalledTimes(failed ? 1 : 0)
  expect(vi.getTimerCount()).toBe(0)
})
