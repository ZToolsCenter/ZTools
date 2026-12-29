import type OpenAI from 'openai'
import type { AiProvider } from '../../../../shared/aiProviderShared.js'
import { normalizeAiTokenUsage, resolveAiReasoningPolicy } from '../../../core/aiChatTransport.js'
import { fromResponsesOutput, toResponsesInput, toResponsesTools } from './converters'
import {
  createReplayContext,
  normalizeMaxTokens,
  resolveModelTemperature,
  type AdapterDelta,
  type AdapterInput,
  type AiProtocolAdapter,
  type AssistantTurn
} from './shared'
import { ToolCallStream } from './toolCallStream'

/**
 * 将标准推理档位映射为 Responses API 的 reasoning 和 include 参数。
 * @param input 当前单轮请求
 * @returns 可合并进 Responses 请求体的推理参数
 */
function buildResponsesReasoning(input: AdapterInput): Record<string, unknown> {
  const policy = resolveAiReasoningPolicy(input.model, input.modelReasoning, input.reasoningEffort)
  if (!policy.effort) return {}
  if (policy.effort === 'off') {
    const disabledEffort = typeof policy.wireValue === 'string' ? policy.wireValue : 'none'
    return { reasoning: { effort: disabledEffort } }
  }
  const effort = typeof policy.wireValue === 'string' ? policy.wireValue : policy.effort
  return {
    reasoning: { effort, summary: 'auto' },
    include: ['reasoning.encrypted_content']
  }
}

/**
 * OpenAI Responses API 适配器。
 */
export class OpenAiResponsesAdapter implements AiProtocolAdapter {
  /**
   * 使用供应商配置和已初始化的 SDK 客户端创建适配器。
   * @param provider 当前供应商。
   * @param client 当前供应商的 OpenAI 客户端。
   * @returns 新的 Responses API 适配器。
   */
  constructor(
    private readonly provider: AiProvider,
    private readonly client: OpenAI
  ) {}

  /**
   * 通过 Responses API 执行非流式单轮请求。
   * @param input 模型、消息、工具与生成参数
   * @param signal 请求中止信号
   * @returns 归一化的助手回复
   */
  public async complete(input: AdapterInput, signal: AbortSignal): Promise<AssistantTurn> {
    const tools = toResponsesTools(input.tools)
    const temperature = resolveModelTemperature(input.temperature, input.modelTemperature)
    const maxOutputTokens = normalizeMaxTokens(input.maxTokens)
    const context = createReplayContext(this.provider, input.model)
    const reasoning = buildResponsesReasoning(input)
    // store:false 使请求无状态化，工具调用历史由输入项完整回传。
    const params = {
      model: input.model,
      input: toResponsesInput(input.messages, context),
      store: false,
      ...(tools ? { tools, ...(input.toolChoice ? { tool_choice: input.toolChoice } : {}) } : {}),
      ...(temperature === undefined ? {} : { temperature }),
      ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
      ...reasoning
    } as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming
    const response = await this.client.responses.create(params, { signal })
    return {
      ...fromResponsesOutput(response.output, context, {
        id: response.id,
        status: response.status
      }),
      finishReason: response.output.some((item) => item.type === 'function_call')
        ? 'tool_calls'
        : 'stop',
      usage: normalizeAiTokenUsage(response.usage)
    }
  }

