import type { EventSourceMessage } from 'eventsource-parser'
import type { AiProvider } from '../../../../shared/aiProviderShared.js'
import { normalizeAiTokenUsage, resolveAiReasoningPolicy } from '../../../core/aiChatTransport.js'
import {
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  fromAnthropicContent,
  toAnthropicMessages,
  toAnthropicTools,
  type AiReplayContext
} from './converters'
import {
  createReplayContext,
  normalizeMaxTokens,
  readSse,
  resolveModelTemperature,
  toJsonValue,
  type AdapterDelta,
  type AdapterInput,
  type AiProtocolAdapter,
  type AssistantTurn
} from './shared'
import { parseToolCallArguments, ToolCallStream } from './toolCallStream'

const ANTHROPIC_THINKING_BUDGETS: Record<string, number> = {
  minimal: 1024,
  low: 2048,
  medium: 4096,
  high: 8192,
  xhigh: 16_384,
  max: 32_768
}

/**
 * 将标准推理档位映射为 Anthropic extended thinking 预算。
 * @param input 当前单轮请求
 * @param maxTokens 已规范化的最大输出 token 数
 * @returns Anthropic thinking 参数；未启用推理时返回 undefined
 * @throws 输出上限无法容纳 Anthropic 最低 thinking 预算时抛出 INVALID_REQUEST
 */
function buildAnthropicThinking(
  input: AdapterInput,
  maxTokens: number
): Record<string, unknown> | undefined {
  const policy = resolveAiReasoningPolicy(input.model, input.modelReasoning, input.reasoningEffort)
  if (!policy.effort || policy.effort === 'off') return undefined
  if (maxTokens < 2048) {
    const error = new Error('Anthropic extended thinking 要求 maxTokens 至少为 2048') as Error & {
      normalizedCode?: string
    }
    error.normalizedCode = 'INVALID_REQUEST'
    throw error
  }
  const numericWireValue = Number(policy.wireValue)
  const requestedBudget =
    typeof policy.wireValue === 'string' && Number.isFinite(numericWireValue)
      ? Math.round(numericWireValue)
      : ANTHROPIC_THINKING_BUDGETS[policy.effort] || 1024
  // 至少为正文保留 1024 token，并满足 Anthropic 的最低 thinking 预算。
  const budgetTokens = Math.max(1024, Math.min(requestedBudget, maxTokens - 1024))
  return { type: 'enabled', budget_tokens: budgetTokens }
}

/**
 * Anthropic Messages API 适配器，使用原生 fetch 以避免新增依赖并兼容自定义中转地址。
 */
export class AnthropicMessagesAdapter implements AiProtocolAdapter {
  /**
   * 绑定 Anthropic 请求所需的供应商配置。
   * @param provider 当前供应商。
   * @returns 新的 Messages API 适配器。
   */
  constructor(private readonly provider: AiProvider) {}

  /**
   * 通过 Anthropic Messages 执行非流式单轮请求。
   * @param input 模型、消息、工具与生成参数
   * @param signal 请求中止信号
   * @returns 归一化的助手回复
   */
  public async complete(input: AdapterInput, signal: AbortSignal): Promise<AssistantTurn> {
    const response = await this.request(this.buildBody(input, false), signal)
    // 非流式响应体为单个 JSON 对象，content 字段即模型输出块。
    const json = (await response.json()) as {
      content?: unknown
      stop_reason?: unknown
      usage?: unknown
    }
    const turn = fromAnthropicContent(json.content, createReplayContext(this.provider, input.model))
    return {
      ...turn,
      finishReason: turn.toolCalls.length ? 'tool_calls' : String(json.stop_reason || 'end_turn'),
      usage: normalizeAiTokenUsage(json.usage)
    }
  }

  /**
   * 通过 Anthropic Messages 执行流式单轮请求。
   * @param input 模型、消息、工具与生成参数
   * @param signal 请求中止信号
   * @param onDelta 正文与推理增量接收器
   * @returns 流结束后的完整助手回复
   */
  public async stream(
    input: AdapterInput,
    signal: AbortSignal,
    onDelta: (delta: AdapterDelta) => void
  ): Promise<AssistantTurn> {
    const response = await this.request(this.buildBody(input, true), signal)
    return parseAnthropicSse(
      response.body,
      onDelta,
      createReplayContext(this.provider, input.model)
    )
  }

