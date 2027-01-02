import fs from 'node:fs'
import { BrowserWindow, ipcMain, nativeTheme, screen } from 'electron'
import ztoolsLogoAsset from '@shared/assets/icons/ztools-logo.png?asset'
import floatingBallHtml from '../../../resources/floatingBall.html?asset'
import { normalizePrimaryColor, resolvePrimaryColorHex } from '../../ui/utils/theme'
import databaseAPI from '../api/shared/database'
import pluginManager from '../managers/pluginManager'
import windowManager from '../managers/windowManager'
import { watchDisplayLayout } from '../utils/displayLayout'
import { getCurrentUserInfo } from './account/userProfileStore'
import floatingOverlayWindowManager from './floatingOverlayWindowManager'

// 透明窗口画布尺寸：居中容纳 48px 可见球体，四周各留 16px 安全边距防止阴影被窗口矩形裁切
const BALL_WINDOW_SIZE = 80
// 无尺寸标记的记录无法区分中间开发版，优先按主线旧窗口的 48 DIP 保持球心。
const LEGACY_BALL_WINDOW_SIZE = 48
// 初始停靠在主屏右侧时，透明窗口右边距（叠加 16px 内边距后可见球体距屏边约 34px）
const BALL_DEFAULT_RIGHT_GAP = 18

type SavedBallPosition = { x?: unknown; y?: unknown; windowSize?: unknown }

/**
 * 悬浮球管理器
 * 创建一个始终置顶的小圆球窗口，点击可切换主窗口显示/隐藏
 */
