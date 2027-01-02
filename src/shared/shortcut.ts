/**
 * 将 Linux 旧录制中的 Option 修饰键统一为按键事件使用的 Alt。
 * @param shortcut 新录制或已保存的内部快捷键。
 * @param targetPlatform 目标运行平台。
 * @returns 可用于匹配和比较的快捷键，不改写其他平台的键名。
 */
export function normalizeShortcutModifiers(shortcut: string, targetPlatform: string): string {
  // 仅替换完整键名，同时兼容多修饰键和双击 Option。
  return targetPlatform === 'linux' ? shortcut.replace(/(^|\+)Option(?=\+|$)/g, '$1Alt') : shortcut
}

/**
 * 在同一组快捷键中检查新增或编辑是否会覆盖另一个绑定。
 * @param bindings 全局或应用快捷键列表。
 * @param shortcut 本次录制的组合键。
 * @param platform 当前系统平台。
 * @param editingId 编辑时排除当前记录。
 * @returns 存在等价组合键时返回 true。
 */
export function hasShortcutConflict(
  bindings: readonly { id: string; shortcut: string }[],
  shortcut: string,
  platform: string,
  editingId?: string
): boolean {
  // 归一化只用于比较，保留旧键名用于注销和失败回滚。
  const key = normalizeShortcutModifiers(shortcut, platform)
  return bindings.some(
    (item) => item.id !== editingId && normalizeShortcutModifiers(item.shortcut, platform) === key
  )
}

/**
 * 将 ZTools 内部快捷键表示转换为 Electron 全局快捷键所需的加速键表示。
 * Windows 的 Windows 键在 Electron 中使用 Super 命名，而现有配置统一使用 Command。
 * @param shortcut ZTools 内部格式的快捷键字符串。
 * @param targetPlatform 目标运行平台。
 * @returns 可直接传给 Electron 快捷键 API 的快捷键字符串。
 */
export function toElectronAccelerator(shortcut: string, targetPlatform: string): string {
  if (targetPlatform !== 'win32') {
    return shortcut
  }

  return shortcut.replace(/(^|\+)(Command|Meta|Win|Windows)(?=\+|$)/g, '$1Super')
}

/**
 * 将快捷键字符串转换为设置界面面向用户的显示文本。
 * @param shortcut ZTools 内部格式的快捷键字符串。
 * @param targetPlatform 目标运行平台。
 * @returns 适合当前平台展示的快捷键文本。
 */
export function formatShortcutForDisplay(shortcut: string, targetPlatform: string): string {
  if (targetPlatform !== 'win32') {
    return shortcut
  }

  return shortcut.replace(/(^|\+)(Command|Meta|Super|Windows)(?=\+|$)/g, '$1Win')
}

export const MODIFIER_NAMES: readonly string[] = ['Command', 'Ctrl', 'Alt', 'Option', 'Shift']
export const DOUBLE_TAP_INTERVAL = 400

/**
 * 识别由同一个受支持的修饰键组成的双击快捷键。
 * @param shortcut ZTools 内部格式的快捷键字符串。
 * @returns 双击的修饰键名称，其他格式返回 null。
 */
export function getDoubleTapModifier(shortcut: string): string | null {
  const parts = shortcut.split('+')
  return parts.length === 2 && parts[0] === parts[1] && MODIFIER_NAMES.includes(parts[0])
    ? parts[0]
    : null
}
