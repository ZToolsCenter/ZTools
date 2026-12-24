import type { BrowserWindow, WebContents } from 'electron'
import { shouldRefreshWindowBlur, type WindowRenderState } from '@shared/windowBlur'

// 渲染层上报的内容尺寸与主题；是否可见由主进程原生状态决定，避免依赖页面可见性。
const renderStates = new WeakMap<WebContents, WindowRenderState>()

/**
 * 记录渲染层上报的内容尺寸与主题。
 * @param contents 上报状态的页面
 * @param patch 本次上报的字段
 * @returns 无返回值
 */
export function noteWindowRenderState(
  contents: WebContents,
  patch: { width?: number; height?: number; dark?: boolean }
): void {
  const previous = renderStates.get(contents)
  renderStates.set(contents, {
    // 页面从未显示时也允许上报，可见性仍以原生窗口为准。
    visible: previous?.visible ?? false,
    width: patch.width ?? previous?.width ?? 0,
    height: patch.height ?? previous?.height ?? 0,
    dark: patch.dark ?? previous?.dark ?? false
  })
}

/**
 * 判断窗口的尺寸或主题是否已与旧快照不一致：不一致时必须重新截屏。
 * @param window 目标窗口
 * @returns 旧快照已过期时为 true
 */
export function isSnapshotOutdated(window: BrowserWindow): boolean {
  const render = renderStates.get(window.webContents)
  if (!render) return true
  const visible = window.isVisible() && !window.isMinimized()
  return shouldRefreshWindowBlur(render, { ...render, visible })
}
