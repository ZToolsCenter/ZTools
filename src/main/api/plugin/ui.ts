import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { ipcMain, nativeTheme, Notification } from 'electron'
import type { PluginManager } from '../../managers/pluginManager'
import { fileURLToPath } from 'url'
import detachedWindowManager, { type DetachedWindowInfo } from '../../core/detachedWindowManager'
import databaseAPI from '../shared/database'
import pluginWindowManager from '../../core/pluginWindowManager'
import {
  buildPluginThemeScript,
  getCurrentPluginThemeState,
  type PluginThemeState
} from '../../core/pluginTheme'
import { getHostWindowMaterial } from '../../utils/windowMaterial'
import { getPluginHostWindow } from './pluginHostWindow'
import { registerPluginApiServices } from './pluginApiDispatcher'

/**
 * 插件UI控制API - 插件专用
 */
export class PluginUIAPI extends MainWindowClient {
  private pluginManager: PluginManager | null = null

  /**
   * 绑定主窗口来源，初始化本模块的宿主服务。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @param pluginManager 管理插件视图与生命周期的实例。
   * @returns 无返回值。
   */
  public init(mainWindow: MainWindowSource, pluginManager: PluginManager): void {
    this.mainWindow = mainWindow
    this.pluginManager = pluginManager
    this.setupIPC()
    this.setupThemeChangeListeners()
  }

  /**
   * 注册插件界面与主题查询接口。
   * @returns 无返回值。
   */
  private setupIPC(): void {
    // 注册 getThemeInfo 到统一分发器（同步 API）
    registerPluginApiServices({
      getThemeInfo: (event: Electron.IpcMainEvent) => {
        // 同一个插件可以同时在分离窗口和主窗口中运行，不能共用材质状态。
        event.returnValue = {
          ...getCurrentPluginThemeState(),
          windowMaterial: getHostWindowMaterial(getPluginHostWindow(event.sender, this.mainWindow))
        }
      }
    })

    // 显示系统通知
    ipcMain.handle('show-notification', (event, body: string) => this.showNotification(event, body))

    // 设置插件高度
    ipcMain.handle('set-expend-height', (event, height: number) =>
      this.setExpendHeight(event, height)
    )

    // 子输入框相关
    ipcMain.handle('set-sub-input', (event, placeholder?: string, isFocus?: boolean) =>
      this.updateSubInput(
        event,
        { subInputVisible: true, searchPlaceholder: placeholder || '搜索' },
        isFocus
      )
    )
    ipcMain.handle('remove-sub-input', (event) =>
      this.updateSubInput(event, { subInputVisible: false })
    )
    ipcMain.on('notify-sub-input-change', (event, text: string) => {
      // 独立标题栏通过自己的 search-input 通道更新，不能写入主窗口缓存。
      if (event.sender === this.mainWindow?.webContents) this.notifySubInputChange(text)
    })
    ipcMain.handle('set-sub-input-value', (event, text: string) =>
      this.updateSubInput(event, { searchQuery: text }, true)
    )
    ipcMain.on('sub-input-focus', (event) => {
      event.returnValue = this.subInputFocus(
        pluginWindowManager.getParentWebContents(event.sender) ?? event.sender
      )
    })
    ipcMain.on('sub-input-blur', (event) => {
      event.returnValue = this.subInputBlur(event)
    })
    ipcMain.on('sub-input-select', (event) => {
      event.returnValue = this.subInputSelect(event)
    })

    // 隐藏插件
    ipcMain.on('hide-plugin', () => this.hidePlugin())

    // 插件 ESC 按键事件（同步返回是否接管，供 preload 决定是否阻止系统默认行为）。
    ipcMain.on('plugin-esc-pressed', (event) => this.handlePluginEscPressed(event))

    // 获取是否深色主题
    ipcMain.on('is-dark-colors', (event) => {
      event.returnValue = nativeTheme.shouldUseDarkColors
    })
  }

