import {
  MARKET_INSTALL_HISTORY_PREFIX,
  type MarketInstallRecord
} from '../../../shared/marketInstallHistory'
import { storageManager } from './storageManager'
import type LmdbDatabase from '../lmdb'
import type { DbDoc } from '../lmdb/types'

/**
 * 读取一个插件的旧格式和跨设备历史文档。
 * @param account 当前账号数据库。
 * @param name 插件名称。
 * @returns 与该插件对应的安装记录。
 */
function getPluginHistoryDocs(account: LmdbDatabase, name: string): DbDoc[] {
  const key = MARKET_INSTALL_HISTORY_PREFIX + name
  return [account.get(key), ...account.allDocs(key + '/')].filter(
    (doc): doc is DbDoc =>
      doc?.data?.name === name && Number.isFinite(Date.parse(doc.data.installedAt))
  )
}

/**
 * 为插件保存首次市场安装或手动合并的快照。
 * @param account 发起安装的账号数据库。
 * @param record 本次安装的市场元数据。
 * @returns 写入新记录时为 true。
 * @throws 账号库写入失败时抛出错误。
 */
export function saveFirstMarketInstall(
  account: LmdbDatabase,
  record: MarketInstallRecord
): boolean {
  const key = MARKET_INSTALL_HISTORY_PREFIX + record.name
  const merging = record.source === 'local-merge'
  // 兼容旧键；合并只补缺失项，真实市场安装可以为只有合并记录的插件建立首次安装历史。
  const existing = getPluginHistoryDocs(account, record.name).some(
    ({ data }) => merging || data.source !== 'local-merge'
  )
  if (existing) return false

  // 离线设备可能各自首次安装。同一插件的不同时间使用独立文档，同步时不会互相覆盖。
  const id = key + (merging ? '/local-merge/' : '/') + record.installedAt
  const result = account.put({ _id: id, data: record })
  if (!result.ok) throw new Error(result.message || '保存安装记录失败')
  return true
}

/**
 * 删除当前账号中一个插件的所有安装记录。
 * @param account 要删除记录的账号库。
 * @param name 插件名称。
 * @returns 有可删除的安装记录且已删除时为 true。
 * @throws 删除文档失败时抛出错误。
 */
export function deleteMarketInstallRecords(account: LmdbDatabase, name: string): boolean {
  const records = getPluginHistoryDocs(account, name)
  // 每条历史都是独立文档，沿用数据库的删除和同步机制。
  for (const doc of records) {
    const result = account.removeAndResolve(doc)
    if (!result.ok) throw new Error(result.message || '删除安装记录失败')
  }
  return records.length > 0
}

/**
 * 在安装开始时绑定账号库，避免下载期间切换账号后将记录写给另一位用户。
 * @returns 在安装成功后写入该次安装记录的回调。
 */
export function bindMarketInstallHistory(): (record: MarketInstallRecord) => void {
  const account = storageManager.getAccountDb()
  /**
   * 将首次安装写入发起下载的账号库。
   * @param record 本次成功安装的市场元数据。
   * @returns 无返回值。
   * @throws 账号库已切换或历史写入失败时抛出错误。
   */
  return (record) => {
    // 账号切换会关闭旧库，此时中止写入并由安装器报告警告。
    if (account !== storageManager.getAccountDb()) throw new Error('安装期间账号已切换')
    saveFirstMarketInstall(account, record)
  }
}

/**
 * 按插件合并各设备同步的首次安装记录。
 * @param account 要读取的账号库，默认为当前账号。
 * @returns 每个插件优先取最早的市场安装记录，结果按时间从新到旧排列。
 */
export function getMarketInstallHistory(
  account = storageManager.getAccountDb()
): MarketInstallRecord[] {
  const earliest = new Map<string, MarketInstallRecord>()
  for (const doc of account.allDocs(MARKET_INSTALL_HISTORY_PREFIX)) {
    const record = doc.data
    if (typeof record?.name !== 'string' || !Number.isFinite(Date.parse(record.installedAt)))
      continue
    // 优先采用成功安装的记录，同来源的跨设备记录则取最早时间。
    const previous = earliest.get(record.name)
    if (
      !previous ||
      (previous.source === 'local-merge' && record.source !== 'local-merge') ||
      (previous.source === record.source &&
        ((previous.localInstallTimeUnknown && !record.localInstallTimeUnknown) ||
          (previous.localInstallTimeUnknown === record.localInstallTimeUnknown &&
            Date.parse(record.installedAt) < Date.parse(previous.installedAt))))
    ) {
      earliest.set(record.name, record)
    }
  }
  return [...earliest.values()].sort(
    (a, b) => Date.parse(b.installedAt) - Date.parse(a.installedAt)
  )
}
