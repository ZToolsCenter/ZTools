import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { app, globalShortcut, ipcMain, nativeTheme } from 'electron'
import fs from 'fs'
import path from 'path'
import { setTimeout as delay } from 'node:timers/promises'
import type { PluginManager } from '../../managers/pluginManager'

// 共享API（主程序和插件都能用）
import {
  OptimizedShortcutManager,
  type SelectedContentDiagnostics,
  WindowManager as NativeWindowManager
} from '../../core/native/index.js'

import dndManager from '../../core/dndManager.js'
import doubleTapManager from '../../core/doubleTapManager.js'
import proxyManager from '../../managers/proxyManager.js'
import windowManager from '../../managers/windowManager.js'
import { primeScreenCaptureFrame } from '../../core/screenCapture'
import type { GlobalShortcutPreparation } from '../../common/shortcutTypes'
import databaseAPI from '../shared/database'
import { normalizeCompactMainWindowHeader } from '../../../shared/mainWindowLayout'
import { getDoubleTapModifier, toElectronAccelerator } from '../../../shared/shortcut'
import detachedWindowManager from '../../core/detachedWindowManager'
import { applyHostWindowOpacity, syncAllHostWindowOpacity } from '../../utils/windowMaterial'

/**
 * 快捷键触发时携带的文件输入
 */
interface ShortcutInputFile {
  path: string
  name: string
  isDirectory: boolean
  isFile?: boolean
}

/**
 * 快捷键触发启动链路时使用的输入上下文
 */
interface ShortcutLaunchContext {
  searchQuery: string
  pastedImage: string | null
  pastedFiles: ShortcutInputFile[] | null
  pastedText: string | null
}

/**
 * 设置管理API - 主程序专用
 * 包含主题、快捷键、开机启动等设置
 */