  /**
   * 处理插件页面上报的 ESC，并同步告知 preload 是否已由宿主接管。
   * @param event 插件 preload 发起的同步 IPC 事件。
   * @returns 无返回值；处理结果通过 event.returnValue 返回。
   */
  private handlePluginEscPressed(event: Electron.IpcMainEvent): void {
    const settings = databaseAPI.dbGet('settings-general') || {}
    const escShortcutEnabled = settings?.builtinAppShortcutsEnabled?.esc !== false
    // 分离后 preload 仍会转发 ESC，只有当前主窗口正文可以触发主窗口退出。
    if (
      !escShortcutEnabled ||
      this.pluginManager?.getCurrentPluginView()?.webContents !== event.sender
    ) {
      // 未接管时明确返回 false，让插件和系统继续处理该 ESC。
      event.returnValue = false
      return
    }

    // 先执行宿主退出策略，再确认该按键已经被完整处理。
    this.pluginManager.handlePluginEsc()
    event.returnValue = true
  }

  private showNotification(event: Electron.IpcMainInvokeEvent, body: string): void {
    if (Notification.isSupported()) {
      const options: Electron.NotificationConstructorOptions = {
        title: 'ZTools',
        body: body
      }

      const pluginInfo = this.pluginManager?.getPluginInfoByWebContents(event.sender)
      if (pluginInfo) {
        options.title = pluginInfo.name
        if (pluginInfo.logo) {
          options.icon = fileURLToPath(pluginInfo.logo)
        }
      }

      new Notification(options).show()
    }
  }

  private setExpendHeight(event: Electron.IpcMainInvokeEvent, height: number): void {
    // 检查是否在分离窗口中
    const detachedWindow = detachedWindowManager.getWindowByPluginWebContents(event.sender.id)
    if (detachedWindow) {
      detachedWindowManager.setExpendHeight(event.sender.id, height)
    } else if (this.pluginManager) {
      this.pluginManager.setExpendHeight(height)
    }
  }

  /**
   * 仅向仍挂载的帧发送子输入框消息，避免窗口关闭时向已释放的帧发送 IPC。
   * @param contents 当前接收消息的宿主或插件页面。
   * @param channel 子输入框消息名称。
   * @param args 该消息的参数。
   * @returns 是否向有效帧发出了消息。
   */
  private sendSubInput(
    contents: Electron.WebContents,
    channel: string,
    ...args: unknown[]
  ): boolean {
    // 导航或退出期间 WebContents 仍可能存活，检查和发送必须使用同一帧。
    if (contents.isDestroyed() || contents.isCrashed()) return false
    const frame = contents.mainFrame
    if (!frame || frame.isDestroyed() || frame.detached) return false
    frame.send(channel, ...args)
    return true
  }