class FloatingBallManager {
  private ballWindow: BrowserWindow | null = null
  private enabled = false
  private doubleClickCommand = '' // 悬浮球双击目标指令
  private appearance: { primaryColor?: string; customColor?: string } = {}
  // 默认品牌图标 Data URI 缓存，避免重复磁盘读取并兼容开发态与 asar 打包路径
  private defaultLogoDataUrl: string | null = null
  // 拖拽状态：记录拖拽开始时鼠标相对窗口左上角的偏移
  private dragOffsetX = 0
  private dragOffsetY = 0
  private dragging = false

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
   * 从数据库加载悬浮球配置并在启用时恢复窗口与保存位置。
   * @returns 配置读取与窗口初始化完成后结束的 Promise。
   */
  private async loadConfig(): Promise<void> {
    try {
      const data = databaseAPI.dbGet('settings-general')
      this.enabled = data?.floatingBallEnabled ?? false
      this.doubleClickCommand = data?.floatingBallDoubleClickCommand || ''

      // 启用状态下直接传入历史位置，由窗口创建流程统一做工作区边界约束
      if (this.enabled) {
        this.createBallWindow(data?.floatingBallPosition)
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
      // 普通点击也会发送 drag-start，仅越过拖动阈值后才会收到 drag-end。
      this.dragging = true
      const cursor = screen.getCursorScreenPoint()
      win.setBounds(
        {
          x: Math.round(cursor.x - this.dragOffsetX),
          y: Math.round(cursor.y - this.dragOffsetY),
          width: BALL_WINDOW_SIZE,
          height: BALL_WINDOW_SIZE
        },
        false
      )
    })

    // 拖拽结束 → 保存位置
    ipcMain.on('floating-ball-drag-end', (event) => {
      if (event.sender !== this.ballWindow?.webContents) return
      this.dragging = false
      this.savePosition()
    })

    // 右键菜单
    ipcMain.on('floating-ball-contextmenu', (event) => {
      if (event.sender === this.ballWindow?.webContents) void this.showContextMenu()
    })

    // 文件拖放到悬浮球
    ipcMain.on(
      'floating-ball-file-drop',
      (event, files: Array<{ path: string; name: string; isDirectory: boolean }>) => {
        // 只允许当前悬浮球的真实文件输入接管宿主。
        if (event.sender !== this.ballWindow?.webContents || !files?.length) return
        void windowManager.showSearch({ type: 'files', files })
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
   * 懒加载并缓存默认 ZTools 图标的 Base64 Data URI，读取异常时安全回退为空字符串。
   * @returns 可直接赋给渲染层 img.src 的 PNG Data URI；读取失败时返回空字符串。
   */
  private getDefaultLogoDataUrl(): string {
    if (this.defaultLogoDataUrl !== null) {
      return this.defaultLogoDataUrl
    }

    // 通过同步读取构建期资产路径转为内联 Data URI，避免不同运行环境下的 file 协议路径差异。
    try {
      const base64 = fs.readFileSync(ztoolsLogoAsset).toString('base64')
      this.defaultLogoDataUrl = `data:image/png;base64,${base64}`
      return this.defaultLogoDataUrl
    } catch (error) {
      console.warn('[FloatingBall] 加载默认悬浮球图标失败:', error)
      return ''
    }
  }

  /**
   * 读取当前登录账号头像并同步到悬浮球窗口，未登录或无头像时发送空地址由前端回退默认图标。
   * @returns 无返回值。
   */
  public updateAccountAvatar(): void {
    const win = this.ballWindow
    if (!win || win.isDestroyed()) return

    // 从同步账号资料存储读取最新头像，确保登录、登出与资料变更可即时反映到悬浮球。
    const user = getCurrentUserInfo()
    const avatarUrl = typeof user?.avatar === 'string' ? user.avatar.trim() : ''
    const defaultLogoUrl = this.getDefaultLogoDataUrl()

    win.webContents.send('floating-ball-set-avatar', {
      avatarUrl,
      defaultLogoUrl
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
   * 将悬浮球窗口坐标约束在最近显示器的可用工作区内，避免分辨率变更或画布扩大后越界。
   * @param x 期望的窗口左上角 X 坐标。
   * @param y 期望的窗口左上角 Y 坐标。
   * @returns 落在目标工作区内的整数窗口坐标。
   */
  private clampBallPosition(x: number, y: number): { x: number; y: number } {
    // 以窗口中心点定位所属显示器，兼容多屏负坐标与不同缩放比例
    const display = screen.getDisplayNearestPoint({
      x: Math.round(x + BALL_WINDOW_SIZE / 2),
      y: Math.round(y + BALL_WINDOW_SIZE / 2)
    })
    const { x: areaX, y: areaY, width: areaWidth, height: areaHeight } = display.workArea
    const maxX = areaX + Math.max(0, areaWidth - BALL_WINDOW_SIZE)
    const maxY = areaY + Math.max(0, areaHeight - BALL_WINDOW_SIZE)

    return {
      x: Math.max(areaX, Math.min(Math.round(x), maxX)),
      y: Math.max(areaY, Math.min(Math.round(y), maxY))
    }
  }

  /**
   * 计算悬浮球窗口的初始位置，优先恢复并约束已保存坐标；对缺少画布尺寸标记的旧记录按球心对齐换算。
   * @param savedPosition 已保存的历史坐标，缺省时从通用设置读取。
   * @returns 可直接用于窗口创建的整数坐标。
   */
  private resolveInitialPosition(savedPosition?: SavedBallPosition): { x: number; y: number } {
    const candidate = savedPosition ?? databaseAPI.dbGet('settings-general')?.floatingBallPosition
    if (
      candidate &&
      typeof candidate.x === 'number' &&
      typeof candidate.y === 'number' &&
      Number.isFinite(candidate.x) &&
      Number.isFinite(candidate.y)
    ) {
      // 仅对未记录 windowSize 或画布尺寸不同的历史坐标换算左上角，保持球心位置不变且可幂等重复读取。
      const savedWindowSize =
        typeof candidate.windowSize === 'number' &&
        Number.isFinite(candidate.windowSize) &&
        candidate.windowSize > 0
          ? candidate.windowSize
          : LEGACY_BALL_WINDOW_SIZE
      const centerOffset = Math.round((BALL_WINDOW_SIZE - savedWindowSize) / 2)
      return this.clampBallPosition(candidate.x - centerOffset, candidate.y - centerOffset)
    }

    // 未保存有效位置时，默认停靠在主显示器工作区右侧居中
    const primaryDisplay = screen.getPrimaryDisplay()
    const {
      width: screenWidth,
      height: screenHeight,
      x: workAreaX,
      y: workAreaY
    } = primaryDisplay.workArea

    return this.clampBallPosition(
      workAreaX + screenWidth - BALL_WINDOW_SIZE - BALL_DEFAULT_RIGHT_GAP,
      workAreaY + Math.floor((screenHeight - BALL_WINDOW_SIZE) / 2)
    )
  }

  /**
   * 创建悬浮球窗口并绑定外观和显示器布局更新。
   * @param savedPosition 可选的历史位置，传入时跳过重复读库。
   * @returns 无返回值。
   */
  private createBallWindow(savedPosition?: SavedBallPosition): void {
    if (this.ballWindow && !this.ballWindow.isDestroyed()) {
      this.ballWindow.show()
      return
    }

    // 解析并约束初始坐标，保证首次展示与历史位置均完全位于可见工作区
    const { x, y } = this.resolveInitialPosition(savedPosition)

    // 显式指定全透明背景与平台原生无框参数，避免 Windows DWM 非客户区方框黑影及 Linux X11 panel 失焦
    this.ballWindow = new BrowserWindow({
      width: BALL_WINDOW_SIZE,
      height: BALL_WINDOW_SIZE,
      x,
      y,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      ...(process.platform === 'win32'
        ? { thickFrame: false, roundedCorners: false }
        : process.platform === 'darwin'
          ? { type: 'panel' }
          : {}),
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: true
      }
    })

    // macOS 要高于主窗口的 modal-panel + 1；其他平台保留任务栏下方的浮动层级。
    if (process.platform === 'darwin') {
      this.ballWindow.setAlwaysOnTop(true, 'modal-panel', 2)
    } else {
      this.ballWindow.setAlwaysOnTop(true, 'floating')
    }
    // 所有工作空间都可见（跳过进程类型变换，避免异步变换隐藏/重排窗口）
    this.ballWindow.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })

    // 新建窗口时清除上个窗口可能未结束的拖动。
    const win = this.ballWindow
    this.dragging = false
    /**
     * 根据当前窗口重新校正球体，不重复迁移历史坐标，也不覆盖用户保存的停靠点。
     * @returns 无返回值。
     */
    const onLayoutChange = (): void => {
      // 拖动中的边界由松手逻辑统一处理，避免跨屏期间吸附。
      if (win !== this.ballWindow || win.isDestroyed() || this.dragging) return
      const bounds = win.getBounds()
      const { x, y } = this.clampBallPosition(bounds.x, bounds.y)
      if (
        bounds.x !== x ||
        bounds.y !== y ||
        bounds.width !== BALL_WINDOW_SIZE ||
        bounds.height !== BALL_WINDOW_SIZE
      ) {
        win.setBounds({ x, y, width: BALL_WINDOW_SIZE, height: BALL_WINDOW_SIZE }, false)
      }
    }
    const stopWatchingLayout = watchDisplayLayout(onLayoutChange)
    // 等页面绑定接收器后再同步初始外观，后续跟随 Electron 的主题事件。
    nativeTheme.on('updated', this.onNativeThemeUpdated)
    win.webContents.on('did-finish-load', () => {
      if (win !== this.ballWindow || win.isDestroyed()) return
      this.updateAccountAvatar()
      this.updateThemeAppearance()
    })
    win.on('closed', () => {
      stopWatchingLayout()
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

    // 主窗口已可见时立即把新建悬浮球排到其上方，避免首次开启即被活动主窗口压住。
    const mainWindow = windowManager.getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      this.raiseAboveMainWindow(mainWindow)
    }

    console.log('[FloatingBall] 悬浮球窗口已创建')
  }

  /**
   * 在主窗口显示或激活后，将可见悬浮球移到主窗口上方。
   * @param mainWindow 已显示或激活的主窗口。
   * @returns 无返回值。
   */
  public raiseAboveMainWindow(mainWindow: BrowserWindow): void {
    const win = this.ballWindow
    if (!this.enabled || !win || win.isDestroyed() || !win.isVisible()) return
    if (mainWindow.isDestroyed() || !mainWindow.isVisible()) return

    // Windows 只相对主窗口调整位置，既高于活动主窗口，又让任务栏和已打开的菜单留在上方。
    if (process.platform === 'win32') {
      if (typeof win.moveAbove !== 'function' || typeof mainWindow.getMediaSourceId !== 'function')
        return
      try {
        win.moveAbove(mainWindow.getMediaSourceId())
      } catch (error) {
        // 系统可能已回收原生窗口句柄，保留当前层级以便下次激活时重试。
        console.warn('[FloatingBall] 无法调整悬浮球层级:', error)
      }
      return
    }

    // macOS 在独立面板层级内重排，Linux 由 X11 窗口管理器处理。
    win.moveTop()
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
    const command = this.doubleClickCommand
    if (!command) {
      // 如果未配置双击指令，执行默认行为（打开/隐藏主窗口）
      this.handleBallClick()
      return
    }

    const mainWindow = await windowManager.ensureMainWindowReady()
    if (!mainWindow || mainWindow.isDestroyed()) return
    // 由目标指令决定是否唤出主窗口，解析失败或复用独立窗口时保留旧插件。
    mainWindow.webContents.send('floating-ball-double-click-command', command)
  }

  /**
   * 拖拽结束时将窗口位置约束到目标显示器工作区内并持久化到数据库，保证松手落点与重启恢复位置一致。
   * @returns 无返回值。
   */
  private savePosition(): void {
    if (!this.ballWindow || this.ballWindow.isDestroyed()) return

    const [rawX, rawY] = this.ballWindow.getPosition()
    // 拖拽期间允许自由跨屏，松手时统一按目标显示器工作区约束并同步回窗口。
    const { x, y } = this.clampBallPosition(rawX, rawY)
    if (x !== rawX || y !== rawY) {
      this.ballWindow.setBounds({ x, y, width: BALL_WINDOW_SIZE, height: BALL_WINDOW_SIZE }, false)
    }

    try {
      const data = databaseAPI.dbGet('settings-general') || {}
      data.floatingBallPosition = { x, y, windowSize: BALL_WINDOW_SIZE }
      databaseAPI.dbPut('settings-general', data)
      console.log('[FloatingBall] 悬浮球位置已保存:', { x, y, windowSize: BALL_WINDOW_SIZE })
    } catch (error) {
      console.error('[FloatingBall] 保存悬浮球位置失败:', error)
    }
  }

  /**
   * 打开悬浮球菜单并执行选中的操作。
   * @returns 选中操作执行或菜单关闭后结束的 Promise。
   * @throws 菜单打开或选中操作失败时抛出的错误。
   */
  private async showContextMenu(): Promise<void> {
    const win = this.ballWindow
    if (!win || win.isDestroyed()) return

    // Windows 菜单借用主窗口材质，主窗口休眠或销毁时采用系统默认材质。
    const mainWindow =
      process.platform === 'win32' && !windowManager.isMainWindowSleeping()
        ? windowManager.getMainWindow()
        : null
    const materialReferenceWindow =
      process.platform === 'win32' ? (mainWindow?.isDestroyed() ? null : mainWindow) : undefined

    // 由独立弹窗接收输入，悬浮球宿主仍保持不可聚焦。
    const selectedId = await floatingOverlayWindowManager.showMenu(
      win.webContents,
      [
        { id: 'toggle-main', label: '显示 / 隐藏', icon: 'search' },
        { id: 'open-settings', label: '打开设置', icon: 'settings' },
        { type: 'separator' },
        { id: 'hide-ball', label: '隐藏悬浮球', icon: 'eye-off', danger: true }
      ],
      undefined,
      materialReferenceWindow
    )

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
   * 设置悬浮球双击目标指令并持久化到通用设置。
   * @param command 双击悬浮球时触发的目标指令，留空表示恢复默认行为。
   * @returns 设置更新结果对象。
   */
  public setDoubleClickCommand(command: string): { success: boolean } {
    this.doubleClickCommand = command || ''
    // 球体只需知道是否等待第二击，具体目标始终由主进程在双击时读取。
    if (this.ballWindow && !this.ballWindow.isDestroyed()) {
      this.ballWindow.webContents.send(
        'floating-ball-double-click-enabled',
        Boolean(this.doubleClickCommand)
      )
    }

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
