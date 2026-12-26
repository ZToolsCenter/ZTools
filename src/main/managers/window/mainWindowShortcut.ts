import { globalShortcut } from 'electron'
import dndManager from '../../core/dndManager.js'
import doubleTapManager from '../../core/doubleTapManager.js'
import { getDoubleTapModifier, toElectronAccelerator } from '../../../shared/shortcut'

interface MainWindowShortcutActions {
  toggleWindow(): void
  toggleWindowFromDoubleTap(): void
  refreshTrayMenu(): void
  releaseMouseTracking(): void
}

/** 管理主窗口呼出快捷键的注册后端及失败回滚。 */
export class MainWindowShortcut {
  private currentShortcut = 'Option+Z' // 当前注册的快捷键
  private isDoubleTapMode = false // 当前呼出快捷键是否为双击修饰键模式
  private shortcutRegistrationError: string | null = null // 最近一次快捷键注册失败的原因

  /**
   * 绑定呼出及注册状态变化后的窗口操作。
   * @param actions 唤出、菜单刷新及全局鼠标监听清理入口。
   * @returns 主窗口呼出快捷键控制器。
   */
  constructor(private readonly actions: MainWindowShortcutActions) {}

  /**
   * 注册主窗口呼出快捷键，支持双击修饰键。
   * @param shortcut 新的快捷键，省略时沿用当前值。
   * @returns 是否注册成功。
   * @throws 快捷键后端抛出异常时继续抛出原错误。
   */
  public registerShortcut(shortcut?: string): boolean {
    const keyToRegister = shortcut || this.currentShortcut

    // 保存旧的快捷键信息，用于注册失败时回滚
    const oldShortcut = this.currentShortcut
    const oldIsDoubleTapMode = this.isDoubleTapMode

    // 注销旧的呼出快捷键（仅注销当前快捷键，不影响其他全局快捷键）
    if (this.isDoubleTapMode) {
      const oldModifier = this.currentShortcut.split('+')[0]
      doubleTapManager.unregister(oldModifier)
    } else {
      globalShortcut.unregister(toElectronAccelerator(this.currentShortcut, process.platform))
    }

    // 双击修饰键模式：通过 doubleTapManager 注册
    const modifier = getDoubleTapModifier(keyToRegister)
    if (modifier) {
      doubleTapManager.register(modifier, () => {
        if (!dndManager.shouldIgnoreHotkeys()) this.actions.toggleWindowFromDoubleTap()
      })
      this.currentShortcut = keyToRegister
      this.isDoubleTapMode = true
      // Linux 菜单由桌面缓存，注册成功后同步新的显示文本。
      this.actions.refreshTrayMenu()
      console.log(`双击修饰键呼出快捷键 ${keyToRegister} 注册成功`)
      return true
    }

    // 普通快捷键模式：通过 globalShortcut 注册
    // Electron 在 Windows 上要求使用 Super 表示 Windows 键。
    const accelerator = toElectronAccelerator(keyToRegister, process.platform)
    const ret = globalShortcut.register(accelerator, () => {
      if (!dndManager.shouldIgnoreHotkeys()) this.actions.toggleWindow()
    })

    if (!ret) {
      // 仅 Wayland 下区分原因：那里失败多为合成器/portal 拒绝授予绑定，并非「被占用」。
      // 其它平台保持不设置，设置页仍回落为原有的「快捷键已被占用」提示。
      if (
        process.platform === 'linux' &&
        process.env.ZTOOLS_NATIVE_WAYLAND === '1' &&
        (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)
      ) {
        this.shortcutRegistrationError = `快捷键 ${keyToRegister} 注册失败：Wayland 不允许应用抢占全局快捷键，可在托盘菜单中安装系统唤出快捷键`
      }
      console.error(
        `快捷键注册失败: ${keyToRegister}${this.shortcutRegistrationError ? '' : ' 已被占用'}，回滚到旧快捷键: ${oldShortcut}`
      )
      // 注册失败，回滚：重新注册旧的快捷键
      if (oldIsDoubleTapMode) {
        const oldModifier = oldShortcut.split('+')[0]
        doubleTapManager.register(oldModifier, () => {
          if (!dndManager.shouldIgnoreHotkeys()) this.actions.toggleWindowFromDoubleTap()
        })
      } else {
        globalShortcut.register(toElectronAccelerator(oldShortcut, process.platform), () => {
          if (!dndManager.shouldIgnoreHotkeys()) this.actions.toggleWindow()
        })
      }
      return false
    } else {
      this.shortcutRegistrationError = null
      this.currentShortcut = keyToRegister
      this.isDoubleTapMode = false
      this.actions.refreshTrayMenu()
      console.log(`快捷键 ${keyToRegister} 注册成功`)
    }

    return ret
  }

  /**
   * 读取当前正在使用的主窗口呼出快捷键。
   * @returns 内部格式的快捷键。
   */
  public getCurrentShortcut(): string {
    return this.currentShortcut
  }

  /**
   * 读取最近一次快捷键注册失败的提示。
   * @returns 平台提供的失败原因，无提示时为 null。
   */
  public getShortcutRegistrationError(): string | null {
    return this.shortcutRegistrationError
  }

  /**
   * 注销全局及双击快捷键并释放全局鼠标监听。
   * @returns 无返回值。
   * @throws 快捷键或全局输入后端抛出异常时继续抛出原错误。
   */
  public unregisterAllShortcuts(): void {
    // 先释放全局快捷键，再清理会持续消费鼠标状态的监听。
    globalShortcut.unregisterAll()
    doubleTapManager.unregisterAll()
    this.actions.releaseMouseTracking()
    this.isDoubleTapMode = false
  }
}
