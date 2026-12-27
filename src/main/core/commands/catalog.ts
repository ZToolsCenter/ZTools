import {
  getCommandId,
  getLegacyDirectAppCommandId,
  normalizeCommandAliases
} from '../../../shared/commandShared'
import { isMainPushPluginEnabled } from '../../../shared/pluginSettings'
import { LEGACY_WINDOWS_TOOLS, type WindowsSetting } from '../systemSettings/windowsSettings'
import {
  legacySettingIdentities,
  legacySettingKeys,
  legacyTrashSetting
} from './windowsCommandCompat'
import type {
  Command,
  CatalogCommand,
  CommandCatalogInput,
  CommandInputType,
  MatchCmd
} from '../../../shared/commandService'

/**
 * 归一化插件 cmd 的名称与匹配类型。
 * @param cmd 插件原始声明
 * @returns 可用于目录构建的名称与类型判定
 */
export function normalizeCmd(cmd: unknown): { isMatchCmd: boolean; cmdName: string } {
  if (typeof cmd === 'string') return { isMatchCmd: false, cmdName: cmd }
  if (!cmd || typeof cmd !== 'object') return { isMatchCmd: false, cmdName: '' }
  const value = cmd as { type?: string; label?: unknown }
  return {
    isMatchCmd: ['regex', 'over', 'img', 'files', 'window'].includes(value.type || ''),
    cmdName: typeof value.label === 'string' ? value.label : ''
  }
}

/**
 * 为执行目标生成与显示名无关的身份。
 * @param command 目录指令
 * @returns 可用于功能级分组的目标身份
 */
export function getTargetId(command: Command): string {
  return JSON.stringify(
    command.type === 'plugin'
      ? ['plugin', command.pluginName || command.path, command.featureCode || '']
      : [command.type, command.subType || '', command.path.replace(/\\/g, '/')]
  )
}

/** Worker 内共享的功能，不包含任一 cmd 的匹配规则或展示名。 */
type CommandFeature = Omit<Command, 'name'> & { targetId: string }

/** 平铺引用保证遍历顺序；同一功能的指令、别名和原始目录共享公共字段。 */
export interface FeatureCatalog {
  commands: FeatureCmd[]
  rules: FeatureCmd[]
  canonical: FeatureCmd[]
  /** 旧设置身份指向当前指令，保留禁用状态，不参与搜索和目录展示。 */
  legacySettings: Map<string, FeatureCmd>
  plugins: CommandCatalogInput['plugins']
}

/**
 * 统一快捷键预解析与执行的名称查找，常规精确匹配优先于隐藏的旧入口。
 * @param catalog 已发布的指令目录。
 * @param target 纯名称或插件限定名称。
 * @returns 常规候选，或唯一且可用的旧名称目标。
 */
export function exactTargetCommands(catalog: FeatureCatalog, target: string): FeatureCmd[] {
  const parts = target.split('/').map((part) => part.trim())
  const candidates = [...catalog.commands, ...catalog.rules].filter((item) =>
    parts.length === 2
      ? (item.pluginName === parts[0] || item.feature.pluginTitle === parts[0]) &&
        item.name === parts[1]
      : item.name === parts[0]
  )
  if (candidates.length || parts.length !== 1 || process.platform !== 'win32') return candidates

  // 兼容索引只用于直启。多个旧路径指向同一条规则时仍视为一个候选。
  const unique = new Map<string, FeatureCmd>()
  for (const [key, item] of catalog.legacySettings) {
    if (!item.disabled && JSON.parse(key)[1] === parts[0]) unique.set(item.ruleId, item)
  }
  return unique.size === 1 ? [...unique.values()] : []
}

export class FeatureCmd {
  readonly path: string
  readonly ruleName: string
  readonly cmdType: CommandInputType
  readonly matchCmd?: MatchCmd
  readonly category?: string
  readonly confirmDialog?: Command['confirmDialog']
  readonly searchKeywords?: string[]