  /**
   * 构造 Anthropic Messages 请求体。
   * @param input 模型、消息与工具
   * @param stream 是否流式
   * @returns 请求体对象
   * @throws 推理预算不足，或 extended thinking 与强制工具选择冲突时抛出错误。
   */
  private buildBody(input: AdapterInput, stream: boolean): Record<string, unknown> {
    const context = createReplayContext(this.provider, input.model)
    const { system, messages } = toAnthropicMessages(input.messages, context)
    const temperature = resolveModelTemperature(input.temperature, input.modelTemperature)
    const maxTokens = normalizeMaxTokens(input.maxTokens, ANTHROPIC_DEFAULT_MAX_TOKENS)!
    const thinking = buildAnthropicThinking(input, maxTokens)
    // 强制工具选择与 extended thinking 在 Anthropic 协议中互斥，提前返回稳定错误。
    if (thinking && input.toolChoice === 'required') {
      const error = new Error(
        'Anthropic extended thinking 不支持 required toolChoice，请使用 auto 或关闭推理'
      ) as Error & { normalizedCode?: string }
      error.normalizedCode = 'INVALID_REQUEST'
      throw error
    }
    // max_tokens 是 Anthropic 必填字段，缺省时使用较高默认值减少截断。
    const body: Record<string, unknown> = {
      model: input.model,
      messages,
      max_tokens: maxTokens,
      stream
    }
    // Anthropic extended thinking 不接受 temperature，启用时交由模型使用默认采样策略。
    if (temperature !== undefined && !thinking) body.temperature = temperature
    if (thinking) body.thinking = thinking
    if (system) body.system = system
    const tools = input.toolChoice === 'none' ? undefined : toAnthropicTools(input.tools)
    if (tools) body.tools = tools
    if (tools && input.toolChoice) {
      body.tool_choice = { type: input.toolChoice === 'required' ? 'any' : 'auto' }
    }
    return body
  }

  /**
   * 发起 Anthropic 请求并校验响应状态。
   * @param body 请求体
   * @param signal 中止信号
   * @returns fetch 响应
   * @throws 鉴权或参数错误时抛出携带状态码与响应文本的错误
   */
  private async request(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    const endpoint = buildAnthropicEndpoint(this.provider.apiUrl)
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.provider.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body),
      signal
    })
    if (!response.ok) {
      // 读取错误响应体以便定位鉴权或参数问题。
      const errorText = await response.text().catch(() => '')
      const error = new Error(
        `Anthropic 请求失败 (${response.status}): ${errorText || response.statusText}`
      ) as Error & { status?: number }
      error.status = response.status
      throw error
    }
    return response
  }
}

/**
 * 根据供应商地址构造 Anthropic Messages 接口地址。
 * @param apiUrl 用户填写的接口地址
 * @returns 完整的 /messages 端点
 */
