import type LmdbDatabase from '../../core/lmdb'
import type { DbDoc } from '../../core/lmdb/types'
import type { ClipboardType } from '../../../shared/ipc/contracts'

export const HISTORY_PREFIX = 'CLIPBOARD/'

interface HistoryEntry {
  id: string
  type: ClipboardType
  timestamp: number
  hash?: string
}

/**
 * 按原始内容匹配关键词，长文本在生成摘要之前参与搜索。
 * @param doc 剪贴板文档。
 * @param keyword 已转为小写的查询词。
 * @returns 正文、文件名或预览是否匹配。
 */
function matchesKeyword(doc: DbDoc | null, keyword: string): boolean {
  // 旧文档中可能混有非字符串字段，单条异常不应中断整页搜索。
  if (!doc) return false
  if (typeof doc.content === 'string' && doc.content.toLowerCase().includes(keyword)) return true
  if (Array.isArray(doc.files)) {
    return doc.files.some(
      (file) => typeof file?.name === 'string' && file.name.toLowerCase().includes(keyword)
    )
  }
  return typeof doc.preview === 'string' && doc.preview.toLowerCase().includes(keyword)
}

/** 每个账号的历史按时间倒序排列，内存中只保留定位记录所需的元数据。 */
export class ClipboardHistoryIndex {
  private readonly entries: HistoryEntry[] = []
  private readonly idsByHash = new Map<string, Set<string>>()
  private lastQuery?: { type?: ClipboardType; keyword: string; matches: HistoryEntry[] }

  /**
   * 首次访问时从现有文档建立索引，兼容旧版本写入的历史。
   * @param db 当前账号数据库。
   * @returns 当前数据库的剪贴板索引。
   */
  constructor(readonly db: LmdbDatabase) {
    // 单条损坏的文档不能阻止其他历史加载，也不能参与后续删除。
    for (const doc of db.iterateDocs(HISTORY_PREFIX)) {
      if (typeof doc?._id !== 'string' || !doc._id.startsWith(HISTORY_PREFIX)) continue
      const id = doc._id.slice(HISTORY_PREFIX.length)
      if (!id) continue
      const hash = typeof doc.hash === 'string' && doc.hash ? doc.hash : undefined
      this.entries.push({
        id,
        type: doc.type,
        hash,
        // 缺失、非正或非有限的时间无法判断过期，保留在末尾供用户处理。
        timestamp: Number.isFinite(doc.timestamp) && doc.timestamp > 0 ? doc.timestamp : -Infinity
      })
      if (hash) this.indexHash(hash, id)
    }
    this.entries.sort((a, b) => b.timestamp - a.timestamp)
  }

  /**
   * 取最新记录的哈希，避免跳过无哈希的最新记录而误用更早的值。
   * @returns 最新记录的哈希，无可靠记录时为 null。
   */
  get latestHash(): string | null {
    const latest = this.entries[0]
    return latest && Number.isFinite(latest.timestamp) ? (latest.hash ?? null) : null
  }

  /**
   * 登记同一内容的所有历史 ID，兼容升级前存在多份副本的情况。
   * @param hash 记录内容哈希。
   * @param id 记录 ID。
   * @returns 无返回值。
   */
  private indexHash(hash: string, id: string): void {
    const ids = this.idsByHash.get(hash)
    if (ids) ids.add(id)
    else this.idsByHash.set(hash, new Set([id]))
  }

  /**
   * 在插入新记录前取得旧副本的稳定快照。
   * @param hash 待写入内容的哈希。
   * @returns 同哈希的已有记录 ID。
   */
  idsForHash(hash: string): string[] {
    return Array.from(this.idsByHash.get(hash) ?? [])
  }

  /**
   * 在写入成功后插入记录，兼容图片异步落盘造成的乱序。
   * @param item 新保存的记录。
   * @returns 无返回值。
   */
  add({ id, type, timestamp, hash }: HistoryEntry): void {
    // 仅保存索引字段，避免长期持有剪贴板正文或图片数据。
    const position = this.entries.findIndex((entry) => entry.timestamp <= timestamp)
    this.entries.splice(position < 0 ? this.entries.length : position, 0, {
      id,
      type,
      timestamp,
      hash
    })
    if (hash) this.indexHash(hash, id)
    this.lastQuery = undefined
  }

  /**
   * 删除、过期清理与历史写回共用此入口。
   * @param id 已从数据库移除的记录 ID。
   * @returns 无返回值。
   */
  remove(id: string): void {
    // 清理过期记录时从最旧的一端开始，避免每次删除都扫描整个列表。
    const index = this.entries.findLastIndex((entry) => entry.id === id)
    if (index < 0) return
    const [{ hash }] = this.entries.splice(index, 1)
    // 保留尚未删除的同哈希副本，供下次保存时重试清理。
    if (hash) {
      const ids = this.idsByHash.get(hash)
      ids?.delete(id)
      if (!ids?.size) this.idsByHash.delete(hash)
    }
    this.lastQuery = undefined
  }

  /**
   * 收集已过期记录，在删除期间保留稳定的 ID 快照。
   * @param cutoff 早于该时间的记录过期。
   * @returns 从最旧到最新的过期记录 ID。
   */
  expiredIds(cutoff: number): string[] {
    // 非有限截止时间会让比较失效，禁止据此批量删除历史。
    if (!Number.isFinite(cutoff) || cutoff <= 0) return []
    const ids: string[] = []
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]
      if (!Number.isFinite(entry.timestamp)) continue
      if (entry.timestamp >= cutoff) break
      ids.push(entry.id)
    }
    return ids
  }

  /**
   * 先按类型缩小范围，再查询全文。缓存最近一次匹配的索引项供连续翻页复用。
   * @param type 限定的剪贴板类型，省略时查询所有类型。
   * @param filter 搜索关键词。
   * @returns 所有匹配记录的元数据，按时间倒序排列。
   */
  query(type?: ClipboardType, filter?: string): readonly HistoryEntry[] {
    if (!type && !filter) return this.entries
    const keyword = filter?.toLowerCase() ?? ''
    if (this.lastQuery && this.lastQuery.type === type && this.lastQuery.keyword === keyword) {
      return this.lastQuery.matches
    }

    const matches = this.entries.filter((entry) => {
      if (type && entry.type !== type) return false
      return !keyword || matchesKeyword(this.db.get(HISTORY_PREFIX + entry.id), keyword)
    })
    this.lastQuery = { type, keyword, matches }
    return matches
  }
}