  /**
   * 通过 Responses API 执行流式单轮请求。
   * @param input 模型、消息、工具与生成参数
   * @param signal 请求中止信号
   * @param onDelta 正文与推理增量接收器
   * @returns 流结束后的完整助手回复
   * @throws 响应失败、不完整或缺少完成事件时抛出错误
   */
  public async stream(
    input: AdapterInput,
    signal: AbortSignal,
    onDelta: (delta: AdapterDelta) => void
  ): Promise<AssistantTurn> {
    const tools = toResponsesTools(input.tools)
    const temperature = resolveModelTemperature(input.temperature, input.modelTemperature)
    const maxOutputTokens = normalizeMaxTokens(input.maxTokens)
    const context = createReplayContext(this.provider, input.model)
    const reasoning = buildResponsesReasoning(input)
    const params = {
      model: input.model,
      input: toResponsesInput(input.messages, context),
      store: false,
      stream: true,
      ...(tools ? { tools, ...(input.toolChoice ? { tool_choice: input.toolChoice } : {}) } : {}),
      ...(temperature === undefined ? {} : { temperature }),
      ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
      ...reasoning
    } as unknown as OpenAI.Responses.ResponseCreateParamsStreaming
    const stream = await this.client.responses.create(params, { signal })

    let completed: OpenAI.Responses.Response | null = null
    let usage: ReturnType<typeof normalizeAiTokenUsage>
    // 协议 output_index 包含 reasoning、message 等所有输出项；对外工具索引必须单独连续编号。
    const toolCalls = new ToolCallStream()
    const outputToolIndexes = new Map<number, number>()
    const itemToolIndexes = new Map<string, number>()
    let nextToolCallIndex = 0

    /**
     * 将 Responses 的输出索引和 item ID 绑定到同一个工具索引。
     * @param itemId 响应输出项的 ID。
     * @param outputIndex 在全部输出项中的索引。
     * @returns 对外发布的连续工具索引。
     */
    function resolveToolIndex(itemId: string, outputIndex: number): number {
      const index =
        (itemId ? itemToolIndexes.get(itemId) : undefined) ??
        (Number.isFinite(outputIndex) ? outputToolIndexes.get(outputIndex) : undefined) ??
        nextToolCallIndex++
      // 无论先收到 added 还是 delta，后续事件都应使用同一个工具索引。
      if (Number.isFinite(outputIndex)) outputToolIndexes.set(outputIndex, index)
      if (itemId) itemToolIndexes.set(itemId, index)
      return index
    }

    for await (const event of stream) {
      // 文本与推理增量实时回传，工具调用在 completed 事件中一次性归一化。
      if (event.type === 'response.output_text.delta') {
        onDelta({ content: event.delta })
      } else if (event.type === 'response.reasoning_text.delta') {
        onDelta({ reasoningContent: event.delta })
      } else if (event.type === 'response.output_item.added') {
        const eventRecord = event as unknown as Record<string, unknown>
        const item = eventRecord.item as Record<string, unknown> | undefined
        if (item?.type === 'function_call') {
          const outputIndex = Number(eventRecord.output_index)
          const itemId = typeof item.id === 'string' ? item.id : ''
          toolCalls.start(resolveToolIndex(itemId, outputIndex), {
            id: typeof item.call_id === 'string' ? item.call_id : undefined,
            name: typeof item.name === 'string' ? item.name : undefined
          })
        }
      } else if (event.type === 'response.function_call_arguments.delta') {
        const eventRecord = event as unknown as Record<string, unknown>
        const itemId = typeof eventRecord.item_id === 'string' ? eventRecord.item_id : ''
        const outputIndex = Number(eventRecord.output_index)
        const index = resolveToolIndex(itemId, outputIndex)
        // Responses 的 item_id 与工具 call_id 可能不同，已有 output_item 信息优先保留。
        toolCalls.start(index, { fallbackId: itemId })
        const argumentsDelta = typeof eventRecord.delta === 'string' ? eventRecord.delta : ''
        onDelta({ toolCall: toolCalls.delta(index, argumentsDelta) })
      } else if (event.type === 'response.completed') {
        completed = event.response
        usage = normalizeAiTokenUsage(event.response.usage)
      } else if (event.type === 'response.failed' || event.type === 'response.incomplete') {
        throw new Error('Responses API 返回失败或不完整事件')
      }
    }
    if (!completed) throw new Error('Responses API 未返回完整响应')
    // completed 携带最终参数及原生回放项，可能包含增量中没有发送的数据。
    const turn = fromResponsesOutput(completed.output, context, {
      id: completed.id,
      status: completed.status
    })
    return {
      ...turn,
      finishReason: turn.toolCalls.length ? 'tool_calls' : 'stop',
      usage
    }
  }
}
