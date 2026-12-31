import { platform } from '@electron-toolkit/utils'
import { app, Menu, nativeImage, screen, Tray } from 'electron'
import trayIcon from '../../../../resources/icons/trayTemplate@2x.png?asset'
import windowsIcon from '../../../../resources/icons/windows-icon.png?asset'
import databaseAPI from '../../api/shared/database'
import { showApplicationMessageBox } from '../../core/applicationMessageBox'
import dndManager from '../../core/dndManager.js'
import floatingOverlayWindowManager from '../../core/floatingOverlayWindowManager'
import { formatShortcutForDisplay } from '../../../shared/shortcut'
import { DEFAULT_MAIN_WINDOW_SHORTCUT } from './mainWindowShortcut'
import type { GlassContextMenuItem } from '@shared/contextMenu'

interface TrayHost {
  openSuperPanelAtCursor(): void
  isFloatingBallEnabled(): boolean
  toggleFloatingBall(): Promise<void>
  checkUpdate(): Promise<{ hasUpdate: boolean; success?: boolean; error?: string }>
}

interface TrayActions {
  getShortcut(): string
  toggleFromClick(): void
  toggleFromMenu(): void
  showSettings(): Promise<void>
  markQuitting(): void
  getHost(): TrayHost
}

/** 管理系统托盘、平台菜单和托盘发起的操作。 */
export class TrayController {
  private tray: Tray | null = null
  private trayMenu: Menu | null = null // 托盘菜单

  /**
   * 绑定托盘需要的窗口切换、设置和运行时操作。
   * @param actions 由主窗口管理器提供的托盘操作。
   * @returns 系统托盘控制器。
   */
  constructor(private readonly actions: TrayActions) {}

  /**
   * 创建系统托盘，绑定窗口切换和平台对应的菜单入口。
   * @returns 无返回值。
   * @throws Electron 创建托盘或菜单失败时抛出原错误。
   */
  public createTray(): void {
    // 创建托盘图标
    let icon: Electron.NativeImage

    if (platform.isMacOS) {
      // macOS 使用 Template 模式的图标（会自动适配明暗主题）
      // 使用 dark 版本作为模板图标
      icon = nativeImage.createFromPath(trayIcon)
      // 设置为模板图标（适配明暗模式）
      icon.setTemplateImage(true)
    } else {
      // Windows 和 Linux 共用普通托盘图标。
      icon = nativeImage.createFromPath(windowsIcon)
      icon.setTemplateImage(false)
    }

    this.tray = new Tray(icon)

    // 设置托盘提示文字
    this.tray.setToolTip('ZTools')

    // 部分 Linux 桌面也会发送左键激活事件。
    this.tray.on('click', () => {
      this.actions.toggleFromClick()
    })

    if (platform.isLinux) {
      this.refreshTrayMenu()
    } else {
      this.tray.on('right-click', () => {
        void this.showGlassTrayMenu()
      })
    }
  }

  /**
   * 生成托盘操作和开关的最新状态，供各平台渲染菜单。
   * @returns 包含实时勾选状态和当前唤出快捷键的菜单项。
   */
  private buildTrayMenuItems(): GlassContextMenuItem[] {
    // 用实际注册的快捷键生成展示文本，避免注册失败后展示未生效的设置。
    let shortcut = formatShortcutForDisplay(this.actions.getShortcut(), process.platform)
    if (platform.isMacOS) {
      const symbols: Record<string, string> = {
        Command: '⌘',
        Cmd: '⌘',
        CommandOrControl: '⌘',
        Ctrl: '⌃',
        Control: '⌃',
        Option: '⌥',
        Alt: '⌥',
        Shift: '⇧'
      }
      shortcut = shortcut
        .split('+')
        .map((key) => symbols[key] ?? key)
        .join('+')
    } else {
      shortcut = shortcut
        .replace(/(^|\+)Control(?=\+|$)/g, '$1Ctrl')
        .replace(/(^|\+)Option(?=\+|$)/g, '$1Alt')
    }

    // Linux 下应用无法可靠抢占全局快捷键，提供入口交给 GNOME 持有。
    const linuxShortcutItems: GlassContextMenuItem[] = platform.isLinux
      ? [
          { id: 'open-super-panel', label: '打开超级面板', icon: 'layers' },
          {
            id: 'install-system-shortcut',
            label: '安装系统唤出快捷键…',
            icon: 'keyboard'
          }
        ]
      : []

    return [
      { id: 'toggle-window', label: '显示 / 隐藏', icon: 'search', shortcut },
      { id: 'open-settings', label: '打开设置', icon: 'settings' },
      ...linuxShortcutItems,
      { type: 'separator' },
      {
        id: 'toggle-floating-ball',
        label: '悬浮球',
        type: 'checkbox',
        checked: this.actions.getHost().isFloatingBallEnabled()
      },
      {
        id: 'toggle-dnd',
        label: '游戏模式（免打扰）',
        type: 'checkbox',
        checked: dndManager.manualEnabled
      },
      { type: 'separator' },
      { id: 'check-update', label: '检查更新', icon: 'refresh' },
      { id: 'relaunch', label: '重启', icon: 'reset' },
      { id: 'quit', label: '退出', icon: 'power', danger: true }
    ]
  }

