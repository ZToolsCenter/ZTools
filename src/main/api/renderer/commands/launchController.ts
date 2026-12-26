import { shell } from 'electron'
import { execFile } from 'child_process'
import type { PluginManager } from '../../../managers/pluginManager'
import { promises as fs } from 'fs'
import path from 'path'
import { launchApp, type ConfirmDialogOptions } from '../../../core/commandLauncher'
import { launchWindowsSettingTarget } from '../../../core/commandLauncher/windowsLauncher'
import { INDEXED_SETTING_PREFIX } from '../../../core/systemSettings/windowsSettingsCatalog'
import databaseAPI from '../../shared/database'
import { systemSettingsAPI } from '../systemSettings'
import { executeSystemCommand } from '../systemCommands'
import { shouldKeepMainWindowHiddenForLaunch, type PluginLaunchSource } from '@shared/pluginLaunch'
import { getPluginsFromDB } from './installedPlugins'
import type { HistoryAndPinsStore } from './historyAndPinsStore'

export interface CommandLaunchOptions {
  path: string
  type?: 'direct' | 'plugin' | 'builtin' | 'file'
  featureCode?: string
  param?: any
  name?: string // cmd 名称（用于历史记录显示）
  cmdType?: string // cmd 类型（用于判断是否添加历史记录）
  confirmDialog?: ConfirmDialogOptions // 确认对话框配置
  launchSource?: PluginLaunchSource
}

/** 编排应用、系统设置、插件和本地启动项的启动及宿主可见性。 */
export class LaunchController {
  private pluginManager: PluginManager | null = null
  private launchParam: any = null
  private pluginLaunchParams = new Map<string, any>()
  /** 由外部注入，用于在多屏场景下正确显示窗口（跟随光标所在屏幕） */
  private showWindowCallback?: () => void

  private ensureHost?: () => Promise<Electron.BrowserWindow | null>

  /**
   * 绑定当前宿主和启动记录入口。
   * @param getMainWindow 获取当前主窗口的入口。
   * @param notifyRenderer 向当前主窗口发送启动事件。
   * @param history 成功启动后记录最近使用、统计和匹配状态的入口。
   * @returns 指令启动控制器。
   */
  constructor(
    private readonly getMainWindow: () => Electron.BrowserWindow | null,
    private readonly notifyRenderer: (channel: string, ...args: any[]) => void,
    private readonly history: Pick<
      HistoryAndPinsStore,
      'addToHistory' | 'updateUsageStats' | 'recordSuccessfulPluginLaunch'
    >
  ) {}

  /**
   * 绑定插件视图和独立插件窗口的启动入口。
   * @param pluginManager 插件运行时。
   * @returns 无返回值。
   */
  public setPluginManager(pluginManager: PluginManager): void {
    this.pluginManager = pluginManager
  }

  /**
   * 注入正常唤醒与隐藏重建入口，后台插件可单独等待宿主就绪。
   * @param show 显示并激活窗口的回调。
   * @param ensure 创建并等待可接收消息的宿主。
   * @returns 无返回值。
   */
  public setWindowCallbacks(
    show: () => void,
    ensure: () => Promise<Electron.BrowserWindow | null>
  ): void {
    // 显示窗口与隐藏状态下的宿主重建使用各自的入口。
    this.showWindowCallback = show
    this.ensureHost = ensure
  }

  /**
   * 返回目标插件的进入快照，兼容无路径的旧内部调用。
   * @param pluginPath 目标插件路径
   * @returns 启动参数副本。
   * @throws 启动参数无法结构化克隆时抛出。
   */
  public getLaunchParam(pluginPath?: string): any {
    return structuredClone(
      pluginPath ? this.pluginLaunchParams.get(pluginPath) || {} : this.launchParam || {}
    )
  }

