import { platform } from '@electron-toolkit/utils'
import { app, BrowserWindow, Menu, session, webContents } from 'electron'
import log from 'electron-log'
import path from 'path'
import lmdbInstance, { storageManager } from './core/lmdb/lmdbInstance'
import api from './api/index'
import updaterAPI from './api/updater'
import appsAPI from './api/renderer/commands'
import pluginsAPI from './api/renderer/plugins'
import databaseAPI from './api/shared/database'
import { cleanupPendingPluginPartitions } from './utils/pluginSessionStorage'
import appWatcher from './appWatcher'
import activityHeartbeatService from './core/activity/heartbeatService'
import { OFFICIAL_ACCOUNT_DOCUMENT_ID } from './core/account/officialAccountService'
import {
  ensureMacAccessibilityPermission,
  focusAccessibilityPermissionWindow,
  isAccessibilityPermissionWindowActive
} from './core/accessibilityPermissionGate'
import {
  handleFirstRunStorageImport,
  isLegacyImportWindowActive
} from './core/firstRunStorageImport'
import floatingBallManager from './core/floatingBallManager'
import floatingOverlayWindowManager from './core/floatingOverlayWindowManager'
import detachedWindowManager from './core/detachedWindowManager'
import dndManager from './core/dndManager.js'
import httpServer from './core/httpServer'
import mcpServer from './core/mcpServer'
import { registerIconProtocolForSession, registerIconScheme } from './core/iconProtocol'
import { getLogsPath } from './core/appData/appDataPaths'
import { loadInternalPlugins } from './core/internalPluginLoader'
import { useAppKitWindowCornerMask } from './core/native'
import pluginManager from './managers/pluginManager'
import windowManager from './managers/windowManager'
import superPanelManager from './core/superPanelManager'
import { publishCurrentWindowBackground } from './bootstrap/windowBackground'
import { wireHosts } from './bootstrap/wireHosts'
import { syncWindowBlurSettings } from './utils/windowBlur'

const isE2ETest = process.env.ZTOOLS_E2E === '1'
// 待打开的 .zpx 文件路径（在 app.ready 之前收到的文件打开事件）
let pendingZpxFile: string | null = null
let applicationInitialized = false

// 在创建窗口、构建托盘和初始化 API 前完成宿主装配。
wireHosts()

// macOS 在 ready 事件前隐藏 Dock 图标，避免应用启动期间短暂显示。
if (platform.isMacOS) {
  app.dock?.hide()

  /**
   * 为宿主和插件页面启用退出期间的卸载处理。
   * @param _event Electron 创建页面事件。
   * @param contents 新建页面的 WebContents。
   * @returns 无返回值。
   */
  app.on('web-contents-created', (_event, contents) => {
    /**
     * 在应用退出期间放行页面卸载，保留平常关闭或导航时的页面确认。
     * @param event Electron 页面取消卸载事件。
     * @returns 无返回值。
     */
    contents.on('will-prevent-unload', (event) => {
      // 插件仍可在 beforeunload 中清理资源，但不能中止应用退出。
      if (windowManager.getQuitting()) event.preventDefault()
    })
  })
}

app.on('second-instance', (_event, argv) => {
  // Windows: 检查命令行参数中是否有 .zpx 文件路径
  const zpxPath = argv.find((arg) => arg.endsWith('.zpx'))
  if (zpxPath) {
    console.log('[Main] 第二实例传入 ZPX 文件:', zpxPath)
    if (applicationInitialized) {
      windowManager.openPluginInstaller(zpxPath)
    } else {
      pendingZpxFile = zpxPath
    }
  }

  if (focusAccessibilityPermissionWindow()) return

  // --super-panel：无全局鼠标钩子的平台（如 Linux）可通过系统快捷键再次启动本程序，
  // 在光标位置直接弹出超级面板。
  if (argv.includes('--super-panel')) {
    if (applicationInitialized && !dndManager.shouldIgnoreHotkeys()) {
      console.log('[Main] 收到 --super-panel，在光标处弹出超级面板')
      superPanelManager.openAtCursor()
    } else {
      console.log('[Main] 收到 --super-panel，但应用尚未初始化或处于游戏模式，忽略')
    }
    return
  }

  // --toggle：由系统级快捷键（Linux 下 GNOME 自定义快捷键）再次启动本程序时传入，
  // 语义是「显示/隐藏切换」而非「总是显示」
  if (argv.includes('--toggle')) {
    if (applicationInitialized && !dndManager.shouldIgnoreHotkeys()) {
      console.log('[Main] 收到 --toggle，切换主窗口显示状态')
      windowManager.toggleWindowVisibility()
    } else {
      console.log('[Main] 收到 --toggle，但应用尚未初始化或处于游戏模式，忽略')
    }
    return
  }

  // 当运行第二个实例时，焦点聚焦到这个实例
  if (applicationInitialized) windowManager.showWindow()
})

