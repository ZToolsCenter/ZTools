import { beforeEach, describe, expect, it, vi } from 'vitest'

const authMocks = vi.hoisted(() => ({
  loadStoredSyncConfig: vi.fn(),
  refreshStoredSyncTokens: vi.fn(),
  webSocketInstances: [] as any[]
}))

vi.mock('../../src/main/core/sync/syncAuthTokenService', () => ({
  loadStoredSyncConfig: authMocks.loadStoredSyncConfig,
  refreshStoredSyncTokens: authMocks.refreshStoredSyncTokens
}))

vi.mock('ws', () => {
  class MockWebSocket {
    static OPEN = 1
    readyState = MockWebSocket.OPEN
    send = vi.fn()
    private handlers = new Map<string, Array<(...args: any[]) => void>>()
    close = vi.fn(() => {
      this.readyState = 3
      this.emit('close')
    })

    /**
     * 创建可由测试主动触发 open/close 事件的 WebSocket 替身。
     * @param url 客户端准备连接的服务地址。
     * @returns 初始化后的 WebSocket 替身实例。
     */
    constructor(public url: string) {
      authMocks.webSocketInstances.push(this)
    }

    /**
     * 注册 WebSocket 事件监听器。
     * @param event 事件名称。
     * @param handler 事件回调函数。
     * @returns 当前 WebSocket 替身，支持链式调用。
     */
    on(event: string, handler: (...args: any[]) => void): this {
      const handlers = this.handlers.get(event) || []
      handlers.push(handler)
      this.handlers.set(event, handlers)
      return this
    }

    /**
     * 主动触发已注册的 WebSocket 事件。
     * @param event 事件名称。
     * @param args 传递给监听器的参数。
     * @returns 存在监听器时返回 true。
     */
    emit(event: string, ...args: any[]): boolean {
      const handlers = this.handlers.get(event) || []
      for (const handler of handlers) handler(...args)
      return handlers.length > 0
    }
  }

  return { default: MockWebSocket }
})

import { SyncClient } from '../../src/main/core/sync/syncClient'
import { SyncCheckpointStore } from '../../src/main/core/sync/syncCheckpointStore'

