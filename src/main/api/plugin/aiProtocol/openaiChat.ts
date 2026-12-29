import type OpenAI from 'openai'
import type { AiProvider } from '../../../../shared/aiProviderShared.js'
import {
  extractAiReasoningDelta,
  isCompatibleAiChatReplayState,
  normalizeAiTokenUsage,
  resolveAiReasoningPolicy,
  type AiChatMessage,
  type AiChatReplayState,
  type AiChatTool,
  type AiToolCall
} from '../../../core/aiChatTransport.js'
import {
  normalizeMaxTokens,
  resolveModelTemperature,
  toJsonValue,
  type AdapterDelta,
  type AdapterInput,
  type AiProtocolAdapter,
  type AssistantTurn
} from './shared'
import { ToolCallStream } from './toolCallStream'

const CHAT_REASONING_FIELDS = new Set([
  'reasoning_content',
  'reasoning',
  'reasoning_text',
  'reasoning_details'
])

/**
 * 从 Chat 助手消息恢复供应商原始推理字段。
 * @param message 待转换的标准助手消息
 * @param provider 当前供应商
 * @param model 当前远端模型 ID
 * @returns 可合并进 Chat assistant message 的原生推理字段
 */
function readChatReasoningReplay(
  message: AiChatMessage,
  provider: AiProvider,
  model: string
): Record<string, unknown> {
  if (!isCompatibleAiChatReplayState(message.replay_state, 'openai-chat', provider.id, model)) {
    return {}
  }
  const result: Record<string, unknown> = {}
  for (const block of message.replay_state.blocks ?? []) {
    const field = typeof block.field === 'string' ? block.field : ''
    if (block.type !== 'reasoning' || !CHAT_REASONING_FIELDS.has(field)) continue
    const value = block.value
    const previous = result[field]
    if (typeof previous === 'string' && typeof value === 'string') {
      result[field] = previous + value
    } else if (Array.isArray(previous) && Array.isArray(value)) {
      result[field] = [...previous, ...value]
    } else if (value !== undefined) {
      result[field] = value
    }
  }
  return result
}

/**
 * 采集 Chat 响应中的原始推理字段，保留字段身份和结构。
 * @param source Chat 完整消息或流式 delta
 * @returns 可序列化的推理回放块
 */
function collectChatReasoningReplayBlocks(source: unknown): Array<Record<string, unknown>> {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return []
  const record = source as Record<string, unknown>
  const blocks: Array<Record<string, unknown>> = []
  for (const field of CHAT_REASONING_FIELDS) {
    if (record[field] === undefined) continue
    const value = toJsonValue(record[field])
    if (value !== undefined) blocks.push({ type: 'reasoning', field, value })
  }
  return blocks
}

/**
 * 创建 Chat Completions 的版本化回放状态。
 * @param provider 当前供应商
 * @param model 当前远端模型 ID
 * @param blocks 原始推理字段块
 * @param responseId 可选的 Chat 响应 ID
 * @returns 可附加到统一助手结果的回放状态
 */
function createChatReplayState(
  provider: AiProvider,
  model: string,
  blocks: Array<Record<string, unknown>>,
  responseId?: string
): AiChatReplayState {
  return {
    version: 1,
    apiFormat: 'openai-chat',
    providerId: provider.id,
    model,
    ...(responseId ? { response: { id: responseId } } : {}),
    blocks
  }
}

/**
 * 将插件消息转为 OpenAI Chat Completions 的消息参数。
 * @param messages 标准消息历史
 * @param provider 当前供应商
 * @param model 当前远端模型 ID
 * @returns OpenAI SDK 消息参数数组
 */