// macOS: 监听文件打开事件（双击 .zpx 文件或拖拽到 Dock 图标）
app.on('open-file', (event, filePath) => {
  event.preventDefault()
  if (!filePath.endsWith('.zpx')) return

  console.log('[Main] 收到 open-file 事件:', filePath)

  if (applicationInitialized) {
    // 应用已就绪，直接打开安装页面
    windowManager.openPluginInstaller(filePath)
  } else {
    // 应用还未就绪，暂存路径等 ready 后处理
    pendingZpxFile = filePath
  }
})

// ========== 注册自定义协议为特权协议（必须在 app.ready 之前调用）==========
registerIconScheme()

// 在 app.ready 前从设备设置读取 GPU 模式；读取失败时保留各平台默认策略。
let disableGpuAcceleration = false
try {
  disableGpuAcceleration =
    lmdbInstance.get('ZTOOLS/settings-general')?.data?.disableGpuAcceleration === true
} catch (error) {
  console.warn('[Main] 读取 GPU 加速设置失败:', error)
}
if (disableGpuAcceleration) {
  app.disableHardwareAcceleration()
  console.log('[Main] 已禁用 GPU 硬件加速（用户设置）')
} else if (platform.isWindows) {
  // 保留 WebGL 等硬件能力，只让 Chromium 走软件图层合成以兼容 Win11 原生 Accent。
  app.commandLine.appendSwitch('disable-gpu-compositing')
}

// 配置 electron-log
log.transports.file.level = 'debug'
log.transports.file.maxSize = 5 * 1024 * 1024 // 5MB
log.transports.file.resolvePathFn = () => {
  return path.join(getLogsPath(), 'main.log')
}
log.transports.console.level = 'debug'

// 生产环境接管 console
// if (process.env.NODE_ENV === 'production') {
Object.assign(console, log.functions)
// }

// 安装日志收集器 hook（用于设置插件的调试控制台）
import logCollector from './core/logCollector.js'
logCollector.install()

// 开发模式下禁用某些警告
if (process.env.NODE_ENV !== 'production') {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true'
}

// 添加 Chromium 命令行开关，禁用跨域限制
// app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors')
// app.commandLine.appendSwitch('disable-site-isolation-trials')
// app.commandLine.appendSwitch('disable-web-security')

/**
 * 移除宿主页面的刷新菜单项，并保留 macOS 的退出快捷键设置。
 * @returns 无返回值。
 */
function configureApplicationMenu(): void {
  const menus = Menu.getApplicationMenu()?.items
  if (!menus) return

  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      menus.map((menu, index) => {
        if (!menu.submenu) return menu
        const items = menu.submenu.items

        // 移除会重载宿主页面的菜单项，让搜索页和插件继续接收对应按键。
        if (menu.role?.toLowerCase() === 'viewmenu') {
          return {
            label: menu.label,
            role: menu.role,
            submenu: Menu.buildFromTemplate(
              items.filter(({ role }) => role !== 'reload' && role?.toLowerCase() !== 'forcereload')
            )
          }
        }

        // 保留原生退出菜单，将 ⌘Q 留给窗口和插件的快捷键处理。
        if (platform.isMacOS && index === 0) {
          return {
            label: menu.label,
            submenu: Menu.buildFromTemplate(
              items.map((item) => (item.role === 'quit' ? { role: 'quit', accelerator: '' } : item))
            )
          }
        }

        return menu
      })
    )
  )
}

/**
 * 在 Electron 就绪后初始化原生窗口、插件和应用服务。
 * @returns 应用初始化完成后结束的 Promise。
 */
