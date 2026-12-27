import type { FeatureCatalog, FeatureCmd } from './catalog'
import {
  getRecommendationPinKey,
  type CatalogCommand,
  type CommandMatchContext,
  type CommandMatchRequest,
  type CommandMatchResult,
  type CommandRankState
} from '../../../shared/commandService'
import { deduplicateByTarget, deduplicateResults } from '../../../shared/commandResults'
import { normalizeSearchText } from './searchNormalization'
import { prepareQuery } from './matching/preparedQuery'
import {
  createDefaultNameMatcherRegistry,
  type IndexedName,
  type NameMatcherRegistry
} from './matching/nameMatcherRegistry'
import {
  createDefaultContextMatcherRegistry,
  type ContextMatcherRegistry,
  type PreparedContextRule
} from './matching/contextMatcherRegistry'
import { MainPushTriggerPolicy } from './matching/mainPushTriggerPolicy'
import type { PreparedQuery } from './matching/contracts'
import { compareRankedNames, getMatchTier } from './searchRanking'
import type { MatchBudget, NameMatch, RankedName } from './searchTypes'

export interface CommandSearchEngineOptions {
  nameMatchers?: NameMatcherRegistry
  contextMatchers?: ContextMatcherRegistry
}

interface QueryWork {
  state: CommandRankState
  usage: Map<string, number>
  budget: MatchBudget
  names: Map<string, Map<IndexedName, NameMatch | null>>
}

type RankedCatalogName = Omit<RankedName, 'command'> & { command: FeatureCmd }

/**
 * 为功能统计使用统一的无歧义身份，空功能码保持现有兼容语义。
 * @param command 目录命令或使用记录
 * @returns 使用统计键
 */
function usageKey(command: { path: string; featureCode?: string }): string {
  return JSON.stringify([command.path, command.featureCode || ''])
}

/**
 * 汇总命令使用统计，累加同一目标因原名与别名产生的多条记录。
 * @param items 原始使用统计列表
 * @returns 以统一统计键为索引的累计使用次数映射
 */
function buildUsageMap(items: CommandRankState['usage']): Map<string, number> {
  const usage = new Map<string, number>()
  for (const item of items) {
    // 负数或非法计数按零处理，避免异常统计值拉低正常结果排名。
    const count = Math.max(0, Number(item.useCount) || 0)
    if (!count) continue
    const key = usageKey(item)
    usage.set(key, (usage.get(key) || 0) + count)
  }
  return usage
}

/**
 * 为不可变目录建立六类名称索引，匹配、排名与高亮均在 Worker 内完成。
 */
export class CommandSearchEngine {
  private indexes = new Map<FeatureCmd, IndexedName>()
  private keywords = new Map<FeatureCmd, number[]>()
  private terms: string[] = []
  private contextRules = new Map<string, PreparedContextRule>()
  private rules = new Map<string, FeatureCmd>()
  private readonly nameMatchers: NameMatcherRegistry
  private readonly pushPolicy: MainPushTriggerPolicy
  private pushCommands: FeatureCmd[]
  readonly nameDiagnostics = { visited: 0, degraded: 0 }

  /**
   * 构建名称缓存和编译规则，内部索引不会发送到主进程。
   * @param catalog 原子目录快照
   * @param options 可扩展的名称和内容策略注册表
   * @returns 搜索引擎实例
   * @throws 名称或内容匹配器的内部编译实现异常时抛错
   */
  constructor(
    public readonly catalog: FeatureCatalog,
    options: CommandSearchEngineOptions = {}
  ) {
    this.nameMatchers = options.nameMatchers ?? createDefaultNameMatcherRegistry()
    this.pushPolicy = new MainPushTriggerPolicy(this.nameMatchers)
    const contexts = options.contextMatchers ?? createDefaultContextMatcherRegistry()
    const names = new Map<string, IndexedName>()
    const characters = new Map<string, string[]>()
    const dictionary = new Map<string, number>()
    // 同名表示和逐字读音共用数据；规则别名共用一次编译产物。
    for (const command of [...catalog.commands, ...catalog.rules]) {
      const acronym = command.feature.acronym
      const key = JSON.stringify([command.name, acronym || ''])
      let index = names.get(key)
      if (!index) {
        index = this.nameMatchers.build({ name: command.name, acronym }, characters)
        names.set(key, index)
      }
      this.indexes.set(command, index)
      if (command.searchKeywords?.length) {
        // 每个规范化词条仅保存一次，构建完成后释放反向字典。
        const ids = new Set<number>()
        for (const raw of command.searchKeywords) {
          const text = normalizeSearchText(raw)
          if (!text) continue
          let id = dictionary.get(text)
          if (id === undefined) {
            id = this.terms.length
            dictionary.set(text, id)
            this.terms.push(text)
          }
          ids.add(id)
        }
        this.keywords.set(command, Array.from(ids))
      }
      if (!command.matchCmd) continue
      const ruleId = command.ruleId
      if (!this.contextRules.has(ruleId)) {
        this.rules.set(ruleId, command)
        this.contextRules.set(ruleId, contexts.prepare(command.matchCmd))
      }
    }
    this.pushCommands = catalog.commands.filter((command) => command.feature.mainPush)
  }

