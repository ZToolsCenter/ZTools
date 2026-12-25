import { createHash } from 'node:crypto'
import { syncChangeSchema } from '../../../shared/schemas/syncProtocol'
import type LmdbDatabase from '../lmdb/index'
import type { FullChangeEntry, PullPage } from './types'
import { SyncCheckpointStore, type SyncCheckpoint } from './syncCheckpointStore'

/**
 * 删除当前同步目标保存的临时分片。
 * @param db 当前账号数据库。
 * @param scope 当前同步目标的 checkpoint 标识。
 * @returns 无返回值。
 */
export function clearPullFragments(db: LmdbDatabase, scope: string): void {
  const meta = db.getMetaDb()
  const prefix = '_sync_parts:' + scope + ':'
  for (const key of Array.from(meta.getKeys({ start: prefix, end: prefix + '\uffff' })))
    meta.removeSync(key)
}

/**
 * 在账号与设备专属的 LMDB 事务中保存分片、文档和页游标。
 * @param db 当前账号的本地数据库。
 * @param store 同步进度存储。
 * @param checkpoint 上一笔已提交进度。
 * @param scope 包含账号、设备与服务地址的 checkpoint 标识。
 * @param page 服务端本页响应。
 * @returns 提交后的进度和可通知插件的变更。
 * @throws 分片缺失、摘要错误或文档无法应用时回滚整页。
 */
export function applyPullPage(
  db: LmdbDatabase,
  store: SyncCheckpointStore,
  checkpoint: SyncCheckpoint,
  scope: string,
  page: PullPage
): { checkpoint: SyncCheckpoint; changes: FullChangeEntry[] } {
  const meta = db.getMetaDb()
  const prefix = '_sync_parts:' + scope + ':'
  return meta.transactionSync(() => {
    const changes = [...(page.changes || [])]
    const part = page.fragment
    // 服务端的版本树可能在两次请求之间修复。新摘要必须从头组装。
    if (part?.offset === 0 || (!part && checkpoint.page?.digest)) {
      clearPullFragments(db, scope)
    }
    if (part) {
      if (
        part.offset !== 0 &&
        (checkpoint.page?.digest !== part.digest || checkpoint.page.offset !== part.offset)
      ) {
        throw new Error('Unexpected pull fragment offset')
      }
      meta.putSync(prefix + String(part.offset).padStart(16, '0'), part.data)
      if (part.final) {
        let offset = 0
        const buffers: Buffer[] = []
        for (const { key, value } of meta.getRange({ start: prefix, end: prefix + '\uffff' })) {
          if (Number(key.slice(prefix.length)) !== offset) throw new Error('Missing pull fragment')
          const buffer = Buffer.from(value, 'base64')
          buffers.push(buffer)
          offset += buffer.length
        }
        const body = Buffer.concat(buffers)
        if (createHash('sha256').update(body).digest('hex') !== part.digest)
          throw new Error('Pull fragment checksum mismatch')
        // 摘要验证只检查分片完整性，组装后的文档信封仍需校验。
        changes.push(syncChangeSchema.parse(JSON.parse(body.toString('utf8'))))
        clearPullFragments(db, scope)
      } else if (
        page.next?.digest !== part.digest ||
        page.next.offset !== part.offset + Buffer.byteLength(part.data, 'base64')
      ) {
        throw new Error('Invalid pull fragment cursor')
      }
    }
    // 完整快照提交前保留旧序号，随后从快照开始时的序号追增量。
    db.applyRemoteBatch(changes)
    const seq = page.snapshot && page.next ? checkpoint.remotePullSeq : page.seq
    const next = store.commitPull(
      { ...checkpoint, page: page.next },
      seq,
      page.snapshot && !page.next ? { syncEpoch: page.epoch, protocolVersion: 2 } : {}
    )
    return { checkpoint: next, changes }
  })
}