app.whenReady().then(async () => {
  // 在权限提示和首次运行引导创建窗口前切换原生圆角实现。
  useAppKitWindowCornerMask()

  configureApplicationMenu()

  // macOS 辅助功能权限检查和请求（如果未授权则弹窗提示）
  await ensureMacAccessibilityPermission()

  // 处理首次运行时的旧数据导入（如果存在旧数据）
  await handleFirstRunStorageImport()

  // Chromium 尚未打开插件会话，先处理上一次进程留下的分区目录。
  await cleanupPendingPluginPartitions(databaseAPI.readPartitionOwners())

  // 注册自定义图标协议到默认 session (ztools-icon://)
  registerIconProtocolForSession(session.defaultSession)

  // ✅ 首先加载内置插件
  loadInternalPlugins()

  // 创建主窗口
  const mainWindow = windowManager.createWindow()

  if (isE2ETest) {
    // 测试模式直接展示窗口，让自动化驱动无需依赖全局快捷键。
    mainWindow.once('ready-to-show', () => windowManager.showWindow())
  } else if (mainWindow) {
    /**
     * 在主页面加载完毕后延迟预热隐藏浮层。
     * @returns 无返回值。
     */
    const scheduleFloatingOverlayWarmup = (): void => {
      floatingOverlayWindowManager.scheduleWarmup(() => windowManager.getMainWindow(), 300)
    }

    // 优先让主页面加载；若它已完成，直接开始计算预热延迟。
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', scheduleFloatingOverlayWarmup)
    } else {
      scheduleFloatingOverlayWarmup()
    }
  }

  // 初始化 API 和插件管理器
  if (mainWindow) {
    api.init(mainWindow, pluginManager)
    // 通用设置与账号资料均存储在设备文档中，变更时立即同步悬浮球头像及主窗口运行时状态。
    storageManager.getDeviceDb().on('local-change', ({ docId }) => {
      if (
        docId === OFFICIAL_ACCOUNT_DOCUMENT_ID ||
        docId.startsWith('ZTOOLS/account-profile-cache:')
      ) {
        floatingBallManager.updateAccountAvatar()
        return
      }
      if (docId !== 'ZTOOLS/settings-general') return
      pluginManager.refreshPluginCloseTimers()
      windowManager.scheduleMainWindowSleep()
      superPanelManager.refreshSleepSettings()
      publishCurrentWindowBackground()
      // 始终取休眠唤醒后的当前实例，只同步已有快照的模糊参数，避免拍到可见主窗。
      if (platform.isLinux) {
        const currentMainWindow = windowManager.getMainWindow()
        if (currentMainWindow) {
          syncWindowBlurSettings(currentMainWindow, () => api.dbGet('settings-general'))
        }
      }
    })
    pluginManager.init(
      () => windowManager.getMainWindow(),
      () => windowManager.scheduleMainWindowSleep()
    )
    if (!isE2ETest) {
      // 首次应用列表准备完成后再初始化应用目录监听器，避免启动时与应用扫描抢占磁盘 I/O。
      appsAPI.setAfterFirstAppsReadyCallback(() => {
        appWatcher.init()
      })
      activityHeartbeatService.start()
    }
  }

  // 注册全局快捷键
  if (!isE2ETest) windowManager.registerShortcut()

  // 隔离测试同样注册真实悬浮球 IPC，空配置不会创建额外窗口。
  await floatingBallManager.init()

  // 自动启动已配置的"跟随主程序同时启动运行"的插件
  if (mainWindow && !isE2ETest) {
    try {
      const autoStartPlugins = api.dbGet('auto-start-plugin')
      const disabledPlugins = pluginsAPI.getDisabledPluginSet()
      if (autoStartPlugins && Array.isArray(autoStartPlugins) && autoStartPlugins.length > 0) {
        console.log('[Main] 开始处理自动启动插件:', { count: autoStartPlugins.length })
        const plugins = api.dbGet('plugins')
        if (plugins && Array.isArray(plugins)) {
          for (const pluginName of autoStartPlugins) {
            if (typeof pluginName !== 'string') continue
            const plugin = plugins.find((p: any) => p?.name === pluginName)
            if (plugin?.path && !disabledPlugins.has(plugin.path)) {
              console.log('[Main] 自动启动插件:', { pluginName: plugin.name })
              pluginManager.preloadPlugin(plugin.path).catch((error) => {
                console.error('[Main] 自动启动插件失败:', plugin.name, error)
              })
            } else {
              console.warn('[Main] 自动启动插件已跳过，未找到对应变体:', pluginName)
            }
          }
        }
      }
    } catch (error) {
      console.error('[Main] 读取自动启动插件配置失败:', error)
    }
  }

  applicationInitialized = true

  // 处理文件关联打开：macOS pending 文件 / Windows 命令行参数
  const zpxFromArgs =
    pendingZpxFile || process.argv.find((arg) => arg.endsWith('.zpx') && !arg.startsWith('-'))
  if (zpxFromArgs) {
    pendingZpxFile = null
    // 等待窗口和插件系统完全初始化后再打开
    setTimeout(() => {
      console.log('[Main] 处理启动时的 ZPX 文件:', zpxFromArgs)
      windowManager.openPluginInstaller(zpxFromArgs)
    }, 1500)
  }
})