  /**
   * 读取构建时必定发布的名称索引，内部状态损坏不能静默漏掉候选。
   * @param command 目录中的展示命令
   * @returns 对应名称索引
   * @throws 目录与名称索引不一致时抛错
   */
  private indexFor(command: FeatureCmd): IndexedName {
    const index = this.indexes.get(command)
    if (!index) throw new Error(`搜索目录缺少名称索引: ${command.name}`)
    return index
  }

  /**
   * 使用目录预编译的策略验证候选，无规则的普通命令直接通过。
   * @param command 当前候选
   * @param context 输入快照
   * @returns 内容资格是否满足
   * @throws 目录内容规则未编译时抛错
   */
  private matchesContext(command: FeatureCmd, context: CommandMatchContext): boolean {
    if (!command.matchCmd) return true
    const prepared = this.contextRules.get(command.ruleId)
    if (!prepared) throw new Error(`搜索目录缺少内容规则: ${command.ruleId}`)
    return prepared.matches(context)
  }

  /**
   * 验证被选中的单条规则，复用预编译产物且不运行名称搜索或排名。
   * @param ruleId 被选中命令的稳定规则身份
   * @param context 所选结果对应的最小输入快照
   * @returns 当前目录中仍存在且符合内容规则时为 true
   * @throws 已构建目录的内部规则缺失或策略实现异常时抛错
   */
  validateCommand(ruleId: string, context: CommandMatchContext): boolean {
    const command = this.rules.get(ruleId)
    if (command) return this.matchesContext(command, context)
    // 兼容直接验证文本指令的调用；无需为所有文本常驻完整规则键。
    return this.catalog.commands.some((item) => !item.matchCmd && item.ruleId === ruleId)
  }

  /**
   * 为相同查询和名称索引复用命中事实，普通搜索与动态触发不重复消耗读音预算。
   * @param command 目录命令
   * @param query 已准备查询
   * @param work 本次查询共享状态
   * @returns 最佳名称命中或 null
   * @throws 目录与名称索引不一致时抛错
   */
  private nameMatch(command: FeatureCmd, query: PreparedQuery, work: QueryWork): NameMatch | null {
    const index = this.indexFor(command)
    let matches = work.names.get(query.text)
    if (!matches) {
      matches = new Map()
      work.names.set(query.text, matches)
    }
    if (!matches.has(index)) {
      matches.set(index, this.nameMatchers.match(index, query, work.budget))
    }
    return matches.get(index)!
  }

  /**
   * 查找系统的本地化关键词，并保留当前设置标题。
   * @param command 搜索目录中的候选。
   * @param text 规范化后的查询文本。
   * @returns 低权重的补充命中，不添加标题高亮。
   */
  private keywordMatch(command: FeatureCmd, text: string): NameMatch | null {
    const terms = this.keywords.get(command)
    if (!terms) return null
    let best: NameMatch | null = null
    for (const id of terms) {
      const term = this.terms[id]
      const position = term.indexOf(text)
      if (position < 0) continue
      const shape = term === text ? 'exact' : position === 0 ? 'prefix' : 'contains'
      const score = shape === 'exact' ? 25 : shape === 'prefix' ? 15 : 5
      if (!best || score > best.score) {
        best = {
          score,
          shape,
          partial: false,
          compact: false,
          position,
          length: term.length,
          field: 'setting-keyword',
          alternatives: 0,
          ranges: []
        }
      }
    }
    return best
  }

