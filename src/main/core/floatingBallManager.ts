import { BrowserWindow, ipcMain, nativeTheme, screen } from 'electron'
import floatingBallHtml from '../../../resources/floatingBall.html?asset'
import { normalizePrimaryColor, resolvePrimaryColorHex } from '../../ui/utils/theme'
import databaseAPI from '../api/shared/database'
import pluginManager from '../managers/pluginManager'
import windowManager from '../managers/windowManager'
import floatingOverlayWindowManager from './floatingOverlayWindowManager'

// 悬浮球尺寸
const BALL_SIZE = 56

/**
 * 悬浮球管理器
 * 创建一个始终置顶的小圆球窗口，点击可切换主窗口显示/隐藏
 */
class FloatingBallManager {
  private ballWindow: BrowserWindow | null = null
  private enabled = false
  private letter = 'Z' // 悬浮球显示的文字，默认 Z
  private doubleClickCommand = '' // 悬浮球双击目标指令
  private appearance: { primaryColor?: string; customColor?: string } = {}
  // 拖拽状态：记录拖拽开始时鼠标相对窗口左上角的偏移
  private dragOffsetX = 0
  private dragOffsetY = 0

  /**
   * 注册悬浮球 IPC，加载配置并同步托盘初始状态。
   * @returns 启动配置应用后结束的 Promise。
   */
  public async init(): Promise<void> {
    this.setupIPC()
    // 加载完成后同步先于悬浮球初始化的 Linux 原生托盘。
    await this.loadConfig()
    windowManager.refreshTrayMenu()
  }

  /**
   * 从数据库加载悬浮球配置
   */
  private async loadConfig(): Promise<void> {
    try {
      const data = databaseAPI.dbGet('settings-general')
      this.enabled = data?.floatingBallEnabled ?? false
      this.letter = data?.floatingBallLetter || 'Z'
      this.doubleClickCommand = data?.floatingBallDoubleClickCommand || ''

      if (this.enabled) {
        this.createBallWindow()

        // 恢复保存的位置
        const savedPos = data?.floatingBallPosition
        if (savedPos && this.ballWindow) {
          this.ballWindow.setPosition(savedPos.x, savedPos.y, false)
        }
      }

      console.log('[FloatingBall] 悬浮球配置已加载, enabled:', this.enabled)
    } catch (error) {
      console.error('[FloatingBall] 加载悬浮球配置失败:', error)
    }
  }

  /**
   * 注册悬浮球窗口和设置页使用的 IPC 处理器。
   * @returns 无返回值。
   */
  private setupIPC(): void {
    // 悬浮球被点击 → 切换主窗口
    ipcMain.on('floating-ball-click', () => {
      this.handleBallClick()
    })

    // 悬浮球被双击 → 打开目标指令
    ipcMain.on('floating-ball-double-click', () => {
      this.handleBallDoubleClick()
    })

    // 在主进程使用同一套 DIP 坐标记录指针与窗口的相对位置。
    ipcMain.on('floating-ball-drag-start', (event) => {
      const win = this.ballWindow
      if (!win || win.isDestroyed() || event.sender !== win.webContents) return
      const cursor = screen.getCursorScreenPoint()
      const [winX, winY] = win.getPosition()
      this.dragOffsetX = cursor.x - winX
      this.dragOffsetY = cursor.y - winY
    })

    // 更新完整边界，避免在 Windows 非整数缩放下反复换算窗口尺寸。
    ipcMain.on('floating-ball-dragging', (event) => {
      const win = this.ballWindow
      if (!win || win.isDestroyed() || event.sender !== win.webContents) return
      const cursor = screen.getCursorScreenPoint()
      win.setBounds(
        {
          x: Math.round(cursor.x - this.dragOffsetX),
          y: Math.round(cursor.y - this.dragOffsetY),
          width: BALL_SIZE,
          height: BALL_SIZE
        },
        false
      )
    })

    // 拖拽结束 → 保存位置
    ipcMain.on('floating-ball-drag-end', () => {
      this.savePosition()
    })

    // 右键菜单
    ipcMain.on('floating-ball-contextmenu', (event) => {
      if (event.sender === this.ballWindow?.webContents) void this.showContextMenu()
    })

    // 文件拖放到悬浮球
    ipcMain.on(
      'floating-ball-file-drop',
      (_event, files: Array<{ path: string; name: string; isDirectory: boolean }>) => {
        this.handleFileDrop(files)
      }
    )

    // 外部控制：显示/隐藏悬浮球
    ipcMain.handle('floating-ball:set-enabled', (_event, enabled: boolean) => {
      return this.setEnabled(enabled)
    })

    // 外部控制：获取悬浮球状态
    ipcMain.handle('floating-ball:get-enabled', () => {
      return this.enabled
    })

    // 外部控制：设置悬浮球文字
    ipcMain.handle('floating-ball:set-letter', (_event, letter: string) => {
      return this.setLetter(letter)
    })

    // 外部控制：获取悬浮球文字
    ipcMain.handle('floating-ball:get-letter', () => {
      return this.letter
    })

    // 外部控制：设置双击目标指令
    ipcMain.handle('floating-ball:set-double-click-command', (_event, command: string) => {
      return this.setDoubleClickCommand(command)
    })

    // 外部控制：获取双击目标指令
    ipcMain.handle('floating-ball:get-double-click-command', () => {
      return this.doubleClickCommand
    })
  }

