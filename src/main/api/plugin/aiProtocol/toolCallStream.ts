import type { AiChatProtocolDelta } from '../../../core/aiChatTransport.js'

interface ToolCallIdentity {
  id?: string
  name?: string
  fallbackId?: string
}

interface CompletedToolCall {
  id: string
  name: string
  arguments: string
}

type ToolCallDelta = NonNullable<AiChatProtocolDelta['toolCall']>

/** 按协议适配器提供的索引跟踪工具调用的三个阶段。 */
export class ToolCallStream {
  private readonly calls = new Map<number, CompletedToolCall>()

  /**
   * 登记工具调用，或补全稍后才收到的工具身份。
   * @param index 此次流中的工具索引。
   * @param identity 首包或后续事件携带的工具身份。
   * @returns 无返回值。
   */
  public start(index: number, identity: ToolCallIdentity): void {
    const call = this.calls.get(index) ?? { id: '', name: '', arguments: '' }
    // 正式调用 ID 可以替换临时 ID，临时 ID 只在没有身份时使用。
    call.id = identity.id || call.id || identity.fallbackId || ''
    call.name = identity.name || call.name
    this.calls.set(index, call)
  }

  /**
   * 追加工具参数片段并生成可发布的增量。
   * @param index 此次流中的工具索引。
   * @param argumentsDelta 原始参数片段，允许空片段。
   * @returns 当前身份和本次片段，尚未登记的索引返回 undefined。
   */
  public delta(index: number, argumentsDelta: string): ToolCallDelta | undefined {
    const call = this.calls.get(index)
    if (!call) return undefined
    // 流式片段可以是不完整 JSON，先按顺序原样累积。
    call.arguments += argumentsDelta
    return { index, id: call.id, name: call.name, argumentsDelta }
  }

  /**
   * 完成指定工具调用并释放对应的流状态。
   * @param index 已结束的工具索引。
   * @returns 原始参数和最终身份，无匹配项时返回 undefined。
   */
  public finalize(index: number): CompletedToolCall | undefined {
    const call = this.calls.get(index)
    this.calls.delete(index)
    return call
  }

  /**
   * 按首次登记顺序完成所有剩余的工具调用。
   * @returns 本轮尚未提取的工具调用列表。
   */
  public finalizeAll(): CompletedToolCall[] {
    const calls = Array.from(this.calls.values())
    this.calls.clear()
    return calls
  }
}

/**
 * 将需要 JSON 输入的协议参数还原成原生数据。
 * @param raw 工具流结束时累积的完整参数字符串。
 * @returns 解析后的 JSON，空字符串或解析失败时返回空对象。
 */
export function parseToolCallArguments(raw: string): unknown {
  if (!raw) return {}
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return {}
  }
}