  /**
   * 按发起操作的插件实例更新输入框。独立标题栏未就绪时只合并状态，由初始化消息一次性提交。
   * @param event 发起更新的插件或宿主事件。
   * @param change 本次要修改的字段，未提供的字段保持不变。
   * @param focus 是否在更新被接受后请求输入框焦点。
   * @returns 是否更新成功，包括独立窗口已暂存的更新。
   */
  private updateSubInput(
    event: Electron.IpcMainInvokeEvent,
    change: Partial<DetachedWindowInfo['subInput']>,
    focus = false
  ): boolean {
    try {
      const sender = pluginWindowManager.getParentWebContents(event.sender) ?? event.sender
      const detached = detachedWindowManager.getInfoByPluginWebContents(sender.id)
      const target = detached?.window ?? this.mainWindow
      if (!target || target.isDestroyed() || detached?.isClosing) return false

      const { subInputVisible, searchPlaceholder, searchQuery } = change
      if (
        !detached &&
        sender !== target.webContents &&
        !this.pluginManager?.ownsMainSubInput(sender)
      ) {
        // 后台页面可以登记自己的配置，但不能改写或聚焦其它插件正在使用的输入框。
        return (
          subInputVisible !== undefined &&
          !!this.pluginManager?.setSubInputVisible(sender, subInputVisible, searchPlaceholder)
        )
      }

      // 只向已就绪的标题栏发增量消息；已释放的宿主帧不能提交缓存变更。
      if (!detached || detached.titlebarReady) {
        const contents = target.webContents
        if (
          subInputVisible !== undefined &&
          !this.sendSubInput(contents, 'update-sub-input-visible', subInputVisible)
        )
          return false
        if (
          searchPlaceholder !== undefined &&
          !this.sendSubInput(contents, 'update-sub-input-placeholder', {
            placeholder: searchPlaceholder
          })
        )
          return false
        if (
          searchQuery !== undefined &&
          !this.sendSubInput(contents, 'set-sub-input-value', searchQuery)
        )
          return false
      }

      // 插件正文的 onChange 不依赖标题栏加载，初始化和重载都不需要再派发。
      if (detached) {
        Object.assign(detached.subInput, change)
        if (searchQuery !== undefined)
          this.sendSubInput(sender, 'sub-input-change', { text: searchQuery })
      } else {
        if (subInputVisible !== undefined)
          this.pluginManager?.setSubInputVisible(sender, subInputVisible, searchPlaceholder)
        if (searchQuery !== undefined) this.notifySubInputChange(searchQuery)
      }
      // 标题栏先收到状态，再由原有待聚焦机制交付焦点。
      if (focus) this.subInputFocus(sender)
      return true
    } catch (error: unknown) {
      console.error('[PluginUI] 更新子输入框失败:', error)
      return false
    }
  }

  /**
   * 仅更新主窗口当前插件的输入缓存并通知其正文。
   * @param text 最新输入内容。
   * @returns 无返回值。
   */
  private notifySubInputChange(text: string): void {
    this.pluginManager?.setSubInputValue(text)
    this.pluginManager?.sendPluginMessage('sub-input-change', { text })
  }

  /**
   * 将焦点交给当前插件所在宿主的搜索框。
   * @param sender 所属插件正文或主窗口。
   * @returns 请求是否已被宿主接收。
   */
  private subInputFocus(sender: Electron.WebContents): boolean {
    try {
      // 自动分离时插件可以先于标题栏就绪，分离窗口负责保留这次焦点请求。
      if (detachedWindowManager.requestFocus(sender.id, 'focus-sub-input')) return true
      const targetWindow = this.mainWindow
      if (!targetWindow || targetWindow.isDestroyed()) return false
      if (sender !== targetWindow.webContents && !this.pluginManager?.ownsMainSubInput(sender))
        return false

      targetWindow.webContents.focus()
      console.log('[PluginUI] 目标窗口获取焦点')

      // 发送事件到目标窗口渲染进程，聚焦输入框
      if (!this.sendSubInput(targetWindow.webContents, 'focus-sub-input')) return false
      console.log('[PluginUI] 请求聚焦子输入框')

      return true
    } catch (error: unknown) {
      console.error('[PluginUI] 聚焦子输入框失败:', error)
      return false
    }
  }

  /**
   * 将焦点从搜索框交还插件页面，并覆盖尚未执行的搜索框聚焦请求。
   * @param event 发起请求的插件 IPC 事件。
   * @returns 请求是否已被宿主接收。
   */
  private subInputBlur(event?: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
    try {
      if (event && detachedWindowManager.requestFocus(event.sender.id, 'plugin')) return true
      // 让插件应用获得焦点（子输入框会自动失去焦点）
      if (event) {
        // 直接让调用者（插件 webContents）获得焦点
        event.sender.focus()
        console.log('[PluginUI] 调用方插件页面获取焦点')
        return true
      } else {
        const currentPluginView = this.pluginManager?.getCurrentPluginView()
        if (currentPluginView) {
          currentPluginView.webContents.focus()
          console.log('[PluginUI] 插件应用获取焦点（主窗口）')
          return true
        } else {
          console.warn('[PluginUI] 没有活动的插件,无法获取焦点')
          return false
        }
      }
    } catch (error: unknown) {
      console.error('[PluginUI] 插件获取焦点失败:', error)
      return false
    }
  }