  /**
   * 在托盘指针位置打开玻璃菜单并处理选择。
   * @returns 菜单关闭且已选操作完成后结束的 Promise。
   */
  private async showGlassTrayMenu(): Promise<void> {
    // 托盘没有调用窗口，由菜单独立接收焦点。
    const id = await floatingOverlayWindowManager.showMenu(
      null,
      this.buildTrayMenuItems(),
      screen.getCursorScreenPoint()
    )
    if (id !== null) await this.handleTrayMenuSelection(id)
  }

  /**
   * 将玻璃菜单与 Linux 原生菜单的选择交给相同的操作入口。
   * @param id 选中的托盘菜单项 ID。
   * @returns 对应操作完成后结束的 Promise。
   */
  private async handleTrayMenuSelection(id: string): Promise<void> {
    try {
      switch (id) {
        case 'toggle-window':
          // 菜单已接管焦点，使用菜单专用的窗口切换入口。
          this.actions.toggleFromMenu()
          break
        case 'open-settings':
          await this.actions.showSettings()
          break
        case 'open-super-panel':
          this.actions.getHost().openSuperPanelAtCursor()
          break
        case 'install-system-shortcut':
          await this.installLinuxShortcut()
          break
        case 'toggle-floating-ball':
          await this.actions.getHost().toggleFloatingBall()
          break
        case 'toggle-dnd':
          dndManager.toggleManual()
          this.refreshTrayMenu()
          break
        case 'check-update':
          await this.checkUpdateFromTray()
          break
        case 'relaunch':
        case 'quit':
          // 标记应用退出，避免主窗口走常规隐藏流程。
          this.actions.markQuitting()
          if (id === 'relaunch') app.relaunch()
          app.quit()
          break
      }
    } catch (error) {
      console.error('[Tray] 执行菜单操作失败:', id, error)
    }
  }

  /**
   * 执行手动更新检查，并反馈已是最新版本或检查失败的状态。
   * @returns 检查完成并展示结果后结束的 Promise。
   * @throws 更新服务报错时拒绝 Promise。
   */
  private async checkUpdateFromTray(): Promise<void> {
    const result = await this.actions.getHost().checkUpdate()
    // 更新服务发现新版本时会直接显示更新窗口。
    if (result.hasUpdate) return

    await showApplicationMessageBox({
      type: result.success ? 'info' : 'warning',
      title: '检查更新',
      message: result.success ? '当前已是最新版本' : '检查更新失败',
      detail: result.success ? `当前版本：${app.getVersion()}` : result.error,
      buttons: ['确定']
    })
  }

  /**
   * 将当前菜单项发布到 Linux StatusNotifierItem 托盘。
   * @returns 无返回值。
   * @throws Electron 创建菜单失败时抛出原错误。
   */
  public refreshTrayMenu(): void {
    if (!platform.isLinux || !this.tray) return

    // Linux 托盘由桌面环境控制，重建原生菜单以同步复选状态。
    const template = this.buildTrayMenuItems().map((item): Electron.MenuItemConstructorOptions => {
      if (item.type === 'separator') return { type: 'separator' }
      const { id, label, shortcut, type, checked } = item
      return {
        label: shortcut ? `${label} (${shortcut})` : label,
        type,
        checked,
        click: () => {
          if (id) void this.handleTrayMenuSelection(id)
        }
      }
    })
    this.trayMenu = Menu.buildFromTemplate(template)
    this.tray.setContextMenu(this.trayMenu)
  }

  /**
   * 将当前唤出快捷键安装为 GNOME 自定义快捷键，未注册时沿用用户配置或默认值。
   * @returns 提示框关闭后结束的 Promise。
   * @throws 系统快捷键集成加载或配置读取失败时拒绝 Promise。
   */
  private async installLinuxShortcut(): Promise<void> {
    const { installGnomeShortcut } = await import('../../core/linuxShortcutIntegration')
    // Wayland 拒绝应用注册时托盘不显示快捷键，但仍允许用户将其交给系统。
    const shortcut =
      this.actions.getShortcut() ||
      databaseAPI.dbGet('settings-general')?.hotkey ||
      DEFAULT_MAIN_WINDOW_SHORTCUT
    const result = installGnomeShortcut(shortcut)

    // 在应用确认窗中反馈系统快捷键的安装结果。
    await showApplicationMessageBox({
      type: result.success ? 'info' : 'warning',
      title: '系统唤出快捷键',
      message: result.success ? '设置成功' : '设置失败',
      detail: result.message,
      buttons: ['确定']
    })
  }

  /**
   * 按设置创建或销毁托盘图标。
   * @param visible 是否显示托盘图标。
   * @returns 无返回值。
   * @throws Electron 无法创建或销毁托盘时抛出原错误。
   */
  public setTrayIconVisible(visible: boolean): void {
    if (visible) {
      if (!this.tray) {
        this.createTray()
      }
    } else {
      if (this.tray) {
        // 先销毁原生托盘，再清除持有的菜单和图标引用。
        this.tray.destroy()
        this.tray = null
        this.trayMenu = null
      }
    }
  }
}