function convertMessages(
  messages: AiChatMessage[],
  provider: AiProvider,
  model: string
): OpenAI.ChatCompletionMessageParam[] {
  return messages.map((msg) => {
    // 助手消息保留 reasoning_content 与 tool_calls，解决 DeepSeek thinking mode 透传。
    if (msg.role === 'assistant') {
      const assistantMsg: Record<string, unknown> = {
        role: 'assistant',
        content: msg.content || ''
      }
      const replayedReasoning = readChatReasoningReplay(msg, provider, model)
      if (Object.keys(replayedReasoning).length) {
        Object.assign(assistantMsg, replayedReasoning)
      } else if (msg.reasoning_content) {
        // 旧历史没有匹配的 replay state 时继续使用兼容性最好的 reasoning_content。
        assistantMsg.reasoning_content = msg.reasoning_content
      }
      if (msg.tool_calls?.length) {
        assistantMsg.tool_calls = msg.tool_calls
      }
      return assistantMsg as unknown as OpenAI.ChatCompletionMessageParam
    }
    if (msg.role === 'tool') {
      return {
        role: 'tool' as const,
        content: (typeof msg.content === 'string' ? msg.content : '') || '',
        tool_call_id: msg.tool_call_id || ''
      }
    }
    // user 消息支持字符串或内容块数组（多模态）。
    if (msg.role === 'user' && Array.isArray(msg.content)) {
      return {
        role: 'user' as const,
        content: msg.content as OpenAI.ChatCompletionContentPart[]
      }
    }
    return {
      role: msg.role as 'system' | 'user',
      content: (typeof msg.content === 'string' ? msg.content : '') || ''
    }
  })
}

/**
 * 将插件工具定义转为 OpenAI Chat Completions 的工具参数。
 * @param tools 可选的工具列表
 * @returns OpenAI SDK 工具参数数组
 */
function convertChatTools(tools?: AiChatTool[]): OpenAI.ChatCompletionTool[] {
  return (tools ?? [])
    .filter((tool) => tool.function)
    .map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.function!.name,
        description: tool.function!.description,
        parameters: tool.function!.parameters as OpenAI.FunctionParameters
      }
    }))
}

/**
 * 从 Chat Completions 返回中提取函数类型的工具调用。
 * @param toolCalls 模型返回的原始工具调用
 * @returns 归一化的 ToolCall 数组
 */
function extractChatToolCalls(toolCalls?: OpenAI.ChatCompletionMessageToolCall[]): AiToolCall[] {
  if (!toolCalls?.length) return []
  return toolCalls
    .filter(
      (toolCall): toolCall is OpenAI.ChatCompletionMessageFunctionToolCall =>
        toolCall.type === 'function'
    )
    .map((toolCall) => ({
      id: toolCall.id,
      type: 'function' as const,
      function: {
        name: toolCall.function.name,
        arguments: toolCall.function.arguments
      }
    }))
}

/**
 * OpenAI Chat Completions 适配器，沿用既有调用与透传逻辑。
 */
export class OpenAiChatAdapter implements AiProtocolAdapter {
  /**
   * 使用供应商配置和已初始化的 SDK 客户端创建适配器。
   * @param provider 当前供应商。
   * @param client 当前供应商的 OpenAI 客户端。
   * @returns 新的 Chat Completions 适配器。
   */
  constructor(
    private readonly provider: AiProvider,
    private readonly client: OpenAI
  ) {}

  /**
   * 通过 Chat Completions 执行非流式单轮请求。
   * @param input 模型、消息、工具与生成参数
   * @param signal 请求中止信号
   * @returns 归一化的助手回复
   */
  public async complete(input: AdapterInput, signal: AbortSignal): Promise<AssistantTurn> {
    const tools = convertChatTools(input.tools)
    const temperature = resolveModelTemperature(input.temperature, input.modelTemperature)
    const maxTokens = normalizeMaxTokens(input.maxTokens)
    const reasoning = resolveAiReasoningPolicy(
      input.model,
      input.modelReasoning,
      input.reasoningEffort
    )
    const response = await this.client.chat.completions.create(
      {
        model: input.model,
        messages: convertMessages(input.messages, this.provider, input.model),
        ...(tools.length ? { tools, tool_choice: input.toolChoice || 'auto' } : {}),
        ...(temperature === undefined ? {} : { temperature }),
        ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
        ...reasoning.request
      },
      { signal }
    )

    const choice = response.choices[0]
    if (!choice) return { content: '', toolCalls: [] }
    const assistantMsg = choice.message
    // 按模型配置提取供应商返回的非标准推理字段。
    const reasoningContent = extractAiReasoningDelta(assistantMsg, reasoning.responseFields)
    const replayBlocks = collectChatReasoningReplayBlocks(assistantMsg)
    return {
      content: assistantMsg.content || '',
      reasoningContent,
      toolCalls: extractChatToolCalls(assistantMsg.tool_calls),
      finishReason: choice.finish_reason || undefined,
      usage: normalizeAiTokenUsage(response.usage),
      replayState: createChatReplayState(this.provider, input.model, replayBlocks, response.id)
    }
  }

