import type { BrowserWindow, WebContentsView } from 'electron'

const pendingFrames = new WeakMap<WebContentsView, NodeJS.Timeout>()

/**
 * 在 Windows 正文挂载并完成布局后同步原生可见性，再恢复前台插件的不节流策略。
 * @param host 本次挂载的宿主窗口。
 * @param view 即将接收焦点的前台插件视图。
 * @returns 无返回值，不阻塞插件进入或焦点转移。
 */
export function activateWindowsPluginView(host: BrowserWindow, view: WebContentsView): void {
  const contents = view.webContents
  if (process.platform !== 'win32' || contents.isDestroyed() || view.getBounds().height <= 0) return

  // 禁用后台节流也会改变 Chromium 的可见性通知。只给刚挂载的视图重新发布一次可见状态。
  contents.backgroundThrottling = true
  view.setVisible(false)
  view.setVisible(true)

  /**
   * 快速切换、退出或分离时，旧宿主的帧回调不能覆盖新宿主或缓存的节流策略。
   * @returns 无返回值。
   */
  const restore = (): void => {
    if (pendingFrames.get(view) !== timer) return
    pendingFrames.delete(view)
    clearTimeout(timer)
    if (host.isDestroyed() || contents.isDestroyed() || !host.contentView.children.includes(view))
      return
    contents.backgroundThrottling = false
  }

  // 最小化或导航可能中断帧回调，超时只用于解除临时节流，不用于触发重绘。
  clearTimeout(pendingFrames.get(view))
  const timer = setTimeout(restore, 1000)
  pendingFrames.set(view, timer)
  // 挂载完成或 setImmediate 都早于渲染器的动画帧；隔离上下文不依赖插件改写的页面 API。
  void contents
    .executeJavaScriptInIsolatedWorld(1001, [
      { code: 'new Promise(resolve => requestAnimationFrame(() => resolve(true)))' }
    ])
    .then(restore, restore)
}
