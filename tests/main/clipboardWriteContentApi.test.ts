import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  getHistory: vi.fn(),
  updateConfig: vi.fn(),
  getImageThumbnail: vi.fn(),
  writeContent: vi.fn(),
  hideWindow: vi.fn(),
  getPreviousActiveWindow: vi.fn(),
  activateApp: vi.fn(),
  simulatePaste: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
      mocks.handlers.set(channel, handler)
    })
  }
}))

vi.mock('../../src/main/core/native', () => ({
  WindowManager: {
    simulatePaste: mocks.simulatePaste
  }
}))

vi.mock('../../src/main/managers/clipboardManager', () => ({
  default: {
    getHistory: mocks.getHistory,
    updateConfig: mocks.updateConfig,
    getImageThumbnail: mocks.getImageThumbnail,
    writeContent: mocks.writeContent,
    activateApp: mocks.activateApp
  }
}))

vi.mock('../../src/main/managers/windowManager', () => ({
  default: {
    hideWindow: mocks.hideWindow,
    getPreviousActiveWindow: mocks.getPreviousActiveWindow
  }
}))

import { ClipboardAPI } from '../../src/main/api/shared/clipboard'

describe('clipboard write-content IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    mocks.getPreviousActiveWindow.mockReturnValue(null)
    new ClipboardAPI().init()
  })

  it('pastes multiple files after a successful write', async () => {
    mocks.writeContent.mockReturnValue(true)
    const handler = mocks.handlers.get('clipboard:write-content')!
    const data = { type: 'file', content: ['/tmp/file-a.txt', '/tmp/file-b.txt'] } as const

    await expect(handler({}, data, true)).resolves.toEqual({ success: true })
    expect(mocks.writeContent).toHaveBeenCalledWith(data)
    expect(mocks.simulatePaste).toHaveBeenCalledOnce()
  })

  it('ignores legacy capacity settings while forwarding retention and single-image size', () => {
    const handler = mocks.handlers.get('clipboard:update-config')!
    const config = { retentionDays: 30, maxImageSize: 10 * 1024 * 1024 }
    expect(handler({}, { ...config, maxItems: 1000, maxTotalImageSize: 10 })).toEqual({
      success: true
    })
    expect(mocks.updateConfig).toHaveBeenCalledExactlyOnceWith(config)
  })

  it('forwards optional history type, projection and thumbnail requests', async () => {
    const historyHandler = mocks.handlers.get('clipboard:get-history')!
    const thumbnailHandler = mocks.handlers.get('clipboard:get-thumbnail')!
    const options = { type: 'text', projection: 'summary' }
    const result = { items: [], total: 0, page: 1, pageSize: 10 }
    mocks.getHistory.mockResolvedValue(result)
    mocks.getImageThumbnail.mockResolvedValue('thumbnail.png')

    await expect(historyHandler({}, 1, 10, 'keyword')).resolves.toBe(result)
    expect(mocks.getHistory).toHaveBeenLastCalledWith(1, 10, 'keyword', undefined)
    await expect(historyHandler({}, 1, 10, 'keyword', options)).resolves.toBe(result)
    expect(mocks.getHistory).toHaveBeenLastCalledWith(1, 10, 'keyword', options)
    await expect(historyHandler({}, 1, 10, undefined, { type: 'invalid' })).toMatchObject({
      total: 0,
      items: []
    })
    expect(mocks.getHistory).toHaveBeenCalledTimes(2)
    await expect(thumbnailHandler({}, 'image-1')).resolves.toBe('thumbnail.png')
    expect(mocks.getImageThumbnail).toHaveBeenCalledExactlyOnceWith('image-1')
  })

  it('does not paste when writing fails or automatic paste is disabled', async () => {
    const handler = mocks.handlers.get('clipboard:write-content')!
    const data = { type: 'file', content: '/tmp/file-a.txt' } as const

    mocks.writeContent.mockReturnValue(false)
    await expect(handler({}, data, true)).resolves.toEqual({ success: false })

    mocks.writeContent.mockReturnValue(true)
    await expect(handler({}, data, false)).resolves.toEqual({ success: true })
    expect(mocks.simulatePaste).not.toHaveBeenCalled()
  })
})
