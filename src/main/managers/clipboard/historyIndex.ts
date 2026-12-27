import type LmdbDatabase from '../../core/lmdb'
import type { DbDoc } from '../../core/lmdb/types'
import type { ClipboardType } from '../../../shared/ipc/contracts'

export const HISTORY_PREFIX = 'CLIPBOARD/'

interface HistoryEntry {
  id: string
  type: ClipboardType
  timestamp: number
}

/**
 * 按原始内容匹配关键词，长文本在生成摘要之前参与搜索。
 * @param doc 剪贴板文档。
 * @param keyword 已转为小写的查询词。
 * @returns 正文、文件名或预览是否匹配。
 */
function matchesKeyword(doc: DbDoc | null, keyword: string): boolean {
  if (!doc) return false
  if (doc.content?.toLowerCase().includes(keyword)) return true
  if (doc.files) {
    return doc.files.some((file: { name: string }) => file.name.toLowerCase().includes(keyword))
  }
  return !!doc.preview?.toLowerCase().includes(keyword)
}

/** 每个账号的历史按时间倒序排列，内存中只保留定位记录所需的元数据。 */
export class ClipboardHistoryIndex {
  private readonly entries: HistoryEntry[] = []
  private lastQuery?: { type?: ClipboardType; keyword: string; matches: HistoryEntry[] }

  /**
   * 首次访问时从现有文档建立索引，兼容旧版本写入的历史。
   * @param db 当前账号数据库。
   * @returns 当前数据库的剪贴板索引。
   */
  constructor(readonly db: LmdbDatabase) {
    for (const doc of db.iterateDocs(HISTORY_PREFIX)) {
      this.entries.push({
        id: doc._id.slice(HISTORY_PREFIX.length),
        type: doc.type,
        // 缺少有效时间的旧文档排在末尾，避免将它们误判为已过期。
        timestamp: Number.isFinite(doc.timestamp) ? doc.timestamp : Number.NEGATIVE_INFINITY
      })
    }
    this.entries.sort((a, b) => b.timestamp - a.timestamp)
  }

  /**
   * 在写入成功后插入记录，兼容图片异步落盘造成的乱序。
   * @param item 新保存的记录。
   * @returns 无返回值。
   */
  add({ id, type, timestamp }: HistoryEntry): void {
    const position = this.entries.findIndex((entry) => entry.timestamp <= timestamp)
    this.entries.splice(position < 0 ? this.entries.length : position, 0, { id, type, timestamp })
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
    if (index >= 0) this.entries.splice(index, 1)
    this.lastQuery = undefined
  }

  /**
   * 收集已过期记录，在删除期间保留稳定的 ID 快照。
   * @param cutoff 早于该时间的记录过期。
   * @returns 从最旧到最新的过期记录 ID。
   */
  expiredIds(cutoff: number): string[] {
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
