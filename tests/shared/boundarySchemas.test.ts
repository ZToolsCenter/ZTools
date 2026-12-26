import { describe, expect, it } from 'vitest'
import { httpServiceConfigSchema, jsonRpcRequestSchema } from '../../src/shared/schemas/httpMcp'
import { scheduledTaskDraftSchema } from '../../src/shared/schemas/scheduledTask'
import { syncServerMessageSchema } from '../../src/shared/schemas/syncProtocol'

describe('HTTP 和 MCP 边界', () => {
  const config = { enabled: true, port: 36578, apiKey: 'abc-123' }

  it('接受标准配置与 JSON-RPC 通知', () => {
    expect(httpServiceConfigSchema.parse(config)).toEqual(config)
    expect(httpServiceConfigSchema.safeParse({ ...config, port: 0 }).success).toBe(true)
    const notification = { jsonrpc: '2.0', method: 'notifications/initialized' }
    expect(jsonRpcRequestSchema.parse(notification)).toEqual(notification)
  })

  it.each([{ enabled: 'true' }, { port: -1 }, { port: 65536 }, { port: 1.5 }, { apiKey: '' }])(
    '拒绝无效配置 %j',
    (patch) =>
      expect(httpServiceConfigSchema.safeParse({ ...config, ...patch }).success).toBe(false)
  )

  it.each([
    { jsonrpc: '1.0', method: 'ping' },
    { jsonrpc: '2.0', method: '' },
    { jsonrpc: '2.0', method: 'ping', id: {} },
    { jsonrpc: '2.0', method: 'ping', params: 'not an object' }
  ])('拒绝无效 JSON-RPC 请求 %j', (request) => {
    expect(jsonRpcRequestSchema.safeParse(request).success).toBe(false)
  })
})

describe('定时任务边界', () => {
  const draft = { target: ' Demo/Run ', name: ' Test ', enabled: true, catchUp: false }

  it.each([
    { kind: 'daily', time: '09:00' },
    { kind: 'weekly', days: [0, 6], time: '09:00' },
    { kind: 'interval', minutes: 60 },
    { kind: 'once', at: 1770000000000 },
    { kind: 'cron', expression: '0 9 * * 1-5' }
  ])('接受有效规则 %j', (schedule) => {
    expect(scheduledTaskDraftSchema.parse({ ...draft, schedule })).toMatchObject({
      target: 'Demo/Run',
      name: 'Test',
      schedule
    })
  })

  it.each([
    { kind: 'daily', time: '24:00' },
    { kind: 'weekly', days: [], time: '09:00' },
    { kind: 'weekly', days: [7], time: '09:00' },
    { kind: 'interval', minutes: 525601 },
    { kind: 'once', at: NaN },
    { kind: 'cron', expression: '70 9 * * *' },
    { kind: 'cron', expression: '0 9 * * *', startAt: 10, endAt: 5 },
    { kind: 'unknown' }
  ])('拒绝无效规则 %j', (schedule) => {
    expect(scheduledTaskDraftSchema.safeParse({ ...draft, schedule }).success).toBe(false)
  })
})

describe('同步消息边界', () => {
  const change = {
    seq: 1,
    docId: 'PLUGIN/demo/note',
    rev: '1-a',
    deleted: false,
    timestamp: 1,
    doc: { _id: 'PLUGIN/demo/note', nested: { body: '内容' } }
  }

  it('保留文档内容并接受空检查点', () => {
    expect(syncServerMessageSchema.parse({ type: 'change', change })).toEqual({
      type: 'change',
      change
    })
    const reply = { type: 'checkpoint', checkpoint: null }
    expect(syncServerMessageSchema.parse(reply)).toEqual(reply)
  })

  it('仅将旧检查点的序号字符串规范化为整数', () => {
    expect(
      syncServerMessageSchema.parse({
        type: 'checkpoint',
        checkpoint: { id: 'device', lastSeq: '7', remotePullSeq: '8', localPushSeq: '9' }
      })
    ).toEqual({
      type: 'checkpoint',
      checkpoint: { id: 'device', lastSeq: 7, remotePullSeq: 8, localPushSeq: 9 }
    })
  })

  it.each(['-1', '1.5', '1e2', ' 7 ', '', '7\n', '9007199254740992'])(
    '拒绝无效的旧检查点序号 %j',
    (value) => {
      for (const field of ['lastSeq', 'remotePullSeq', 'localPushSeq']) {
        expect(
          syncServerMessageSchema.safeParse({
            type: 'checkpoint',
            checkpoint: { id: 'device', [field]: value }
          }).success
        ).toBe(false)
      }
    }
  )

  it.each([
    null,
    { type: 'unrecognized' },
    { type: 'auth_ok', serverSeq: '1' },
    { type: 'checkpoint', checkpoint: { id: 'device', syncEpoch: '7' } },
    { type: 'change', change: { ...change, seq: '7' } },
    { type: 'changes', seq: 0, changes: [{ ...change, deleted: 'false' }] },
    { type: 'pull_page', epoch: 0, seq: 0, snapshot: true, fragment: { offset: -1 } }
  ])('拒绝畸形消息 %j', (message) => {
    expect(syncServerMessageSchema.safeParse(message).success).toBe(false)
  })
})