  /**
   * 编排插件启动，在唤起主窗口前统一确定搜索状态和进入行为，并处理自动分离。
   * @param options 插件路径、功能代码、显示名称和启动来源。
   * @param pluginConfig 已读取的插件配置。
   * @returns 插件启动结果。
   * @throws 插件视图创建或独立窗口启动失败时抛出错误。
   */
  private async preparePluginLaunch(
    options: {
      path: string
      featureCode: string
      name?: string
      launchSource?: PluginLaunchSource
      param?: any
    },
    pluginConfig: any
  ): Promise<{ success: boolean; error?: string }> {
    if (!this.pluginManager) {
      return { success: false, error: 'Plugin Manager 未初始化' }
    }
    const { path: appPath, featureCode, name, launchSource, param } = options
    const plugin = getPluginsFromDB().find((p: any) => p.path === appPath)
    const effectiveName = plugin?.name
    // 检查是否配置为自动分离
    let shouldAutoDetach = false
    if (pluginConfig && effectiveName) {
      try {
        const autoDetachPlugins: string[] = databaseAPI.dbGet('auto-detach-plugin') || []
        if (Array.isArray(autoDetachPlugins) && autoDetachPlugins.includes(effectiveName)) {
          shouldAutoDetach = true
          console.log(`插件 ${effectiveName} 配置为自动分离，直接在独立窗口中创建`)
        }
      } catch (error) {
        console.error('[Commands] 检查自动分离配置失败:', error)
      }
    }

    // 先预检查目标插件是否已在分离窗口中运行。
    // 这里必须发生在主窗口 show / placeholder 之前，否则“只是聚焦已有分离窗口”的场景也会把主窗口 UI 弄脏。
    const reusedDetached = await this.pluginManager.reuseDetachedSingletonIfExists(
      appPath,
      featureCode,
      'launch-precheck',
      param
    )

    if (reusedDetached) {
      console.log('[Commands] 目标插件已在分离窗口运行，跳过主窗口占位态:', {
        path: appPath,
        featureCode
      })
      return { success: true }
    }

    if (shouldAutoDetach) {
      const result = await this.pluginManager.createPluginInDetachedWindow(
        appPath,
        featureCode,
        param
      )

      if (!result.success) {
        console.error('[Commands] 在独立窗口中创建插件失败:', result.error)
        // 降级时也使用同一启动快照，避免顶部栏清空与插件跳过进入不一致。
        if (this.ensureHost && !(await this.ensureHost()))
          return { success: false, error: '主搜索窗口未就绪' }
        const launchState = this.pluginManager.getMainWindowLaunchState(appPath, featureCode, param)
        this.notifyRenderer('show-plugin-placeholder', launchState)
        await this.pluginManager.createPluginView(
          appPath,
          featureCode,
          name,
          param,
          launchState.mode
        )
      } else {
        // 创建成功，隐藏主窗口
        this.getMainWindow()?.hide()
      }
    } else {
      if (this.ensureHost && !(await this.ensureHost()))
        return { success: false, error: '主搜索窗口未就绪' }
      // 在 show() 改变可见性前固定进入行为，并先切换宿主模式，避免 focus-search 重置插件。
      const launchState = this.pluginManager.getMainWindowLaunchState(appPath, featureCode, param)
      this.notifyRenderer('show-plugin-placeholder', launchState)

      // 全局快捷键和超级面板触发 mainHide feature 时，保持主窗口隐藏，避免先显示搜索窗口再收起插件区域。
      const shouldKeepMainWindowHidden = shouldKeepMainWindowHiddenForLaunch(
        launchSource,
        this.pluginManager.shouldKeepMainWindowHidden(appPath, featureCode)
      )

      // 检查主窗口是否可见
      if (!shouldKeepMainWindowHidden && !this.getMainWindow()?.isVisible()) {
        // 使用注入的回调（会跟随光标所在屏幕），降级到直接 show()
        if (this.showWindowCallback) {
          this.showWindowCallback()
        } else {
          this.getMainWindow()?.show()
        }
      }

      // 在主窗口中创建插件
      await this.pluginManager.createPluginView(appPath, featureCode, name, param, launchState.mode)
    }

    return { success: true }
  }

  /**
   * 收起搜索界面：关闭插件视图、通知渲染进程清空搜索状态并隐藏主窗口。
   * @returns 无返回值；隐藏动作同步完成，不等待窗口动画或前台切换。
   */
  private hideSearchUi(): void {
    // 先关闭可能存在的插件视图，避免隐藏主窗口后插件仍驻留
    this.pluginManager?.hidePluginView()
    // 通知渲染进程应用已启动（清空搜索框等）
    this.notifyRenderer('app-launched')
    // 直接隐藏，不触发 windowManager 的前台恢复，避免抢走刚启动应用的前台
    this.getMainWindow()?.hide()
  }

