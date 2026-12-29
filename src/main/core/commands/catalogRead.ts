import type {
  CatalogCommand,
  Command,
  CommandCatalog,
  CommandHomeState
} from '../../../shared/commandService'
import { isLegacyEmptyRecycleBinUri, LEGACY_EMPTY_RECYCLE_BIN_URI } from '../trashConstants'
import { legacyTrashSetting } from './windowsCommandCompat'
import { findLegacyWindowsSetting } from '../systemSettings/windowsSettings'
import { exactTargetCommands, type FeatureCatalog, type FeatureCmd } from './catalog'

export type CommandCatalogListing = Pick<CommandCatalog, 'canonical' | 'plugins'>
type HomeCommands = Pick<CommandHomeState, 'history' | 'pinned' | 'superPanelPinned'>

export interface CatalogReadOperations {
  listing: { input: { type: 'listing' }; output: CommandCatalogListing }
  home: { input: { type: 'home'; records: HomeCommands }; output: HomeCommands }
  resolve: {
    input: { type: 'resolve'; selected: Command; allowFeatureFallback: boolean }
    output: CatalogCommand | undefined
  }
  candidates: { input: { type: 'candidates'; target: string }; output: CatalogCommand[] }
}

export type CatalogReadInput = CatalogReadOperations[keyof CatalogReadOperations]['input']
export type CatalogReadResult<T extends CatalogReadInput> =
  CatalogReadOperations[T['type']]['output']

interface CatalogLookupIndex {
  home: Map<string, FeatureCmd>
  disabledSettings: Set<string>
  disabledTrashPath?: string
  resolve?: Map<string, FeatureCmd>
}

const lookupIndexes = new WeakMap<FeatureCatalog, CatalogLookupIndex>()

/**
 * 按主进程需要的范围读取 Worker 内已发布的目录。
 * @param catalog 当前已建立索引的目录
 * @param operation 请求的目录视图或查找条件
 * @returns 对应视图或命中的指令
 */
export function readCommandCatalog<T extends CatalogReadInput>(
  catalog: FeatureCatalog,
  operation: T
): CatalogReadOperations[T['type']]['output']
/**
 * 派发已发布目录的读取操作，主页和执行解析复用查找表。
 * @param catalog 当前目录。
 * @param operation 请求的视图或查找条件。
 * @returns 对应视图或命中的指令。
 */
export function readCommandCatalog(
  catalog: FeatureCatalog,
  operation: CatalogReadInput
): CatalogReadResult<CatalogReadInput> {
  switch (operation.type) {
    case 'listing':
      return { canonical: catalog.canonical.map((item) => item.expand()), plugins: catalog.plugins }
    case 'home': {
      const { history, pinned, superPanelPinned } = operation.records
      // 空主页无需为目录构造候选数组。
      if (!history.length && !pinned.length && !superPanelPinned.length) return operation.records
      return restoreHomeCommands(catalog, operation.records)
    }
    case 'resolve': {
      const { selected, allowFeatureFallback } = operation
      const index = getLookupIndex(catalog)
      // 旧规则 ID 仍指向合并前的任务，必须在按功能回退前重新绑定。
      const legacy = resolveLegacySetting(catalog, index, selected)
      if (legacy !== undefined) return legacy?.expand()
      const available = (index.resolve ??= buildResolveIndex(catalog))
      const feature = [selected.path, selected.featureCode || '']
      // 旧面板可能将缺省功能代码保存为空字符串，匹配时使用同一身份。
      const exact = available.get(
        JSON.stringify(
          selected.ruleId
            ? ['rule-name', selected.ruleId, selected.name]
            : ['feature-name', ...feature, selected.name]
        )
      )
      return (
        exact ||
        (selected.ruleId
          ? available.get(JSON.stringify(['feature-rule', ...feature, selected.ruleId]))
          : undefined) ||
        (allowFeatureFallback && !isDisabledSetting(index, selected)
          ? available.get(JSON.stringify(['feature', ...feature]))
          : undefined)
      )?.expand()
    }
    case 'candidates': {
      return exactTargetCommands(catalog, operation.target).map((item) => item.expand())
    }
  }
}

