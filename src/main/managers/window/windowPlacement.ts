import { platform } from '@electron-toolkit/utils'
import { screen, type BrowserWindow, type Point, type Rectangle } from 'electron'
import { WINDOW_DEFAULT_HEIGHT, WINDOW_WIDTH } from '../../common/constants'
import { clampBounds } from '../../utils/displayLayout'

type WindowBounds = Point & { width?: number; height?: number }

/** 保存每块显示器的窗口位置，统一宿主的屏幕选择和布局尺寸。 */
export class WindowPlacement {
  private requestedHeight = WINDOW_DEFAULT_HEIGHT
  private layoutSize = { width: WINDOW_WIDTH, height: WINDOW_DEFAULT_HEIGHT }
  private dragging = false
  private lastDragPosition: Point | null = null
  private lastDragDisplayId: number | null = null
  private windowPositionsByDisplay: Record<number, { x: number; y: number }> = {}
  private windowPositionStrategy: string = 'remember' // 窗口呼出位置策略

  /**
   * 绑定主窗口来源，允许休眠后使用重建的窗口。
   * @param getWindow 获取当前主窗口的函数。
   * @returns 独立的主窗口定位实例。
   */
  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  /**
   * 按光标屏的工作区准备新宿主，清除旧窗口的拖动状态。
   * @param height 初始顶部栏高度。
   * @returns 适合当前工作区的初始窗口边界。
   */
  public getInitialBounds(height: number): Rectangle {
    this.dragging = false
    this.requestedHeight = height
    return this.resolveBounds(this.getDisplayAtCursor())
  }

  /**
   * 以展开后的默认尺寸居中，或将已有坐标约束到目标工作区。
   * @param area 目标显示器工作区。
   * @param position 记忆位置或当前窗口位置。
   * @returns 包含最终布局尺寸的窗口边界。
   */
  private resolveBounds(area: Rectangle, position?: Point): Rectangle {
    // 仅在工作区比固定布局更窄时缩小宽度，保留请求高度供移回大屏时恢复。
    const bounds = clampBounds(
      {
        x: position?.x ?? area.x + Math.floor((area.width - WINDOW_WIDTH) / 2),
        y: position?.y ?? area.y + Math.floor((area.height - WINDOW_DEFAULT_HEIGHT) / 2),
        width: WINDOW_WIDTH,
        height: this.requestedHeight
      },
      area
    )
    // 拖动复用应用计算的尺寸，避免 Windows 下往复读写 DPI 舍入误差。
    this.layoutSize = { width: bounds.width, height: bounds.height }
    return bounds
  }

