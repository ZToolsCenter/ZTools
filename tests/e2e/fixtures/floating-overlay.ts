import { expect, type ElectronApplication } from '@playwright/test'
import type { Rectangle } from 'electron'

/**
 * 读取可见菜单窗口，后台模式同时核对宿主和各级菜单的实际屏幕与焦点。
 * @param instance 使用独立数据目录启动的 Electron 实例。
 * @returns 按创建顺序排列的可见浮层窗口边界。
 * @throws 后台窗口越界或取得焦点时抛出断言错误。
 */
export async function visibleOverlays(instance: ElectronApplication): Promise<Rectangle[]> {
  const windows = await instance.evaluate(({ BrowserWindow, screen }) =>
    BrowserWindow.getAllWindows()
      .filter((win) => win.isVisible())
      .map((win) => {
        const bounds = win.getBounds()
        const display = screen.getDisplayMatching(bounds)
        return {
          id: win.id,
          overlay: win.webContents.getURL().includes('floating-overlay.html'),
          bounds,
          display: display.label,
          screen: display.bounds,
          focused: win.isFocused(),
          focusable: win.isFocusable()
        }
      })
  )
  // 独立窗口复用时重新检查实际边界，避免只验证宿主。
  const displayName = process.env.ZTOOLS_E2E_DISPLAY_NAME
  if (displayName) {
    for (const win of windows) {
      const { bounds, screen } = win
      expect(win.display).toBe(displayName)
      expect(win.focused).toBe(false)
      expect(win.focusable).toBe(false)
      expect(bounds.x).toBeGreaterThanOrEqual(screen.x)
      expect(bounds.y).toBeGreaterThanOrEqual(screen.y)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(screen.x + screen.width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(screen.y + screen.height)
    }
  }
  return windows
    .filter((win) => win.overlay)
    .sort((a, b) => a.id - b.id)
    .map((win) => win.bounds)
}
