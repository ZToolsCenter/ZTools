import { globalShortcut } from 'electron'
import dndManager from '../../core/dndManager.js'
import doubleTapManager from '../../core/doubleTapManager.js'
import { getDoubleTapModifier, toElectronAccelerator } from '../../../shared/shortcut'

export const DEFAULT_MAIN_WINDOW_SHORTCUT = 'Option+Z'

interface MainWindowShortcutActions {
  toggleWindow(): void
  toggleWindowFromDoubleTap(): void
  refreshTrayMenu(): void
  releaseMouseTracking(): void
}

/** 管理主窗口呼出快捷键的注册后端及失败回滚。 */
export class MainWindowShortcut {
  private currentShortcut = DEFAULT_MAIN_WINDOW_SHORTCUT // 下次注册使用的候选值
  private registered = false // 默认值及注册失败后的候选值都不代表实际持有的绑定
  private shortcutRegistrationError: string | null = null // 最近一次快捷键注册失败的原因

  /**
   * 绑定呼出及注册状态变化后的窗口操作。
   * @param actions 唤出、菜单刷新及全局鼠标监听清理入口。
   * @returns 主窗口呼出快捷键控制器。
   */
  constructor(private readonly actions: MainWindowShortcutActions) {}

  /**
   * 使用同一套后端和回调注册新快捷键或恢复原绑定。
   * @param shortcut 内部格式的快捷键。
   * @returns 对应后端是否接受注册。
   * @throws 快捷键后端抛出异常时继续抛出原错误。
   */
  private registerBinding(shortcut: string): boolean {
    // 双击修饰键由全局输入监听处理，其余组合交给 Electron。
    const modifier = getDoubleTapModifier(shortcut)
    if (modifier) {
      doubleTapManager.register(modifier, () => {
        if (!dndManager.shouldIgnoreHotkeys()) this.actions.toggleWindowFromDoubleTap()
      })
      return true
    }
    return globalShortcut.register(toElectronAccelerator(shortcut, process.platform), () => {
      if (!dndManager.shouldIgnoreHotkeys()) this.actions.toggleWindow()
    })
  }

  /**
   * 注册主窗口呼出快捷键，支持双击修饰键。
   * @param shortcut 新的快捷键，省略时沿用当前值。
   * @returns 是否注册成功。
   * @throws 快捷键后端抛出异常时继续抛出原错误。
   */
  public registerShortcut(shortcut?: string): boolean {
    const keyToRegister = shortcut || this.currentShortcut

    // Linux 首次启动时默认值尚未注册，其他平台沿用原有的默认键回退策略。
    const oldShortcut =
      this.registered || process.platform !== 'linux' ? this.currentShortcut : null
    if (oldShortcut) {
      const modifier = getDoubleTapModifier(oldShortcut)
      if (modifier) doubleTapManager.unregister(modifier)
      else globalShortcut.unregister(toElectronAccelerator(oldShortcut, process.platform))
      this.registered = false
    }

    this.shortcutRegistrationError = null
    try {
      this.registered = this.registerBinding(keyToRegister)
      if (this.registered) {
        this.currentShortcut = keyToRegister
        console.log(`快捷键 ${keyToRegister} 注册成功`)
        return true
      }

      // 仅 Wayland 下区分原因：那里失败多为合成器/portal 拒绝授予绑定，并非「被占用」。
      // 其它平台保持不设置，设置页仍回落为原有的「快捷键已被占用」提示。
      if (
        process.platform === 'linux' &&
        process.env.ZTOOLS_NATIVE_WAYLAND === '1' &&
        (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)
      ) {
        this.shortcutRegistrationError = `快捷键 ${keyToRegister} 注册失败：Wayland 不允许应用抢占全局快捷键，可在托盘菜单中安装系统唤出快捷键`
      }
      console.error(this.shortcutRegistrationError ?? `快捷键注册失败: ${keyToRegister} 已被占用`)
      return false
    } finally {
      // 拒绝和异常都要尝试恢复旧绑定，回滚失败不能掩盖原始错误或留下错误的菜单。
      if (!this.registered && oldShortcut) {
        try {
          this.registered = this.registerBinding(oldShortcut)
        } catch (error) {
          console.error(`恢复快捷键 ${oldShortcut} 失败`, error)
        }
      }
      // Linux 桌面会缓存原生菜单，失败后也要发布最终状态。
      this.actions.refreshTrayMenu()
    }
  }

  /**
   * 读取界面显示的主窗口呼出快捷键。
   * @returns 内部格式的快捷键；Linux 未持有绑定时返回空字符串。
   */
  public getCurrentShortcut(): string {
    // 保留其它平台原有的快捷键显示逻辑。
    return process.platform === 'linux' ? this.getRegisteredShortcut() : this.currentShortcut
  }

  /**
   * 读取当前实际持有的主窗口呼出快捷键。
   * @returns 已注册的快捷键，未持有绑定时返回空字符串。
   */
  public getRegisteredShortcut(): string {
    // 注册和回滚都失败时，保留的候选值不能占用搜索页数字键。
    return this.registered ? this.currentShortcut : ''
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
    this.registered = false
    this.actions.refreshTrayMenu()
  }
}
