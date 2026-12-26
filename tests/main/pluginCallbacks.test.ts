import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  invokePluginCallback,
  requestPluginReply
} from '../../src/main/managers/plugin/pluginCallbacks'

/**
 * Creates fake renderer IPC with separate main-frame and view listeners.
 * @returns The IPC sources, send mock and view used to exercise a plugin call.
 */
function createPluginContents(): {
  contents: WebContents
  events: EventEmitter
  ipc: EventEmitter
  frameIpc: EventEmitter
  send: Mock<(channel: string, data: { callId: string }) => void>
} {
  const events = new EventEmitter()
  const ipc = new EventEmitter()
  const frameIpc = new EventEmitter()
  const send = vi.fn<(channel: string, data: { callId: string }) => void>()
  const contents = Object.assign(events, {
    ipc,
    mainFrame: { ipc: frameIpc },
    send,
    isDestroyed: () => false
  }) as unknown as WebContents
  return { contents, events, ipc, frameIpc, send }
}

describe('plugin callback transport', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('releases a short request after a reply and removes its listeners', async () => {
    const { contents, events, ipc, send } = createPluginContents()
    const release = vi.fn()
    const pending = requestPluginReply(
      contents,
      'get-plugin-mode',
      'mode-',
      {},
      false,
      () => release
    )
    const replyChannel = `mode-${send.mock.calls[0][1].callId}`
    ipc.emit(replyChannel, {}, 'list')

    await expect(pending).resolves.toBe('list')
    expect(release).toHaveBeenCalledOnce()
    expect(events.listenerCount('destroyed')).toBe(0)
    expect(ipc.listenerCount(replyChannel)).toBe(0)
  })

  it('keeps the scheduled call registered after timeout until the original document exits', async () => {
    const { contents, events, ipc, frameIpc, send } = createPluginContents()
    const release = vi.fn()
    const pending = invokePluginCallback(
      contents,
      'plugin:scheduled-tasks:run',
      {},
      true,
      () => release
    )
    const replyChannel = `plugin:scheduled-tasks:result-${send.mock.calls[0][1].callId}`
    expect(ipc.listenerCount(replyChannel)).toBe(0)
    expect(frameIpc.listenerCount(replyChannel)).toBe(1)

    const timeout = expect(pending).rejects.toThrow('30 秒')
    vi.advanceTimersByTime(30000)
    await timeout
    expect(release).not.toHaveBeenCalled()

    events.emit('did-navigate')
    expect(release).toHaveBeenCalledOnce()
    expect(frameIpc.listenerCount(replyChannel)).toBe(0)
    expect(events.listenerCount('render-process-gone')).toBe(0)
  })

  it('releases a headless invocation immediately if the plugin process exits', async () => {
    const { contents, events, ipc, send } = createPluginContents()
    const release = vi.fn()
    const pending = invokePluginCallback(contents, 'call-plugin-method', {}, false, () => release)
    const replyChannel = `plugin-method-result-${send.mock.calls[0][1].callId}`
    events.emit('render-process-gone')

    await expect(pending).rejects.toThrow('插件页面已关闭或重载')
    expect(release).toHaveBeenCalledOnce()
    expect(ipc.listenerCount(replyChannel)).toBe(0)
  })
})
