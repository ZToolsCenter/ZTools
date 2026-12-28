import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { windowContracts as contracts } from '../../../shared/ipc/contracts/window'
import { defineIpcHandler } from '../../common/ipcContract'
import windowManager from '../../managers/windowManager.js'
import {
  applyHostWindowOpacity,
  getHostWindowMaterial,
  syncAllHostWindowOpacity
} from '../../utils/windowMaterial'

/**
 * 窗口管理API - 主程序专用
 */
export class WindowAPI extends MainWindowClient {
  /**
   * 绑定主窗口来源，初始化本模块的宿主服务。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @returns 无返回值。
   */
  public init(mainWindow: MainWindowSource): void {
    this.mainWindow = mainWindow
    this.setupIPC()
    this.setupWindowEvents()
  }

  /**
   * 注册主窗口控制和状态查询 IPC。
   * @returns 无返回值
   */
  private setupIPC(): void {
    // 只有当前主窗口可以领取并消费休眠搜索状态。
    const noArgs = z.tuple([])
    defineIpcHandler(contracts.takeSleepingSearch, () => windowManager.takeSleepingSearch(), {
      argsSchema: noArgs,
      verifySender: (event) => event.sender === this.mainWindow?.webContents,
      onValidationError: () => null
    })
    ipcMain.on('hide-window', () => this.hideWindow())
    ipcMain.on('resize-window', (_event, height: number) => this.resizeWindow(height))
    ipcMain.on('update-launch-context', (_event, context: any) => this.updateLaunchContext(context))
    defineIpcHandler(contracts.getWindowPosition, () => this.getWindowPosition(), {
      argsSchema: noArgs,
      onValidationError: () => ({ x: 0, y: 0 })
    })
    // 页面的查询只读取其自身窗口，不受主窗口休眠或销毁影响。
    defineIpcHandler(
      contracts.getWindowMaterial,
      (event) => getHostWindowMaterial(BrowserWindow.fromWebContents(event.sender)),
      { argsSchema: noArgs, onValidationError: () => 'none' as const }
    )
    ipcMain.on('set-window-position', (_event, x: number, y: number) =>
      this.setWindowPosition(x, y)
    )
    // 由定位控制器统一保留布局尺寸，松手时才能按目标屏的工作区调整。
    ipcMain.on('set-window-size-lock', (_event, lock: boolean) => {
      if (this.mainWindow) windowManager.setWindowSizeLock(lock)
    })
    ipcMain.on('set-window-opacity', (_event, opacity: number) => this.setWindowOpacity(opacity))
    defineIpcHandler(
      contracts.setTrayIconVisible,
      (_event, visible) => this.setTrayIconVisible(visible),
      { argsSchema: z.tuple([z.boolean()]), onValidationError: () => undefined }
    )
    ipcMain.on('open-settings', () => this.openSettings())
  }

  /**
   * 为本次窗口实例安装位置记忆，销毁时取消尚未执行的写入。
   * @returns 无返回值。
   */
  public setupWindowEvents(): void {
    const win = this.mainWindow
    let moveTimeout: NodeJS.Timeout | null = null
    win?.once('closed', () => {
      if (moveTimeout) clearTimeout(moveTimeout)
    })
    win?.on('move', () => {
      if (moveTimeout) clearTimeout(moveTimeout)
      moveTimeout = setTimeout(() => {
        if (this.mainWindow) {
          const [x, y] = this.mainWindow.getPosition()
          const displayId = windowManager.getCurrentDisplayId()
          if (displayId !== null) {
            windowManager.saveWindowPosition(displayId, x, y)
          }
        }
      }, 500)
    })
  }

  private hideWindow(isRestorePreWindow: boolean = true): void {
    windowManager.hideWindow(isRestorePreWindow)
  }

  /**
   * 校验主窗口请求高度，交由定位控制器按实际窗口所在屏幕约束。
   * @param height 目标窗口高度，单位为 DIP。
   * @returns 无返回值。
   * @throws Electron 无法调整窗口边界时抛出原错误。
   */
  public resizeWindow(height: number): void {
    if (!this.mainWindow || !Number.isFinite(height)) return
    // 上限随落点工作区变化，不能在此处丢弃原始请求高度。
    windowManager.resizeMainWindow(Math.max(windowManager.getMainWindowHeaderHeight(), height))
  }

  public getWindowPosition(): { x: number; y: number } {
    if (this.mainWindow) {
      const [x, y] = this.mainWindow.getPosition()
      return { x, y }
    }
    return { x: 0, y: 0 }
  }

  /**
   * 在保持搜索布局尺寸的前提下移动主窗口。
   * @param x 目标位置横坐标。
   * @param y 目标位置纵坐标。
   * @returns 无返回值。
   */
  public setWindowPosition(x: number, y: number): void {
    windowManager.applyMainWindowPosition(Math.round(x), Math.round(y))
  }

  /**
   * 将不透明度应用到主窗口及支持整窗 alpha 的共享宿主窗口。
   * @param opacity 用户选择的整窗不透明度。
   * @returns 无返回值。
   */
  public setWindowOpacity(opacity: number): void {
    // 主窗口和已注册的弹窗共用相同的原生材质保护。
    syncAllHostWindowOpacity(opacity)
    if (applyHostWindowOpacity(this.mainWindow, opacity)) {
      console.log('[WindowAPI] 设置窗口不透明度:', opacity)
    }
  }

  public setTrayIconVisible(visible: boolean): void {
    windowManager.setTrayIconVisible(visible)
    console.log('[WindowAPI] 设置托盘图标可见性:', visible)
  }

  private openSettings(): void {
    windowManager.showSettings()
    console.log('[WindowAPI] 打开设置插件')
  }

  /**
   * 更新主窗口当前输入上下文，供应用快捷键启动时复用
   */
  private updateLaunchContext(context: any): void {
    windowManager.updateAppShortcutLaunchContext(context || {})
  }

  public async updateAutoBackToSearch(autoBackToSearch: string): Promise<void> {
    await windowManager.updateAutoBackToSearch(autoBackToSearch)
    console.log('[WindowAPI] 更新自动返回搜索配置:', autoBackToSearch)
  }

  public async updateWindowPositionStrategy(strategy: string): Promise<void> {
    await windowManager.updateWindowPositionStrategy(strategy)
    console.log('[WindowAPI] 更新窗口呼出位置策略:', strategy)
  }
}

export default new WindowAPI()