  /**
   * 绑定单条搜索表示，保留原始执行路径和配置身份。
   * @param feature 共享的功能描述
   * @param command 原始指令
   * @param disabled 当前快照是否禁用
   * @param name 搜索时使用的名称或别名
   * @param icon 当前表示的图标
   * @returns 目录内的轻量指令
   */
  constructor(
    readonly feature: CommandFeature,
    command: Command,
    readonly disabled: boolean,
    readonly name = command.name,
    readonly icon = command.icon
  ) {
    // 同一页面的任务可以使用不同控制面板 ID、分类、关键词及确认选项。
    this.path = command.path
    this.ruleName = command.name
    this.cmdType = command.cmdType || 'text'
    this.matchCmd = command.matchCmd
    this.category = command.category
    this.confirmDialog = command.confirmDialog
    this.searchKeywords = name === command.name ? command.searchKeywords : undefined
  }

  /**
   * 读取所属功能的执行方式。
   * @returns 对外指令类型
   */
  get type(): Command['type'] {
    return this.feature.type
  }

  /**
   * 读取直接入口的来源类型。
   * @returns 应用、系统设置或本地启动类型
   */
  get subType(): Command['subType'] {
    return this.feature.subType
  }

  /**
   * 提供聚合键，原始路径仍由各任务保留。
   * @returns 共享功能的目标键
   */
  get targetId(): string {
    return this.feature.targetId
  }

  /**
   * 读取插件名以兼容原有别名及禁用键。
   * @returns 所属插件名，直接入口为空
   */
  get pluginName(): string | undefined {
    return this.feature.pluginName
  }

  /**
   * 读取插件功能码，不将系统分组写入持久化配置。
   * @returns 原始功能码
   */
  get featureCode(): string | undefined {
    return this.feature.featureCode
  }

  /**
   * 仅在规则校验、排序或输出时还原旧版身份。
   * @returns 绑定原始路径和指令而非聚合目标的规则键
   */
  get ruleId(): string {
    const target =
      this.path === this.feature.path
        ? this.feature.targetId
        : getTargetId({
            type: 'direct',
            subType: 'system-setting',
            path: this.path,
            name: this.ruleName
          })
    return JSON.stringify([target, this.cmdType, this.ruleName, this.matchCmd || null])
  }

  /**
   * 在跨线程输出前恢复普通对象，避免传输内部功能引用。
   * @returns 与原指令协议兼容的展示或执行对象
   */
  expand(): CatalogCommand {
    const ruleId = this.ruleId
    const command: CatalogCommand = {
      ...this.feature,
      name: this.name,
      path: this.path,
      icon: this.icon,
      cmdType: this.cmdType,
      matchCmd: this.matchCmd,
      disabled: this.disabled,
      ruleId,
      resultId: JSON.stringify([ruleId, this.name])
    }
    // 不把第一个设置任务的入口、确认框或关键词应用到整组。
    if (command.subType === 'system-setting') {
      command.settingUri = this.path
      command.category = this.category
      command.confirmDialog = this.confirmDialog
      command.searchKeywords = this.searchKeywords
    }
    return command
  }
}

/**
 * 构建统一目录和别名身份，读音及搜索位置索引由引擎在 Worker 内建立。
 * @param input 主进程采集的原始来源和配置
 * @returns 完整目录、普通搜索表示与内容规则
 */