  /**
   * 启动应用或插件（统一接口）。
   * @param options 启动目标及可选的插件功能、参数和启动来源。
   * @returns 启动结果或底层启动器返回值。
   * @throws 底层应用或插件启动失败时抛出错误。
   */
  public async launch(options: CommandLaunchOptions): Promise<any> {
    const { path: appPath, type, name, cmdType, confirmDialog, launchSource } = options
    const param = structuredClone(options.param || {})
    let { featureCode } = options
    this.launchParam = param || {}

    try {
      // 判断是插件还是直接启动
      if (type === 'plugin') {
        const disabled = databaseAPI.dbGet('disabled-plugins')
        const plugin = getPluginsFromDB().find((item) => item.path === appPath)
        // 执行时读取最新稳定标识，设置变更不能被旧路径缓存覆盖。
        if (
          Array.isArray(disabled) &&
          (disabled.includes(appPath) || disabled.includes(plugin?.name))
        ) {
          return { success: false, error: '插件已禁用' }
        }
        // 如果没有传 featureCode，自动查找第一个非匹配 feature
        if (!featureCode) {
          const result = await this.getDefaultFeatureCode(appPath)
          if (!result.success) {
            // 返回错误给前端
            return { success: false, error: result.error }
          }
          featureCode = result.featureCode
        }

        // 插件启动参数中添加 featureCode
        param.code = featureCode || ''
        this.launchParam = param
        this.pluginLaunchParams.set(appPath, structuredClone(param))

        console.log('[Commands] 启动插件:', {
          path: appPath,
          featureCode,
          name,
          launchParam: this.launchParam
        })

        // 读取 plugin.json（一次性读取，后续复用）
        let pluginConfig: any = null
        try {
          const pluginJsonPath = path.join(appPath, 'plugin.json')
          pluginConfig = JSON.parse(await fs.readFile(pluginJsonPath, 'utf-8'))
        } catch (error) {
          console.error('[Commands] 读取 plugin.json 失败:', error)
        }

        // 检查是否为 system 插件（特殊处理：执行系统命令而不是创建视图）
        if (pluginConfig?.name === 'system') {
          console.log('[Commands] 检测到 system 插件，执行系统命令:', featureCode)
          // 从超级面板启动的系统指令（如截图）需要把面板窗口纳入隐藏范围。
          const isSuperPanelLaunch = launchSource === 'super-panel'
          // 动态引入避免与 superPanelManager 形成静态循环依赖，仅在面板启动时获取面板窗口。
          const superPanelManager = isSuperPanelLaunch
            ? (await import('../../../core/superPanelManager')).default
            : null
          const hostWindow = superPanelManager?.getWindow() ?? null
          const result = await executeSystemCommand(
            featureCode || '',
            {
              mainWindow: this.getMainWindow(),
              pluginManager: this.pluginManager,
              isSuperPanelLaunch,
              hostWindow
            },
            param
          )
          if (result?.success !== false)
            await this.history.recordSuccessfulPluginLaunch(
              appPath,
              featureCode || '',
              name,
              cmdType,
              param
            )
          return result
        }
        const result = await this.preparePluginLaunch(
          {
            path: appPath,
            featureCode: featureCode || '',
            name,
            launchSource,
            param
          },
          pluginConfig
        )
        if (result.success)
          await this.history.recordSuccessfulPluginLaunch(
            appPath,
            featureCode || '',
            name,
            cmdType,
            param
          )
        return result
      } else if (type === 'file') {
        // 先收起搜索界面，再定位文件，避免等待资源管理器响应
        this.hideSearchUi()
        // 文件/文件夹类型：在文件管理器中定位
        console.log('[Commands] 在文件管理器中定位:', appPath)
        shell.showItemInFolder(appPath)

        // 添加到历史记录
        await this.history.addToHistory({ path: appPath, type: 'file', name, cmdType: 'text' })
      } else {
        // 直接启动（app / system-setting / local-shortcut / UWP / 协议链接）
        // 本地应用走统一启动器，文件和文件夹继续使用 shell.openPath。
        const localShortcuts = databaseAPI.dbGet('local-shortcuts')
        const localShortcut = Array.isArray(localShortcuts)
          ? localShortcuts.find((shortcut: any) => shortcut.path === appPath)
          : undefined

        // 确认框需要在可见窗口上交互，仅有确认框时保留“启动完成后再隐藏”的顺序
        const shouldHideBeforeLaunch = !confirmDialog

        // 同一轮事件循环内先发起启动，保留主窗口的前台权限，再立即隐藏搜索框
        const launchPromise = (async (): Promise<void> => {
          if (localShortcut && !(process.platform === 'win32' && localShortcut.type === 'app')) {
            const result = await shell.openPath(appPath)
            if (result) {
              console.error('[Commands] 打开本地启动项失败:', result)
              throw new Error(`打开失败: ${result}`)
            }
            return
          }
          // 索引入口只能使用主进程已验证的目标，失效时不回退到通用命令执行。
          const target = systemSettingsAPI.getLaunchTarget(appPath)
          if (target) return launchWindowsSettingTarget(target)
          if (appPath.startsWith(INDEXED_SETTING_PREFIX))
            throw new Error('此 Windows 设置当前不可用')
          await launchApp(appPath, confirmDialog)
        })()

        if (shouldHideBeforeLaunch) this.hideSearchUi()

        await launchPromise

        // 添加到历史记录
        await this.history.addToHistory({
          path: appPath,
          type: type || 'app',
          name,
          cmdType: 'text'
        })
        this.history.updateUsageStats({ path: appPath, type: 'app', name })

        if (!shouldHideBeforeLaunch) this.hideSearchUi()
      }
    } catch (error) {
      console.error('[Commands] 启动失败:', error)
      throw error
    }
  }