export class SettingsAPI extends MainWindowClient {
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
    this.loadAndApplySettings()
  }

  /**
   * 停止设置模块持有的 native 快捷键监听资源。
   */
  public cleanup(): void {
    if (process.platform === 'win32') {
      OptimizedShortcutManager.stopListener()
    }
    this.nativeOptimizedShortcutSet.clear()
  }

  // 临时快捷键录制相关
  private recordingShortcuts: string[] = []
  // 全局快捷键配置映射（存储每个快捷键的 autoCopy 等配置）
  private globalShortcutConfigs: Map<
    string,
    { autoCopy: boolean; preScreenshotOptimization: boolean }
  > = new Map()
  private globalShortcutTargets = new Map<string, string>()
  private globalShortcutPreparations = new Map<string, GlobalShortcutPreparation>()
  private prepareGlobalShortcut!: (target: string) => Promise<GlobalShortcutPreparation>
  private nativeOptimizedShortcutSet = new Set<string>()
  private globalShortcutKeyboardStateReleasers = new Map<string, () => void>()
  // 全局快捷键触发流程执行中时，后续触发会被忽略，避免重复复制和重复启动。
  private isGlobalShortcutTriggering = false

  /**
   * 绑定用于解析快捷键目标的回调。
   * @param prepare 解析目标及其输入采集需求的回调。
   * @returns 无返回值。
   */
  public setGlobalShortcutPreparer(
    prepare: (target: string) => Promise<GlobalShortcutPreparation>
  ): void {
    this.prepareGlobalShortcut = prepare
  }
  // 启动 native 优化快捷键监听，并把命中事件回流到既有执行链路。
  private setupOptimizedShortcutListener(): void {
    if (process.platform !== 'win32') {
      return
    }

    OptimizedShortcutManager.ensureListener(({ shortcut }) => {
      console.log(`[Settings] native 优化快捷键触发: ${shortcut}`)
      const preparation = this.globalShortcutPreparations.get(shortcut)
      if (!preparation) {
        console.warn(`[Settings] 未找到 native 优化快捷键预处理信息: ${shortcut}`)
        return
      }
      void this.triggerGlobalShortcut(shortcut, preparation, true)
    })
  }

  /**
   * 判断快捷键是否应由 Windows 原生监听后端接管。
   * @param shortcut 内部格式的快捷键。
   * @param preScreenshotOptimization 是否启用预截图优化。
   * @returns 是否使用原生优化后端。
   */
  private shouldUseNativeOptimizedShortcut(
    shortcut: string,
    preScreenshotOptimization: boolean
  ): boolean {
    return (
      process.platform === 'win32' &&
      preScreenshotOptimization &&
      getDoubleTapModifier(shortcut) === null
    )
  }

  // 注册单个 native 优化快捷键，并确保底层监听存在。
  private registerNativeOptimizedShortcut(shortcut: string): void {
    this.setupOptimizedShortcutListener()
    const result = OptimizedShortcutManager.registerShortcut(shortcut)
    if (!result.success) {
      throw new Error(result.error || 'native 优化快捷键注册失败')
    }
    this.nativeOptimizedShortcutSet.add(shortcut)
  }

  // native 优化监听失败时清理残留状态，避免影响 Electron 快捷键降级注册。
  private cleanupFailedNativeOptimizedShortcut(shortcut: string): void {
    try {
      const result = OptimizedShortcutManager.unregisterShortcut(shortcut)
      if (!result.success) {
        console.warn(`[Settings] 清理失败的 native 优化快捷键未完成: ${shortcut}`, result.error)
      }
    } catch (error) {
      console.warn(`[Settings] 清理失败的 native 优化快捷键异常: ${shortcut}`, error)
    }

    this.nativeOptimizedShortcutSet.delete(shortcut)
    if (this.nativeOptimizedShortcutSet.size === 0) {
      try {
        OptimizedShortcutManager.stopListener()
      } catch (error) {
        console.warn('[Settings] 停止失败的 native 优化快捷键监听异常:', error)
      }
    }
  }

  /**
   * 使用 Electron 标准后端注册快捷键。
   * @param shortcut ZTools 内部格式的快捷键字符串。
   * @param target 快捷键对应的目标指令。
   * @param preparation 注册时生成的目标预处理信息。
   * @returns 是否注册成功。
   */
  private registerElectronGlobalShortcut(
    shortcut: string,
    target: string,
    preparation: GlobalShortcutPreparation
  ): boolean {
    // Electron 在 Windows 上将 Windows 键命名为 Super，内部配置仍保留 Command 兼容性。
    const accelerator = toElectronAccelerator(shortcut, process.platform)
    globalShortcut.unregister(accelerator)
    return globalShortcut.register(accelerator, () => {
      console.log(`全局快捷键触发: ${shortcut} -> ${target}`)
      void this.triggerGlobalShortcut(shortcut, preparation)
    })
  }

  // 注销单个 native 优化快捷键，并在为空时停止底层监听。
  private unregisterNativeOptimizedShortcut(shortcut: string): void {
    const result = OptimizedShortcutManager.unregisterShortcut(shortcut)
    if (!result.success) {
      throw new Error(result.error || 'native 优化快捷键注销失败')
    }
    this.nativeOptimizedShortcutSet.delete(shortcut)
    if (this.nativeOptimizedShortcutSet.size === 0) {
      OptimizedShortcutManager.stopListener()
    }
  }

  /**
   * 统一清理一个全局快捷键的运行时注册状态。
   * @param shortcut ZTools 内部格式的快捷键字符串。
   * @returns 无返回值。
   */
  private unregisterGlobalShortcutBackend(shortcut: string): void {
    // 双击修饰键由自己的监听器管理，无需注销 Electron 加速键。
    const modifier = getDoubleTapModifier(shortcut)
    if (modifier) {
      doubleTapManager.unregister(modifier)
      return
    }

    if (this.nativeOptimizedShortcutSet.has(shortcut)) {
      this.unregisterNativeOptimizedShortcut(shortcut)
      return
    }

    globalShortcut.unregister(toElectronAccelerator(shortcut, process.platform))
  }

  // 重新应用某个快捷键配置，必要时切换 Electron/native 后端。
  private async rebindGlobalShortcut(
    shortcut: string,
    force: boolean = false
  ): Promise<{ success: boolean; error?: string }> {
    const config = this.globalShortcutConfigs.get(shortcut)
    const target = this.globalShortcutTargets.get(shortcut)
    if (!config || !target) {
      return { success: false, error: '快捷键信息不存在' }
    }

    const previousWasNative = this.nativeOptimizedShortcutSet.has(shortcut)
    const nextUseNative = this.shouldUseNativeOptimizedShortcut(
      shortcut,
      config.preScreenshotOptimization
    )

    if (!force && previousWasNative === nextUseNative) {
      return { success: true }
    }

    this.unregisterGlobalShortcutBackend(shortcut)
    return await this.registerGlobalShortcut(
      shortcut,
      target,
      config.autoCopy,
      config.preScreenshotOptimization
    )
  }

  private setupIPC(): void {
    // 主题
    ipcMain.handle('set-theme', (_event, theme: string) => this.setTheme(theme))

    // 开机启动
    ipcMain.handle('set-launch-at-login', (_event, enable: boolean) =>
      this.setLaunchAtLogin(enable)
    )
    ipcMain.handle('get-launch-at-login', () => this.getLaunchAtLogin())

    // 快捷键
    ipcMain.handle('update-shortcut', (_event, shortcut: string) => this.updateShortcut(shortcut))
    ipcMain.handle('get-current-shortcut', () => this.getCurrentShortcutValue())
    ipcMain.handle(
      'register-global-shortcut',
      (
        _event,
        shortcut: string,
        target: string,
        autoCopy?: boolean,
        preScreenshotOptimization?: boolean
      ) =>
        this.registerGlobalShortcut(
          shortcut,
          target,
          autoCopy ?? false,
          preScreenshotOptimization ?? false
        )
    )
    ipcMain.handle('unregister-global-shortcut', (_event, shortcut: string) =>
      this.unregisterGlobalShortcut(shortcut)
    )
    ipcMain.handle(
      'update-global-shortcut-config',
      (
        _event,
        shortcut: string,
        config: { autoCopy: boolean; preScreenshotOptimization: boolean }
      ) => this.updateGlobalShortcutConfig(shortcut, config)
    )

    // 应用快捷键
    ipcMain.handle('register-app-shortcut', (_event, shortcut: string, target: string) =>
      this.registerAppShortcut(shortcut, target)
    )
    ipcMain.handle('unregister-app-shortcut', (_event, shortcut: string) =>
      this.unregisterAppShortcut(shortcut)
    )

    // 临时快捷键录制
    ipcMain.handle('start-hotkey-recording', () => this.startHotkeyRecording())
  }

  /**
   * 从数据库加载通用设置，并将需要即时生效的配置应用到运行时。
   * @returns 设置加载和应用完成后结束的 Promise。
   */
  private async loadAndApplySettings(): Promise<void> {
    try {
      const data = databaseAPI.dbGet('settings-general')
      console.log('[Settings] 加载到的设置:', data)
      // 应用托盘图标显示设置（默认显示，在 if(data) 块外确保首次启动也能创建托盘）
      windowManager.setTrayIconVisible(data?.showTrayIcon ?? true)
      console.log('[Settings] 启动时应用托盘图标显示设置:', data?.showTrayIcon ?? true)
      dndManager.loadConfig()

      // 顶部栏密度在缺少历史字段时保持标准模式，并同步给宿主渲染层。
      this.setCompactMainWindowHeader(data?.compactMainWindowHeader === true)

      if (data) {
        // 恢复主窗口和共享宿主窗口的不透明度，保留亚克力合成样式。
        if (data.opacity !== undefined) {
          syncAllHostWindowOpacity(data.opacity)
          if (applyHostWindowOpacity(this.mainWindow, data.opacity)) {
            console.log('[Settings] 启动时应用透明度设置:', data.opacity)
          }
        }
        // 应用快捷键设置
        if (data.hotkey) {
          const success = windowManager.registerShortcut(data.hotkey)
          console.log('[Settings] 启动时应用快捷键设置:', data.hotkey, success ? '成功' : '失败')
        }
        // 应用主题设置
        if (data.theme) {
          this.setTheme(data.theme)
          console.log('[Settings] 启动时应用主题设置:', data.theme)
        }
        // 插件内 ESC 直接隐藏依赖立即返回，启动时统一收敛运行时配置。
        const autoBackToSearch =
          data.hideMainWindowOnPluginEsc === true ? 'immediately' : data.autoBackToSearch
        if (autoBackToSearch) {
          await windowManager.updateAutoBackToSearch(autoBackToSearch)
          console.log('[Settings] 启动时应用自动返回搜索设置:', autoBackToSearch)
        }
        // 应用窗口呼出位置策略设置
        if (data.windowPositionStrategy) {
          await windowManager.updateWindowPositionStrategy(data.windowPositionStrategy)
          console.log('[Settings] 启动时应用窗口呼出位置策略:', data.windowPositionStrategy)
        }
        // 应用代理配置
        if (data.proxyEnabled !== undefined && data.proxyUrl !== undefined) {
          proxyManager.setProxyConfig({
            enabled: data.proxyEnabled,
            url: data.proxyUrl
          })
          // 应用全局代理
          await proxyManager.applyProxyToDefaultSession()
          console.log('[Settings] 启动时应用代理配置:', {
            enabled: data.proxyEnabled,
            url: data.proxyUrl
          })
        }
        // 应用窗口默认高度设置
        if (data.windowDefaultHeight !== undefined) {
          this.pluginManager?.setPluginDefaultHeight(data.windowDefaultHeight)
          console.log('[Settings] 启动时应用插件默认高度设置:', data.windowDefaultHeight)
        }
      }

      // 窗口位置现在由 windowManager.moveWindowToCursor() 处理
      // 每个显示器会自动恢复该显示器上次保存的位置

      // 加载并注册全局快捷键
      await this.loadAndRegisterGlobalShortcuts()
      // 加载并注册应用快捷键
      await this.loadAndRegisterAppShortcuts()
    } catch (error) {
      console.error('[Settings] 加载设置失败:', error)
    }
  }

  // 加载并注册全局快捷键
  private async loadAndRegisterGlobalShortcuts(): Promise<void> {
    try {
      const shortcuts = databaseAPI.dbGet('global-shortcuts')
      if (shortcuts && Array.isArray(shortcuts)) {
        for (const shortcut of shortcuts) {
          if (shortcut.enabled && shortcut.shortcut && shortcut.target) {
            try {
              await this.registerGlobalShortcut(
                shortcut.shortcut,
                shortcut.target,
                shortcut.autoCopy ?? false,
                shortcut.preScreenshotOptimization ?? false
              )
            } catch (error) {
              console.error(`注册全局快捷键失败: ${shortcut.shortcut}`, error)
            }
          }
        }
      }
    } catch (error) {
      console.error('[Settings] 加载全局快捷键失败:', error)
    }
  }

  // 加载并注册应用快捷键
  private async loadAndRegisterAppShortcuts(): Promise<void> {
    try {
      const shortcuts = databaseAPI.dbGet('app-shortcuts')
      if (shortcuts && Array.isArray(shortcuts)) {
        for (const shortcut of shortcuts) {
          if (shortcut.enabled && shortcut.shortcut && shortcut.target) {
            try {
              this.registerAppShortcut(shortcut.shortcut, shortcut.target)
            } catch (error) {
              console.error(`注册应用快捷键失败: ${shortcut.shortcut}`, error)
            }
          }
        }
      }
    } catch (error) {
      console.error('[Settings] 加载应用快捷键失败:', error)
    }
  }

  // 设置主题
  public setTheme(theme: string): void {
    nativeTheme.themeSource = theme as 'system' | 'light' | 'dark'
    console.log('[Settings] 设置主题:', theme)
  }

  /**
   * 返回 Linux 开机自启 desktop 文件的绝对路径。
   *
   * @returns `$XDG_CONFIG_HOME/autostart/ztools.desktop`，未设置时回退到 `~/.config`。
   */
  private getLinuxAutostartPath(): string {
    const configHome =
      process.env.XDG_CONFIG_HOME?.trim() || path.join(app.getPath('home'), '.config')
    return path.join(configHome, 'autostart', 'ztools.desktop')
  }

  /**
   * 返回写入自启项时应使用的可执行文件路径。
   *
   * @returns AppImage 运行时使用原始镜像路径，其余情况使用当前可执行文件路径。
   */
  private getLinuxAutostartExec(): string {
    // AppImage 运行时 process.execPath 指向临时挂载点，重启后失效，必须使用镜像路径。
    const appImagePath = process.env.APPIMAGE?.trim()
    return appImagePath || process.execPath
  }

  /**
   * 通过 XDG autostart 写入或移除 Linux 开机自启项。
   *
   * @param enable 是否启用开机自启。
   * @returns 无返回值；写入失败时记录错误并保留原有自启项状态。
   */
  private setLinuxAutostart(enable: boolean): void {
    const autostartPath = this.getLinuxAutostartPath()
    try {
      if (!enable) {
        fs.rmSync(autostartPath, { force: true })
        console.log('[Settings] 已移除 Linux 开机自启项')
        return
      }

      fs.mkdirSync(path.dirname(autostartPath), { recursive: true })
      const execPath = this.getLinuxAutostartExec().replace(/"/g, '\\"')
      const desktopEntry = [
        '[Desktop Entry]',
        'Type=Application',
        'Name=ZTools',
        'Comment=ZTools',
        // ZTools 启动后默认隐藏主窗口，自启时保持同样的后台行为。
        `Exec="${execPath}" --hidden`,
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        ''
      ].join('\n')
      fs.writeFileSync(autostartPath, desktopEntry, { mode: 0o644 })
      console.log('[Settings] 已写入 Linux 开机自启项:', autostartPath)
    } catch (error) {
      console.error('[Settings] 设置 Linux 开机自启失败:', error)
    }
  }

  /**
   * 设置开机启动。Linux 使用 XDG autostart，macOS/Windows 使用 Electron 登录项。
   *
   * @param enable 是否启用开机启动。
   * @returns 无返回值。
   */
  public setLaunchAtLogin(enable: boolean): void {
    // Electron 的登录项 API 在 Linux 上是空实现，需要自行维护 autostart 文件。
    if (process.platform === 'linux') {
      this.setLinuxAutostart(enable)
      console.log('[Settings] 设置开机启动:', enable)
      return
    }

    app.setLoginItemSettings({
      openAtLogin: enable,
      openAsHidden: true
    })
    console.log('[Settings] 设置开机启动:', enable)
  }

  /**
   * 获取开机启动状态。
   *
   * @returns Linux 下返回 autostart 文件是否存在，其余平台返回 Electron 登录项状态。
   */
  public getLaunchAtLogin(): boolean {
    if (process.platform === 'linux') {
      return fs.existsSync(this.getLinuxAutostartPath())
    }

    const settings = app.getLoginItemSettings()
    return settings.openAtLogin
  }

  /**
   * 更新主窗口唤起快捷键并报告注册结果。
   * @param shortcut ZTools 内部格式的快捷键。
   * @returns 注册结果及失败时的提示。
   */
  public updateShortcut(shortcut: string): { success: boolean; error?: string } {
    try {
      const success = windowManager.registerShortcut(shortcut)
      if (success) {
        return { success: true }
      } else {
        // 透出底层原因：失败可能是被占用，也可能是 Wayland 拒绝绑定
        return {
          success: false,
          error: windowManager.getShortcutRegistrationError() ?? '快捷键已被占用'
        }
      }
    } catch (error: unknown) {
      console.error('[Settings] 更新快捷键失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 读取当前已经生效的主窗口唤起快捷键。
   * @returns 已注册的快捷键。
   */
  public getCurrentShortcutValue(): string {
    return windowManager.getCurrentShortcut()
  }

  /**
   * 注册全局快捷键。
   * 触发时会按需采集当前外部应用中的选中文本，再把上下文交给上层统一处理。
   * @param shortcut 内部格式的快捷键。
   * @param target 快捷键关联的指令目标。
   * @param autoCopy 触发时是否自动复制选中内容。
   * @param preScreenshotOptimization 是否启用预截图优化。
   * @returns 注册结果，可能附带降级状态或失败原因。
   */
  public async registerGlobalShortcut(
    shortcut: string,
    target: string,
    autoCopy: boolean = false,
    preScreenshotOptimization: boolean = false
  ): Promise<any> {
    console.log(
      `[Settings] 注册全局快捷键: ${shortcut} -> ${target}, autoCopy: ${autoCopy}, preScreenshotOptimization: ${preScreenshotOptimization}`
    )

    try {
      // 存储快捷键配置
      this.globalShortcutConfigs.set(shortcut, { autoCopy, preScreenshotOptimization })
      this.globalShortcutTargets.set(shortcut, target)
      console.log('[Settings] 快捷键配置已存储到 Map')

      // 注册前解析目标，供触发时决定是否采集输入。
      this.ensureGlobalShortcutKeyboardState(shortcut)
      const preparation = await this.prepareGlobalShortcut(target)
      this.globalShortcutPreparations.set(shortcut, preparation)

      const previousWasNative = this.nativeOptimizedShortcutSet.has(shortcut)
      const nextUseNative = this.shouldUseNativeOptimizedShortcut(
        shortcut,
        preScreenshotOptimization
      )

      // 重新注册前先切换掉该快捷键当前占用的监听后端，避免 native/Electron 双后端互相占用。
      if (previousWasNative !== nextUseNative) {
        this.unregisterGlobalShortcutBackend(shortcut)
      }

      // 通过共享规则识别能够交给双击监听器的修饰键。
      const modifier = getDoubleTapModifier(shortcut)
      if (modifier) {
        doubleTapManager.unregister(modifier)
        doubleTapManager.register(modifier, () => {
          console.log(`双击修饰键触发: ${shortcut} -> ${target}`)
          void this.triggerGlobalShortcut(shortcut, preparation)
        })
        console.log(`成功注册双击修饰键快捷键: ${shortcut} -> ${target}`)
        return { success: true }
      }

      if (this.shouldUseNativeOptimizedShortcut(shortcut, preScreenshotOptimization)) {
        globalShortcut.unregister(toElectronAccelerator(shortcut, process.platform))
        try {
          this.registerNativeOptimizedShortcut(shortcut)
          console.log(`成功注册 native 优化快捷键: ${shortcut} -> ${target}`)
          return { success: true }
        } catch (nativeError) {
          console.error(
            `[Settings] native 优化快捷键注册失败，降级到 Electron: ${shortcut}`,
            nativeError
          )
          this.cleanupFailedNativeOptimizedShortcut(shortcut)

          if (this.registerElectronGlobalShortcut(shortcut, target, preparation)) {
            console.warn(`[Settings] native 优化快捷键已降级到 Electron: ${shortcut}`)
            return { success: true, degraded: true }
          }

          throw new Error(
            `native 优化快捷键注册失败，Electron 降级注册也失败: ${nativeError instanceof Error ? nativeError.message : '未知错误'}`
          )
        }
      }

      const success = this.registerElectronGlobalShortcut(shortcut, target, preparation)

      if (!success) {
        this.releaseGlobalShortcutKeyboardState(shortcut)
        this.globalShortcutConfigs.delete(shortcut)
        this.globalShortcutTargets.delete(shortcut)
        this.globalShortcutPreparations.delete(shortcut)
        return { success: false, error: '快捷键注册失败，可能已被其他应用占用' }
      }

      console.log(`成功注册全局快捷键: ${shortcut} -> ${target}`)
      return { success: true }
    } catch (error: unknown) {
      this.releaseGlobalShortcutKeyboardState(shortcut)
      this.globalShortcutConfigs.delete(shortcut)
      this.globalShortcutTargets.delete(shortcut)
      this.globalShortcutPreparations.delete(shortcut)
      this.nativeOptimizedShortcutSet.delete(shortcut)
      console.error('[Settings] 注册全局快捷键失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  // 注销全局快捷键
  public unregisterGlobalShortcut(shortcut: string): any {
    try {
      this.unregisterGlobalShortcutBackend(shortcut)
      this.releaseGlobalShortcutKeyboardState(shortcut)
      this.globalShortcutConfigs.delete(shortcut)
      this.globalShortcutTargets.delete(shortcut)
      this.globalShortcutPreparations.delete(shortcut)
      console.log(`成功注销全局快捷键: ${shortcut}`)
      return { success: true }
    } catch (error: unknown) {
      console.error('[Settings] 注销全局快捷键失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 更新全局快捷键的配置，并在后端需要切换时重新注册。
   */
  public async updateGlobalShortcutConfig(
    shortcut: string,
    config: { autoCopy: boolean; preScreenshotOptimization: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    const previousConfig = this.globalShortcutConfigs.get(shortcut)
    const previousTarget = this.globalShortcutTargets.get(shortcut)
    const previousPreparation = this.globalShortcutPreparations.get(shortcut)

    try {
      console.log(
        `[Settings] 更新全局快捷键配置: ${shortcut}, autoCopy: ${config.autoCopy}, preScreenshotOptimization: ${config.preScreenshotOptimization}`
      )
      this.globalShortcutConfigs.set(shortcut, config)
      const rebindResult = await this.rebindGlobalShortcut(shortcut)
      if (!rebindResult.success) {
        if (previousConfig) {
          this.globalShortcutConfigs.set(shortcut, previousConfig)
          if (previousTarget) {
            this.globalShortcutTargets.set(shortcut, previousTarget)
          }
          if (previousPreparation) {
            this.globalShortcutPreparations.set(shortcut, previousPreparation)
          }
          await this.rebindGlobalShortcut(shortcut, true)
        }
        return rebindResult
      }
      console.log('[Settings] 配置更新成功')
      return { success: true }
    } catch (error: unknown) {
      if (previousConfig) {
        this.globalShortcutConfigs.set(shortcut, previousConfig)
        if (previousTarget) {
          this.globalShortcutTargets.set(shortcut, previousTarget)
        }
        if (previousPreparation) {
          this.globalShortcutPreparations.set(shortcut, previousPreparation)
        }
        await this.rebindGlobalShortcut(shortcut, true)
      }
      console.error('[Settings] 更新全局快捷键配置失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 为已注册的全局快捷键持有键盘状态监听。
   * 这样触发时可以直接读取完整的按键释放状态，不必临时启动监听。
   */
  private ensureGlobalShortcutKeyboardState(shortcut: string): void {
    this.releaseGlobalShortcutKeyboardState(shortcut)
    this.globalShortcutKeyboardStateReleasers.set(shortcut, doubleTapManager.acquireKeyboardState())
  }

  /**
   * 释放某个全局快捷键持有的键盘状态监听引用。
   */
  private releaseGlobalShortcutKeyboardState(shortcut: string): void {
    const release = this.globalShortcutKeyboardStateReleasers.get(shortcut)
    if (!release) {
      return
    }

    release()
    this.globalShortcutKeyboardStateReleasers.delete(shortcut)
  }

  /**
   * 处理全局快捷键的统一触发入口。
   * 仅在目标命令需要文本上下文时才会执行复制取词，避免无关快捷键产生副作用。
   * @param shortcut 触发的快捷键文本。
   * @param preparation 注册快捷键时生成的目标与取词配置。
   * @param skipPrime 是否跳过预截图优化。
   * @returns 快捷键启动流程结束后的 Promise。
   */
  private async triggerGlobalShortcut(
    shortcut: string,
    preparation: GlobalShortcutPreparation,
    skipPrime: boolean = false
  ): Promise<void> {
    if (dndManager.shouldIgnoreHotkeys()) return
    if (!this.shouldTriggerGlobalShortcut(preparation.target)) {
      console.log(`[Settings] 上一次全局快捷键流程未完成，忽略本次触发: ${shortcut}`)
      return
    }

    this.isGlobalShortcutTriggering = true

    try {
      // 在取词或插件启动前捕获前台窗口，确保 mainHide 启动使用本次快捷键的操作目标。
      windowManager.captureCurrentActiveWindow()

      // 读取该快捷键的 autoCopy 配置，默认 false
      const config = this.globalShortcutConfigs.get(shortcut)
      const autoCopy = config?.autoCopy ?? false
      const preScreenshotOptimization = config?.preScreenshotOptimization ?? false
      const shouldCapture = preparation.shouldCaptureSelectedText && autoCopy

      console.log(`[Settings] 快捷键触发: ${shortcut}`)
      console.log(`[Settings] 指令类型需要文本: ${preparation.shouldCaptureSelectedText}`)
      console.log(`[Settings] 用户启用自动复制: ${autoCopy}`)
      console.log(`[Settings] 用户启用预截图优化: ${preScreenshotOptimization}`)

      if (preScreenshotOptimization && !skipPrime) {
        primeScreenCaptureFrame(this.mainWindow ?? undefined)
      }

      console.log(`[Settings] 最终是否执行取词: ${shouldCapture}`)

      const context = shouldCapture ? await this.captureSelectedTextContext() : undefined
      await this.handleGlobalShortcut(preparation.target, context)
    } finally {
      this.isGlobalShortcutTriggering = false
    }
  }

  /**
   * 判断某个快捷键目标是否允许在阻断期内再次触发。
   * 若上一次全局快捷键流程尚未完成，直接忽略新的触发，避免重复取词和重复启动。
   */
  private shouldTriggerGlobalShortcut(_target: string): boolean {
    return !this.isGlobalShortcutTriggering
  }

  /**
   * 等待快捷键修饰键释放，使模拟复制不会携带多余修饰键。
   * @returns 修饰键在等待时限内释放时为 true。
   */
  private async waitForCopyModifiersReleased(): Promise<boolean> {
    let pressed = NativeWindowManager.areModifierKeysPressed()
    // macOS 直接查询系统键态，避免监听漏掉 keyup 后仍以为按键没有松开。
    if (pressed === undefined) return doubleTapManager.waitForModifierKeysReleased()

    const deadline = performance.now() + 1000
    while (pressed && performance.now() < deadline) {
      await delay(20)
      pressed = NativeWindowManager.areModifierKeysPressed() ?? true
    }
    return !pressed
  }

  /**
   * 等待修饰键释放，通过原生模块读取选区并转换为启动上下文。
   * @returns 本次捕获的输入，取词失败时返回空上下文。
   */
  private async captureSelectedTextContext(): Promise<ShortcutLaunchContext> {
    console.log('[Settings] 开始捕获选中内容...')
    try {
      const modifiersReleased = await this.waitForCopyModifiersReleased()
      if (!modifiersReleased) {
        console.warn('[Settings] 修饰键未在限定时间内抬起，跳过本次取词')
        return {
          searchQuery: '',
          pastedImage: null,
          pastedFiles: null,
          pastedText: null
        }
      }

      // 只记录阶段和耗时。剪贴板数据通过原启动上下文传给插件。
      const diagnostics: SelectedContentDiagnostics = {}
      const captureStart = performance.now()
      const contents = await NativeWindowManager.captureSelectedContent(diagnostics)
      if (Array.isArray(contents) && contents.length === 0 && diagnostics.status) {
        console.warn('[Settings] macOS 本次未能取词', {
          elapsedMs: Math.round(performance.now() - captureStart),
          ...diagnostics
        })
      }

      // 防御性检查：确保 contents 是有效数组
      if (!Array.isArray(contents)) {
        console.log('[Settings] 未捕获到任何内容 (contents 不是数组)')
        return {
          searchQuery: '',
          pastedImage: null,
          pastedFiles: null,
          pastedText: null
        }
      }

      console.log('[Settings] 捕获到内容数量:', contents.length)

      // 处理文件内容
      const fileContent = contents.find((item) => item.type === 'file')
      if (fileContent && fileContent.type === 'file') {
        console.log('[Settings] 捕获到文件，数量:', fileContent.data.length)
        const files = fileContent.data.map((filePath) => {
          let isDirectory = false
          try {
            isDirectory = fs.statSync(filePath).isDirectory()
          } catch (e) {
            // 忽略读取失败的情况，默认设为 false
            console.warn(`[Settings] 无法读取文件状态: ${filePath}`, e)
          }
          return {
            path: filePath,
            name: filePath.split(/[/\\]/).pop() || '',
            isDirectory,
            isFile: !isDirectory
          }
        })
        return {
          searchQuery: '',
          pastedImage: null,
          pastedFiles: files,
          pastedText: null
        }
      }

      // 处理图片内容
      const imageContent = contents.find((item) => item.type === 'image')
      if (imageContent && imageContent.type === 'image') {
        console.log('[Settings] 捕获到图片')
        return {
          searchQuery: '',
          pastedImage: imageContent.data,
          pastedFiles: null,
          pastedText: null
        }
      }

      // 处理文本内容
      const textContent = contents.find((item) => item.type === 'text')
      if (textContent && textContent.type === 'text') {
        const text = textContent.data
        console.log('[Settings] 捕获到文本，长度:', text.length)
        if (text.trim()) {
          console.log('[Settings] 文本捕获成功')
          return {
            searchQuery: text,
            pastedImage: null,
            pastedFiles: null,
            pastedText: text
          }
        } else {
          console.log('[Settings] 文本为空')
        }
      }

      console.log('[Settings] 未捕获到任何内容')
    } catch (error) {
      console.error('[Settings] 获取选中内容失败:', error)
    }

    return {
      searchQuery: '',
      pastedImage: null,
      pastedFiles: null,
      pastedText: null
    }
  }

  /**
   * 处理全局快捷键触发。
   * 兼容普通全局快捷键和双击修饰键快捷键，统一向上层传递目标与上下文。
   */
  private async handleGlobalShortcut(
    target: string,
    context?: ShortcutLaunchContext
  ): Promise<void> {
    if (this.onGlobalShortcutTriggered) {
      await this.onGlobalShortcutTriggered(target, context)
    }
  }

  // 外部回调（由 APIManager 设置）
  private onGlobalShortcutTriggered?: (
    target: string,
    context?: ShortcutLaunchContext
  ) => void | Promise<void>

  /**
   * 设置全局快捷键触发后的统一回调。
   * 上层可根据目标命令和上下文完成最终启动。
   */
  public setGlobalShortcutHandler(
    handler: (target: string, context?: ShortcutLaunchContext) => void | Promise<void>
  ): void {
    this.onGlobalShortcutTriggered = handler
  }

  // 开始快捷键录制（注册临时快捷键监听）
  public startHotkeyRecording(): { success: boolean; error?: string } {
    try {
      // 如果已经在录制，先注销之前的临时快捷键
      if (this.recordingShortcuts.length > 0) {
        this.cleanupRecordingShortcuts()
      }

      // 定义需要临时注册的快捷键（常见的快捷键组合）
      const commonShortcuts = ['Alt+Space', 'Option+Space']

      // 注册所有快捷键
      for (const shortcut of commonShortcuts) {
        try {
          const success = globalShortcut.register(shortcut, () => {
            // 快捷键被触发，发送到设置插件
            console.log(`临时快捷键触发: ${shortcut}`)

            // 获取设置插件的 webContents 并发送事件
            if (this.pluginManager) {
              const settingWebContents = this.pluginManager.getPluginWebContentsByName('setting')
              if (settingWebContents) {
                settingWebContents.send('hotkey-recorded', shortcut)
              } else {
                console.warn('[Settings] 设置插件未找到，无法发送快捷键录制事件')
              }
            }

            // 立即注销所有临时快捷键（只能触发一次）
            this.cleanupRecordingShortcuts()
          })

          if (success) {
            this.recordingShortcuts.push(shortcut)
            console.log(`成功注册临时快捷键: ${shortcut}`)
          } else {
            console.warn(`临时快捷键注册失败（可能已被占用）: ${shortcut}`)
          }
        } catch (error) {
          console.error(`注册临时快捷键失败: ${shortcut}`, error)
        }
      }

      console.log(`开始快捷键录制，已注册 ${this.recordingShortcuts.length} 个临时快捷键`)
      return { success: true }
    } catch (error: unknown) {
      console.error('[Settings] 开始快捷键录制失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  // 清理临时快捷键（内部方法）
  private cleanupRecordingShortcuts(): void {
    for (const shortcut of this.recordingShortcuts) {
      try {
        globalShortcut.unregister(shortcut)
        console.log(`成功注销临时快捷键: ${shortcut}`)
      } catch (error) {
        console.error(`注销临时快捷键失败: ${shortcut}`, error)
      }
    }

    const count = this.recordingShortcuts.length
    this.recordingShortcuts = []
    console.log(`已清理 ${count} 个临时快捷键`)
  }

  // 设置代理配置
  public async setProxyConfig(config: {
    enabled: boolean
    url: string
  }): Promise<{ success: boolean; error?: string }> {
    try {
      proxyManager.setProxyConfig(config)
      console.log('[Settings] 代理配置已更新:', config)

      // 应用全局代理配置
      await proxyManager.applyProxyToDefaultSession()

      return { success: true }
    } catch (error: unknown) {
      console.error('[Settings] 设置代理配置失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  // 设置窗口默认高度
  public setWindowDefaultHeight(height: number): { success: boolean; error?: string } {
    try {
      this.pluginManager?.setPluginDefaultHeight(height)
      console.log('[Settings] 插件默认高度已更新:', height)
      return { success: true }
    } catch (error: unknown) {
      console.error('[Settings] 设置插件默认高度失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 更新主窗口顶部栏密度，并立即重排宿主界面和当前插件视图。
   * @param enabled 是否启用紧凑顶部栏。
   * @returns 设置是否成功应用到当前运行实例。
   */
  public setCompactMainWindowHeader(enabled: boolean): { success: boolean; error?: string } {
    try {
      const compactMainWindowHeader = normalizeCompactMainWindowHeader(enabled)

      // 先切换主进程布局状态，确保后续尺寸计算使用新高度。
      windowManager.setCompactMainWindowHeader(compactMainWindowHeader)
      detachedWindowManager.setCompactWindowHeader(compactMainWindowHeader)
      this.mainWindow?.webContents.send(
        'update-compact-main-window-header',
        compactMainWindowHeader
      )
      this.pluginManager?.refreshMainWindowHeaderLayout()

      console.log('[Settings] 主窗口紧凑顶部栏已更新:', compactMainWindowHeader)
      return { success: true }
    } catch (error: unknown) {
      console.error('[Settings] 更新主窗口紧凑顶部栏失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  // 注册应用快捷键
  public registerAppShortcut(shortcut: string, target: string): any {
    try {
      const success = windowManager.registerAppShortcut(shortcut, target)
      if (!success) {
        return { success: false, error: '应用快捷键注册失败' }
      }
      return { success: true }
    } catch (error: unknown) {
      console.error('[Settings] 注册应用快捷键失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  // 注销应用快捷键
  public unregisterAppShortcut(shortcut: string): any {
    try {
      windowManager.unregisterAppShortcut(shortcut)
      console.log(`成功注销应用快捷键: ${shortcut}`)
      return { success: true }
    } catch (error: unknown) {
      console.error('[Settings] 注销应用快捷键失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }
}

export default new SettingsAPI()