  /**
   * 使用已建索引筛选候选，并按偏好、匹配层级、使用频率与基础分排序。
   * @param commands 查询范围，省略时使用普通名称目录
   * @param query 已准备查询快照
   * @param work 本次查询共享的排名状态、读音预算和命中缓存
   * @param eligible 在功能聚合前检查别名所依赖的内容规则
   * @returns 最佳显示表示，顺序同时用于聚合与列表
   * @throws 目录与名称索引不一致时抛错
   */
  private names(
    commands: FeatureCmd[] | undefined,
    query: PreparedQuery,
    work: QueryWork,
    eligible?: (command: FeatureCmd) => boolean
  ): CatalogCommand[] {
    if (!query.text) return (commands || []).map((item) => item.expand())
    const preference = work.state.preference[query.text]
    const ranked: RankedCatalogName[] = []
    for (const command of commands || this.catalog.commands) {
      const match = this.nameMatch(command, query, work) ?? this.keywordMatch(command, query.text)
      if (!match || (eligible && !eligible(command))) continue
      const preferred =
        !!preference &&
        command.path === preference.path &&
        (command.featureCode || '') === (preference.featureCode || '') &&
        command.name === preference.name
      ranked.push({
        command,
        match,
        preferred,
        tier: getMatchTier(match),
        usage: work.usage.get(usageKey(command)) || 0,
        score: match.score,
        stableKey: JSON.stringify([command.ruleId, command.name])
      })
    }
    // 只有实际显示的应用名能遮挡设置，未获胜的别名不能干扰其他目标。
    ranked.sort(compareRankedNames)
    const apps = new Set<string>()
    if (!commands) {
      const matches = ranked.filter((item) => item.command.subType === 'app')
      for (const { command } of deduplicateByTarget(matches, (item) => item.command)) {
        apps.add(command.name.toLowerCase())
      }
    }
    // 先移除同名设置，让同功能下其他合法命中仍能参与排名。
    const candidates = apps.size
      ? ranked.filter(
          ({ command }) =>
            command.subType !== 'system-setting' || !apps.has(command.name.toLowerCase())
        )
      : ranked
    // 只有每个功能获胜的 cmd 需要展开成 IPC 对象。
    return deduplicateByTarget(candidates, (item) => item.command).map(({ command, match }) => ({
      ...command.expand(),
      highlightRanges: match.ranges
    }))
  }

