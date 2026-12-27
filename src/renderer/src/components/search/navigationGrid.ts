import type { MainPushGroup } from '../../composables/useMainPushResults'

export interface NavigationGridRow {
  type: string
  items: any[]
  mainPushGroup?: MainPushGroup
}

interface BuildAggregateNavigationGridOptions {
  hasSearchContent: boolean
  bestSearchResults: any[]
  bestMatches: any[]
  recommendations: any[]
  mainPushGroups: MainPushGroup[]
  windowMatchedActions: any[]
  displayApps: any[]
  pinnedApps: any[]
  showRecentInSearch: boolean
  recentExpanded: boolean
  pinnedExpanded: boolean
  searchResultsExpanded: boolean
  bestMatchesExpanded: boolean
  recommendationsExpanded: boolean
  recentRows: number
  pinnedRows: number
}

/**
 * 主窗口应用网格每行展示的列数，供视图渲染、折叠行数和键盘导航共享。
 */
export const GRID_COLUMNS = 8

/**
 * 根据折叠状态和默认可见行数截取当前应展示的列表项。
 * @param items 原始列表项集合
 * @param expanded 是否处于展开状态
 * @param defaultVisibleRows 折叠状态下默认可见的行数
 * @returns 当前需要展示的列表项数组
 */
function getVisibleItems(items: any[], expanded: boolean, defaultVisibleRows: number): any[] {
  const defaultVisibleCount = GRID_COLUMNS * defaultVisibleRows
  if (items.length <= defaultVisibleCount) return items
  return expanded ? items : items.slice(0, defaultVisibleCount)
}

/**
 * 按网格列数将列表项切分为键盘导航行并追加到目标数组。
 * @param rows 导航网格行数组
 * @param type 分组类型标识
 * @param items 待切分的列表项
 * @param columns 每行包含的列数，默认使用全局网格列数
 * @returns 无返回值
 */
function appendGridRows(
  rows: NavigationGridRow[],
  type: string,
  items: any[],
  columns = GRID_COLUMNS
): void {
  for (let index = 0; index < items.length; index += columns) {
    rows.push({ type, items: items.slice(index, index + columns) })
  }
}

export function buildAggregateNavigationGrid(
  options: BuildAggregateNavigationGridOptions
): NavigationGridRow[] {
  const rows: NavigationGridRow[] = []

  if (options.hasSearchContent) {
    appendGridRows(
      rows,
      'bestSearch',
      getVisibleItems(options.bestSearchResults, options.searchResultsExpanded, 2)
    )
    appendGridRows(
      rows,
      'bestMatch',
      getVisibleItems(options.bestMatches, options.bestMatchesExpanded, 2)
    )
    appendGridRows(
      rows,
      'recommendation',
      getVisibleItems(options.recommendations, options.recommendationsExpanded, 2)
    )

    for (const group of options.mainPushGroups) {
      const type = `mainPush:${group.featureKey}`
      for (const item of group.items) {
        rows.push({ type, items: [item], mainPushGroup: group })
      }
    }

    appendGridRows(rows, 'window', options.windowMatchedActions)
    return rows
  }

  if (options.showRecentInSearch) {
    appendGridRows(
      rows,
      'apps',
      getVisibleItems(options.displayApps, options.recentExpanded, options.recentRows)
    )
  }
  appendGridRows(
    rows,
    'pinned',
    getVisibleItems(options.pinnedApps, options.pinnedExpanded, options.pinnedRows)
  )
  appendGridRows(rows, 'window', options.windowMatchedActions)

  return rows
}