  /**
   * 聚焦当前插件宿主的搜索框并选中输入内容。
   * @param event 发起请求的插件 IPC 事件。
   * @returns 请求是否已被宿主接收。
   */
  private subInputSelect(event?: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
    try {
      if (event && detachedWindowManager.requestFocus(event.sender.id, 'select-sub-input')) {
        return true
      }
      const targetWindow = this.mainWindow

      if (!targetWindow || targetWindow.isDestroyed()) return false

      targetWindow.webContents.focus()
      return this.sendSubInput(targetWindow.webContents, 'select-sub-input')
    } catch (error: unknown) {
      console.error('[PluginUI] 选中子输入框失败:', error)
      return false
    }
  }

  private hidePlugin(): void {
    if (this.pluginManager) {
      this.pluginManager.hidePluginView()
    }
  }

  /**
   * 按各宿主窗口实际使用的材质广播主题信息。
   * @param themeInfo 所有插件共用的主题颜色状态。
   * @returns 无返回值。
   */
  private broadcastThemeInfo(themeInfo: PluginThemeState): void {
    // 缓存视图可能已移出窗口，但下一次显示时仍会使用主窗口材质。
    const views = this.pluginManager?.getAllPluginViews() || []
    for (const { view } of views) {
      try {
        if (!view.webContents.isDestroyed()) {
          view.webContents.send('update-theme-info', {
            ...themeInfo,
            windowMaterial: getHostWindowMaterial(
              getPluginHostWindow(view.webContents, this.mainWindow)
            )
          })
        }
      } catch {
        // webContents 可能在遍历期间被销毁
      }
    }
    // 每个分离窗口独立降级，插件自建窗口则不由宿主添加材质。
    for (const { window, view } of detachedWindowManager.getAllWindows()) {
      try {
        if (window.isDestroyed()) continue
        const data = { ...themeInfo, windowMaterial: getHostWindowMaterial(window) }
        window.webContents.send('update-theme-info', data)
        if (!view.webContents.isDestroyed()) view.webContents.send('update-theme-info', data)
      } catch {
        // 单个窗口关闭时，不中断其他插件的主题更新。
      }
    }
    pluginWindowManager.broadcastToAll('update-theme-info', {
      ...themeInfo,
      windowMaterial: 'none'
    })
  }

  /**
   * 广播主题信息到所有插件视图并更新页面主题色。
   * @returns 无返回值。
   */
  public broadcastThemeInfoToAllPlugins(): void {
    const themeInfo = getCurrentPluginThemeState()
    this.broadcastThemeInfo(themeInfo)
    // 主题广播同时直接更新页面变量，确保未订阅 onThemeChange 的插件也能适配主题色。
    void this.applyThemeToAllPluginViews(themeInfo)
  }

  /**
   * 直接更新所有已加载插件页面的主题色 CSS 变量。
   * @param themeInfo 宿主当前完整主题信息。
   * @returns 所有目标页面完成执行后的 Promise。
   */
  private async applyThemeToAllPluginViews(themeInfo: PluginThemeState): Promise<void> {
    const script = buildPluginThemeScript(themeInfo)
    const tasks: Promise<unknown>[] = []
    // 更新主窗口中缓存的插件视图。
    const views = this.pluginManager?.getAllPluginViews() || []
    for (const { view } of views) {
      if (!view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame()) {
        // 捕获窗口销毁竞态导致的同步异常，避免主题广播被单个窗口中断。
        tasks.push(Promise.resolve().then(() => view.webContents.executeJavaScript(script, true)))
      }
    }
    await Promise.allSettled(tasks)
    // 更新分离窗口和插件自建窗口中的内容页面。
    await detachedWindowManager.executeJavaScriptOnPluginViews(script)
    await pluginWindowManager.executeJavaScriptOnAllWindows(script)
  }

  /**
   * 监听主题变更（系统深浅色切换）
   */
  private setupThemeChangeListeners(): void {
    nativeTheme.on('updated', () => {
      this.broadcastThemeInfoToAllPlugins()
    })
  }
}

export default new PluginUIAPI()
