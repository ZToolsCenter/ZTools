import { createParser, type EventSourceMessage } from 'eventsource-parser'
import OpenAI from 'openai'
import type { AiProvider } from '../../../../shared/aiProviderShared.js'
import type { AiChatProtocolDelta, AiChatProtocolInput } from '../../../core/aiChatTransport.js'
import type { AiReplayContext, AssistantTurn } from './converters'

export type { AssistantTurn }

/** 单轮调用的输入：模型、消息历史、工具与生成参数。 */
export type AdapterInput = AiChatProtocolInput

/** 流式增量回调携带的字段，缺省表示本轮该字段无增量。 */
export type AdapterDelta = AiChatProtocolDelta

/** 三种接口格式的统一调用契约。 */
export interface AiProtocolAdapter {
  /**
   * 非流式调用，返回单轮完整回复。
   * @param input 模型、消息与工具
   * @param signal 中止信号
   * @returns 归一化的助手回复
   */
  complete(input: AdapterInput, signal: AbortSignal): Promise<AssistantTurn>
  /**
   * 流式调用，实时回传增量并在结束时返回完整回复。
   * @param input 模型、消息与工具
   * @param signal 中止信号
   * @param onDelta 接收文本与推理增量的回调
   * @returns 归一化的助手回复
   */
  stream(
    input: AdapterInput,
    signal: AbortSignal,
    onDelta: (delta: AdapterDelta) => void
  ): Promise<AssistantTurn>
}

/**
 * 使用供应商凭据创建 OpenAI 兼容客户端，供 Chat 与 Responses 适配器复用。
 * @param provider 供应商连接配置
 * @param timeout 请求超时毫秒数；缺省时使用 SDK 默认值
 * @returns OpenAI SDK 客户端
 */
export function createOpenAiClient(provider: AiProvider, timeout?: number): OpenAI {
  return new OpenAI({
    apiKey: provider.apiKey,
    baseURL: provider.apiUrl,
    maxRetries: 0,
    ...(timeout === undefined ? {} : { timeout })
  })
}

/**
 * 规范化插件提交的采样温度。
 * @param value 插件提交的温度值
 * @param maximum 当前协议允许的最大值
 * @returns 有效温度；缺省或非数字时返回 undefined
 */
function normalizeTemperature(value: number | undefined, maximum: number): number | undefined {
  const temperature = Number(value)
  return Number.isFinite(temperature) ? Math.min(maximum, Math.max(0, temperature)) : undefined
}

/**
 * 根据模型能力解析本次请求的温度；模型未声明能力时不发送该字段。
 * @param value 插件请求的温度
 * @param capability 宿主声明的模型温度能力
 * @returns 上游可接受的温度，或不发送时的 undefined
 */
export function resolveModelTemperature(
  value: number | undefined,
  capability: AiChatProtocolInput['modelTemperature']
): number | undefined {
  if (!capability) return undefined
  if (capability.mode === 'fixed') return capability.value
  const requested = normalizeTemperature(value, capability.max)
  const candidate = requested ?? capability.default
  return Math.min(capability.max, Math.max(capability.min, candidate))
}

/**
 * 规范化插件提交的最大输出 token 数。
 * @param value 插件提交的 token 上限
 * @param fallback 缺省时使用的协议默认值
 * @returns 1 到 32768 之间的整数，或缺省值
 */
export function normalizeMaxTokens(
  value: number | undefined,
  fallback?: number
): number | undefined {
  const maxTokens = Number(value)
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) return fallback
  return Math.min(32_768, Math.max(1, Math.round(maxTokens)))
}

/**
 * 构造适配器用于创建和校验回放状态的身份。
 * @param provider 当前供应商
 * @param model 当前远端模型 ID
 * @returns 当前请求的稳定回放身份
 */
export function createReplayContext(provider: AiProvider, model: string): AiReplayContext {
  return { apiFormat: provider.apiFormat, providerId: provider.id, model }
}

/**
 * 将 SDK 值复制为不含原型或不可序列化成员的 JSON 值。
 * @param value 待保存的供应商原始值
 * @returns 可安全跨 IPC 传递的副本；无法序列化时返回 undefined
 */
export function toJsonValue(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown
  } catch {
    return undefined
  }
}

/**
 * 读取 SSE 事件，按流接收顺序派发，并处理 UTF-8 字节边界和兼容的终止哨兵。
 * @param body fetch 返回的响应体。
 * @param onEvent 接收有效 SSE 事件的处理器。
 * @returns 上游结束或收到终止哨兵时完成的 Promise。
 * @throws 上游读取失败或事件处理器抛错时拒绝 Promise。
 */
export async function readSse(
  body: NonNullable<Response['body']>,
  onEvent: (message: EventSourceMessage, payload: string) => void
): Promise<void> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  let endOfStream = false
  let receivedDone = false
  const parser = createParser({
    onEvent(message) {
      if (receivedDone) return
      const payload = message.data.trim()
      if (!payload) return
      // 哨兵后也忽略当前 chunk 中剩余的事件。
      if (payload === '[DONE]') {
        receivedDone = true
        return
      }
      onEvent(message, payload)
    }
  })

  try {
    // 解码器负责跨 chunk 的 UTF-8 字节，解析器负责事件边界和多行字段。
    while (!receivedDone) {
      const { done, value } = await reader.read()
      if (done) {
        endOfStream = true
        break
      }
      parser.feed(value)
    }
  } finally {
    // 提前终止或解析失败时取消上游，并释放对响应体的读取锁。
    if (!endOfStream) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