  /**
   * 将应用主题和主题色同步到悬浮球。
   * @param data 刚广播的主题色设置，优先于数据库中的值。
   * @returns 无返回值。
   */
  public updateThemeAppearance(data?: { primaryColor?: string; customColor?: string }): void {
    const win = this.ballWindow
    if (!win || win.isDestroyed()) return

    // 保留最近的广播值，避免切换明暗时读到尚未写入的旧主题色。
    if (data) this.appearance = data
    const settings = databaseAPI.dbGet('settings-general')
    const isDark = nativeTheme.shouldUseDarkColors
    const primaryColor = normalizePrimaryColor(
      this.appearance.primaryColor ?? settings?.primaryColor
    )
    const customColor = this.appearance.customColor ?? settings?.customColor
    win.webContents.send('floating-ball-set-theme', {
      isDark,
      primaryColor,
      customColor,
      accentColor: resolvePrimaryColorHex(primaryColor, customColor, isDark)
    })
  }

  /**
   * 重新应用主题色在当前明暗模式下的取值。
   * @returns 无返回值。
   */
  private readonly onNativeThemeUpdated = (): void => {
    this.updateThemeAppearance()
  }

  /**
   * 创建悬浮球窗口并绑定外观更新。
   * @returns 无返回值。
   */
  private createBallWindow(): void {
    if (this.ballWindow && !this.ballWindow.isDestroyed()) {
      this.ballWindow.show()
      return
    }

    // 获取主显示器工作区（放在屏幕右边中间）
    const primaryDisplay = screen.getPrimaryDisplay()
    const {
      width: screenWidth,
      height: screenHeight,
      x: workAreaX,
      y: workAreaY
    } = primaryDisplay.workArea

    const x = workAreaX + screenWidth - BALL_SIZE - 30
    const y = workAreaY + Math.floor(screenHeight / 2) - Math.floor(BALL_SIZE / 2)

    this.ballWindow = new BrowserWindow({
      width: BALL_SIZE,
      height: BALL_SIZE,
      x,
      y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      ...(process.platform === 'win32' ? { roundedCorners: false } : {}),
      type: 'panel',
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: true
      }
    })