  /**
   * 通过 Chat Completions 执行流式单轮请求。
   * @param input 模型、消息、工具与生成参数
   * @param signal 请求中止信号
   * @param onDelta 正文与推理增量接收器
   * @returns 流结束后的完整助手回复
   * @throws 流在结束标记前中止或关闭时抛出错误。
   */
  public async stream(
    input: AdapterInput,
    signal: AbortSignal,
    onDelta: (delta: AdapterDelta) => void
  ): Promise<AssistantTurn> {
    const tools = convertChatTools(input.tools)
    const temperature = resolveModelTemperature(input.temperature, input.modelTemperature)
    const maxTokens = normalizeMaxTokens(input.maxTokens)
    const reasoning = resolveAiReasoningPolicy(
      input.model,
      input.modelReasoning,
      input.reasoningEffort
    )
    const stream = await this.client.chat.completions.create(
      {
        model: input.model,
        messages: convertMessages(input.messages, this.provider, input.model),
        stream: true,
        stream_options: { include_usage: true },
        ...(tools.length ? { tools, tool_choice: input.toolChoice || 'auto' } : {}),
        ...(temperature === undefined ? {} : { temperature }),
        ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
        ...reasoning.request
      },
      { signal }
    )

    let fullContent = ''
    let fullReasoning = ''
    let finishReason: string | undefined
    let usage: ReturnType<typeof normalizeAiTokenUsage>
    let responseId: string | undefined
    const replayBlocks: Array<Record<string, unknown>> = []
    // 工具调用按 index 累积参数片段，流结束后统一归一化。
    const toolCalls = new ToolCallStream()

    for await (const chunk of stream) {
      if (chunk.id) responseId = chunk.id
      const delta = chunk.choices[0]?.delta
      if (chunk.choices[0]?.finish_reason) {
        finishReason = chunk.choices[0].finish_reason
      }
      const chunkUsage = normalizeAiTokenUsage(chunk.usage)
      if (delta) {
        replayBlocks.push(...collectChatReasoningReplayBlocks(delta))
        const reasoningDelta = extractAiReasoningDelta(delta, reasoning.responseFields)
        const contentDelta = delta.content || ''

        if (contentDelta || reasoningDelta) {
          fullContent += contentDelta
          fullReasoning += reasoningDelta || ''
          onDelta({
            content: contentDelta || undefined,
            reasoningContent: reasoningDelta || undefined
          })
        }

        if (delta.tool_calls) {
          // Chat 可以在首个片段同时提供身份和参数。
          for (const toolCall of delta.tool_calls) {
            toolCalls.start(toolCall.index, {
              id: toolCall.id,
              name: toolCall.function?.name
            })
            onDelta({
              toolCall: toolCalls.delta(toolCall.index, toolCall.function?.arguments || '')
            })
          }
        }
      }
      // usage 表示本分片之前全部增量的统计结果，固定在正文和工具事件之后发布。
      if (chunkUsage) {
        usage = chunkUsage
        onDelta({ usage: chunkUsage })
      }
    }

    if (!finishReason) {
      const error = new Error(
        signal.aborted ? 'AI 请求已中止' : 'OpenAI Chat 流在完成标记前关闭'
      ) as Error & {
        normalizedCode?: string
      }
      error.normalizedCode = signal.aborted ? 'ABORTED' : 'STREAM_CLOSED'
      throw error
    }

    return {
      content: fullContent,
      reasoningContent: fullReasoning || undefined,
      toolCalls: toolCalls.finalizeAll().map((toolCall) => ({
        id: toolCall.id,
        type: 'function' as const,
        function: { name: toolCall.name, arguments: toolCall.arguments }
      })),
      finishReason,
      usage,
      replayState: createChatReplayState(this.provider, input.model, replayBlocks, responseId)
    }
  }
}
