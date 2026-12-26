import { once } from 'node:events'
import { createServer } from 'node:net'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0' } }))
vi.mock('../../src/main/managers/windowManager', () => ({ default: {} }))
vi.mock('../../src/main/api/plugin/tools', () => ({ default: {} }))
vi.mock('../../src/main/api/shared/database', () => ({ default: { dbPut: vi.fn() } }))
vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({ default: {} }))

import httpServer from '../../src/main/core/httpServer'
import mcpServer from '../../src/main/core/mcpServer'
import databaseAPI from '../../src/main/api/shared/database'

describe.each([
  { name: 'HTTP', service: httpServer, host: '127.0.0.1' },
  { name: 'MCP', service: mcpServer, host: '0.0.0.0' }
])('$name 服务监听', ({ service, host }) => {
  it('端口占用时启动失败，释放端口后可以重试', async () => {
    const blocker = createServer().listen(0, host)

    try {
      await once(blocker, 'listening')
      const address = blocker.address()
      if (!address || typeof address === 'string') throw new Error('无法获取测试端口')
      await service.saveConfig({ port: address.port })

      await expect(service.start()).rejects.toMatchObject({ code: 'EADDRINUSE' })
      expect(service.isRunning()).toBe(false)

      await once(blocker.close(), 'close')
      await service.start()
      expect(service.isRunning()).toBe(true)
    } finally {
      service.stop()
      if (blocker.listening) await once(blocker.close(), 'close')
    }
  })

  it('启动期间停止服务时及时结束等待', async () => {
    await service.saveConfig({ port: 0 })
    const started = service.start()
    service.stop()

    await expect(started).rejects.toBeInstanceOf(Error)
    expect(service.isRunning()).toBe(false)
  })

  it.each([{ error: true }, { ok: false }])(
    '持久化返回 %j 时拒绝且保留原内存配置',
    async (result) => {
      const original = await service.saveConfig({ port: 0, apiKey: 'old-key' })
      vi.mocked(databaseAPI.dbPut).mockReturnValueOnce({ ...result, message: 'LMDB write failed' })

      await expect(service.saveConfig({ port: 36578, apiKey: 'new-key' })).rejects.toThrow(
        'LMDB write failed'
      )
      expect(service.getConfig()).toEqual(original)
    }
  )
})