/**
 * 用完整旧身份解析设置，禁止禁用的中文回收站记录回退到同功能英文指令。
 * @param catalog 当前目录的兼容索引。
 * @param index 包含可用静态设置的查找表。
 * @param record 持久化或待执行的指令。
 * @returns 可用目标，已失效时返回 null，非旧设置返回 undefined。
 */
function resolveLegacySetting(
  catalog: FeatureCatalog,
  index: CatalogLookupIndex,
  record: Command
): FeatureCmd | null | undefined {
  // 中文入口禁用后只接受仍然可用的精确名称，旧别名不能按功能回退到英文。
  if (
    index.disabledTrashPath &&
    ((record.type === 'direct' && isLegacyEmptyRecycleBinUri(record.path || '')) ||
      (record.type === 'plugin' &&
        record.featureCode === 'empty-recycle-bin' &&
        (record.pluginName === 'system' || record.path === index.disabledTrashPath)))
  ) {
    const key = ['plugin', 'system', false, 'empty-recycle-bin', record.name]
    if (!index.home.has(JSON.stringify(key))) return null
  }
  if (record.type !== 'direct' || (record.subType && record.subType !== 'system-setting'))
    return undefined
  // 本机索引的精确旧身份优先于静态表。禁用后不允许改用同页的其他任务。
  const alias = catalog.legacySettings.get(JSON.stringify([record.path, record.name]))
  if (alias) return alias.disabled ? null : alias
  const setting = findLegacyWindowsSetting(record.path, record.name)
  if (!setting) return undefined
  return index.home.get(JSON.stringify(['path', setting.uri, setting.name])) ?? null
}

/**
 * 按旧执行与恢复顺序读取可用条目，优先使用可以搜索的表示。
 * @param catalog 当前指令目录
 * @returns 用于解析执行与持久化记录的候选
 */
function availableCommands(catalog: FeatureCatalog): FeatureCmd[] {
  return [...catalog.commands, ...catalog.rules, ...catalog.canonical].filter(
    (item) => !item.disabled
  )
}

/**
 * 按原始遍历顺序保留每个身份的首个候选。
 * @param map 查找表。
 * @param identity 匹配方式和对应字段。
 * @param item 当前候选。
 * @returns 无返回值。
 */
function rememberFirst(map: Map<string, FeatureCmd>, identity: unknown[], item: FeatureCmd): void {
  const key = JSON.stringify(identity)
  if (!map.has(key)) map.set(key, item)
}

/**
 * 为当前目录建立路径、插件名、功能码和展示名的主页查找表。
 * @param catalog 当前目录。
 * @returns 该目录生命周期内可复用的索引。
 */
function getLookupIndex(catalog: FeatureCatalog): CatalogLookupIndex {
  let index = lookupIndexes.get(catalog)
  if (index) return index

  const home = new Map<string, FeatureCmd>()
  const disabledSettings = new Set<string>()
  for (const item of availableCommands(catalog)) {
    // 主页恢复区分缺省功能码和空字符串，沿用持久化记录的精确比较。
    const code = [item.featureCode === undefined, item.featureCode]
    const identities = [
      ['path', item.path],
      ['feature-path', item.path, ...code]
    ]
    if (item.pluginName) identities.push(['plugin', item.pluginName, ...code])
    // 兼容旧版 Windows 静态设置表持久化的「清空回收站」历史、固定项与超级面板记录。
    if (item.pluginName === 'system' && item.featureCode === 'empty-recycle-bin') {
      identities.push(['path', LEGACY_EMPTY_RECYCLE_BIN_URI])
    }
    for (const identity of identities) {
      rememberFirst(home, identity, item)
      rememberFirst(home, [...identity, item.name], item)
    }
  }
  let disabledTrashPath: string | undefined
  for (const item of catalog.canonical) {
    if (!item.disabled) continue
    // 仅限制 Windows 原中文指令，其他语言的同功能入口仍可按自身身份使用。
    if (
      process.platform === 'win32' &&
      item.pluginName === 'system' &&
      item.featureCode === 'empty-recycle-bin' &&
      item.name === legacyTrashSetting.name
    )
      disabledTrashPath = item.path
    if (item.subType !== 'system-setting') continue
    disabledSettings.add(JSON.stringify(['rule', item.path, item.ruleId]))
    disabledSettings.add(JSON.stringify(['name', item.path, item.name]))
  }
  index = { home, disabledSettings, disabledTrashPath }
  lookupIndexes.set(catalog, index)
  return index
}

