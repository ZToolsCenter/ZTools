import type { AiProvider } from '../../../../shared/aiProviderShared.js'
import { AnthropicMessagesAdapter } from './anthropicMessages'
import { OpenAiChatAdapter } from './openaiChat'
import { OpenAiResponsesAdapter } from './openaiResponses'
import { createOpenAiClient, type AiProtocolAdapter } from './shared'

export type { AdapterDelta, AdapterInput, AiProtocolAdapter, AssistantTurn } from './shared'

/**
 * 按供应商配置的接口格式选择对应适配器。
 * @param provider 已解析的供应商连接配置
 * @param timeout 请求超时毫秒数；缺省时使用 SDK 默认值
 * @returns 该供应商的接口适配器
 * @throws 供应商配置了未知接口格式时抛错。
 */
export function createAdapter(provider: AiProvider, timeout?: number): AiProtocolAdapter {
  switch (provider.apiFormat) {
    case 'openai-chat':
      return new OpenAiChatAdapter(provider, createOpenAiClient(provider, timeout))
    case 'openai-responses':
      return new OpenAiResponsesAdapter(provider, createOpenAiClient(provider, timeout))
    case 'anthropic-messages':
      return new AnthropicMessagesAdapter(provider)
    default:
      // 理论上不会到达，防御未知格式以避免静默失败。
      throw new Error(`不支持的接口格式: ${String(provider.apiFormat)}`)
  }
}