describe('SyncClient authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authMocks.webSocketInstances.length = 0
  })

  it('catches refresh failure, leaves authenticating, and does not send stale auth data', async () => {
    const config = {
      enabled: true,
      serverUrl: 'wss://z-tools.top',
      token: 'expired-token',
      refreshToken: 'invalid-refresh-token',
      syncInterval: 30,
      lastSyncTime: 0,
      deviceId: 'device-1',
      username: 'zing'
    }
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    authMocks.refreshStoredSyncTokens.mockResolvedValue({
      status: 'invalid',
      config: { ...config, token: '', refreshToken: '' }
    })
    const client = new SyncClient(createFakeSyncDatabase() as any)
    const errors: string[] = []
    client.on('sync-error', (message) => errors.push(message))

    client.start(config)
    const ws = authMocks.webSocketInstances[0]
    ws.emit('open')

    await vi.waitFor(() => expect(client.getState()).toBe('error'))
    expect(ws.send).not.toHaveBeenCalled()
    expect(ws.close).toHaveBeenCalledTimes(1)
    expect(errors).toContain('登录状态已失效，请重新登录')
    client.stop()
  })

  it('pauses on subscription denial and resumes only the purchased official account', async () => {
    vi.useFakeTimers()
    const config = {
      enabled: true,
      serverUrl: 'wss://z-tools.top',
      token: 'official-token',
      syncInterval: 30,
      lastSyncTime: 0,
      deviceId: 'device-1',
      username: 'subscriber'
    }
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const client = new SyncClient(createFakeSyncDatabase() as any)
    try {
      client.start(config)
      authMocks.webSocketInstances[0].emit('open')
      await vi.advanceTimersByTimeAsync(0)
      expect(authMocks.webSocketInstances[0].send).toHaveBeenCalledWith(
        expect.stringContaining('official-token')
      )
      authMocks.webSocketInstances[0].emit('close', 1008, Buffer.from('SYNC_SUBSCRIPTION_REQUIRED'))
      expect(client.getState()).toBe('subscription-required')
      await vi.advanceTimersByTimeAsync(90_000)
      expect(authMocks.webSocketInstances).toHaveLength(1)
      expect(authMocks.refreshStoredSyncTokens).not.toHaveBeenCalled()

      client.resumeAfterSubscription('other-user')
      expect(authMocks.webSocketInstances).toHaveLength(1)
      client.resumeAfterSubscription('subscriber')
      expect(client.getState()).toBe('connecting')
      expect(authMocks.webSocketInstances).toHaveLength(2)
      authMocks.webSocketInstances[1].emit('open')
      await vi.advanceTimersByTimeAsync(0)
      expect(authMocks.webSocketInstances[1].send).toHaveBeenCalledWith(
        expect.stringContaining('official-token')
      )
    } finally {
      client.stop()
      vi.useRealTimers()
    }
  })

  const config = {
    enabled: true,
    serverUrl: 'wss://z-tools.top',
    token: 'official-token',
    syncInterval: 30,
    lastSyncTime: 0,
    deviceId: 'device-1',
    username: 'zing'
  }

  it('drops later changes while closing after a malformed change and reconnects from the last commit', async () => {
    vi.useFakeTimers()
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const db = createFakeSyncDatabase() as any
    const checkpoints = new SyncCheckpointStore(db)
    const checkpoint = checkpoints.load(config.username, config.deviceId, config.serverUrl)
    checkpoints.commitPull(checkpoint, 10)
    const client = new SyncClient(db)
    try {
      client.start(config)
      const ws = authMocks.webSocketInstances[0]
      ws.emit('open')
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 12 }))
      ws.emit('message', JSON.stringify({ type: 'checkpoint', checkpoint: null }))
      ws.emit('message', JSON.stringify({ type: 'example_extension' }))
      expect(ws.close).not.toHaveBeenCalled()

      const change = {
        seq: 12,
        docId: 'PLUGIN/demo/note',
        rev: '1-a',
        deleted: false,
        timestamp: 1,
        doc: { content: 'demo' }
      }
      // 模拟关闭握手尚未完成，后续帧仍可能先于 close 事件交付。
      ws.close.mockImplementationOnce(() => {
        ws.readyState = 2
      })
      ws.emit('message', JSON.stringify({ type: 'change', change: { ...change, seq: '11' } }))
      ws.emit('message', JSON.stringify({ type: 'change', change }))

      expect(ws.close).toHaveBeenCalledOnce()
      expect(db.applyRemoteChange).not.toHaveBeenCalled()
      expect(
        checkpoints.load(config.username, config.deviceId, config.serverUrl).remotePullSeq
      ).toBe(10)

      ws.emit('close', 1005, Buffer.alloc(0))
      await vi.advanceTimersByTimeAsync(1_250)
      expect(authMocks.webSocketInstances).toHaveLength(2)
      const reconnected = authMocks.webSocketInstances[1]
      reconnected.emit('open')
      await vi.advanceTimersByTimeAsync(0)
      reconnected.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 12 }))
      reconnected.emit('message', JSON.stringify({ type: 'checkpoint', checkpoint: null }))
      expect(reconnected.send).toHaveBeenCalledWith(expect.stringContaining('"since":10'))
    } finally {
      client.stop()
      vi.useRealTimers()
    }
  })

  it('starts pulling after receiving a legacy checkpoint with a string sequence', async () => {
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const db = createFakeSyncDatabase() as any
    const checkpoints = new SyncCheckpointStore(db)
    const checkpoint = checkpoints.load(config.username, config.deviceId, config.serverUrl)
    checkpoints.commitPull(checkpoint, 10)
    const client = new SyncClient(db)
    try {
      client.start(config)
      const ws = authMocks.webSocketInstances[0]
      ws.emit('open')
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalled())
      ws.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 12 }))
      ws.emit(
        'message',
        JSON.stringify({
          type: 'checkpoint',
          checkpoint: { id: 'legacy', lastSeq: '7' }
        })
      )

      expect(ws.close).not.toHaveBeenCalled()
      expect(client.getState()).toBe('pulling')
      expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('"since":7'))
    } finally {
      client.stop()
    }
  })

  it('abandons a legacy pull batch queued before the connection receives an invalid frame', async () => {
    vi.useFakeTimers()
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const db = createFakeSyncDatabase() as any
    const checkpoints = new SyncCheckpointStore(db)
    const checkpoint = checkpoints.load(config.username, config.deviceId, config.serverUrl)
    checkpoints.commitPull(checkpoint, 10)
    const client = new SyncClient(db)
    try {
      client.start(config)
      const ws = authMocks.webSocketInstances[0]
      ws.emit('open')
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 31 }))
      ws.emit('message', JSON.stringify({ type: 'checkpoint', checkpoint: null }))
      const changes = Array.from({ length: 21 }, (_, index) => ({
        seq: 11 + index,
        docId: `PLUGIN/demo/${index}`,
        rev: '1-a',
        deleted: false,
        timestamp: 1,
        doc: { content: index }
      }))
      ws.emit('message', JSON.stringify({ type: 'changes', seq: 31, changes }))
      expect(db.applyRemoteBatch).toHaveBeenCalledOnce()
      // 分批拉取尚未提交前到达的合法实时变更不得提前推进检查点。
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 32,
            docId: 'PLUGIN/demo/live',
            rev: '1-live',
            deleted: false,
            timestamp: 2,
            doc: { content: 'live' }
          }
        })
      )
      expect(db.applyRemoteChange).not.toHaveBeenCalled()
      expect(
        checkpoints.load(config.username, config.deviceId, config.serverUrl).remotePullSeq
      ).toBe(10)

      ws.emit('message', JSON.stringify({ type: 'change', change: {} }))

      await vi.advanceTimersByTimeAsync(1)
      expect(ws.close).toHaveBeenCalledOnce()
      expect(db.applyRemoteBatch).toHaveBeenCalledOnce()
      expect(db.applyRemoteChange).not.toHaveBeenCalled()
      expect(
        checkpoints.load(config.username, config.deviceId, config.serverUrl).remotePullSeq
      ).toBe(10)
    } finally {
      client.stop()
      vi.useRealTimers()
    }
  })

  it('replays real-time changes queued during a legacy pull batch after the full batch commits', async () => {
    vi.useFakeTimers()
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const db = createFakeSyncDatabase() as any
    const checkpoints = new SyncCheckpointStore(db)
    const checkpoint = checkpoints.load(config.username, config.deviceId, config.serverUrl)
    checkpoints.commitPull(checkpoint, 10)
    const client = new SyncClient(db)
    try {
      client.start(config)
      const ws = authMocks.webSocketInstances[0]
      ws.emit('open')
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 31 }))
      ws.emit('message', JSON.stringify({ type: 'checkpoint', checkpoint: null }))
      const changes = Array.from({ length: 21 }, (_, index) => ({
        seq: 11 + index,
        docId: `PLUGIN/demo/${index}`,
        rev: '1-a',
        deleted: false,
        timestamp: 1,
        doc: { content: index }
      }))
      ws.emit('message', JSON.stringify({ type: 'changes', seq: 31, changes }))
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 32,
            docId: 'PLUGIN/demo/live',
            rev: '1-live',
            deleted: false,
            timestamp: 2,
            doc: { content: 'live' }
          }
        })
      )
      expect(db.applyRemoteChange).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(10)
      expect(db.applyRemoteBatch).toHaveBeenCalledTimes(2)
      expect(db.applyRemoteChange).toHaveBeenCalledOnce()
      expect(
        checkpoints.load(config.username, config.deviceId, config.serverUrl).remotePullSeq
      ).toBe(32)
    } finally {
      client.stop()
      vi.useRealTimers()
    }
  })

  it('closes the socket when a pull batch write fails so later real-time changes cannot skip it', async () => {
    vi.useFakeTimers()
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const db = createFakeSyncDatabase() as any
    db.applyRemoteBatch.mockReturnValueOnce(20).mockImplementationOnce(() => {
      throw new Error('LMDB batch write failed')
    })
    const checkpoints = new SyncCheckpointStore(db)
    const checkpoint = checkpoints.load(config.username, config.deviceId, config.serverUrl)
    checkpoints.commitPull(checkpoint, 10)
    const client = new SyncClient(db)
    try {
      client.start(config)
      const ws = authMocks.webSocketInstances[0]
      ws.emit('open')
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 31 }))
      ws.emit('message', JSON.stringify({ type: 'checkpoint', checkpoint: null }))
      const changes = Array.from({ length: 21 }, (_, index) => ({
        seq: 11 + index,
        docId: `PLUGIN/demo/${index}`,
        rev: '1-a',
        deleted: false,
        timestamp: 1,
        doc: { content: index }
      }))
      ws.emit('message', JSON.stringify({ type: 'changes', seq: 31, changes }))
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 32,
            docId: 'PLUGIN/demo/queued',
            rev: '1-q',
            deleted: false,
            timestamp: 2,
            doc: { content: 'queued' }
          }
        })
      )

      await vi.advanceTimersByTimeAsync(1)
      expect(ws.close).toHaveBeenCalledOnce()

      // 第二批失败并关闭连接后，后续到达的 seq 33 不得推进检查点。
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 33,
            docId: 'PLUGIN/demo/later',
            rev: '1-l',
            deleted: false,
            timestamp: 3,
            doc: { content: 'later' }
          }
        })
      )
      expect(db.applyRemoteChange).not.toHaveBeenCalled()
      expect(
        checkpoints.load(config.username, config.deviceId, config.serverUrl).remotePullSeq
      ).toBe(10)
    } finally {
      client.stop()
      vi.useRealTimers()
    }
  })

  it('stops replaying queued changes and closes the socket when a replayed change fails to apply', async () => {
    vi.useFakeTimers()
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const db = createFakeSyncDatabase() as any
    db.applyRemoteChange.mockImplementationOnce(() => {
      throw new Error('LMDB change write failed')
    })
    const checkpoints = new SyncCheckpointStore(db)
    const checkpoint = checkpoints.load(config.username, config.deviceId, config.serverUrl)
    checkpoints.commitPull(checkpoint, 10)
    const client = new SyncClient(db)
    try {
      client.start(config)
      const ws = authMocks.webSocketInstances[0]
      ws.emit('open')
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 31 }))
      ws.emit('message', JSON.stringify({ type: 'checkpoint', checkpoint: null }))
      const changes = Array.from({ length: 21 }, (_, index) => ({
        seq: 11 + index,
        docId: `PLUGIN/demo/${index}`,
        rev: '1-a',
        deleted: false,
        timestamp: 1,
        doc: { content: index }
      }))
      ws.emit('message', JSON.stringify({ type: 'changes', seq: 31, changes }))
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 32,
            docId: 'PLUGIN/demo/fail',
            rev: '1-f',
            deleted: false,
            timestamp: 2,
            doc: { content: 'fail' }
          }
        })
      )
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 33,
            docId: 'PLUGIN/demo/after-fail',
            rev: '1-af',
            deleted: false,
            timestamp: 3,
            doc: { content: 'after-fail' }
          }
        })
      )

      await vi.advanceTimersByTimeAsync(10)
      expect(ws.close).toHaveBeenCalledOnce()
      expect(db.applyRemoteChange).toHaveBeenCalledTimes(1)
      expect(
        checkpoints.load(config.username, config.deviceId, config.serverUrl).remotePullSeq
      ).toBe(31)
    } finally {
      client.stop()
      vi.useRealTimers()
    }
  })

  it('closes the socket when finishPull throws synchronously so later frames cannot skip queued changes', async () => {
    vi.useFakeTimers()
    authMocks.loadStoredSyncConfig.mockResolvedValue(config)
    const db = createFakeSyncDatabase() as any
    const checkpoints = new SyncCheckpointStore(db)
    const checkpoint = checkpoints.load(config.username, config.deviceId, config.serverUrl)
    checkpoints.commitPull(checkpoint, 10)
    const client = new SyncClient(db)
    client.on('pull', () => {
      throw new Error('pull listener failed')
    })
    try {
      client.start(config)
      const ws = authMocks.webSocketInstances[0]
      ws.emit('open')
      await vi.advanceTimersByTimeAsync(0)
      ws.emit('message', JSON.stringify({ type: 'auth_ok', serverSeq: 31 }))
      ws.emit('message', JSON.stringify({ type: 'checkpoint', checkpoint: null }))
      const changes = Array.from({ length: 21 }, (_, index) => ({
        seq: 11 + index,
        docId: `PLUGIN/demo/${index}`,
        rev: '1-a',
        deleted: false,
        timestamp: 1,
        doc: { content: index }
      }))
      ws.emit('message', JSON.stringify({ type: 'changes', seq: 31, changes }))
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 32,
            docId: 'PLUGIN/demo/queued',
            rev: '1-q',
            deleted: false,
            timestamp: 2,
            doc: { content: 'queued' }
          }
        })
      )

      await vi.advanceTimersByTimeAsync(10)
      expect(ws.close).toHaveBeenCalledOnce()

      // finishPull 抛错并关闭连接后，后续到达的 seq 33 不得越过未回放的 seq 32 推进检查点。
      ws.emit(
        'message',
        JSON.stringify({
          type: 'change',
          change: {
            seq: 33,
            docId: 'PLUGIN/demo/later',
            rev: '1-l',
            deleted: false,
            timestamp: 3,
            doc: { content: 'later' }
          }
        })
      )
      expect(db.applyRemoteChange).not.toHaveBeenCalled()
      expect(
        checkpoints.load(config.username, config.deviceId, config.serverUrl).remotePullSeq
      ).toBe(31)
    } finally {
      client.stop()
      vi.useRealTimers()
    }
  })
})

/**
 * 创建满足 SyncClient 构造和启动阶段所需的最小数据库替身。
 * @returns 同步客户端测试使用的数据库对象。
 */
function createFakeSyncDatabase(): Record<string, unknown> {
  const meta = new Map<string, unknown>()
  const metaDb = {
    get: (key: string) => meta.get(key) || null,
    putSync: (key: string, value: unknown) => meta.set(key, value)
  }
  const taskDb = {
    get: () => null,
    putSync: vi.fn(),
    removeSync: vi.fn(),
    getRange: () => []
  }
  return {
    applyRemoteBatch: vi.fn(() => 20),
    applyRemoteChange: vi.fn(),
    getLastSeq: () => 0,
    allDocs: () => [],
    getChangesSince: () => [],
    on: vi.fn(),
    removeListener: vi.fn(),
    getMetaDb: () => metaDb,
    getSyncTaskDb: () => taskDb
  }
}