  /**
   * 在 Windows 上提权启动应用，并关闭主搜索界面。
   * @param appPath 应用或快捷方式路径。
   * @param name 历史记录显示名称。
   * @returns 无返回值。
   * @throws 平台不支持或无法提交启动请求时抛出。
   */
  public launchAsAdmin(appPath: string, name?: string): void {
    if (process.platform !== 'win32') {
      throw new Error('仅支持 Windows 平台')
    }

    try {
      const escapedPath = appPath.replace(/'/g, "''")
      let psCommand: string

      if (appPath.toLowerCase().endsWith('.lnk')) {
        // .lnk 快捷方式：先解析目标路径，再对目标可执行文件进行提权启动
        // 注意：$args 是 PowerShell 保留变量，必须用其他变量名
        psCommand = [
          `$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut('${escapedPath}');`,
          `$sp = @{ FilePath = $lnk.TargetPath; Verb = 'RunAs' };`,
          `if ($lnk.Arguments) { $sp.ArgumentList = $lnk.Arguments };`,
          `Start-Process @sp`
        ].join(' ')
      } else {
        // 非 .lnk 文件：直接提权启动
        psCommand = `Start-Process -FilePath '${escapedPath}' -Verb RunAs`
      }

      console.log(`[Commands] 以管理员身份启动: ${appPath}`)
      console.log(`[Commands] PowerShell 命令: ${psCommand}`)

      execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCommand],
        (error, _stdout, stderr) => {
          if (error) {
            console.error('[Commands] 管理员启动失败:', error.message)
          }
          if (stderr) {
            console.error('[Commands] 管理员启动 stderr:', stderr)
          }
        }
      )

      console.log(`[Commands] 以管理员身份启动: ${appPath}`)

      // 添加到历史记录
      this.history.addToHistory({ path: appPath, type: 'direct', name, cmdType: 'text' })

      // 隐藏当前插件视图（如果有）
      this.pluginManager?.hidePluginView()
      // 通知渲染进程应用已启动
      this.notifyRenderer('app-launched')
      this.getMainWindow()?.hide()
    } catch (error) {
      console.error('[Commands] 管理员启动失败:', error)
      throw error
    }
  }

  /**
   * 读取插件的第一个无需匹配输入即可进入的功能。
   * @param pluginPath 插件安装目录。
   * @returns 功能代码或失败说明。
   */
  private async getDefaultFeatureCode(
    pluginPath: string
  ): Promise<{ success: boolean; featureCode?: string; error?: string }> {
    try {
      const pluginJsonPath = path.join(pluginPath, 'plugin.json')
      const pluginConfig = JSON.parse(await fs.readFile(pluginJsonPath, 'utf-8'))

      if (!pluginConfig.features || pluginConfig.features.length === 0) {
        return {
          success: false,
          error: '该插件没有配置任何功能'
        }
      }

      // 查找第一个非匹配 feature
      for (const feature of pluginConfig.features) {
        if (!feature.cmds || feature.cmds.length === 0) {
          // 没有 cmds 的 feature，使用它
          return { success: true, featureCode: feature.code }
        }

        // 检查是否有非匹配型命令
        const hasNonMatchCmd = feature.cmds.some((cmd: any) => {
          // 如果是字符串，就是文本命令（非匹配）
          if (typeof cmd === 'string') return true
          // 如果是对象但没有 type 字段，也算非匹配
          if (typeof cmd === 'object' && !cmd.type) return true
          // 否则是匹配型命令（regex 或 over）
          return false
        })

        if (hasNonMatchCmd) {
          return { success: true, featureCode: feature.code }
        }
      }

      // 如果都是匹配型 feature，返回错误
      return {
        success: false,
        error: '该插件所有功能都需要通过指令触发，无法直接打开'
      }
    } catch (error) {
      console.error('[Commands] 读取插件配置失败:', error)
      return {
        success: false,
        error: '读取插件配置失败'
      }
    }
  }
}
