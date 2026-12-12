import type { BrowserWindow } from 'electron'

/**
 * 让 macOS 面板在退出屏幕前先变为透明，避免系统在过渡帧里保留内容和阴影。
 * @param panel 当前可见的主窗口。
 * @returns 窗口隐藏并恢复原有显示属性后返回。
 * @throws Electron 无法隐藏窗口或设置显示属性时抛出原始错误。
 */
export function hideMacPanelImmediately(panel: BrowserWindow): void {
  const opacity = panel.getOpacity()
  const shadow = panel.hasShadow()

  try {
    // 先让 WindowServer 看到透明的窗口，再触发原生面板的 orderOut。
    panel.setOpacity(0)
    if (shadow) panel.setHasShadow(false)
    panel.hide()
  } finally {
    // hide 事件可能同步销毁窗口。存活时立即恢复，避免下一次唤出闪烁或丢失用户透明度。
    if (!panel.isDestroyed()) {
      panel.setOpacity(opacity)
      if (shadow) panel.setHasShadow(true)
    }
  }
}
