import type {
  CatalogCommand,
  Command,
  CommandCatalog,
  CommandHomeState
} from '../../../shared/commandService'
import type { FeatureCatalog, FeatureCmd } from './catalog'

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
      const available = availableCommands(catalog)
      // 旧面板可能将缺省功能代码保存为空字符串，匹配时使用同一身份。
      const exact = available.find((item) =>
        selected.ruleId
          ? item.name === selected.name && item.ruleId === selected.ruleId
          : sameFeature(item, selected) && item.name === selected.name
      )
      return (
        exact ||
        (selected.ruleId
          ? available.find((item) => sameFeature(item, selected) && item.ruleId === selected.ruleId)
          : undefined) ||
        (allowFeatureFallback && !isDisabledSetting(catalog, selected)
          ? available.find((item) => sameFeature(item, selected))
          : undefined)
      )?.expand()
    }
    case 'candidates': {
      const parts = operation.target.split('/').map((part) => part.trim())
      return [...catalog.commands, ...catalog.rules]
        .filter(
          (item) =>
            !item.disabled &&
            (parts.length === 2
              ? (item.pluginName === parts[0] || item.feature.pluginTitle === parts[0]) &&
                item.name === parts[1]
              : item.name === parts[0])
        )
        .map((item) => item.expand())
    }
  }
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
 * 比较路径及功能代码，兼容旧面板的空功能代码。
 * @param item 当前目录指令
 * @param selected 用户选择或持久化指令
 * @returns 是否指向同一功能
 */
function sameFeature(item: Command, selected: Command): boolean {
  return item.path === selected.path && (item.featureCode || '') === (selected.featureCode || '')
}

/**
 * 从原始目录识别已禁用的设置任务，兼容未保存子类型或规则身份的旧记录。
 * @param catalog 当前目录快照
 * @param selected 用户选择或持久化记录
 * @returns 是否应禁止按同路径回退到其他设置
 */
function isDisabledSetting(catalog: FeatureCatalog, selected: Command): boolean {
  if (selected.type !== 'direct') return false
  return catalog.canonical.some(
    (item) =>
      item.disabled &&
      item.subType === 'system-setting' &&
      item.path === selected.path &&
      (selected.ruleId ? item.ruleId === selected.ruleId : item.name === selected.name)
  )
}

/**
 * 从当前目录恢复主页记录，保留旧名称和面板的分组行为。
 * @param catalog 当前目录快照，包含可用指令和已禁用的设置任务
 * @param records 已持久化的主页记录
 * @returns 可显示的历史、固定指令和超级面板快照
 */
function restoreHomeCommands(catalog: FeatureCatalog, records: HomeCommands): HomeCommands {
  const available = availableCommands(catalog)
  /**
   * 将一组旧记录解析为当前目录项，保留上次匹配与文件指令。
   * @param items 持久化指令记录
   * @returns 当前可用的指令
   */
  function restore(items: Command[]): Command[] {
    return items.flatMap<Command>((record) => {
      if (record.path === 'special:last-match') return [{ ...record, type: 'builtin' }]
      if (record.type === 'file') return [record]
      const same = (item: Command): boolean =>
        record.type === 'plugin'
          ? (record.pluginName
              ? item.pluginName === record.pluginName
              : item.path === record.path) && item.featureCode === record.featureCode
          : item.path === record.path
      // 禁用任务不替换成同页其他指令；旧应用名或插件名仍允许迁移。
      const command =
        available.find((item) => same(item) && item.name === record.name) ||
        (!isDisabledSetting(catalog, record) && available.find(same))
      return command ? [{ ...command.expand(), persistedName: record.name }] : []
    })
  }

  // 同一批历史和面板条目复用一份可用候选，空或单项目文件夹沿用展开行为。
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
