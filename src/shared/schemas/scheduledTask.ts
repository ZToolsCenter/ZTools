import { z } from 'zod'
import { validateCronSchedule, type ScheduledTaskCron } from '../scheduledTaskCron'

const time = z.string({ error: '请选择运行时间' }).regex(/^([01]\d|2[0-3]):([0-5]\d)$/, {
  error: '请选择运行时间'
})
const dayError = '请至少选择一天'
const day = z.int(dayError).min(0, dayError).max(6, dayError)
const intervalError = '间隔需为 1 到 525600 之间的整数分钟'
const minutes = z.int(intervalError).min(1, intervalError).max(525600, intervalError)

/**
 * 使用调度器的 Cron 解析器校验表达式和时间范围。
 * @param schedule 已通过类型检查的 Cron 规则。
 * @param context 用于记录字段错误的校验上下文。
 * @returns 无返回值。
 */
function checkCron(schedule: ScheduledTaskCron, context: z.RefinementCtx): void {
  const error = validateCronSchedule(schedule)
  if (error) context.addIssue({ code: 'custom', message: error })
}

export const scheduledTaskScheduleSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('once'), at: z.number({ error: '请选择运行时间' }) }),
    z.object({ kind: z.literal('daily'), time }),
    z.object({
      kind: z.literal('weekly'),
      time,
      days: z.array(day, dayError).min(1, dayError)
    }),
    z.object({
      kind: z.literal('interval'),
      minutes
    }),
    z
      .object({
        kind: z.literal('cron'),
        expression: z.string({ error: '请输入五段 Cron 表达式' }),
        startAt: z.number({ error: '请输入有效的生效时间' }).optional(),
        endAt: z.number({ error: '请输入有效的生效时间' }).optional()
      })
      .superRefine(checkCron)
  ],
  { error: '不支持的触发规则' }
)

export const scheduledTaskDraftSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().default(''),
  target: z.string({ error: '请选择目标指令' }).trim().min(1, '请选择目标指令'),
  enabled: z.boolean().default(true),
  schedule: scheduledTaskScheduleSchema,
  catchUp: z.boolean().default(false)
})