/**
 * 按执行解析优先级索引规则和功能身份，避免在主页读取时序列化每条规则。
 * @param catalog 当前目录。
 * @returns 执行解析的候选查找表。
 */
function buildResolveIndex(catalog: FeatureCatalog): Map<string, FeatureCmd> {
  const index = new Map<string, FeatureCmd>()
  for (const item of availableCommands(catalog)) {
    const feature = [item.path, item.featureCode || '']
    const ruleId = item.ruleId
    rememberFirst(index, ['rule-name', ruleId, item.name], item)
    rememberFirst(index, ['feature-name', ...feature, item.name], item)
    rememberFirst(index, ['feature-rule', ...feature, ruleId], item)
    rememberFirst(index, ['feature', ...feature], item)
    // 兼容旧版静态「清空回收站」URI 的执行解析。
    if (item.pluginName === 'system' && item.featureCode === 'empty-recycle-bin') {
      rememberFirst(index, ['feature-name', LEGACY_EMPTY_RECYCLE_BIN_URI, '', item.name], item)
      rememberFirst(index, ['feature', LEGACY_EMPTY_RECYCLE_BIN_URI, ''], item)
    }
  }
  return index
}

/**
 * 从原始目录识别已禁用的设置任务，兼容未保存子类型或规则身份的旧记录。
 * @param index 当前目录的禁用任务索引
 * @param selected 用户选择或持久化记录
 * @returns 是否应禁止按同路径回退到其他设置
 */
function isDisabledSetting(index: CatalogLookupIndex, selected: Command): boolean {
  if (selected.type !== 'direct') return false
  const identity = selected.ruleId
    ? ['rule', selected.path, selected.ruleId]
    : ['name', selected.path, selected.name]
  return index.disabledSettings.has(JSON.stringify(identity))
}

/**
 * 从当前目录恢复主页记录，保留旧名称和面板的分组行为。
 * @param catalog 当前目录快照，包含可用指令和已禁用的设置任务
 * @param records 已持久化的主页记录
 * @returns 可显示的历史、固定指令和超级面板快照
 */
function restoreHomeCommands(catalog: FeatureCatalog, records: HomeCommands): HomeCommands {
  const index = getLookupIndex(catalog)
  /**
   * 将一组旧记录解析为当前目录项，保留上次匹配与文件指令。
   * @param items 持久化指令记录
   * @returns 当前可用的指令
   */
  function restore(items: Command[]): Command[] {
    return items.flatMap<Command>((record) => {
      // 兼容尚未修复的排序空槽，避免一条损坏记录阻断整个首页。
      if (!record) return []
      if (record.path === 'special:last-match') return [{ ...record, type: 'builtin' }]
      if (record.type === 'file') return [record]
      // 设置记录已按目录写回，删除与执行都使用同一规范身份。
      const legacy = resolveLegacySetting(catalog, index, record)
      if (legacy !== undefined)
        return legacy ? [{ ...legacy.expand(), persistedName: legacy.name }] : []
      const code = [record.featureCode === undefined, record.featureCode]
      const identity =
        record.type === 'plugin'
          ? record.pluginName
            ? ['plugin', record.pluginName, ...code]
            : ['feature-path', record.path, ...code]
          : ['path', record.path]
      // 禁用任务不替换成同页其他指令；旧应用名或插件名仍允许迁移。
      const command =
        index.home.get(JSON.stringify([...identity, record.name])) ||
        (!isDisabledSetting(index, record) && index.home.get(JSON.stringify(identity)))
      return command ? [{ ...command.expand(), persistedName: record.name }] : []
    })
  }

  // 空或单项目文件夹沿用展开行为。
  return {
    history: restore(records.history),
    pinned: restore(records.pinned),
    superPanelPinned: records.superPanelPinned.flatMap((item) => {
      if (!item.isFolder) return restore([item])
      const items = restore(item.items || [])
      return items.length > 1 ? [{ ...item, items }] : items
    })
  }
}
