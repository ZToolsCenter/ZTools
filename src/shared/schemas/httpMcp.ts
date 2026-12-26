import { z } from 'zod'

/** HTTP 与 MCP 的持久化配置；端口为 0 时由操作系统分配。 */
export const httpServiceConfigSchema = z.object({
  enabled: z.boolean(),
  port: z.number().int().min(0).max(65535),
  apiKey: z.string().regex(/^[\x21-\x7e]+$/)
})

export type HttpServiceConfig = z.infer<typeof httpServiceConfigSchema>

/** 旧设置允许字段缺省，由各服务填充默认值。 */
export const storedHttpServiceConfigSchema = httpServiceConfigSchema.partial().extend({
  enabled: httpServiceConfigSchema.shape.enabled.nullish(),
  port: httpServiceConfigSchema.shape.port.nullish(),
  apiKey: httpServiceConfigSchema.shape.apiKey.or(z.literal('')).nullish()
})

export const httpRequestBodySchema = z.record(z.string(), z.unknown())

/** MCP 使用具名参数；缺少 id 表示通知，显式 null 仍会收到响应。 */
export const jsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: httpRequestBodySchema.optional()
})

export type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>
