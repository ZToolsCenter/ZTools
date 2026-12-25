/**
 * 数据库文档接口（完全兼容 UTools）
 */
export interface DbDoc {
  _id: string
  _rev?: string
  _lastModified?: number // 最后修改时间戳（毫秒），用于冲突解决

  [key: string]: any
}

export interface SyncMeta {
  _rev: string
  _winningRev?: string
  _lastModified?: number
  _deleted?: boolean
  _hasConflicts?: boolean
  _conflictCount?: number
}

/**
 * 持久化的附件元数据。
 */
export interface AttachmentMetadata {
  type: string
  length: number
  md5: string
  digest?: string
  name?: string
  revpos?: number
}

export interface RevisionRecord {
  docId: string
  rev: string
  parentRev?: string | null
  deleted: boolean
  timestamp: number
  doc: DbDoc | null
  isLeaf?: boolean
}

/**
 * 数据库操作结果接口（完全兼容 UTools）
 */
export interface DbResult {
  id: string
  rev?: string
  ok?: boolean
  error?: boolean
  name?: string
  message?: string
}

/**
 * LMDB 配置接口
 */
export interface LmdbConfig {
  path: string
  mapSize?: number // 数据库最大大小（字节），默认 2GB
  maxDbs?: number // 最大数据库数量，默认 3
}

/**
 * LMDB 环境接口
 */
export interface LmdbEnv {
  openDB(options: { name: string }): LmdbDatabase
  transactionSync<T>(callback: () => T): T
  close(): void
}

/**
 * LMDB 数据库接口
 */
export interface LmdbDatabase {
  get(key: string): any
  putSync(key: string, value: any): void
  removeSync(key: string): boolean
  getRange(options: { start?: string; end?: string }): Iterable<{ key: string; value: any }>
}

/**
 * 变更日志条目
 */
export interface ChangeEntry {
  seq: number
  docId: string
  rev: string
  parentRev?: string | null
  deleted: boolean
  timestamp: number
  winnerRev?: string
  isWinner?: boolean
  resolution?: { retireOtherLeaves?: boolean }
}