function buildAnthropicEndpoint(apiUrl: string): string {
  const base = apiUrl.replace(/\/+$/, '')
  // 已包含 /v1 的中转地址直接拼接 /messages，否则补 /v1/messages。
  return base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`
}

/**
 * 解析 Anthropic 流式响应的 SSE，实时回传增量并累积工具调用。
 * @param body fetch 响应的可读流
 * @param onDelta 接收文本与推理增量的回调
 * @param context 当前协议、供应商与模型身份
 * @returns 归一化的助手回复
 * @throws 流中断或收到 error 事件时抛出错误
 */
async function parseAnthropicSse(
  body: Response['body'],
  onDelta: (delta: AdapterDelta) => void,
  context: AiReplayContext
): Promise<AssistantTurn> {
  if (!body) throw new Error('Anthropic 流式响应缺少 body')
  let fullContent = ''
  let fullReasoning = ''
  let finishReason: string | undefined
  let usage: ReturnType<typeof normalizeAiTokenUsage>
  const usageSource: Record<string, unknown> = {}
  // 每个 content_block 的状态按 index 跟踪，content_block_stop 时完成工具调用解析。
  const toolBlocks = new ToolCallStream()
  const nativeBlocks = new Map<number, Record<string, unknown>>()

  /**
   * 将完整 SSE 事件应用到当前 Anthropic 回复和增量回调。
   * @param message 解析器派发的 SSE 消息。
   * @param payload 去除首尾空白的事件数据。
   * @returns 无返回值。
   * @throws JSON 无效或收到服务端错误事件时抛出错误。
   */
  function onEvent({ data }: EventSourceMessage, payload: string): void {
    const event = JSON.parse(payload) as Record<string, unknown>
    const type = typeof event.type === 'string' ? event.type : ''

    if (type === 'content_block_start') {
      const index = event.index as number
      const block = event.content_block as Record<string, unknown> | undefined
      const serializableBlock = toJsonValue(block)
      if (serializableBlock && typeof serializableBlock === 'object') {
        nativeBlocks.set(index, serializableBlock as Record<string, unknown>)
      }
      if (block && block.type === 'tool_use') {
        // 中转服务重新发送同一索引的 start 时，以新块为准。
        toolBlocks.finalize(index)
        toolBlocks.start(index, {
          id: typeof block.id === 'string' ? block.id : '',
          name: typeof block.name === 'string' ? block.name : ''
        })
      }
    } else if (type === 'content_block_delta') {
      const index = event.index as number
      const delta = event.delta as Record<string, unknown> | undefined
      if (!delta) return
      // 文本增量：回传并累积为最终内容。
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        fullContent += delta.text
        const block = nativeBlocks.get(index) ?? { type: 'text', text: '' }
        block.text = `${typeof block.text === 'string' ? block.text : ''}${delta.text}`
        nativeBlocks.set(index, block)
        onDelta({ content: delta.text })
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        fullReasoning += delta.thinking
        const block = nativeBlocks.get(index) ?? { type: 'thinking', thinking: '' }
        block.thinking = `${typeof block.thinking === 'string' ? block.thinking : ''}${delta.thinking}`
        nativeBlocks.set(index, block)
        onDelta({ reasoningContent: delta.thinking })
      } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
        // signature 必须与 thinking 块一起回放，否则 Anthropic 会拒绝后续工具轮次。
        const block = nativeBlocks.get(index) ?? { type: 'thinking', thinking: '' }
        block.signature = `${typeof block.signature === 'string' ? block.signature : ''}${delta.signature}`
        nativeBlocks.set(index, block)
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const toolCall = toolBlocks.delta(index, delta.partial_json)
        if (toolCall) onDelta({ toolCall })
      }
    } else if (type === 'message_start') {
      const message = event.message as Record<string, unknown> | undefined
      const initialUsage = message?.usage
      if (initialUsage && typeof initialUsage === 'object') {
        Object.assign(usageSource, initialUsage)
        usage = normalizeAiTokenUsage(usageSource)
        if (usage) onDelta({ usage })
      }
    } else if (type === 'message_delta') {
      const messageDelta = event.delta as Record<string, unknown> | undefined
      if (typeof messageDelta?.stop_reason === 'string') finishReason = messageDelta.stop_reason
      if (event.usage && typeof event.usage === 'object') Object.assign(usageSource, event.usage)
      usage = normalizeAiTokenUsage(usageSource)
      if (usage) onDelta({ usage })
    } else if (type === 'content_block_stop') {
      const index = event.index as number
      const toolCall = toolBlocks.finalize(index)
      if (toolCall) {
        // 在原生回放块中写入 JSON 参数，解析失败时保留工具调用并回退为空对象。
        const block = nativeBlocks.get(index) ?? {
          type: 'tool_use',
          id: toolCall.id,
          name: toolCall.name
        }
        block.input = parseToolCallArguments(toolCall.arguments)
        nativeBlocks.set(index, block)
      }
    } else if (type === 'error') {
      const error = event.error as Record<string, unknown> | undefined
      throw new Error(
        `Anthropic 流式响应错误: ${typeof error?.message === 'string' ? error.message : data}`
      )
    }
  }

  await readSse(body, onEvent)

  const nativeContent = Array.from(nativeBlocks.entries())
    .sort(([left], [right]) => left - right)
    .map(([, block]) => block)
  const turn = fromAnthropicContent(nativeContent, context)
  return {
    ...turn,
    // 兼容缺少 content_block_start 的中转站，以已流式投递的文本作为最终兜底。
    content: turn.content || fullContent,
    reasoningContent: turn.reasoningContent || fullReasoning || undefined,
    finishReason: finishReason || (turn.toolCalls.length ? 'tool_use' : 'end_turn'),
    usage
  }
}
