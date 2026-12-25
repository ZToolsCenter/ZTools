import { ipcMain, type WebContents } from 'electron'
import { readPluginManifest } from '../../core/pluginManifestCache'
import { WebContentsCapabilityRegistry } from '../../core/webContentsCapabilityRegistry'
import type { PluginManager } from '../../managers/pluginManager'
import databaseAPI from '../shared/database'

/**
 * 插件在 plugin.json 中声明的工具定义。
 */
export interface DeclaredPluginTool {
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
}

/**
 * 供 MCP 服务和设置页消费的扁平化工具描述。
 */
export interface DeclaredPluginToolEntry {
  pluginName: string
  pluginPath: string
  pluginLogo?: string
  toolName: string
  mcpName: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  enabled: boolean
}

const MCP_DISABLED_PLUGINS_DB_KEY = 'settings-mcp-disabled-plugins'

/**
 * 管理插件工具的声明、注册状态与实际调用。
 */
class PluginToolsAPI {
  private pluginManager: PluginManager | null = null
  private readonly registrations = new WebContentsCapabilityRegistry()

  /**
   * 初始化工具 API，并注册插件工具相关 IPC。
   */
  public init(pluginManager: PluginManager): void {
    this.pluginManager = pluginManager
    this.setupIPC()
  }

  /**
   * 接收 preload 中的工具注册请求，并同步记录到主进程状态。
   */
  private setupIPC(): void {
    ipcMain.on('plugin:tool-register', (event, toolName: string) => {
      try {
        this.registerTool(event.sender, toolName)
        event.returnValue = { success: true }
      } catch (error: unknown) {
        event.returnValue = {
          success: false,
          error: error instanceof Error ? error.message : '工具注册失败'
        }
      }
    })
  }

  /**
   * 读取清单并筛选合法的工具声明。
   * @param pluginPath 插件目录或 ASAR 路径。
   * @returns 合法的工具声明。
   */
  public getDeclaredToolsByPath(pluginPath: string): Record<string, DeclaredPluginTool> {
    const tools = readPluginManifest(pluginPath)?.tools
    if (!tools || typeof tools !== 'object') return {}

    return Object.fromEntries(
      Object.entries(tools).filter(
        ([, tool]) =>
          tool &&
          typeof tool === 'object' &&
          typeof tool.description === 'string' &&
          tool.inputSchema &&
          typeof tool.inputSchema === 'object' &&
          !Array.isArray(tool.inputSchema)
      )
    )
  }

  /**
   * 根据 WebContents 反查所属插件并读取其 tools 声明。
   */
  public getDeclaredToolsByWebContents(
    webContents: WebContents
  ): Record<string, DeclaredPluginTool> | null {
    const pluginInfo = this.pluginManager?.getPluginInfoByWebContents(webContents)
    if (!pluginInfo) return null
    return this.getDeclaredToolsByPath(pluginInfo.path)
  }

  /**
   * 汇总所有已安装插件的工具，并生成适合 MCP 暴露的唯一工具名。
   */
  public getAllDeclaredToolEntries(options?: {
    includeDisabled?: boolean
  }): DeclaredPluginToolEntry[] {
    const plugins = databaseAPI.dbGet('plugins')
    if (!Array.isArray(plugins)) {
      return []
    }

    const includeDisabled = options?.includeDisabled ?? true
    const disabledPluginPaths = this.getDisabledPluginPaths()
    const usedMcpNames = new Map<string, number>()
    const entries: DeclaredPluginToolEntry[] = []
    for (const plugin of [...plugins].sort((a, b) =>
      String(a?.name || '').localeCompare(String(b?.name || ''))
    )) {
      if (!plugin?.path || !plugin?.name) continue
      const enabled = !disabledPluginPaths.has(plugin.path)
      if (!includeDisabled && !enabled) continue

      const tools = this.getDeclaredToolsByPath(plugin.path)
      for (const [toolName, tool] of Object.entries(tools)) {
        // MCP 工具名需要全局唯一；插件名冲突时通过后缀消解。
        const baseMcpName = this.buildMcpToolName(plugin.name, toolName)
        const collisionCount = usedMcpNames.get(baseMcpName) || 0
        usedMcpNames.set(baseMcpName, collisionCount + 1)
        entries.push({
          pluginName: plugin.name,
          pluginPath: plugin.path,
          pluginLogo: typeof plugin.logo === 'string' ? plugin.logo : undefined,
          toolName,
          mcpName: collisionCount === 0 ? baseMcpName : `${baseMcpName}_${collisionCount + 1}`,
          description: tool.description,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
          enabled
        })
      }
    }
    return entries
  }

