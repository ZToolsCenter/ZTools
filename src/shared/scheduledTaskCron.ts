import { CronDate, CronExpressionParser } from 'cron-parser'
import type { ScheduledTaskCron } from './scheduledTasks'

const CRON_FIELD =
  /^(?:[\d*,/-]|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|SUN|MON|TUE|WED|THU|FRI|SAT)+$/i
const MINUTE_MS = 60_000

/**
 * 校验五段 Unix Cron、时区与生效范围。
 * @param schedule Cron 规则，可能来自 IPC 或持久化记录
 * @returns 有效时为 null，否则为中文错误说明
 */
export function validateCronSchedule(schedule: ScheduledTaskCron): string | null {
  if (typeof schedule.expression !== 'string' || schedule.expression.length > 256) {
    return '请输入五段 Cron 表达式'
  }
  const fields = schedule.expression.trim().split(/\s+/)
  if (fields.length !== 5 || !fields.every((field) => CRON_FIELD.test(field))) {
    return 'Cron 需包含分、时、日、月、周五段'
  }
  if (schedule.timezone !== undefined) {
    try {
      // 拒绝非时区名及空值，解析器与界面都使用同一套时区数据。
      if (typeof schedule.timezone !== 'string' || !/^[A-Za-z]/.test(schedule.timezone)) {
        return '请输入有效的 IANA 时区'
      }
      new Intl.DateTimeFormat('en', { timeZone: schedule.timezone })
    } catch {
      return '请输入有效的 IANA 时区'
    }
  }
  if (
    [schedule.startAt, schedule.endAt].some(
      (at) =>
        at !== undefined && (!Number.isInteger(at) || !Number.isFinite(new Date(at).getTime()))
    )
  ) {
    return '请输入有效的生效时间'
  }
  if (
    schedule.startAt !== undefined &&
    schedule.endAt !== undefined &&
    schedule.startAt >= schedule.endAt
  ) {
    return '结束时间需晚于开始时间'
  }
  try {
    CronExpressionParser.parse(fields.join(' '), { tz: schedule.timezone })
    return null
  } catch {
    return 'Cron 表达式无效'
  }
}

/**
 * 用 UTC 时间戳表示当地日历的年月日时分字段，不保留时区偏移。
 * @param local 已按任务时区解释的日期
 * @returns 日历字段对应的 UTC 时间戳
 */
function wallTime(local: CronDate): number {
  const date = new Date(0)
  date.setUTCFullYear(local.getFullYear(), local.getMonth(), local.getDate())
  return date.setUTCHours(
    local.getHours(),
    local.getMinutes(),
    local.getSeconds(),
    local.getMilliseconds()
  )
}

/**
 * 在给定方向查找真实存在且未重复的 Cron 时刻。
 * @param schedule 已校验的规则
 * @param cursor 查找起点，不包含该时间
 * @param backwards 是否查找过去的触发点
 * @returns 区间内的触发时间，没有可用时刻时为 null
 */
function findCronRun(
  schedule: ScheduledTaskCron,
  cursor: number,
  backwards: boolean
): number | null {
  try {
    const timezone = schedule.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    const localCursor = new CronDate(cursor, timezone)
    // 回拨后的第二段重复时间向过去查询时，应从第一次重复时段的末尾开始。
    const beforeRepeat = backwards && localCursor.skipRepeatedTime()
    const cron = CronExpressionParser.parse(schedule.expression.trim(), {
      currentDate: new Date(wallTime(localCursor) + (beforeRepeat ? 1000 : 0)),
      tz: 'UTC'
    })
    // 先在无偏移的日历上匹配 Cron，再转换为真实时刻。半小时时区变化也遵循同样规则。
    while (true) {
      const date = backwards ? cron.prev() : cron.next()
      const local = new CronDate(date.toDate().toISOString().slice(0, -1), timezone)
      if (wallTime(local) !== date.getTime()) continue
      const at = local.getTime() - local.getRepeatedTimeShift() * MINUTE_MS
      if (backwards ? at >= cursor : at <= cursor) continue
      if (at < (schedule.startAt ?? -Infinity) || at >= (schedule.endAt ?? Infinity)) return null
      return at
    }
  } catch {
    // 超出区间或找不到匹配日期都表示当前没有触发点。
    return null
  }
}

/**
 * 计算严格晚于给定时间的下一次 Cron 触发。
 * @param schedule 触发规则
 * @param after 查询时间戳
 * @returns 下次触发点或 null
 */
export function nextCronRun(schedule: ScheduledTaskCron, after: number): number | null {
  if (schedule.endAt !== undefined && after >= schedule.endAt - 1) return null
  return findCronRun(schedule, Math.max(after, (schedule.startAt ?? -Infinity) - 1), false)
}

/**
 * 查找最近的到期 Cron 触发点，结束时间后不补跑。
 * @param schedule 触发规则
 * @param anchorAt 已跳过或处理的时间界限
 * @param now 当前时间戳
 * @returns 最近的待执行触发点或 null
 */
export function previousCronRun(
  schedule: ScheduledTaskCron,
  anchorAt: number,
  now: number
): number | null {
  if (now < (schedule.startAt ?? -Infinity) || now >= (schedule.endAt ?? Infinity)) return null
  const latest = findCronRun(schedule, now + 1, true)
  return latest !== null && latest > anchorAt ? latest : null
}
