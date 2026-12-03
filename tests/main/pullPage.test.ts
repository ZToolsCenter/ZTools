import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import LmdbDatabase from '../../src/main/core/lmdb/index'
import { applyPullPage } from '../../src/main/core/sync/pullPage'
import { SyncCheckpointStore } from '../../src/main/core/sync/syncCheckpointStore'
import type { PullPage } from '../../src/main/core/sync/types'

vi.mock('electron', () => ({ app: { on: vi.fn() } }))

it('resumes a staged snapshot after process restart and rolls back an invalid page', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paged-lmdb-'))
  let db = new LmdbDatabase({ path: dir })
  try {
    let store = new SyncCheckpointStore(db)
    const change = {
      docId: 'PLUGIN/fixture/item',
      rev: '9-tail',
      seq: 0,
      deleted: false,
      timestamp: 123,
      doc: { _id: 'PLUGIN/fixture/item', value: '有效' },
      revisionHistory: ['9-tail', '8-base']
    }
    const bytes = Buffer.from(JSON.stringify(change))
    const digest = createHash('sha256').update(bytes).digest('hex')
    const page: PullPage = {
      type: 'pull_page',
      epoch: 3,
      seq: 0,
      snapshot: true,
      next: { through: 64, after: 0, epoch: 3, snapshot: true, offset: 19, digest },
      fragment: { digest, offset: 0, data: bytes.subarray(0, 19).toString('base64'), final: false }
    }
    applyPullPage(db, store, store.commitPull(store.load('u', 'd'), 4), 'fixture', page)
    db.close()
    db = new LmdbDatabase({ path: dir })
    store = new SyncCheckpointStore(db)
    const cp = store.load('u', 'd')
    expect(cp.remotePullSeq).toBe(4)
    expect(cp.page?.offset).toBe(19)
    expect(db.get(change.docId)).toBeFalsy()
    const final: PullPage = {
      type: 'pull_page',
      epoch: 3,
      seq: 64,
      snapshot: true,
      fragment: { digest, offset: 19, data: 'Zm9v', final: true }
    }
    expect(() => applyPullPage(db, store, cp, 'fixture', final)).toThrow(/checksum/)
    expect(store.load('u', 'd')).toEqual(cp)
    final.fragment!.data = bytes.subarray(19).toString('base64')
    const result = applyPullPage(db, store, cp, 'fixture', final)
    expect(result.checkpoint.remotePullSeq).toBe(64)
    expect(result.checkpoint.page).toBeUndefined()
    expect(db.get(change.docId)?.value).toBe('有效')
    const other = { ...change, docId: 'PLUGIN/fixture/other', doc: { _id: 'PLUGIN/fixture/other' } }
    expect(() =>
      applyPullPage(db, store, result.checkpoint, 'fixture', {
        ...final,
        fragment: undefined,
        seq: 66,
        changes: [other, { ...other, docId: '' }]
      })
    ).toThrow()
    expect(db.get(other.docId)).toBeFalsy()
    expect(store.load('u', 'd').remotePullSeq).toBe(64)
    expect([
      ...db.getMetaDb().getKeys({ start: '_sync_parts:', end: '_sync_parts;' })
    ]).toHaveLength(0)
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