  /**
   * 确保目标插件和目标工具已就绪。
   * 插件未运行时会先后台预加载，然后等待 preload 完成 registerTool。
   * @param pluginPath 插件路径。
   * @param toolName 清单中的工具名称。
   * @returns 已就绪的 WebContents，无法就绪时为 null。
   */
  public async ensurePluginToolReady(
    pluginPath: string,
    toolName: string
  ): Promise<WebContents | null> {
    let webContents = this.pluginManager?.getPluginWebContentsByPath(pluginPath) ?? null
    if (!webContents) {
      await this.pluginManager?.preloadPlugin(pluginPath)
      webContents = this.pluginManager?.getPluginWebContentsByPath(pluginPath) ?? null
    }
    if (!webContents) return null

    // 后台页面创建后，preload 可能仍在执行。
    return (await this.registrations.wait(webContents, toolName)) ? webContents : null
  }

  /**
   * 检查某个工具是否已在指定 WebContents 中注册。
   * @param webContents 插件页面。
   * @param toolName 工具名称。
   * @returns 工具已注册时为 true。
   */
  public isToolRegistered(webContents: WebContents, toolName: string): boolean {
    return this.registrations.has(webContents, toolName)
  }

  /**
   * 在插件上下文中执行已注册的工具处理器。
   * @param webContents 插件页面。
   * @param toolName 工具名称。
   * @param input 工具参数。
   * @returns 工具处理器的执行结果。
   * @throws 工具未声明、未注册或执行失败时拒绝。
   */
  public async executeRegisteredTool(
    webContents: WebContents,
    toolName: string,
    input: unknown
  ): Promise<unknown> {
    const declaredTools = this.getDeclaredToolsByWebContents(webContents)
    if (!declaredTools || !Object.hasOwn(declaredTools, toolName)) {
      throw new Error(`工具 "${toolName}" 未在 plugin.json 中声明`)
    }
    if (!this.isToolRegistered(webContents, toolName)) {
      throw new Error(`工具 "${toolName}" 尚未通过 ztools.registerTool 注册`)
    }

    return await webContents.executeJavaScript(`
      (async () => {
        if (!window.ztools || typeof window.ztools.__invokeRegisteredTool !== 'function') {
          throw new Error('插件运行时缺少工具调用入口')
        }
        return await window.ztools.__invokeRegisteredTool(
          ${JSON.stringify(toolName)},
          ${JSON.stringify(input ?? {})}
        )
      })()
    `)
  }

  /**
   * 校验插件声明后发布工具注册结果。
   * @param webContents 发起注册的插件页面。
   * @param rawToolName preload 提交的工具名称。
   * @returns 无返回值。
   * @throws 名称无效、页面身份未知或清单未声明此工具时抛错。
   */
  private registerTool(webContents: WebContents, rawToolName: string): void {
    const toolName = typeof rawToolName === 'string' ? rawToolName.trim() : ''
    if (!toolName) {
      throw new Error('工具名称不能为空')
    }

    const pluginInfo = this.pluginManager?.getPluginInfoByWebContents(webContents)
    if (!pluginInfo) {
      throw new Error('无法获取插件信息')
    }

    // 仅允许登记清单中实际声明的工具。
    const declaredTools = this.getDeclaredToolsByPath(pluginInfo.path)
    if (!Object.hasOwn(declaredTools, toolName)) {
      throw new Error(`工具 "${toolName}" 未在 plugin.json 中声明`)
    }

    this.registrations.register(webContents, toolName)
  }

  /**
   * 读取被用户禁用 MCP 工具暴露的插件路径集合。
   */
  private getDisabledPluginPaths(): Set<string> {
    const data = databaseAPI.dbGet(MCP_DISABLED_PLUGINS_DB_KEY)
    return new Set(Array.isArray(data) ? data.filter((item) => typeof item === 'string') : [])
  }

  /**
   * 生成 MCP 对外暴露的工具名，格式为 plugin_tool。
   */
  private buildMcpToolName(pluginName: string, toolName: string): string {
    // 先按双下划线分段（开发插件 name 格式 xxx__dev），各段独立替换非法字符，再用 __ 拼回
    const safePluginName =
      pluginName
        .toLowerCase()
        .split('__')
        .map((part) => part.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''))
        .join('__')
        .replace(/^_+|_+$/g, '') || 'plugin'
    return `${safePluginName}_${toolName}`
  }
}

export default new PluginToolsAPI()
