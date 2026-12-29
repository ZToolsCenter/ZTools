import { screen, type Display, type Event, type Rectangle } from 'electron'

/**
 * 将 DIP 边界限制在工作区内，先确定整数尺寸再约束右边和下边。
 * @param bounds 期望的窗口边界。
 * @param workArea 目标显示器的可用工作区。
 * @returns Electron 使用的整数窗口边界。
 */
export function clampBounds(bounds: Rectangle, workArea: Rectangle): Rectangle {
  const width = Math.min(Math.max(1, Math.ceil(bounds.width)), workArea.width)
  const height = Math.min(Math.max(1, Math.ceil(bounds.height)), workArea.height)
  return {
    x: Math.max(workArea.x, Math.min(Math.round(bounds.x), workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(Math.round(bounds.y), workArea.y + workArea.height - height)),
    width,
    height
  }
}

/**
 * 在窗口或浮层存活期间监听会影响 DIP 定位的显示器变化。
 * @param onChange 屏幕布局失效时执行的校正或关闭操作。
 * @returns 解除本次监听的清理函数。
 */
export function watchDisplayLayout(onChange: () => void): () => void {
  /**
   * 过滤与窗口位置和尺寸无关的属性变化。
   * @param _event Electron 屏幕事件。
   * @param _display 属性发生变化的显示器。
   * @param metrics 本次发生变化的属性名。
   * @returns 无返回值。
   */
  const onMetrics = (_event: Event, _display: Display, metrics: string[]): void => {
    if (metrics.some((key) => ['bounds', 'workArea', 'scaleFactor', 'rotation'].includes(key))) {
      onChange()
    }
  }

  // 屏幕增减也可能重排其他显示器的原点。
  screen.on('display-added', onChange)
  screen.on('display-removed', onChange)
  screen.on('display-metrics-changed', onMetrics)

  /**
   * 仅解除当前订阅者的监听，保留其他宿主的校正逻辑。
   * @returns 无返回值。
   */
  return (): void => {
    screen.removeListener('display-added', onChange)
    screen.removeListener('display-removed', onChange)
    screen.removeListener('display-metrics-changed', onMetrics)
  }
}
