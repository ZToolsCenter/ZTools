export type ListQuickLaunchModifier = 'off' | 'alt' | 'ctrl' | 'meta'
export type ReservedQuickLaunchDigits = Record<Exclude<ListQuickLaunchModifier, 'off'>, number[]>

export interface SearchPreferences {
  listQuickLaunchModifier: ListQuickLaunchModifier
  gridRowWrap: boolean
  showSearchLogo: boolean
  showSearchPlaceholder: boolean
}

/**
 * 规范化旧设置文档和设置页发送的主搜索偏好。
 * @param value 通用设置文档或搜索偏好对象。
 * @returns 补齐产品默认值的搜索偏好。
 */
export function normalizeSearchPreferences(value: unknown): SearchPreferences {
  // 只读取搜索偏好字段，避免携带通用设置文档中的其他配置。
  const data = value && typeof value === 'object' ? (value as Partial<SearchPreferences>) : {}
  const modifier = data.listQuickLaunchModifier
  return {
    listQuickLaunchModifier:
      modifier === 'alt' || modifier === 'ctrl' || modifier === 'meta' ? modifier : 'off',
    gridRowWrap: data.gridRowWrap === true,
    showSearchLogo: data.showSearchLogo !== false,
    showSearchPlaceholder: data.showSearchPlaceholder !== false
  }
}