app.on('window-all-closed', () => {
  if (isLegacyImportWindowActive() || isAccessibilityPermissionWindowActive()) return

  if (!platform.isMacOS && !windowManager.isMainWindowSleeping()) {
    app.quit()
  }
})

app.on('will-quit', () => {
  windowManager.unregisterAllShortcuts()
  api.cleanup()
  updaterAPI.cleanup()
  // 停止应用目录监听
  appWatcher.stop()
  // 清理悬浮球
  floatingBallManager.cleanup()
  // 关闭 HTTP 服务器
  httpServer.stop()
  // 关闭 MCP 服务器
  mcpServer.stop()
  // 停止活动心跳
  activityHeartbeatService.stop()
})

/**
 * 处理应用退出请求，允许 macOS 在重启时执行常规退出清理。
 * @param event Electron 退出事件。
 * @returns 无返回值。
 */
app.on('before-quit', (event) => {
  // 系统退出沿用 Electron 的窗口关闭流程，悬浮球需要先解除关闭拦截。
  if (platform.isMacOS) detachedWindowManager.prepareForQuit()
  if (platform.isMacOS && !windowManager.getQuitting()) {
    windowManager.setQuitting(true)
    floatingBallManager.cleanup()
    return
  }

  // 自动化实例也可能启用悬浮球，先解除其关闭拦截，再交给 Electron 退出。
  if (isE2ETest) {
    floatingBallManager.cleanup()
    return
  }

  if (!windowManager.getQuitting()) {
    // Linux 的系统注销、软件包升级和 kill 都通过退出请求传达，
    // 必须放行，否则进程会一直驻留并阻塞注销/卸载流程。
    if (platform.isLinux) {
      windowManager.setQuitting(true)
      return
    }

    // Windows 保留原有的快捷键退出拦截。
    event.preventDefault()
    console.log('[Main] 阻止了 Command+Q 退出，请使用托盘菜单退出')
    const hasActivePlugin = pluginManager.getCurrentPluginPath() !== null
    // 仅在 killPlugin 内置快捷键启用时才隐藏窗口；
    // 禁用时意味着用户希望把 Cmd+Q 用作其他用途（如呼出快捷键），保持窗口可见
    // 插件模式下的 Cmd+Q 由 pluginManager 负责终止插件并返回搜索页，这里不再隐藏主窗口
    if (windowManager.isKillPluginShortcutEnabled() && !hasActivePlugin) {
      windowManager.hideWindow(false)
    }
  } else {
    // 先清理悬浮球窗口（避免 close 事件干扰）
    floatingBallManager.cleanup()

    // 显式退出和更新保留同步销毁窗口及插件视图的流程。
    console.log('[Main] 开始同步销毁所有窗口...')
    const allContents = webContents.getAllWebContents()
    console.log('[Main] 找到', allContents.length, '个 webContents')
    for (const contents of allContents) {
      if (!contents.isDestroyed()) {
        ;(contents as any).destroy()
      }
    }
    console.log('[Main] 所有窗口同步销毁完成')
  }
})

/**
 * 在应用重新激活时恢复休眠主窗口，或在没有可用窗口时重建主窗口。
 * @returns 无返回值。
 */
app.on('activate', () => {
  if (focusAccessibilityPermissionWindow()) return

  if (!applicationInitialized) return

  if (windowManager.isMainWindowSleeping()) {
    windowManager.showWindow()
    return
  }
  // 隐藏浮层只是复用缓存；主窗口和分离窗口仍阻止重复创建。
  if (
    BrowserWindow.getAllWindows().every(
      (win) => !win.isVisible() && floatingOverlayWindowManager.isOverlayWindow(win)
    )
  ) {
    windowManager.createWindow()
  }
})

// 开发模式下监听 Ctrl+C 信号
if (process.env.NODE_ENV !== 'production') {
  process.on('SIGINT', () => {
    console.log('[Main] 收到 SIGINT 信号，退出应用')
    app.quit()
    process.exit(0)
  })

  process.on('SIGTERM', () => {
    console.log('[Main] 收到 SIGTERM 信号，退出应用')
    app.quit()
    process.exit(0)
  })
}
