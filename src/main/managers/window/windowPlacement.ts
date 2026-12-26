import { screen, type BrowserWindow, type Point } from 'electron'
import { WINDOW_DEFAULT_HEIGHT, WINDOW_WIDTH } from '../../common/constants'

type WindowBounds = Point & { width?: number; height?: number }

/** 保存每块显示器的窗口位置，统一宿主的屏幕选择和布局尺寸。 */
export class WindowPlacement {
  private mainWindowLayoutHeight: number | undefined
  private windowPositionsByDisplay: Record<number, { x: number; y: number }> = {}
  private windowPositionStrategy: string = 'remember' // 窗口呼出位置策略

  /**
   * 绑定主窗口来源，允许休眠后使用重建的窗口。
   * @param getWindow 获取当前主窗口的函数。
   * @returns 独立的主窗口定位实例。
   */
  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  /**
   * 记录新宿主的原始布局尺寸，供移动时使用。
   * @param height Windows 布局高度，其他平台传入 undefined。
   * @returns 无返回值。
   */
  public setLayoutHeight(height: number | undefined): void {
    this.mainWindowLayoutHeight = height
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
    const [x, y] = window.getPosition()
    const display = screen.getDisplayNearestPoint({ x, y })
    return display.id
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
    if (!this.getWindow()) return

    let target: { width: number; height: number; x: number; y: number; id: number }

    // 先选择目标工作区，记忆位置命中时直接恢复该屏幕的坐标。
    switch (this.windowPositionStrategy) {
      case 'primary': {
        const display = screen.getPrimaryDisplay()
        target = { ...display.workArea, id: display.id }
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
          const display = screen.getDisplayNearestPoint({ x: centerX, y: centerY })
          target = { ...display.workArea, id: display.id }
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
        const { width, height, x: displayX, y: displayY, id: displayId } = this.getDisplayAtCursor()
        const savedPosition = this.windowPositionsByDisplay[displayId]
        if (savedPosition) {
          this.applyMainWindowPosition(savedPosition.x, savedPosition.y)
          return
        }
        target = { width, height, x: displayX, y: displayY, id: displayId }
        break
      }
    }

    const x = target.x + Math.floor((target.width - WINDOW_WIDTH) / 2)
    const y = target.y + Math.floor((target.height - WINDOW_DEFAULT_HEIGHT) / 2)
    this.applyMainWindowPosition(x, y)
  }

  /**
   * 判断主窗口移动时是否直接使用应用记录的布局尺寸。
   * @returns Windows 主窗口已记录布局高度时返回 true。
   */
  public tracksMainWindowLayoutSize(): boolean {
    return this.mainWindowLayoutHeight !== undefined
  }

  /**
   * 按应用布局调整主窗口，并记录 Windows 拖动时使用的高度。
   * @param height 已按工作区约束的主窗口高度（DIP）。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口边界时抛出原错误。
   */
  public resizeMainWindow(height: number): void {
    const window = this.getWindow()
    if (!window) return

    // 普通 HWND 不需要 64px 补偿，保留原始布局高度供跨屏移动使用。
    if (this.tracksMainWindowLayoutSize()) this.mainWindowLayoutHeight = height
    window.setBounds({ width: WINDOW_WIDTH, height })
  }

  /**
   * 将独立主窗口定位到目标显示器，Space 迁移锚点随后按此位置创建。
   * @param x 目标位置横坐标。
   * @param y 目标位置纵坐标。
   * @param lockedSize 拖动期间固定的窗口尺寸。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口位置或边界时抛出原错误。
   */
  public applyMainWindowPosition(
    x: number,
    y: number,
    lockedSize?: { width: number; height: number }
  ): void {
    const window = this.getWindow()
    if (!window) return

    // 移动时使用布局请求的尺寸，不反复写回原生边界的 DPI 舍入误差。
    if (this.mainWindowLayoutHeight !== undefined) {
      window.setBounds({ x, y, width: WINDOW_WIDTH, height: this.mainWindowLayoutHeight })
    } else if (lockedSize) {
      window.setBounds({ x, y, ...lockedSize })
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
