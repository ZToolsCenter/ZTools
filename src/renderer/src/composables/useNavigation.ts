import { computed, ref, watch, type Ref } from 'vue'
import type { NavigationGridRow } from '../components/search/navigationGrid'
import { readModifiers } from '../utils/convertKeyboardEvent'

/**
 * 管理列表和聚合网格的按键导航及当前选中项。
 * @param mode 当前搜索展示模式。
 * @param navigationGrid 按界面显示顺序排列的结果行。
 * @param gridRowWrap 聚合网格左、右方向键是否在同行循环。
 * @returns 当前选中项和处理导航或重置选择的方法。
 */
export function useNavigation(
  mode: Ref<'aggregate' | 'list'>,
  navigationGrid: Ref<NavigationGridRow[]>,
  gridRowWrap: Readonly<Ref<boolean>> = ref(false)
): {
  selectedRow: Ref<number>
  selectedCol: Ref<number>
  selectedItem: any
  handleKeydown: (event: KeyboardEvent, onSelect: (item: any) => void) => void
  resetSelection: () => void
} {
  const selectedRow = ref(0)
  const selectedCol = ref(0)

  // 获取当前选中的元素
  const selectedItem = computed(() => {
    const grid = navigationGrid.value
    if (grid.length === 0 || selectedRow.value >= grid.length) {
      return null
    }
    const row = grid[selectedRow.value]
    if (!row || selectedCol.value >= row.items.length) {
      return null
    }
    return row.items[selectedCol.value]
  })

  // 列表模式键盘导航
  function handleListModeKeydown(event: KeyboardEvent, onSelect: (item: any) => void): void {
    const grid = navigationGrid.value
    if (!grid || grid.length === 0) return

    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault()
        if (selectedRow.value < grid.length - 1) {
          selectedRow.value++
        } else {
          selectedRow.value = 0 // 循环到第一项
        }
        selectedCol.value = 0
        break
      }
      case 'ArrowUp': {
        event.preventDefault()
        if (selectedRow.value > 0) {
          selectedRow.value--
        } else {
          selectedRow.value = grid.length - 1 // 循环到最后一项
        }
        selectedCol.value = 0
        break
      }
      case 'Enter': {
        event.preventDefault()
        const item = selectedItem.value
        if (item) {
          onSelect(item)
        }
        break
      }
      case 'Tab': {
        event.preventDefault()
        if (event.shiftKey) {
          if (selectedRow.value > 0) {
            selectedRow.value--
          } else {
            selectedRow.value = grid.length - 1
          }
        } else {
          if (selectedRow.value < grid.length - 1) {
            selectedRow.value++
          } else {
            selectedRow.value = 0
          }
        }
        selectedCol.value = 0
        break
      }
    }
  }

  /**
   * 处理聚合视图的导航、网格行内循环和选中结果执行。
   * @param event 原生键盘事件。
   * @param onSelect 当前选中结果的执行回调。
   * @returns 无返回值。
   */
  function handleAggregateModeKeydown(event: KeyboardEvent, onSelect: (item: any) => void): void {
    const grid = navigationGrid.value
    if (!grid || grid.length === 0) return

    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault()
        if (selectedRow.value < grid.length - 1) {
          selectedRow.value++
        } else {
          selectedRow.value = 0
        }
        const currentRowItems = grid[selectedRow.value].items
        selectedCol.value = Math.min(selectedCol.value, currentRowItems.length - 1)
        break
      }
      case 'ArrowUp': {
        event.preventDefault()
        if (selectedRow.value > 0) {
          selectedRow.value--
        } else {
          selectedRow.value = grid.length - 1
        }
        const upRowItems = grid[selectedRow.value].items
        selectedCol.value = Math.min(selectedCol.value, upRowItems.length - 1)
        break
      }
      case 'ArrowRight':
      case 'ArrowLeft': {
        const row = grid[selectedRow.value]
        if (!row?.items.length) break
        // 插件动态结果以纵向列表展示，保持原有的跨行导航。
        const wrapInRow = gridRowWrap.value && !row.type.startsWith('mainPush:')
        if (wrapInRow && (readModifiers(event).length || event.getModifierState?.('AltGraph'))) {
          // 修饰方向键交给输入框处理选区或光标移动。
          break
        }
        event.preventDefault()
        const movingRight = event.key === 'ArrowRight'
        const step = movingRight ? 1 : -1
        const nextCol = selectedCol.value + step
        if (nextCol >= 0 && nextCol < row.items.length) {
          selectedCol.value = nextCol
        } else if (wrapInRow) {
          // 使用实际行宽处理最后一行和只有一个项目的行。
          selectedCol.value = movingRight ? 0 : row.items.length - 1
        } else {
          selectedRow.value = (selectedRow.value + step + grid.length) % grid.length
          selectedCol.value = movingRight ? 0 : grid[selectedRow.value].items.length - 1
        }
        break
      }
      case 'Enter': {
        event.preventDefault()
        const item = selectedItem.value
        if (item) {
          onSelect(item)
        }
        break
      }
      case 'Tab': {
        event.preventDefault()
        if (event.shiftKey) {
          if (selectedCol.value > 0) {
            selectedCol.value--
          } else if (selectedRow.value > 0) {
            selectedRow.value--
            const prevRowItems = grid[selectedRow.value].items
            selectedCol.value = prevRowItems.length - 1
          } else {
            selectedRow.value = grid.length - 1
            const lastRowItems = grid[selectedRow.value].items
            selectedCol.value = lastRowItems.length - 1
          }
        } else if (grid.length > 0 && selectedRow.value < grid.length) {
          const currentRowItems = grid[selectedRow.value].items
          if (selectedCol.value < currentRowItems.length - 1) {
            selectedCol.value++
          } else if (selectedRow.value < grid.length - 1) {
            selectedRow.value++
            selectedCol.value = 0
          } else {
            selectedRow.value = 0
            selectedCol.value = 0
          }
        }
        break
      }
    }
  }

  // 键盘导航处理
  function handleKeydown(event: KeyboardEvent, onSelect: (item: any) => void): void {
    if (mode.value === 'list') {
      handleListModeKeydown(event, onSelect)
    } else {
      handleAggregateModeKeydown(event, onSelect)
    }
  }

  // 重置选中状态
  function resetSelection(): void {
    selectedRow.value = 0
    selectedCol.value = 0
  }

  // 监听 grid 变化，修正选中位置
  watch(navigationGrid, (newGrid) => {
    if (newGrid.length === 0) {
      return
    }

    if (selectedRow.value >= newGrid.length) {
      selectedRow.value = Math.max(0, newGrid.length - 1)
    }

    const currentRow = newGrid[selectedRow.value]
    if (currentRow && selectedCol.value >= currentRow.items.length) {
      selectedCol.value = Math.max(0, currentRow.items.length - 1)
    }
  })

  return {
    selectedRow,
    selectedCol,
    selectedItem,
    handleKeydown,
    resetSelection
  }
}
