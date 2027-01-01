import type { ListQuickLaunchModifier } from '@shared/searchPreferences'
import { readModifiers } from './convertKeyboardEvent'

interface SearchResultTarget {
  path: string
  type: string
  subType?: string
  name?: string
}

/**
 * 检查搜索快捷键是否可以消费焦点目标上的按键。
 * @param target 原生键盘事件目标。
 * @returns 普通界面或无选区的主搜索框允许执行快捷键。
 */
export function isSearchShortcutTarget(target: EventTarget | null): boolean {
  // 普通文本编辑区域保留原生键盘行为，主搜索框仅在没有选区时允许快捷启动。
  if (!target || !(target instanceof HTMLElement)) return true
  if (target instanceof HTMLInputElement) {
    return (
      target.classList.contains('search-input') && target.selectionStart === target.selectionEnd
    )
  }
  return !target.isContentEditable && !target.closest('textarea, select')
}

/**
 * 检查按键是否来自配置的单个修饰键，排除输入法和 AltGr。
 * @param event 原生键盘事件。
 * @param modifier 设置的快速启动修饰键。
 * @returns 只有配置的修饰键处于按下状态时返回 true。
 */
export function hasSingleQuickLaunchModifier(
  event: KeyboardEvent,
  modifier: ListQuickLaunchModifier
): boolean {
  if (modifier === 'off') return false
  // AltGr 可在部分键盘上报告为 Ctrl+Alt，也可能以独立的修饰键报告。
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.key === 'AltGraph' ||
    event.getModifierState?.('AltGraph')
  ) {
    return false
  }
  const modifiers = readModifiers(event)
  return modifiers.length === 1 && modifiers[0] === modifier
}

/**
 * 从数字键取得虚拟列表的零基结果索引。
 * @param event 原生键盘事件。
 * @returns 1 至 9 的结果索引，其他键返回 -1。
 */
export function getListQuickLaunchIndex(event: KeyboardEvent): number {
  // Option 可改变主键区的字符，所以使用物理数字键；关闭 NumLock 时保留小键盘导航。
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? event.key
  return /^[1-9]$/.test(digit) ? Number(digit) - 1 : -1
}

/**
 * 判断结果是否符合现有右键菜单的本地目标条件。
 * @param target 当前显示的搜索结果。
 * @returns 本地目标具有文件位置和对应的管理员菜单选项。
 */
export function isLocalSearchResult(target: SearchResultTarget): boolean {
  // 旧数据可能直接用 type 标识系统设置。
  if (!target.path || target.type === 'system-setting' || target.type === 'plugin') return false
  // 系统设置可包含命令行参数，不能将整条命令作为提权文件路径。仅保留独立的系统工具。
  if (target.subType === 'system-setting') {
    return /^[\w.-]+\.(?:exe|msc|cpl)$/i.test(target.path)
  }
  // 普通应用和本地启动项的路径可以包含空格。
  const isProtocolLink =
    /^[a-zA-Z][a-zA-Z0-9+\-.]*:/.test(target.path) && !target.path.includes('\\')
  return !isProtocolLink
}

/**
 * 为右键和键盘生成同一个管理员启动命令。
 * @param target 当前显示的搜索结果。
 * @param platform 宿主运行平台。
 * @returns 可用的菜单命令 ID，或无对应管理员菜单时返回 null。
 */
export function getAdminLaunchCommand(target: SearchResultTarget, platform: string): string | null {
  // 管理员路径沿用右键原本的平台与目标条件。
  if (platform !== 'win32' || !isLocalSearchResult(target)) return null
  return `launch-as-admin:${JSON.stringify({ path: target.path, name: target.name })}`
}

/**
 * 判断 Windows 管理员启动使用的精确按键组合。
 * @param event 原生键盘事件。
 * @returns 未被编辑或输入法消费的 Shift+Enter 返回 true。
 */
export function isAdminLaunchShortcut(event: KeyboardEvent): boolean {
  return (
    event.key === 'Enter' &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.getModifierState?.('AltGraph') &&
    isSearchShortcutTarget(event.target)
  )
}
