const { app, screen } = require('electron')

/**
 * 将隔离实例的窗口定位到指定屏幕，并在首次显示前禁止系统聚焦。
 * @returns 无返回值。
 * @throws 找不到指定屏幕时抛错。
 */
function configureBackgroundDisplay() {
  const name = process.env.ZTOOLS_E2E_DISPLAY_NAME
  const displays = screen.getAllDisplays()
  const display = displays.find((item) => item.label === name)
  if (!display) {
    throw new Error(
      `找不到 E2E 屏幕「${name}」，当前屏幕为 ${displays.map((item) => item.label).join('、')}`
    )
  }

  // 只覆盖当前进程读取的坐标，将指针固定在目标屏幕上方、居中主窗口之外。
  const { x, y, width } = display.workArea
  screen.getCursorScreenPoint = () => ({ x: x + Math.floor(width / 2), y: y + 1 })
  /**
   * 将该实例的窗口显示替换为非激活显示。
   * @param _event Electron 窗口创建事件。
   * @param window 刚创建的窗口。
   * @returns 无返回值。
   */
  app.on('browser-window-created', (_event, window) => {
    window.setFocusable(false)
    const show = window.show.bind(window)
    window.show = () => {
      // macOS 的模态子窗由 show() 挂到父窗口，父子窗口均已禁止系统聚焦。
      if (process.platform === 'darwin' && window.isModal() && window.getParentWindow()) {
        show()
        return
      }
      window.showInactive()
    }
  })
}

app.prependOnceListener('ready', configureBackgroundDisplay)
