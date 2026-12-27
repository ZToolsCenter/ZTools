import { beforeEach, describe, expect, it, vi } from 'vitest'

const { lmdbGet, lmdbPut } = vi.hoisted(() => ({
  lmdbGet: vi.fn(),
  lmdbPut: vi.fn()
}))

vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({
  default: {
    get: lmdbGet,
    put: lmdbPut
  }
}))

import { cacheUserProfile, getCurrentUserInfo } from '../../src/main/core/account/userProfileStore'

describe('user profile store', () => {
  beforeEach(() => {
    lmdbGet.mockReset()
    lmdbPut.mockReset()
  })

  it('returns null when no official ZTools account is logged in', () => {
    lmdbGet.mockReturnValueOnce(null)

    expect(getCurrentUserInfo()).toBeNull()
  })

  it('does not expose custom sync-server credentials as a ZTools user', () => {
    lmdbGet.mockReturnValueOnce({
      data: {
        token: 'secret',
        username: 'custom-user',
        serverUrl: 'wss://sync.example.com'
      }
    })

    expect(getCurrentUserInfo()).toBeNull()
  })

  it('returns cached public profile fields for the logged-in user', () => {
    lmdbGet
      .mockReturnValueOnce({
        data: {
          token: 'secret',
          username: 'zing',
          serverUrl: 'wss://z-tools.top'
        }
      })
      .mockReturnValueOnce({
        data: {
          uid: 'zing',
          nickname: 'Zing Zhang',
          avatarUrl: 'https://z-tools.top/avatar/zing.png'
        }
      })

    expect(getCurrentUserInfo()).toEqual({
      avatar: 'https://z-tools.top/avatar/zing.png',
      nickname: 'Zing Zhang',
      uid: 'zing'
    })
    expect(lmdbGet).toHaveBeenNthCalledWith(2, 'ZTOOLS/account-profile-cache:zing')
  })

  it('returns a complete fallback profile while the remote profile is not cached', () => {
    lmdbGet
      .mockReturnValueOnce({
        data: {
          token: 'secret',
          username: 'new-user',
          serverUrl: 'wss://z-tools.top'
        }
      })
      .mockReturnValueOnce(null)

    expect(getCurrentUserInfo()).toEqual({
      avatar: '',
      nickname: 'new-user',
      uid: 'new-user'
    })
  })

  it('updates the device-level profile cache while preserving its revision', () => {
    lmdbGet.mockReturnValueOnce({ _rev: '3-existing' })

    cacheUserProfile({
      uid: 'zing',
      nickname: 'New nickname',
      avatarUrl: 'https://z-tools.top/avatar/new.png',
      zCoinBalance: 25,
      linuxDoUsername: 'forum-user'
    })

    expect(lmdbPut).toHaveBeenCalledWith({
      _id: 'ZTOOLS/account-profile-cache:zing',
      _rev: '3-existing',
      data: {
        uid: 'zing',
        nickname: 'New nickname',
        avatarUrl: 'https://z-tools.top/avatar/new.png',
        zCoinBalance: 25,
        linuxDoUsername: 'forum-user',
        updatedAt: expect.any(Number)
      }
    })
  })

  it('merges a partial update into the originating account cache', () => {
    lmdbGet.mockReturnValueOnce({
      _rev: '4-existing',
      data: {
        uid: 'zing',
        nickname: 'Zing',
        avatarUrl: '',
        zCoinBalance: 5,
        linuxDoUsername: 'forum-user'
      }
    })

    cacheUserProfile({ zCoinBalance: 12 }, 'zing')
    cacheUserProfile({ uid: 'other', nickname: 'Other' }, 'zing')

    expect(lmdbPut).toHaveBeenCalledOnce()
    expect(lmdbPut).toHaveBeenCalledWith({
      _id: 'ZTOOLS/account-profile-cache:zing',
      _rev: '4-existing',
      data: {
        uid: 'zing',
        nickname: 'Zing',
        avatarUrl: '',
        zCoinBalance: 12,
        linuxDoUsername: 'forum-user',
        updatedAt: expect.any(Number)
      }
    })
  })

  it('replaces a full profile and clears cached fields missing from the response', () => {
    lmdbGet.mockReturnValueOnce({
      _rev: '5-existing',
      data: {
        uid: 'zing',
        nickname: 'Zing',
        avatarUrl: 'https://z-tools.top/avatar/old.png',
        zCoinBalance: 5,
        linuxDoUsername: 'forum-user'
      }
    })

    cacheUserProfile({ nickname: 'Renamed' }, 'zing', { replace: true })

    expect(lmdbPut).toHaveBeenCalledOnce()
    expect(lmdbPut).toHaveBeenCalledWith({
      _id: 'ZTOOLS/account-profile-cache:zing',
      _rev: '5-existing',
      data: {
        uid: 'zing',
        nickname: 'Renamed',
        avatarUrl: '',
        zCoinBalance: null,
        linuxDoUsername: '',
        updatedAt: expect.any(Number)
      }
    })
  })
})
