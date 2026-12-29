import type { IpcMainInvokeEvent } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ClipboardAPI } from '../../src/main/api/shared/clipboard'
import { defineIpcHandler } from '../../src/main/common/ipcContract'
import { invokeIpcContract } from '../../src/preload/ipcClient'
import {
  clipboardContracts,
  defineIpcContract,
  windowContracts
} from '../../src/shared/ipc/contracts'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
  invoke: vi.fn(),
  getHistory: vi.fn(),
  clear: vi.fn(),
  hideWindow: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel, handler) => mocks.handlers.set(channel, handler))
  },
  ipcRenderer: { invoke: mocks.invoke }
}))
vi.mock('../../src/main/core/native', () => ({ WindowManager: {} }))
vi.mock('../../src/main/managers/clipboardManager', () => ({
  default: { getHistory: mocks.getHistory, clear: mocks.clear }
}))
vi.mock('../../src/main/managers/windowManager', () => ({
  default: { hideWindow: mocks.hideWindow }
}))

const event = { sender: { id: 1 } } as IpcMainInvokeEvent
const echo = defineIpcContract<[name: string, limit?: number], string>('test:echo')
const echoSchema = z.tuple([z.string(), z.number().optional()])

describe('IPC invoke contracts', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    vi.clearAllMocks()
  })

  it('preserves channel names and parameter positions across main and preload', async () => {
    const handle = vi.fn((_event, name: string, limit?: number) => `${name}:${limit}`)
    defineIpcHandler(echo, handle, { argsSchema: echoSchema })
    mocks.invoke.mockImplementation(async (channel, ...args) =>
      mocks.handlers.get(channel)!(event, ...args)
    )

    await expect(invokeIpcContract(echo, 'query')).resolves.toBe('query:undefined')
    expect(handle).toHaveBeenLastCalledWith(event, 'query')
    await expect(invokeIpcContract(echo, 'query', undefined)).resolves.toBe('query:undefined')
    expect(mocks.invoke).toHaveBeenLastCalledWith('test:echo', 'query', undefined)
    expect(handle).toHaveBeenLastCalledWith(event, 'query', undefined)
    expect(Object.keys(echo)).toEqual(['channel'])
  })

  it('uses the channel fallback for invalid args or an untrusted sender', () => {
    const handler = vi.fn(() => 'valid')
    const fallback = vi.fn((error: Error) => error.message)
    defineIpcHandler(echo, handler, {
      argsSchema: echoSchema,
      verifySender: (source) => source === event,
      onValidationError: fallback
    })
    const listener = mocks.handlers.get(echo.channel)!

    expect(listener(event, 12)).toBe('Invalid IPC arguments: test:echo')
    expect(listener({} as IpcMainInvokeEvent, 'query')).toBe('Untrusted IPC sender: test:echo')
    expect(handler).not.toHaveBeenCalled()
    expect(listener(event, 'query', 12)).toBe('valid')
    expect(handler).toHaveBeenCalledExactlyOnceWith(event, 'query', 12)
  })

  it('throws a normalized error when validation fails without a fallback', () => {
    defineIpcHandler(echo, () => 'valid', { argsSchema: echoSchema })

    expect(() => mocks.handlers.get(echo.channel)!(event, 'query', {})).toThrow(
      'Invalid IPC arguments: test:echo'
    )
  })

  it('registers the legacy clipboard channels with the original result shapes and defaults', async () => {
    const history = { items: [], total: 0, page: 1, pageSize: 50 }
    mocks.getHistory.mockResolvedValue(history)
    mocks.clear.mockResolvedValue(3)
    new ClipboardAPI().init()

    expect(Array.from(mocks.handlers.keys()).sort()).toEqual([
      'clipboard:clear',
      'clipboard:delete',
      'clipboard:get-history',
      'clipboard:get-status',
      'clipboard:get-thumbnail',
      'clipboard:search',
      'clipboard:update-config',
      'clipboard:write',
      'clipboard:write-content'
    ])
    const getHistory = mocks.handlers.get(clipboardContracts.getHistory.channel)!
    await expect(getHistory(event, 1, 50)).resolves.toBe(history)
    expect(mocks.getHistory).toHaveBeenCalledExactlyOnceWith(1, 50, undefined, undefined)

    // 兼容旧调用方显式传入 null 分页参数，原样透传给 manager 并保留返回的元数据。
    const nullPageHistory = { items: [], total: 12, page: 1, pageSize: null }
    mocks.getHistory.mockResolvedValueOnce(nullPageHistory)
    await expect(getHistory(event, 1, null)).resolves.toBe(nullPageHistory)
    expect(mocks.getHistory).toHaveBeenLastCalledWith(1, null, undefined, undefined)

    // 管理器异常时同样保留显式 null 分页元数据。
    mocks.getHistory.mockRejectedValueOnce(new Error('db busy'))
    await expect(getHistory(event, 1, null)).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: null
    })

    expect(getHistory(event, 'invalid', 50)).toEqual(history)
    const clear = mocks.handlers.get(clipboardContracts.clear.channel)!
    await expect(clear(event)).resolves.toEqual({ success: true, count: 3 })
    expect(mocks.clear).toHaveBeenLastCalledWith(undefined)
    // 兼容旧插件传入空字符串表示清空全部剪贴板历史。
    await expect(clear(event, '')).resolves.toEqual({ success: true, count: 3 })
    expect(mocks.clear).toHaveBeenLastCalledWith(undefined)
    await expect(clear(event, 'text')).resolves.toEqual({ success: true, count: 3 })
    expect(mocks.clear).toHaveBeenLastCalledWith('text')
    expect(clear(event, 'invalid')).toEqual({ success: false, count: 0 })

    expect(mocks.handlers.get(clipboardContracts.search.channel)!(event, {})).toEqual([])
    expect(mocks.handlers.get(clipboardContracts.getImageThumbnail.channel)!(event, 0)).toBeNull()
    expect(
      mocks.handlers.get(clipboardContracts.writeContent.channel)!(event, {
        type: 'text',
        content: []
      })
    ).toEqual({ success: false })
    expect(mocks.hideWindow).not.toHaveBeenCalled()
  })

  it('declares every window invoke channel with pure channel-only descriptors', () => {
    expect(Object.values(windowContracts).map(({ channel }) => channel)).toEqual([
      'take-sleeping-search',
      'get-window-position',
      'get-window-material',
      'set-tray-icon-visible'
    ])
    for (const contract of Object.values(windowContracts)) {
      expect(Object.keys(contract)).toEqual(['channel'])
    }
  })
})
