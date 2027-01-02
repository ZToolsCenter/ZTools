import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useNavigation } from '../../src/renderer/src/composables/useNavigation'
import {
  buildAggregateNavigationGrid,
  type NavigationGridRow
} from '../../src/renderer/src/components/search/navigationGrid'

function buildGrid(overrides: Record<string, unknown> = {}): NavigationGridRow[] {
  return buildAggregateNavigationGrid({
    hasSearchContent: true,
    bestSearchResults: [{ id: 'first' }],
    bestMatches: [],
    recommendations: [],
    mainPushGroups: [],
    windowMatchedActions: [{ id: 'window' }],
    displayApps: [],
    pinnedApps: [],
    showRecentInSearch: true,
    recentExpanded: false,
    pinnedExpanded: false,
    searchResultsExpanded: false,
    bestMatchesExpanded: false,
    recommendationsExpanded: false,
    recentRows: 2,
    pinnedRows: 2,
    ...overrides
  })
}

/**
 * 构造导航测试所用的键盘事件。
 * @param key 原生按键名称。
 * @param modifiers 可覆盖的修饰键状态。
 * @returns 可检查默认行为是否被消费的键盘事件。
 */
function keyboardEvent(key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
  return { key, preventDefault: vi.fn(), ...modifiers } as unknown as KeyboardEvent
}

describe('aggregate navigation grid', () => {
  it('keeps mainPush before window to match the rendered section order', () => {
    const grid = buildGrid({
      mainPushGroups: [
        {
          featureKey: 'plugin:feature',
          pluginPath: '/plugin',
          pluginName: 'plugin',
          pluginLogo: '',
          featureCode: 'feature',
          featureExplain: 'feature',
          matchedCmdType: 'text',
          items: [{ id: 'push' }]
        }
      ]
    })

    expect(grid.map((row) => row.type)).toEqual(['bestSearch', 'mainPush:plugin:feature', 'window'])
  })

  it('moves from the first item to the visually last window item with one ArrowUp', () => {
    const grid = ref(buildGrid())
    const mode = ref<'aggregate' | 'list'>('aggregate')
    const navigation = useNavigation(mode, grid)

    expect(navigation.selectedItem.value.id).toBe('first')

    navigation.handleKeydown(keyboardEvent('ArrowUp'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe('window')

    navigation.handleKeydown(keyboardEvent('ArrowDown'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe('first')
  })

  it('excludes recent items when showRecentInSearch is disabled', () => {
    const grid = buildGrid({
      hasSearchContent: false,
      displayApps: [{ id: 'recent' }],
      pinnedApps: [{ id: 'pinned' }],
      showRecentInSearch: false
    })

    expect(grid.map((row) => row.type)).toEqual(['pinned', 'window'])
    expect(grid.flatMap((row) => row.items).map((item) => item.id)).toEqual(['pinned', 'window'])
  })

  it('includes recent items when showRecentInSearch is enabled', () => {
    const grid = buildGrid({
      hasSearchContent: false,
      displayApps: [{ id: 'recent' }],
      pinnedApps: [{ id: 'pinned' }],
      showRecentInSearch: true
    })

    expect(grid.map((row) => row.type)).toEqual(['apps', 'pinned', 'window'])
  })

  it('chunks grid rows by 8 columns per row to match the 8-column launcher grid', () => {
    const items = Array.from({ length: 18 }, (_, index) => ({ id: `app-${index}` }))
    const collapsed = buildGrid({
      hasSearchContent: false,
      displayApps: items,
      recentRows: 2,
      recentExpanded: false
    }).filter((row) => row.type === 'apps')
    const expanded = buildGrid({
      hasSearchContent: false,
      displayApps: items,
      recentRows: 2,
      recentExpanded: true
    }).filter((row) => row.type === 'apps')

    expect(collapsed.map((row) => row.items.length)).toEqual([8, 8])
    expect(expanded.map((row) => row.items.length)).toEqual([8, 8, 2])
  })

  it('wraps left and right within full, short and single-item rows when enabled', () => {
    const grid = ref(
      buildGrid({
        bestSearchResults: Array.from({ length: 10 }, (_, index) => ({ id: index })),
        windowMatchedActions: [{ id: 'single' }]
      })
    )
    const mode = ref<'aggregate' | 'list'>('aggregate')
    const wrap = ref(true)
    const navigation = useNavigation(mode, grid, wrap)

    navigation.handleKeydown(keyboardEvent('ArrowLeft'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe(7)
    navigation.handleKeydown(keyboardEvent('ArrowRight'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe(0)
    navigation.handleKeydown(keyboardEvent('ArrowDown'), vi.fn())
    navigation.handleKeydown(keyboardEvent('ArrowLeft'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe(9)
    navigation.handleKeydown(keyboardEvent('ArrowRight'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe(8)

    const modified = keyboardEvent('ArrowRight', { altKey: true })
    navigation.handleKeydown(modified, vi.fn())
    expect(navigation.selectedItem.value.id).toBe(8)
    expect(modified.preventDefault).not.toHaveBeenCalled()
    navigation.handleKeydown(keyboardEvent('ArrowDown'), vi.fn())
    navigation.handleKeydown(keyboardEvent('ArrowLeft'), vi.fn())
    navigation.handleKeydown(keyboardEvent('ArrowRight'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe('single')

    // Tab 和关闭设置后的左右键继续跨行移动。
    navigation.handleKeydown(keyboardEvent('Tab'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe(0)
    wrap.value = false
    navigation.handleKeydown(keyboardEvent('ArrowLeft'), vi.fn())
    expect(navigation.selectedItem.value.id).toBe('single')
  })
})