    // macOS 上设置窗口层级为浮动面板（高于普通窗口）
    this.ballWindow.setAlwaysOnTop(true, 'floating')
    // 所有工作空间都可见（跳过进程类型变换，避免异步变换隐藏/重排窗口）
    this.ballWindow.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })

    // 等页面绑定接收器后再同步初始外观，后续跟随 Electron 的主题事件。
    const win = this.ballWindow
    nativeTheme.on('updated', this.onNativeThemeUpdated)
    win.webContents.on('did-finish-load', () => {
      if (win !== this.ballWindow || win.isDestroyed()) return
      win.webContents.send('floating-ball-set-letter', this.letter)
      this.updateThemeAppearance()
    })
    win.on('closed', () => {
      nativeTheme.removeListener('updated', this.onNativeThemeUpdated)
      if (win === this.ballWindow) this.ballWindow = null
    })
    void win.loadFile(floatingBallHtml)

    // 防止窗口被意外关闭
    this.ballWindow.on('close', (event) => {
      if (this.enabled) {
        event.preventDefault()
      }
    })

    console.log('[FloatingBall] 悬浮球窗口已创建')
  }

  /**
   * 切换主窗口，休眠时通过正常入口唤醒。
   * @returns 无返回值。
   */
  private handleBallClick(): void {
    const mainWindow = windowManager.getMainWindow()
    if (mainWindow?.isVisible()) {
      windowManager.hideWindow(false)
    } else {
      windowManager.showWindow()
    }
  }

  /**
   * 处理悬浮球双击，必要时先等待主界面重建。
   * @returns 完成目标指令调度后结束的 Promise。
   */
  private async handleBallDoubleClick(): Promise<void> {
    if (!this.doubleClickCommand) {
      // 如果未配置双击指令，执行默认行为（打开/隐藏主窗口）
      this.handleBallClick()
      return
    }

    const mainWindow = await windowManager.ensureMainWindowReady()
    if (!mainWindow) return

    // 显示主窗口并发送双击指令
    windowManager.showWindow()

    // 延迟发送指令，确保窗口完全打开
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('floating-ball-double-click-command', this.doubleClickCommand)
        console.log('[FloatingBall] 悬浮球双击，触发指令:', this.doubleClickCommand)
      }
    }, 100)
  }

  /**
   * 处理文件拖放到悬浮球
   * 显示主窗口并将文件数据发送给渲染进程。
   * @param files 拖入悬浮球的文件与目录。
   * @returns 完成文件投递调度后结束的 Promise。
   */
  private async handleFileDrop(
    files: Array<{ path: string; name: string; isDirectory: boolean }>
  ): Promise<void> {
    const mainWindow = await windowManager.ensureMainWindowReady()
    if (!mainWindow) return

    // 显示主窗口
    windowManager.showWindow()

    // 延迟发送文件数据，确保 focus-search 事件及其处理器完全执行完毕
    // showWindow() 会触发 show 事件 → focus-search，其处理器会清空 pastedFilesData
    // 如果不延迟，floating-ball-files 可能先于 focus-search 到达渲染进程，
    // 导致设置的文件数据被 focus-search 处理器清空
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('floating-ball-files', files)
        console.log('[FloatingBall] 悬浮球文件拖放:', files.length, '个文件')
      }
    }, 500)
  }

  /**
   * 保存悬浮球位置到数据库
   */
  private savePosition(): void {
    if (!this.ballWindow || this.ballWindow.isDestroyed()) return

    const [x, y] = this.ballWindow.getPosition()

    try {
      const data = databaseAPI.dbGet('settings-general') || {}
      data.floatingBallPosition = { x, y }
      databaseAPI.dbPut('settings-general', data)
      console.log('[FloatingBall] 悬浮球位置已保存:', { x, y })
    } catch (error) {
      console.error('[FloatingBall] 保存悬浮球位置失败:', error)
    }
  }

  /**
   * 打开悬浮球菜单并执行选中的操作。
   * @returns 选中操作执行或菜单关闭后结束的 Promise。
   */
  private async showContextMenu(): Promise<void> {
    const win = this.ballWindow
    if (!win || win.isDestroyed()) return

    // 由独立弹窗接收输入，悬浮球窗口仍可维持不可聚焦状态。
    const selectedId = await floatingOverlayWindowManager.showMenu(win.webContents, [
      { id: 'toggle-main', label: '显示 / 隐藏 ZTools', icon: 'search' },
      { id: 'open-settings', label: '打开设置', icon: 'settings' },
      { type: 'separator' },
      { id: 'hide-ball', label: '隐藏悬浮球', icon: 'eye-off', danger: true }
    ])

    if (selectedId === 'toggle-main') this.handleBallClick()
    if (selectedId === 'open-settings') await windowManager.showSettings()
    if (selectedId === 'hide-ball') await this.setEnabled(false)
  }

  /**
   * 切换悬浮球状态并同步设置和托盘菜单。
   * @param enabled 是否启用悬浮球。
   * @returns 设置应用完成后返回操作结果的 Promise。
   */
  public async setEnabled(enabled: boolean): Promise<{ success: boolean }> {
    // 先应用窗口状态，确保托盘勾选与实际运行状态一致。
    this.enabled = enabled

    if (enabled) {
      this.createBallWindow()
    } else {
      this.destroyBallWindow()
    }

    // 保存到数据库
    try {
      const data = databaseAPI.dbGet('settings-general') || {}
      data.floatingBallEnabled = enabled
      databaseAPI.dbPut('settings-general', data)
      console.log('[FloatingBall] 悬浮球已', enabled ? '启用' : '禁用')
    } catch (error) {
      console.error('[FloatingBall] 保存悬浮球设置失败:', error)
    }

    // 将运行状态同步给托盘和已打开或缓存的设置视图。
    windowManager.refreshTrayMenu()
    pluginManager.broadcastToPluginWebContents('floating-ball-enabled-changed', enabled)
    return { success: true }
  }

  /**
   * 设置悬浮球显示文字
   */
  public setLetter(letter: string): { success: boolean } {
    this.letter = letter || 'Z'

    // 通知悬浮球窗口更新文字
    if (this.ballWindow && !this.ballWindow.isDestroyed()) {
      this.ballWindow.webContents.send('floating-ball-set-letter', this.letter)
    }

    // 保存到数据库
    try {
      const data = databaseAPI.dbGet('settings-general') || {}
      data.floatingBallLetter = this.letter
      databaseAPI.dbPut('settings-general', data)
      console.log('悬浮球文字已更新:', this.letter)
    } catch (error) {
      console.error('保存悬浮球文字失败:', error)
    }

    return { success: true }
  }

  /**
   * 设置悬浮球双击目标指令
   */
  public setDoubleClickCommand(command: string): { success: boolean } {
    this.doubleClickCommand = command || ''

    // 保存到数据库
    try {
      const data = databaseAPI.dbGet('settings-general') || {}
      data.floatingBallDoubleClickCommand = this.doubleClickCommand
      databaseAPI.dbPut('settings-general', data)
      console.log('悬浮球双击目标指令已更新:', this.doubleClickCommand)
    } catch (error) {
      console.error('保存悬浮球双击目标指令失败:', error)
    }

    return { success: true }
  }

  /**
   * 销毁悬浮球窗口并解绑主题监听。
   * @returns 无返回值。
   */
  private destroyBallWindow(): void {
    // 无论窗口是否已被系统回收，都解除全局事件监听。
    nativeTheme.removeListener('updated', this.onNativeThemeUpdated)
    this.appearance = {}
    if (this.ballWindow && !this.ballWindow.isDestroyed()) {
      this.enabled = false // 先标记为禁用，避免 close 事件 preventDefault
      // 移除所有事件监听器，防止干扰销毁过程
      this.ballWindow.removeAllListeners('close')
      this.ballWindow.destroy()
      this.ballWindow = null
      console.log('[FloatingBall] 悬浮球窗口已销毁')
    }
  }

  /**
   * 获取悬浮球是否启用
   */
  public isEnabled(): boolean {
    return this.enabled
  }

  /**
   * 应用退出时清理
   */
  public cleanup(): void {
    this.destroyBallWindow()
  }
}

// 导出单例
export default new FloatingBallManager()
