import { z } from 'zod'

const sequence = z.int().nonnegative()
// 旧检查点可能把序号存为十进制字符串，转换后仍需通过安全整数校验。
const checkpointSequence = z.union([
  sequence,
  z.string().regex(/^\d+$/).transform(Number).pipe(sequence)
])
const checkpoint = z.object({
  id: z.string(),
  sourceId: z.string().optional(),
  targetId: z.string().optional(),
  lastSeq: checkpointSequence.optional(),
  remotePullSeq: checkpointSequence.optional(),
  localPushSeq: checkpointSequence.optional(),
  syncEpoch: sequence.optional(),
  protocolVersion: sequence.optional(),
  updatedAt: z.number().optional(),
  data: z.unknown().optional()
})

const cursor = z.object({
  through: sequence,
  after: sequence,
  epoch: sequence,
  snapshot: z.boolean().optional(),
  doc: z.string().optional(),
  rev: z.string().optional(),
  digest: z.string().optional(),
  offset: sequence.optional()
})

/** 校验同步信封和版本元数据，文档正文由存储层按原样处理。 */
export const syncChangeSchema = z.object({
  seq: sequence,
  docId: z.string().min(1),
  rev: z.string().min(1),
  parentRev: z.string().nullish(),
  revisionHistory: z.array(z.string()).optional(),
  deleted: z.boolean(),
  timestamp: z.number(),
  winnerRev: z.string().optional(),
  isWinner: z.boolean().optional(),
  resolution: z.object({ retireOtherLeaves: z.boolean().optional() }).optional(),
  doc: z.unknown(),
  docType: z.literal('doc').optional()
})

export const syncServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth_ok'),
    serverSeq: sequence,
    serverInstanceId: z.string().optional(),
    protocolVersion: sequence.optional(),
    syncEpoch: sequence.optional(),
    features: z
      .object({
        pagedPull: z.boolean().optional(),
        revisionRetention: z.boolean().optional(),
        snapshotPull: z.boolean().optional()
      })
      .optional()
  }),
  z.object({
    type: z.literal('changes'),
    changes: z.array(syncChangeSchema),
    seq: sequence,
    snapshot: z.boolean().optional(),
    reset: z.boolean().optional(),
    syncEpoch: sequence.optional()
  }),
  z.object({
    type: z.literal('pull_page'),
    seq: sequence,
    epoch: sequence,
    snapshot: z.boolean(),
    next: cursor.optional(),
    changes: z.array(syncChangeSchema).optional(),
    fragment: z
      .object({
        digest: z.string(),
        offset: sequence,
        data: z.string(),
        final: z.boolean()
      })
      .optional()
  }),
  z.object({ type: z.literal('pull_available'), seq: sequence }),
  z.object({ type: z.literal('change'), change: syncChangeSchema }),
  z.object({ type: z.literal('push_ok'), seq: sequence }),
  z.object({
    type: z.literal('push_missing'),
    message: z.string().optional(),
    missingDigests: z.array(z.string())
  }),
  z.object({ type: z.literal('checkpoint'), checkpoint: checkpoint.nullable() }),
  z.object({ type: z.literal('checkpoint_ok'), checkpoint }),
  z.object({ type: z.literal('error'), message: z.string() }),
  z.object({ type: z.literal('pong') })
])

export type ServerMessage = z.infer<typeof syncServerMessageSchema>

// 保留未受当前版本支持的同步消息名，避免把它们误当作可跳过的扩展。
export const syncServerProtocolTypes: ReadonlySet<string> = new Set([
  ...syncServerMessageSchema.options.map((schema) => schema.shape.type.value),
  'pull_response',
  'push_ack',
  'conflict',
  'auth_error'
])
