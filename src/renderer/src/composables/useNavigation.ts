import { computed, ref, watch, type Ref } from 'vue'

/**
 * 维护结果列表与聚合网格的键盘选中位置。
 * @param mode 当前结果展示模式。
 * @param navigationGrid 当前可导航的行和项目。
 * @returns 选中位置、选中项和键盘导航操作。
 */
export function useNavigation(
  mode: Ref<'aggregate' | 'list'>,
  navigationGrid: Ref<any[]>
): {
  selectedRow: Ref<number>
  selectedCol: Ref<number>
  selectedItem: any
  handleKeydown: (event: KeyboardEvent, onSelect: (item: any) => void) => boolean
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
   * 按聚合网格的行列移动，单行时上下键也可以逐项选择。
   * @param event 原生键盘事件。
   * @param onSelect 回车确认选中项时的回调。
   * @returns 无返回值。
   */
  function handleAggregateModeKeydown(event: KeyboardEvent, onSelect: (item: any) => void): void {
    const grid = navigationGrid.value
    if (!grid || grid.length === 0) return

    // 单行没有相邻行，复用左右键的逐项循环规则。
    let key = event.key
    if (grid.length === 1) {
      if (key === 'ArrowDown') key = 'ArrowRight'
      else if (key === 'ArrowUp') key = 'ArrowLeft'
    }
    switch (key) {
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
      case 'ArrowRight': {
        event.preventDefault()
        if (grid.length > 0 && selectedRow.value < grid.length) {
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
      case 'ArrowLeft': {
        event.preventDefault()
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

  /**
   * 处理结果导航，并区分实际移动与只有一个结果时的原地循环。
   * @param event 原生键盘事件。
   * @param onSelect 回车确认选中项时的回调。
   * @returns 选中位置是否发生变化。
   */
  function handleKeydown(event: KeyboardEvent, onSelect: (item: any) => void): boolean {
    // 阻止默认行为不代表选中位置发生了变化。
    const row = selectedRow.value
    const col = selectedCol.value
    if (mode.value === 'list') {
      handleListModeKeydown(event, onSelect)
    } else {
      handleAggregateModeKeydown(event, onSelect)
    }
    return row !== selectedRow.value || col !== selectedCol.value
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
