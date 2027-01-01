/**
 * 根据实际指针切换共享悬停样式，不用 touch 之后的兼容鼠标事件判断输入来源。
 * @param event 当前页面捕获的指针按下或移动事件。
 * @returns 无返回值。
 */
function syncHoverInput(event: PointerEvent): void {
  const root = document.documentElement
  // Electron 转发的鼠标事件可能没有 pointerType，只对明确的触摸输入禁用悬停。
  const touch = event.pointerType === 'touch'
  if (root.hasAttribute('data-z-touch') === touch) return
  root.toggleAttribute('data-z-touch', touch)

  // Chromium 抬指后仍可能保留 :hover。仅在等待下一次非触摸操作期间监听移动。
  if (touch) document.addEventListener('pointermove', syncHoverInput, true)
  else document.removeEventListener('pointermove', syncHoverInput, true)
}

/**
 * 在窗口初始化时启用触摸悬停保护；重复初始化由浏览器按相同监听器去重。
 * @returns 无返回值。
 */
export function setupDesktopHover(): void {
  document.addEventListener('pointerdown', syncHoverInput, true)
}
