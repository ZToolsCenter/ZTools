import { screen, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { clampBounds } from './displayLayout'
import { getHostAppearanceWindowOptions } from './windowMaterial'

/**
 * 创建与宿主材质一致、等待正文就绪后才显示的无框模态窗口配置。
 * @param parent 直接接收模态约束的父窗口，缺省时为独立顶层窗口。
 * @param width 初始宽度，单位为 DIP。
 * @param height 初始高度，单位为 DIP。
 * @returns 不含页面权限和入口的原生窗口参数。
 */
export function getModalWindowOptions(
  parent: BrowserWindow | undefined,
  width: number,
  height: number
): BrowserWindowConstructorOptions {
  return {
    ...getHostAppearanceWindowOptions(parent),
    // macOS 使用普通模态子窗，避免继承宿主的 panel 类型。
    type: undefined,
    parent,
    modal: Boolean(parent),
    show: false,
    frame: false,
    width,
    height,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: Boolean(parent)
  }
}

/**
 * 将模态窗口居中到宿主或指针所在显示器，统一使用 DIP 处理跨屏缩放。
 * @param window 正在定位的模态窗口。
 * @param parent 用于选择显示器的宿主窗口，缺省时使用当前指针位置。
 * @param width 正文请求的宽度。
 * @param height 正文请求的高度。
 * @returns 无返回值。
 */
export function positionModalWindow(
  window: BrowserWindow,
  parent: BrowserWindow | undefined,
  width: number,
  height: number
): void {
  if (window.isDestroyed() || parent?.isDestroyed()) return
  const { workArea } = parent
    ? screen.getDisplayMatching(parent.getBounds())
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  // 工作区小于请求尺寸时分别裁剪宽高，正文仍可滚动。
  window.setBounds(
    clampBounds(
      {
        x: workArea.x + (workArea.width - width) / 2,
        y: workArea.y + (workArea.height - height) / 2,
        width,
        height
      },
      workArea
    )
  )
}