  /**
   * 从同一索引快照生成搜索、窗口、内容和按需动态候选，普通搜索优先展示同名应用。
   * @param request 最小匹配输入与展示用途
   * @param state 已规范化的排序状态快照
   * @returns 静态分组与调用方要求的动态候选
   * @throws 目录索引不一致或策略实现异常时抛错
   */
  query(request: CommandMatchRequest, state: CommandRankState): CommandMatchResult {
    // 明确响应字段，输入快照与图片原始数据不随匹配结果回传。
    const result: CommandMatchResult = {
      bestSearchResults: [],
      bestMatches: [],
      recommendations: [],
      allListModeResults: [],
      windowCommands: [],
      panelResults: [],
      mainPushCandidates: [],
      mainPushGroups: []
    }
    const context = request.context
    const query = prepareQuery(context.searchQuery)
    const budget: MatchBudget = { remaining: 500000, degraded: 0 }
    const contextMatches = new Map<string, boolean>()
    /**
     * 同一条规则的显示别名复用内容资格，避免反复运行相同正则。
     * @param command 待验证目录命令
     * @returns 当前输入是否满足规则
     */
    const matchesContext = (command: FeatureCmd): boolean => {
      if (!command.matchCmd) return true
      const key = command.ruleId
      if (!contextMatches.has(key)) {
        contextMatches.set(key, this.matchesContext(command, context))
      }
      return contextMatches.get(key)!
    }
    this.nameDiagnostics.visited = 0
    this.nameDiagnostics.degraded = 0
    if (request.target) {
      const parts = request.target.split('/').map((part) => part.trim())
      const candidates = [...this.catalog.commands, ...this.catalog.rules].filter((item) =>
        parts.length === 2
          ? (item.pluginName === parts[0] || item.feature.pluginTitle === parts[0]) &&
            item.name === parts[1]
          : item.name === parts[0]
      )
      const priority = { files: 500, img: 450, regex: 400, over: 350, window: 300, text: 0 }
      result.panelResults = candidates
        .filter(matchesContext)
        .sort((a, b) => priority[b.cmdType || 'text'] - priority[a.cmdType || 'text'])
        .map((item) => item.expand())
      return result
    }
    const work: QueryWork = {
      state,
      usage: buildUsageMap(state.usage),
      budget,
      names: new Map()
    }
    // 内容规则先命中，再筛选名称；别名与拼音不能改变 payload。
    const matched = this.catalog.rules.filter(
      (item) => (request.intent !== 'window' || item.cmdType === 'window') && matchesContext(item)
    )
    const content = matched.filter((item) => item.cmdType !== 'window')
    const filterContent = !!context.pastedImage || !!context.pastedFiles || !!context.pastedText
    const contentFiltered = filterContent && !!query.text
    // 名称过滤后只有面板需要额外返回未过滤的内容列表。
    const contentCommands =
      !contentFiltered || request.intent === 'panel' ? content.map((item) => item.expand()) : []
    const contentNames = contentFiltered ? this.names(content, query, work) : contentCommands
    /**
     * 为没有名称过滤的内容候选按已建立的统计映射排序。
     * @param items 已符合内容资格的候选
     * @returns 去重后的使用频率顺序
     */
    const byUsage = (items: CatalogCommand[]): CatalogCommand[] =>
      deduplicateResults(
        [...items].sort(
          (a, b) => (work.usage.get(usageKey(b)) || 0) - (work.usage.get(usageKey(a)) || 0)
        )
      )
    /**
     * 保留名称综合评分顺序，未筛选名称时使用频率排序。
     * @param items 已符合内容资格的候选
     * @returns 当前展示规则下的结果
     */
    const rankContent = (items: CatalogCommand[]): CatalogCommand[] =>
      contentFiltered ? deduplicateResults(items) : byUsage(items)
    result.windowCommands = this.names(
      matched.filter((item) => item.cmdType === 'window'),
      query,
      work
    ).map((item) => ({ ...item, windowInfo: context.windowInfo || undefined }))
    if (request.intent !== 'window') {
      // 主搜索粘贴态不展示普通名称；面板仍保留名称候选的已有行为。
      const normal =
        query.text && (!filterContent || request.intent === 'panel')
          ? this.names(undefined, query, work, matchesContext)
          : []
      const regex = contentNames.filter((item) =>
        ['regex', 'img', 'files'].includes(item.cmdType || '')
      )
      const over = contentNames.filter((item) => item.cmdType === 'over')
      const showRecommendations = request.showRecommendations !== false
      // 推荐关闭且没有更具体的匹配时，给粘贴文本保留可执行的兜底指令。
      result.bestSearchResults = !filterContent
        ? normal
        : !showRecommendations && context.pastedText && !regex.length
          ? rankContent(over)
          : []
      result.bestMatches = rankContent(regex)
      const pins = new Map(
        state.recommendationPins.map((item, index) => [getRecommendationPinKey(item), index])
      )
      result.recommendations = showRecommendations
        ? rankContent(over).sort(
            (a, b) =>
              (pins.get(getRecommendationPinKey(a)) ?? Infinity) -
              (pins.get(getRecommendationPinKey(b)) ?? Infinity)
          )
        : []
      result.allListModeResults = deduplicateResults([
        ...result.bestSearchResults,
        ...result.bestMatches,
        ...result.recommendations
      ])
      // 仅面板消费完整内容候选；主搜索执行使用单条规则验证，无需重复列表。
      if (request.intent === 'panel') {
        result.panelResults = deduplicateResults([
          ...normal,
          ...rankContent(contentNames),
          ...byUsage(contentCommands)
        ])
      }
      const pushQuery = context.pastedText ? prepareQuery(context.pastedText) : query
      if (
        request.includeMainPush &&
        !context.pastedImage &&
        !context.pastedFiles &&
        pushQuery.text
      ) {
        const pushNames = this.pushCommands.filter(
          (item) =>
            !!this.nameMatch(item, pushQuery, work) ||
            this.pushPolicy.matchesPrefix(this.indexFor(item), pushQuery, budget)
        )
        result.mainPushCandidates = deduplicateResults(
          [...pushNames, ...content].filter((item) => item.feature.mainPush)
        ).map((item) => item.expand())
      }
    }
    this.nameDiagnostics.visited = 500000 - budget.remaining
    this.nameDiagnostics.degraded = budget.degraded
    if (budget.degraded) console.warn('[Search] 备用读音预算降级:', budget.degraded)
    return result
  }
}
