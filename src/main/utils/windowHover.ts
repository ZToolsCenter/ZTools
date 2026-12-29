import type { BrowserWindow, WebContents, WebContentsView } from 'electron'

/**
 * 清除页面里可能随缓存或隐藏保留下来的悬停和提示状态。
 * @param contents 即将隐藏或移除的页面。
 * @returns 无返回值。
 */
export function clearWebContentsHover(contents: WebContents): void {
  // ZTooltip 通过 (-1, -1) 区分宿主清理和普通移出，调整坐标时需同步更新。
  if (!contents.isDestroyed()) {
    contents.sendInputEvent({ type: 'mouseLeave', x: -1, y: -1 })
  }
}

/**
 * 清除宿主正文和所有已挂载插件页面的悬停。
 * @param window 即将隐藏或最小化的宿主。
 * @returns 无返回值。
 */
function clearWindowHover(window: BrowserWindow): void {
  // 去重，避免窗口正文同时作为子视图出现时重复派发。
  const pages = new Set([window.webContents])
  for (const view of window.contentView.children) {
    if ('webContents' in view) pages.add((view as WebContentsView).webContents)
  }
  for (const contents of pages) clearWebContentsHover(contents)
}

/**
 * 在宿主隐藏或最小化时清除各页面的悬停。
 * @param window 需要清除悬停的宿主。
 * @param shouldClearOnHide 是否为需要清理的隐藏，例如 macOS 透明迁移期间返回 false。
 * @returns 无返回值。
 */
export function installWindowHoverReset(
  window: BrowserWindow,
  shouldClearOnHide: () => boolean = () => true
): void {
  const hide = window.hide.bind(window)
  /**
   * 在调用原生隐藏前补发离开事件，覆盖所有直接调用 hide 的入口。
   * @returns 无返回值。
   */
  window.hide = () => {
    // 非激活窗口未必发出 hide 事件，先向仍可见的页面投递。
    if (window.isVisible() && shouldClearOnHide()) clearWindowHover(window)
    hide()
  }

  // 系统窗口按钮可以直接触发最小化，宿主页仍可接收离开事件。
  window.on('minimize', () => clearWindowHover(window))
}