  /**
   * 读取光标所在显示器的工作区。
   * @returns DIP 工作区边界和显示器 ID。
   */
  public getDisplayAtCursor(): {
    width: number
    height: number
    x: number
    y: number
    id: number
  } {
    const cursorPoint = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursorPoint)
    return {
      ...display.workArea,
      id: display.id
    }
  }

  /**
   * 获取主窗口所在的显示器。
   * @returns 显示器 ID，没有主窗口时为 null。
   */
  public getCurrentDisplayId(): number | null {
    const window = this.getWindow()
    if (!window) return null
    // 跨屏时左上角可能仅占窗口的一小部分，跟随实际最大相交屏幕。
    return screen.getDisplayMatching(window.getBounds()).id
  }

  /**
   * 判断屏幕坐标是否落在主窗口的像素范围内。
   * @param point 待检查的屏幕坐标（DIP）。
   * @returns 坐标在窗口范围内时返回 true。
   */
  public isPointInsideMainWindow(point: Point): boolean {
    const window = this.getWindow()
    if (!window) return false

    // 右边界和下边界是窗口外的第一个坐标。
    const bounds = window.getBounds()
    return (
      point.x >= bounds.x &&
      point.x < bounds.x + bounds.width &&
      point.y >= bounds.y &&
      point.y < bounds.y + bounds.height
    )
  }

  /**
   * 为指定显示器记忆最近一次窗口位置。
   * @param displayId 显示器 ID。
   * @param x 窗口横坐标。
   * @param y 窗口纵坐标。
   * @returns 无返回值。
   */
  public saveWindowPosition(displayId: number, x: number, y: number): void {
    this.windowPositionsByDisplay[displayId] = { x, y }
  }

  /**
   * 按记忆位置、光标屏、主屏或上次活动窗口所在屏定位主窗口。
   * @param previousActiveWindow 上次活动的窗口边界，没有可用坐标时可省略。
   * @returns 无返回值。
   * @throws Electron 拒绝设置窗口位置时抛出原错误。
   */
  public moveWindowToCursor(previousActiveWindow?: Partial<WindowBounds>): void {
    // 显式定位结束上一轮拖动，后续插件展开可以立即调整窗口尺寸。
    this.clearSizeLock()
    const window = this.getWindow()
    if (!window || window.isDestroyed()) return

    let target: Rectangle
    let savedPosition: Point | undefined

    // 先按用户策略选择目标工作区，再校正可能因显示器重排而失效的位置。
    switch (this.windowPositionStrategy) {
      case 'primary': {
        target = screen.getPrimaryDisplay().workArea
        break
      }
      case 'lastActive': {
        const prev = previousActiveWindow
        if (
          prev &&
          typeof prev.x === 'number' &&
          typeof prev.y === 'number' &&
          Number.isFinite(prev.x) &&
          Number.isFinite(prev.y)
        ) {
          const centerX =
            prev.x +
            (typeof prev.width === 'number' && Number.isFinite(prev.width)
              ? Math.floor(prev.width / 2)
              : 0)
          const centerY =
            prev.y +
            (typeof prev.height === 'number' && Number.isFinite(prev.height)
              ? Math.floor(prev.height / 2)
              : 0)
          target = screen.getDisplayNearestPoint({ x: centerX, y: centerY }).workArea
        } else {
          target = this.getDisplayAtCursor()
        }
        break
      }
      case 'cursor': {
        target = this.getDisplayAtCursor()
        break
      }
      case 'remember':
      default: {
        const display = this.getDisplayAtCursor()
        target = display
        savedPosition = this.windowPositionsByDisplay[display.id]
        break
      }
    }

    const bounds = this.resolveBounds(target, savedPosition)
    const current = window.getBounds()
    // 非 Windows 宿主尺寸未变时保留原生定位方式，兼容 macOS Space 迁移。
    if (!platform.isWindows && current.width === bounds.width && current.height === bounds.height) {
      window.setPosition(bounds.x, bounds.y, false)
    } else {
      window.setBounds(bounds)
    }
  }

  /**
   * 调整主窗口时保留原始请求，跨屏拖动期间延后应用。
   * @param height 已按顶部栏约束的请求高度（DIP）。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口边界时抛出原错误。
   */
  public resizeMainWindow(height: number): void {
    this.requestedHeight = height
    this.fitCurrentDisplay()
  }

  /**
   * 按实际窗口最大相交屏幕校正布局，不重新执行呼出选屏策略。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口边界时抛出原错误。
   */
  public fitCurrentDisplay(): void {
    const window = this.getWindow()
    if (!window || window.isDestroyed() || this.dragging) return

    // 尺寸变化时只修正超出工作区的位置，避免原生坐标重复换算。
    const current = window.getBounds()
    const area = screen.getDisplayMatching(current).workArea
    const bounds = this.resolveBounds(area, current)
    if (bounds.x !== current.x || bounds.y !== current.y) {
      window.setBounds(bounds)
    } else if (bounds.width !== current.width || bounds.height !== current.height) {
      window.setBounds(this.layoutSize)
    }
  }

  /**
   * 拖动时锁定布局尺寸，松手后按落点屏幕恢复或压缩窗口。
   * @param lock 是否开始拖动。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口边界时抛出原错误。
   */
  public setSizeLock(lock: boolean): void {
    // 原生失焦和渲染进程可能先后解锁，只在状态实际切换时调整尺寸。
    if (this.dragging === lock) return
    this.dragging = lock
    this.lastDragPosition = null
    this.lastDragDisplayId = lock ? this.getCurrentDisplayId() : null
    if (!lock) this.fitCurrentDisplay()
  }

  /**
   * 结束拖动并保留当前窗口边界，留待下一次定位或尺寸请求。
   * @returns 无返回值。
   */
  public clearSizeLock(): void {
    this.dragging = false
    this.lastDragPosition = null
    this.lastDragDisplayId = null
  }

  /**
   * 用稳定的布局尺寸移动主窗口，允许拖动中跨越工作区边界。
   * @param x 目标位置横坐标。
   * @param y 目标位置纵坐标。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口位置或边界时抛出原错误。
   */
  public applyMainWindowPosition(x: number, y: number): void {
    const window = this.getWindow()
    if (!window) return

    // 跳过重复坐标，减少高频拖动时的无意义原生窗口调用。
    if (this.lastDragPosition && this.lastDragPosition.x === x && this.lastDragPosition.y === y) {
      return
    }
    this.lastDragPosition = { x, y }

    // Windows 同屏且尺寸未漂移时改用 setPosition（SWP_NOSIZE），避免每次平移重算 DWM 亚克力表面导致卡顿。
    if (platform.isWindows || this.dragging) {
      const current = window.getBounds()
      const currentDisplayId = screen.getDisplayMatching(current).id
      const sameDisplay =
        this.lastDragDisplayId !== null && currentDisplayId === this.lastDragDisplayId
      const sameSize =
        current.width === this.layoutSize.width && current.height === this.layoutSize.height

      if (sameDisplay && sameSize) {
        window.setPosition(x, y, false)
        return
      }

      this.lastDragDisplayId = currentDisplayId
      window.setBounds({ x, y, ...this.layoutSize })
    } else {
      window.setPosition(x, y, false)
    }
  }

  /**
   * 更新下一次呼出时使用的定位策略。
   * @param strategy 窗口呼出位置策略。
   * @returns 无返回值。
   */
  public updateWindowPositionStrategy(strategy: string): void {
    this.windowPositionStrategy = strategy
    console.log('[Window] 更新窗口呼出位置策略:', strategy)
  }
}
