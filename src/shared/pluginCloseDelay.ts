export interface PluginCloseDelay {
  value: number
  unit: 'seconds' | 'minutes'
}

export const PLUGIN_CLOSE_DELAY_UNIT_MS = { seconds: 1000, minutes: 60_000 } as const
export const MAX_PLUGIN_CLOSE_DELAY_MS = 2_147_483_647

/**
 * 规范化插件延时关闭设置，兼容尚未保存该字段的设备。
 * @param input 数据库中保存的设置。
 * @returns 有效的时长及单位，缺省为 30 秒，零表示停用。
 */
export function normalizePluginCloseDelay(input: unknown): PluginCloseDelay {
  if (input && typeof input === 'object') {
    const { value, unit } = input as Partial<PluginCloseDelay>
    if (
      (unit === 'seconds' || unit === 'minutes') &&
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value * PLUGIN_CLOSE_DELAY_UNIT_MS[unit] <= MAX_PLUGIN_CLOSE_DELAY_MS
    ) {
      return { value, unit }
    }
  }
  return { value: 30, unit: 'seconds' }
}
