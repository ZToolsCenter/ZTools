import { onScopeDispose, watch, type Ref } from 'vue'
import type { Command } from '@shared/commandService'
import type { ListQuickLaunchModifier } from '@shared/searchPreferences'
import { readModifierKey } from '../utils/modifierForwarding'
import {
  getListQuickLaunchIndex,
  hasSingleQuickLaunchModifier,
  isSearchShortcutTarget
} from '../utils/searchResultShortcuts'

/**
 * 将至少露出半行的虚拟行按显示顺序映射到数字键 1 至 9。
 * @param rows 按显示顺序排列的虚拟行，包含视口外的预渲染行。
 * @param viewport 与虚拟行使用相同坐标系的视口边界。
 * @param reservedDigits 当前修饰键已被其他快捷键占用的数字。
 * @returns 数字键槽位对应的列表下标，已占用的槽位留空。
 */
export function getVisibleQuickLaunchIndices(
  rows: ReadonlyArray<{ index: number; start: number; end: number }>,
  viewport: { top: number; bottom: number },
  reservedDigits: readonly number[] = []
): (number | undefined)[] {
  const indices: (number | undefined)[] = []
  for (const row of rows) {
    // 两端都以实际相交高度为准，行间距和视口外的预渲染区域不参与编号。
    const visibleHeight = Math.min(row.end, viewport.bottom) - Math.max(row.start, viewport.top)
    if (visibleHeight < (row.end - row.start) / 2) continue
    // 角标和按键查询共享空槽，保留后续可见行原本的数字。
    indices.push(reservedDigits.includes(indices.length + 1) ? undefined : row.index)
    if (indices.length === 9) break
  }
  return indices
}

/**
 * 跟踪主搜索列表的快速启动修饰键，并执行对应的显示项。
 * @param modifier 当前可用的修饰键，无可执行列表时为 off。
 * @param apps 按虚拟列表渲染顺序排列的搜索结果。
 * @param visibleIndices 列表角标使用的数字键槽位映射。
 * @param active 与列表显示共享的修饰键按下状态。
 * @param launch 复用的普通结果启动入口。
 * @returns 列表快捷键的 keydown 和 keyup 处理函数。
 */
export function useListQuickLaunch(
  modifier: Readonly<Ref<ListQuickLaunchModifier>>,
  apps: Readonly<Ref<Command[]>>,
  visibleIndices: Readonly<Ref<readonly (number | undefined)[]>>,
  active: Ref<boolean>,
  launch: (app: Command) => Promise<void>
): {
  handleKeydown: (event: KeyboardEvent) => boolean
  handleKeyup: (event: KeyboardEvent) => void
} {
  /**
   * 清除快捷修饰键的按下状态和对应的编号显示。
   * @returns 无返回值。
   */
  function clear(): void {
    active.value = false
  }

  // 切换搜索模式、修改修饰键或失去列表时立即收起编号。
  watch(modifier, clear, { flush: 'sync' })
  onScopeDispose(clear)

  /**
   * 在匹配的修饰键已按下时处理数字键，沿用列表点击的启动行为。
   * @param event 原生 keydown 事件。
   * @returns 快捷键已消费事件时返回 true。
   */
  function handleKeydown(event: KeyboardEvent): boolean {
    if (!hasSingleQuickLaunchModifier(event, modifier.value)) {
      clear()
      return false
    }

    // 已处理的按键和编辑目标不触发搜索快捷方式。
    if (event.defaultPrevented || !isSearchShortcutTarget(event.target)) {
      clear()
      return false
    }
    if (!event.repeat && readModifierKey(event) === modifier.value) active.value = true
    if (!active.value) return false

    // 只启动角标映射中的结果，视口没有可编号的行时保留按键默认行为。
    const index = visibleIndices.value[getListQuickLaunchIndex(event)]
    if (index === undefined) return false
    const app = apps.value[index]
    if (!app || app.disabled) return false

    // 重复数字键仍由快捷键消费，避免首次启动后自动输入该数字。
    event.preventDefault()
    if (!event.repeat) void launch(app)
    return true
  }

  /**
   * 在配置的修饰键释放或修饰键组合失效时清除显示状态。
   * @param event 原生 keyup 事件。
   * @returns 无返回值。
   */
  function handleKeyup(event: KeyboardEvent): void {
    if (!hasSingleQuickLaunchModifier(event, modifier.value)) clear()
  }

  return { handleKeydown, handleKeyup }
}
