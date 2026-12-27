import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OFFICIAL_SYNC_SERVER_URL } from '../../src/shared/syncServerUrl'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  loadSession: vi.fn(),
  refreshTokens: vi.fn(),
  cacheProfile: vi.fn()
}))

vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle }, shell: {} }))
vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({ default: {}, storageManager: {} }))
vi.mock('../../src/main/api/plugin/device', () => ({
  default: { getDeviceIdPublic: () => 'device' }
}))
vi.mock('../../src/main/core/storage/defaultAccountImportService', () => ({}))
vi.mock('../../src/main/core/activity/heartbeatService', () => ({ default: {} }))
vi.mock('../../src/main/core/officialAIService.js', () => ({ default: {} }))
vi.mock('../../src/main/core/account/userProfileStore', () => ({
  cacheUserProfile: mocks.cacheProfile
}))
vi.mock('../../src/main/core/account/officialAccountService', () => ({
  loadOfficialAccountSession: mocks.loadSession,
  refreshOfficialAccountTokens: mocks.refreshTokens
}))

import { SyncAPI } from '../../src/main/api/renderer/sync'

const session = {
  serverUrl: OFFICIAL_SYNC_SERVER_URL,
  username: 'zing',
  token: 'old-token',
  refreshToken: 'refresh-token'
}

/**
 * 获取设置插件调用的实际 IPC 处理函数。
 * @param channel 测试要调用的 IPC 通道。
 * @returns 以模拟事件和参数执行对应 IPC 的函数。
 * @throws 目标通道未注册时抛出错误。
 */
function handler(channel: string): (...args: unknown[]) => Promise<unknown> {
  const registered = mocks.handle.mock.calls.find(([name]) => name === channel)
  if (!registered) throw new Error(`IPC handler not found: ${channel}`)
  return (...args) => registered[1]({}, ...args)
}

describe('official sync IPC refresh', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('ZTOOLS_E2E', '0')
    vi.stubGlobal('fetch', fetchMock)
    mocks.loadSession.mockResolvedValue(session)
    const api = new SyncAPI()
    api['setupIPC']()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('retries a purchase once with the same body and keeps the payment error shape', async () => {
    const purchase = { uid: 'zing', planId: 'monthly', requestKey: 'same-request-key' }
    mocks.refreshTokens.mockResolvedValue({
      status: 'refreshed',
      session: { ...session, token: 'fresh-token' }
    })
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: 'expired' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: '订单已处理' }, { status: 409 }))

    await expect(handler('sync:purchase-official-subscription')(purchase)).resolves.toEqual({
      success: false,
      definitive: true,
      error: '订单已处理'
    })

    expect(mocks.refreshTokens).toHaveBeenCalledExactlyOnceWith('refresh-token')
    const [[url, first], [retryUrl, retry]] = fetchMock.mock.calls
    expect(retryUrl).toBe(url)
    expect(first?.method).toBe('POST')
    expect(new Headers(first?.headers).get('authorization')).toBe('Bearer old-token')
    expect(new Headers(retry?.headers).get('authorization')).toBe('Bearer fresh-token')
    expect(JSON.parse(String(first?.body))).toEqual({
      planId: 'monthly',
      requestKey: 'same-request-key'
    })
    expect(retry?.body).toBe(first?.body)
    expect(retry?.signal).not.toBe(first?.signal)
  })

  it('preserves the first error response when the refreshed session belongs to another account', async () => {
    mocks.refreshTokens.mockResolvedValue({
      status: 'reused',
      session: { ...session, username: 'other', token: 'other-token' }
    })
    fetchMock.mockResolvedValueOnce(Response.json({ error: '会话无效' }, { status: 401 }))

    await expect(handler('sync:get-account-profile')()).resolves.toEqual({
      success: false,
      error: '会话无效'
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(mocks.cacheProfile).not.toHaveBeenCalled()
  })

  it('replaces the current account profile after a successful authenticated retry', async () => {
    const profile = { nickname: 'Zing', linuxDoUsername: 'forum-user' }
    mocks.refreshTokens.mockResolvedValue({
      status: 'reused',
      session: { ...session, token: 'rotated-token' }
    })
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: 'expired' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json(profile))

    await expect(handler('sync:get-account-profile')()).resolves.toEqual({ success: true, profile })
    expect(mocks.cacheProfile).toHaveBeenCalledExactlyOnceWith(profile, 'zing', { replace: true })
  })

  it('does not refresh again when the replay also returns 401', async () => {
    mocks.refreshTokens.mockResolvedValue({
      status: 'refreshed',
      session: { ...session, token: 'fresh-token' }
    })
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: 'expired' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: 'new token rejected' }, { status: 401 }))

    await expect(handler('sync:get-account-stats')()).resolves.toEqual({
      success: false,
      error: 'new token rejected'
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mocks.refreshTokens).toHaveBeenCalledOnce()
  })

  it('caches the confirmed balance returned by a promotion verification', async () => {
    const data = { verified: true, zCoinBalance: 12 }
    fetchMock.mockResolvedValueOnce(Response.json(data))

    await expect(
      handler('sync:verify-quark-promotion')({ uid: 'zing', id: 1, verificationCode: 'code' })
    ).resolves.toEqual({ success: true, data })

    expect(mocks.cacheProfile).toHaveBeenCalledExactlyOnceWith({ zCoinBalance: 12 }, 'zing')
    expect(mocks.refreshTokens).not.toHaveBeenCalled()
  })

  it('loads the authoritative profile when an HTTP bind response omits the LINUX DO username', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ uid: 'zing', linuxDoUsername: 'forum-user' }))

    await expect(
      handler('sync:linuxdo-auth')({
        action: 'bind',
        bindFor: 'zing',
        sessionId: 'session',
        pollToken: 'poll'
      })
    ).resolves.toEqual({ success: true })

    await vi.waitFor(() => {
      expect(mocks.cacheProfile).toHaveBeenCalledExactlyOnceWith(
        { linuxDoUsername: 'forum-user' },
        'zing'
      )
    })
  })
})
