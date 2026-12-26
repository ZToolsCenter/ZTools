import { CalendarDateTime, Time } from '@internationalized/date'
import type { TimeValue } from 'reka-ui'

export type TimeScrollBehavior = 'instant' | 'smooth'

const TIME_PATTERN = /^(\d{2}):(\d{2})(?::\d{2})?$/
const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/

/** 24 小时制可选小时列表（0–23）。 */
export const HOURS: readonly number[] = Array.from({ length: 24 }, (_, index) => index)

/** 分钟可选列表（0–59）。 */
export const MINUTES: readonly number[] = Array.from({ length: 60 }, (_, index) => index)

/**
 * 将数字补零为两位字符串，用于拼接 24 小时制日期与时间文本。
 *
 * @param value 非负整数。
 * @returns 至少两位的零填充字符串。
 */
export function padTwoDigits(value: number): string {
  // 统一补齐前导零，保证输出始终符合两位宽格式约定。
  return String(value).padStart(2, '0')
}

/**
 * 获取当前本机时分对应的 Time 实例（精确到分钟）。
 *
 * @returns 表示当前本机时分的 Time 对象。
 */
export function getNowTime(): Time {
  // 读取本机当前小时与分钟，忽略秒与毫秒。
  const now = new Date()
  return new Time(now.getHours(), now.getMinutes())
}

/**
 * 将 HH:mm 字符串解析为 Time 对象；格式或边界非法时返回 null。
 *
 * @param raw 待解析的 24 小时制时间字符串。
 * @returns 合法的 Time 对象，或解析失败时返回 null。
 */
export function parseTimeString(raw?: string): Time | null {
  // 空值或格式不匹配时直接视为未选择。
  if (!raw) return null
  const matched = TIME_PATTERN.exec(raw.trim())
  if (!matched) return null

  const hour = Number(matched[1])
  const minute = Number(matched[2])
  // 严格限制 24 小时制有效区间，避免越界值被隐式钳制。
  if (hour > 23 || minute > 59) return null
  return new Time(hour, minute)
}

/**
 * 将时间对象格式化为 24 小时制 HH:mm 字符串。
 *
 * @param value 待格式化的时间对象。
 * @returns HH:mm 格式字符串。
 */
export function formatTimeString(value: TimeValue): string {
  // 始终以两位 24 小时制拼接输出。
  return `${padTwoDigits(value.hour)}:${padTwoDigits(value.minute)}`
}

/**
 * 获取当前本机时区下的 CalendarDateTime 实例（精确到分钟）。
 *
 * @returns 表示当前本机日期与时分的 CalendarDateTime。
 */
export function getNowDateTime(): CalendarDateTime {
  // 读取宿主本机时间并舍弃秒数，与定时任务分钟粒度保持一致。
  const now = new Date()
  return new CalendarDateTime(
    now.getFullYear(),
    now.getMonth() + 1,
    now.getDate(),
    now.getHours(),
    now.getMinutes()
  )
}

/**
 * 将本地日期时间字符串解析为 CalendarDateTime；格式非法或日期无效时返回 null。
 *
 * @param raw 待解析的本地日期时间字符串（YYYY-MM-DDTHH:mm）。
 * @returns 合法的 CalendarDateTime，或解析失败时返回 null。
 */
export function parseLocalDateTime(raw?: string): CalendarDateTime | null {
  // 空值或不符合格式约束的字符串直接视为未设置。
  if (!raw) return null
  const matched = DATE_TIME_PATTERN.exec(raw.trim())
  if (!matched) return null

  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  const hour = Number(matched[4])
  const minute = Number(matched[5])

  // 校验月份、日期与时分边界，防止越界值在构造阶段产生意外钳制。
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null
  }

  try {
    const candidate = new CalendarDateTime(year, month, day, hour, minute)
    // 复核年月日未被日历逻辑修正（例如 2 月 30 日），确保输入日期真实存在。
    if (candidate.year !== year || candidate.month !== month || candidate.day !== day) {
      return null
    }
    return candidate
  } catch {
    return null
  }
}

/**
 * 将 CalendarDateTime 格式化为与原生 datetime-local 兼容的字符串。
 *
 * @param value 待格式化的日期时间对象。
 * @returns YYYY-MM-DDTHH:mm 格式字符串。
 */
export function formatLocalDateTime(value: CalendarDateTime): string {
  // 按固定四位年与两位月日时分拼接，避免不同区域下格式漂移。
  const year = String(value.year).padStart(4, '0')
  return `${year}-${padTwoDigits(value.month)}-${padTwoDigits(value.day)}T${padTwoDigits(value.hour)}:${padTwoDigits(value.minute)}`
}

/**
 * 将时间滚轮列中的目标选项居中定位到可视区垂直中央。
 *
 * @param container 时间列表滚动容器元素。
 * @param targetValue 需要居中展示的小时或分钟数值。
 * @param behavior 滚动行为（首次打开使用 instant，交互点击使用 smooth）。
 * @returns 无返回值。
 */
export function scrollTimeColumn(
  container: HTMLElement | null,
  targetValue: number | null,
  behavior: TimeScrollBehavior
): void {
  // 容器未挂载或当前未指定目标数值时跳过滚动。
  if (!container || targetValue === null) return
  const itemEl = container.querySelector<HTMLElement>(`[data-time-value="${targetValue}"]`)
  if (!itemEl) return
  const targetTop = itemEl.offsetTop - (container.clientHeight - itemEl.clientHeight) / 2
  container.scrollTo({ top: Math.max(0, targetTop), behavior })
}