export function buildCommandCatalog(input: CommandCatalogInput): FeatureCatalog {
  const commands: FeatureCmd[] = []
  const rules: FeatureCmd[] = []
  const canonical: FeatureCmd[] = []
  const legacySettings = new Map<string, FeatureCmd>()
  const settings = new Map<string, CommandFeature>()
  const aliases = normalizeCommandAliases(input.aliases)
  const disabled = new Set(input.disabledCommands)
  const disabledPlugins = new Set(input.disabledPlugins)

  /**
   * 发布单个指令和它的搜索表示，别名继承原规则身份。
   * @param command 指令声明
   * @param builtInAliases 应用本地化名称或本地启动项原名
   * @param shared 同一插件功能或设置页面的公共字段
   * @param setting 设置快照中的旧身份，已移除的工具仅注册到兼容索引。
   * @returns 无返回值
   */
  function add(
    command: Command,
    builtInAliases: string[] = [],
    shared?: CommandFeature,
    setting?: WindowsSetting
  ): void {
    if (typeof command.name !== 'string' || !command.name || typeof command.path !== 'string')
      return
    // 单一入口的公共信息同样由原名和所有别名共享。
    const feature = shared ?? { ...command, targetId: getTargetId(command) }
    const id = getCommandId(command)
    // 旧版应用和设置均可能使用名称键；新版设置别名优先使用原入口与名称的组合键。
    const legacyId =
      command.subType === 'app' || command.subType === 'system-setting'
        ? getLegacyDirectAppCommandId(command.originalName || command.name)
        : undefined
    const identities = setting ? legacySettingIdentities(setting) : []
    const trash =
      command.pluginName === 'system' &&
      command.featureCode === 'empty-recycle-bin' &&
      command.name === legacyTrashSetting.name
    const oldKeys =
      process.platform === 'win32' && (setting || trash)
        ? legacySettingKeys(
            setting ?? legacyTrashSetting,
            trash ? [legacyTrashSetting] : identities
          )
        : []
    const customAliases =
      aliases[id] ??
      (oldKeys.length && Object.hasOwn(input.aliases ?? {}, id)
        ? undefined
        : (oldKeys.map((key) => aliases[key]).find(Boolean) ??
          (command.subType === 'system-setting' && legacyId ? aliases[legacyId] : undefined)))
    const unavailable =
      disabledPlugins.has(command.path) ||
      (!!command.pluginName && disabledPlugins.has(command.pluginName)) ||
      // 应用已先于旧工具入库，按原名把扫描路径的禁用状态同步到工具及其全部别名。
      (setting?.legacyOnly &&
        canonical.some(
          (item) => item.subType === 'app' && item.disabled && item.name === command.name
        )) ||
      disabled.has(id) ||
      oldKeys.some((key) => disabled.has(key)) ||
      (!!legacyId && disabled.has(legacyId))
    const base = new FeatureCmd(feature, command, unavailable)
    // 旧工具及自定义别名只允许精确直启，不发布到普通搜索和设置列表。
    if (setting?.legacyOnly) {
      legacySettings.set(JSON.stringify([setting.uri, setting.name]), base)
      for (const entry of customAliases ?? [])
        legacySettings.set(JSON.stringify([setting.uri, entry.alias]), base)
      return
    }
    for (const alias of identities) {
      legacySettings.set(JSON.stringify([alias.uri, alias.name]), base)
    }
    canonical.push(base)
    if (unavailable || (command.subType === 'app' && input.localAppSearchEnabled === false)) return

    // 无别名时原始目录和搜索目录直接复用同一条记录。
    if (base.matchCmd) rules.push(base)
    else commands.push(base)
    if (!builtInAliases.length && !customAliases?.length) return
    const seen = new Set([base.name.toLowerCase()])
    for (const entry of [
      ...builtInAliases.map((alias) => ({ alias, icon: base.icon })),
      ...(customAliases || [])
    ]) {
      if (!entry.alias || seen.has(entry.alias.toLowerCase())) continue
      seen.add(entry.alias.toLowerCase())
      const item = new FeatureCmd(feature, command, false, entry.alias, entry.icon || base.icon)
      if (base.matchCmd) rules.push(item)
      if (!base.matchCmd || base.cmdType === 'window') commands.push(item)
    }
  }

  // 应用与本地启动项保留旧名称，供历史、固定和旧版禁用键恢复。
  for (const app of input.apps) {
    if (typeof app?.name !== 'string' || typeof app.path !== 'string') continue
    add(
      { ...app, type: 'direct', subType: 'app', cmdType: 'text', originalName: app.name },
      Array.isArray(app.aliases) ? app.aliases.filter((alias) => typeof alias === 'string') : []
    )
  }
  const tools = process.platform === 'win32' ? LEGACY_WINDOWS_TOOLS : []
  for (const setting of [...input.settings, ...tools]) {
    if (!setting || typeof setting.uri !== 'string') continue
    const path = setting.featureUri ?? setting.uri
    let feature = settings.get(path)
    if (!feature) {
      const common = { path, type: 'direct', subType: 'system-setting' } as const
      feature = { ...common, targetId: getTargetId({ ...common, name: setting.name }) }
      settings.set(path, feature)
    }
    add(
      {
        name: setting.name,
        path: setting.uri,
        type: 'direct',
        subType: 'system-setting',
        cmdType: 'text',
        searchKeywords: setting.keywords,
        icon: setting.icon,
        category: setting.category,
        confirmDialog: setting.confirmDialog
      },
      [],
      feature,
      setting
    )
  }
  for (const shortcut of input.localShortcuts) {
    if (typeof shortcut?.name !== 'string' || typeof shortcut.path !== 'string') continue
    add(
      {
        name: shortcut.alias || shortcut.name,
        path: shortcut.path,
        icon: shortcut.icon,
        type: 'direct',
        subType: 'local-shortcut',
        cmdType: 'text',
        originalName: shortcut.name
      },
      shortcut.alias && shortcut.alias !== shortcut.name ? [shortcut.name] : []
    )
  }

  for (const plugin of input.plugins) {
    if (!plugin || typeof plugin.path !== 'string' || !Array.isArray(plugin.features)) continue
    const features = plugin.features.filter(
      (feature) =>
        feature &&
        (!feature.platform ||
          (Array.isArray(feature.platform)
            ? feature.platform.includes(process.platform)
            : feature.platform === process.platform))
    )
    const common = {
      path: plugin.path,
      type: 'plugin' as const,
      pluginName: plugin.name,
      pluginTitle: plugin.title,
      icon: plugin.logo
    }
    const hasName = features.some((feature) =>
      feature.cmds?.some((cmd) => normalizeCmd(cmd).cmdName === (plugin.title ?? plugin.name))
    )
    if (!hasName && features.length) {
      const fallback = !plugin.main
        ? features.find((feature) => feature.cmds?.some((cmd) => typeof cmd === 'string'))
        : undefined
      add({
        ...common,
        name: plugin.title ?? plugin.name,
        featureCode: fallback?.code,
        pluginExplain: fallback?.explain || plugin.description,
        cmdType: 'text'
      })
    }
    for (const feature of features) {
      if (!Array.isArray(feature.cmds)) continue
      // 插件元数据只随功能保存一份，匹配类型和规则仍属于各自的 cmd。
      const metadata = {
        ...common,
        featureCode: feature.code,
        pluginExplain: feature.explain,
        icon: feature.icon || plugin.logo,
        mainPush:
          !!feature.mainPush && isMainPushPluginEnabled(plugin.name, input.enabledMainPushPlugins)
      }
      const shared = { ...metadata, targetId: getTargetId({ ...metadata, name: '' }) }
      for (const cmd of feature.cmds) {
        const { isMatchCmd, cmdName } = normalizeCmd(cmd)
        if (!cmdName) continue
        add(
          {
            ...metadata,
            name: cmdName,
            cmdType: isMatchCmd ? (cmd.type as CommandInputType) : 'text',
            matchCmd: isMatchCmd
              ? ({ ...cmd, match: cmd.match ?? cmd.regex } as MatchCmd)
              : undefined
          },
          [],
          shared
        )
      }
    }
  }
  return { commands, rules, canonical, legacySettings, plugins: input.plugins }
}
