import { app } from 'electron'
import type { IncomingMessage, ServerResponse } from 'node:http'
import pluginToolsAPI from '../api/plugin/tools'
import { jsonRpcRequestSchema, type JsonRpcRequest } from '../../shared/schemas/httpMcp'
import { HttpServiceBase, readHttpJsonBody, sendHttpResponse } from './httpServiceBase'

/**
 * JSON-RPC 响应结构。
 */
interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: {
    code: number
    message: string
    data?: unknown
  }
}

/**
 * 用于把内部路由错误映射为标准 JSON-RPC error。
 */
class McpProtocolError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown
  ) {
    super(message)
  }
}

const DB_KEY = 'settings-mcp-server'
const DEFAULT_PORT = 36579
const MCP_PROTOCOL_VERSION = '2025-06-18'

/**
 * MCP 服务实现。
 * 当前使用单一 HTTP 端点 `/mcp` 承载 JSON-RPC 2.0 请求。
 */
class McpServer extends HttpServiceBase {
  /**
   * 处理 MCP 单端点的 CORS、鉴权和请求读取。
   * @param req 当前入站请求。
   * @param res 当前请求的响应对象。
   * @returns 请求处理完成后结束的 Promise。
   */
  protected async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'OPTIONS') {
      sendHttpResponse(res, 204)
      return
    }

    const requestUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = requestUrl.pathname

    if (req.method === 'GET' && pathname === '/mcp') {
      sendHttpResponse(res, 200, {
        name: 'ZTools MCP',
        protocolVersion: MCP_PROTOCOL_VERSION,
        message: 'Use POST /mcp with JSON-RPC 2.0'
      })
      return
    }

    if (req.method !== 'POST' || pathname !== '/mcp') {
      this.sendMcpError(res, null, -32601, 'Method not found')
      return
    }

    // 同时支持标准 Authorization: Bearer 和 ?key= 查询参数鉴权。
    const authHeader = req.headers['authorization']
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
    const queryToken = requestUrl.searchParams.get('key')
    const token = bearerToken || queryToken
    if (!token || token !== this.config.apiKey) {
      this.sendMcpError(res, null, -32001, 'API 密钥无效')
      return
    }

    try {
      const body = await readHttpJsonBody(req)
      await this.handleMcpRequest(res, body)
    } catch (error) {
      console.error('[McpServer] 请求处理失败:', error)
      this.sendMcpError(
        res,
        null,
        error instanceof SyntaxError ? -32700 : -32603,
        error instanceof Error ? error.message : 'Internal error'
      )
    }
  }

  /**
   * 校验 JSON-RPC 基础结构，并将请求转发到 MCP 路由层。
   * @param res 当前请求的响应对象。
   * @param body 已解析的 JSON 值。
   * @returns 请求处理完成后结束的 Promise。
   */
  private async handleMcpRequest(res: ServerResponse, body: unknown): Promise<void> {
    // 拒绝无法识别的请求结构，避免把非法 id 或参数传到路由层。
    const parsed = jsonRpcRequestSchema.safeParse(body)
    if (!parsed.success) {
      this.sendMcpError(res, null, -32600, 'Invalid Request')
      return
    }
    const request = parsed.data
    const id = request.id ?? null

    try {
      const result = await this.routeMcpRequest(request)
      if (request.id === undefined) {
        sendHttpResponse(res, 204)
        return
      }
      this.sendMcpResult(res, id, result)
    } catch (error: unknown) {
      if (error instanceof McpProtocolError) {
        this.sendMcpError(res, id, error.code, error.message, error.data)
        return
      }
      this.sendMcpError(res, id, -32603, error instanceof Error ? error.message : 'Internal error')
    }
  }

  /**
   * 路由 MCP 方法。
   * 当前仅实现 initialize、ping、tools/list、tools/call 等基础能力。
   */
  private async routeMcpRequest(request: JsonRpcRequest): Promise<unknown> {
    switch (request.method) {
      case 'initialize':
        return {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {}
          },
          serverInfo: {
            name: 'ztools-mcp',
            version: app.getVersion()
          }
        }
      case 'notifications/initialized':
        return {}
      case 'ping':
        return {}
      case 'tools/list':
        return {
          tools: pluginToolsAPI
            .getAllDeclaredToolEntries({ includeDisabled: false })
            .map((tool) => ({
              name: tool.mcpName,
              title: `${tool.pluginName} / ${tool.toolName}`,
              description: tool.description,
              inputSchema: tool.inputSchema
            }))
        }
      case 'tools/call':
        return await this.handleToolCall(request.params)
      default:
        throw new McpProtocolError(-32601, `Method not found: ${request.method}`)
    }
  }

  /**
   * 执行 tools/call：
   * 先解析工具名，再按需唤起插件，最后调用 preload 中注册的 handler。
   */
  private async handleToolCall(params?: Record<string, unknown>): Promise<unknown> {
    const toolName = typeof params?.name === 'string' ? params.name : ''
    if (!toolName) {
      throw new McpProtocolError(-32602, 'tools/call 缺少 name 参数')
    }

    const toolEntry = pluginToolsAPI
      .getAllDeclaredToolEntries({ includeDisabled: false })
      .find((tool) => tool.mcpName === toolName)
    if (!toolEntry) {
      throw new McpProtocolError(-32602, `未找到工具: ${toolName}`)
    }

    const webContents = await pluginToolsAPI.ensurePluginToolReady(
      toolEntry.pluginPath,
      toolEntry.toolName
    )
    if (!webContents) {
      throw new McpProtocolError(-32000, `插件 "${toolEntry.pluginName}" 未能就绪`)
    }

    const result = await pluginToolsAPI.executeRegisteredTool(
      webContents,
      toolEntry.toolName,
      params?.arguments ?? {}
    )

    // 插件可直接返回 MCP 标准 content 数组（支持 text/image 等多模态内容）
    if (result && typeof result === 'object' && Array.isArray((result as any).content)) {
      return { content: (result as any).content }
    }

    return {
      // 同时返回文本结果和结构化结果，方便标准 MCP 客户端和调试工具消费。
      content: [
        {
          type: 'text',
          text: this.stringifyToolResult(result)
        }
      ],
      ...(result !== undefined ? { structuredContent: result } : {})
    }
  }

  /**
   * 将任意工具返回值转成 MCP 文本内容，便于通用客户端展示。
   */
  private stringifyToolResult(result: unknown): string {
    if (typeof result === 'string') return result
    if (result === undefined) return ''
    return JSON.stringify(result)
  }

  /**
   * 发送 JSON-RPC 成功结果。
   * @param res 当前请求的响应对象。
   * @param id 对应请求的 ID。
   * @param result 方法执行结果。
   * @returns 无返回值。
   */
  private sendMcpResult(res: ServerResponse, id: string | number | null, result: unknown): void {
    const response: JsonRpcResponse = {
      jsonrpc: '2.0',
      id,
      result
    }
    sendHttpResponse(res, 200, response)
  }

  /**
   * 发送 JSON-RPC 错误结果。
   * @param res 当前请求的响应对象。
   * @param id 对应请求的 ID，无法识别时为 null。
   * @param code JSON-RPC 错误码。
   * @param message 错误说明。
   * @param data 可选的错误详情。
   * @returns 无返回值。
   */
  private sendMcpError(
    res: ServerResponse,
    id: string | number | null,
    code: number,
    message: string,
    data?: unknown
  ): void {
    const response: JsonRpcResponse = {
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {})
      }
    }
    sendHttpResponse(res, 200, response)
  }
}

export default new McpServer('McpServer', '0.0.0.0', DB_KEY, DEFAULT_PORT)
