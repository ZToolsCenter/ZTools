import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { ipcMain, shell } from 'electron'
import { execFile } from 'child_process'
import type { PluginManager } from '../../managers/pluginManager'
import { promises as fs } from 'fs'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import path from 'path'
import { normalizeIconPath, toZToolsIconUrl } from '../../common/iconUtils'
import { launchApp, type ConfirmDialogOptions } from '../../core/commandLauncher'
import { scanApplications } from '../../core/commandScanner'
import {
  hasStaleUwpIconCacheAsync,
  hasUwpPackageSnapshotChanged
} from '../../core/commandScanner/uwpCache'
import { UwpManager } from '../../core/native'
import { pluginFeatureAPI } from '../plugin/feature'
import databaseAPI from '../shared/database'
import { launchWindowsSettingTarget } from '../../core/commandLauncher/windowsLauncher'
import { INDEXED_SETTING_PREFIX } from '../../core/systemSettings/windowsSettingsCatalog'
import { systemSettingsAPI } from './systemSettings'
import { executeSystemCommand } from './systemCommands'
import { findCommandIndex, filterOutCommand, hasCommand } from './commandMatchers'
import { shouldKeepMainWindowHiddenForLaunch, type PluginLaunchSource } from '@shared/pluginLaunch'
import type { CommandCatalogListing } from '../../core/commands/catalogRead'

/**
 * 上次匹配状态接口
 */
interface LastMatchState {
  searchQuery: string
  pastedImage: string | null
  pastedFiles: any[] | null
  pastedText: string | null
  timestamp: number
}

interface AppsCacheRefreshResult {
  apps: any[]
  cacheUpdated: boolean
  partial?: true
}

interface UwpAppsScanResult {
  apps: any[]
  packageSnapshot?: string[]
}

/**
 * 判断缓存项是否来源于 Windows 包注册。
 * @param app 持久化应用项。
 * @returns 是否为 UWP 应用。
 */
function isUwpApp(app: { path?: unknown } | null): boolean {
  return typeof app?.path === 'string' && app.path.toLowerCase().startsWith('uwp:')
}

/**
 * 应用管理API - 主程序专用
 */
export class AppsAPI extends MainWindowClient {
  private catalogProvider?: () => Promise<CommandCatalogListing>
  private catalogInvalidator?: () => void

  /**
   * 注入统一目录入口，保留设置页 getCommands 的兼容返回结构。
   * @param provider 主进程统一目录提供器
   * @param invalidate 目录来源变化回调
   * @returns 无返回值
   */
  public setCatalogProvider(
    provider: () => Promise<CommandCatalogListing>,
    invalidate: () => void
  ): void {
    this.catalogProvider = provider
    this.catalogInvalidator = invalidate
  }
  // v6: Linux 支持 .desktop 符号链接（Flatpak 导出）并按 XDG 数据目录查找图标。
  // v5: Windows Start Menu 整体递归、桌面仅扫描顶层，并废弃可能仅含 UWP 的旧缓存。
  private static readonly APP_CACHE_VERSION = 6
  private static readonly APP_CACHE_VERSION_KEY = 'cached-commands-version'
  private static readonly UWP_PACKAGE_SNAPSHOT_KEY = 'cached-uwp-package-snapshot'
  private pluginManager: PluginManager | null = null
  private launchParam: any = null
  private pluginLaunchParams = new Map<string, any>()
  private lastMatchState: LastMatchState | null = null
  private isLocalAppSearchEnabled = true
  private partialApps?: any[]
  // 扫描代次同时保护持久化缓存和运行时部分结果。
  private appScanGeneration = 0
  private uwpStartupCheckScheduled = false
  private uwpCheck?: Promise<void>
  // 复核进行中收到的包变化、监听补偿或重新开启启动复核原因，当前复核结束后立即补跑一次。
  private uwpPendingReason: 'startup' | 'watcher' | 'event' | null = null
  private failedUwpIconSnapshot?: string
  // 进程内对空应用缓存最多触发一次后台修复性扫描，避免跨启动一直停留在空列表又不会无限循环。
  private emptyCacheRepairScheduled = false
  private afterFirstAppsReadyCallback: (() => void) | null = null
  private hasNotifiedFirstAppsReady = false
  /** 由外部注入，用于在多屏场景下正确显示窗口（跟随光标所在屏幕） */
  private showWindowCallback?: () => void

  private ensureHost?: () => Promise<Electron.BrowserWindow | null>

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
    this.showWindowCallback = show
    this.ensureHost = ensure
  }

  public setAfterFirstAppsReadyCallback(callback: () => void): void {
    this.afterFirstAppsReadyCallback = callback
  }

  private notifyFirstAppsReady(): void {
    if (this.hasNotifiedFirstAppsReady || !this.afterFirstAppsReadyCallback) {
      return
    }

    this.hasNotifiedFirstAppsReady = true
    const callback = this.afterFirstAppsReadyCallback
    setTimeout(() => {
      try {
        callback()
      } catch (error) {
        console.error('[Commands] 首次应用列表就绪后的回调执行失败:', error)
      }
    }, 0)
  }

  /**
   * 安全地向渲染进程发送消息
   */
  private notifyRenderer(channel: string, ...args: any[]): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, ...args)
    }
  }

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
    this.loadLastMatchState()
    // 异步加载本地应用搜索设置
    this.loadLocalAppSearchSetting()
  }

  /**
   * 返回目标插件的进入快照，兼容无路径的旧内部调用。
   * @param pluginPath 目标插件路径
   * @returns 启动参数副本
   */
  public getLaunchParam(pluginPath?: string): any {
    return structuredClone(
      pluginPath ? this.pluginLaunchParams.get(pluginPath) || {} : this.launchParam || {}
    )
  }

  /**
   * 通知统一服务重建目录，并按需刷新兼容页面。
   * @param notifyRenderer 是否发送旧版应用列表通知
   * @returns 无返回值
   */
  public invalidateCommandsCache(notifyRenderer = false): void {
    this.catalogInvalidator?.()
    console.log('[Commands] 指令缓存已清空:', { notifyRenderer })

    if (notifyRenderer) {
      console.log('[Commands] 发送 apps-changed 通知，触发主窗口重载指令与 alias 搜索索引')
      this.notifyRenderer('apps-changed')
    }
  }

  /**
   * 根据名称查找直接启动指令（系统应用、系统设置等）
   */
  public async findDirectCommandByName(name: string): Promise<any | null> {
    const { commands } = await this.getCommands()
    return commands.find((cmd: any) => cmd.type === 'direct' && cmd.name === name) || null
  }

  private setupIPC(): void {
    ipcMain.handle('get-apps', () => this.getApps())
    ipcMain.handle('get-commands', () => this.getCommands())
    ipcMain.handle('launch', (_event, options: any) => this.launch(options))
    ipcMain.handle('launch-as-admin', (_event, appPath: string, name?: string) =>
      this.launchAsAdmin(appPath, name)
    )
    ipcMain.handle('refresh-apps-cache', () => this.refreshAppsCache())

    // 历史记录管理
    ipcMain.handle(
      'remove-from-history',
      (_event, appPath: string, featureCode?: string, name?: string) =>
        this.removeFromHistory(appPath, featureCode, name)
    )

    // 固定应用管理
    ipcMain.handle('pin-app', (_event, app: any) => this.pinApp(app))
    ipcMain.handle('unpin-app', (_event, appPath: string, featureCode?: string, name?: string) =>
      this.unpinApp(appPath, featureCode, name)
    )
    ipcMain.handle('update-pinned-order', (_event, newOrder: any[]) =>
      this.updatePinnedOrder(newOrder)
    )

    // 上次匹配状态管理
    ipcMain.handle('get-last-match-state', () => this.getLastMatchState())
    ipcMain.handle('restore-last-match', () => this.restoreLastMatch())

    // 使用统计管理
    ipcMain.handle('get-usage-stats', () => this.getUsageStats())
  }

  /**
   * 设置本地应用搜索开启状态；从关闭重新开启时复位 UWP 启动复核状态，避免漏掉关闭期间的包变化。
   * @param enabled 是否开启本地应用搜索。
   * @returns 无返回值。
   */
  public setLocalAppSearch(enabled: boolean): void {
    const wasEnabled = this.isLocalAppSearchEnabled
    this.isLocalAppSearchEnabled = enabled
    if (!wasEnabled && enabled) {
      // 关闭期间忽略了包变化事件，重新启用后允许下一次读取缓存时补做一次后台 UWP 复核。
      this.uwpStartupCheckScheduled = false
    }
    this.invalidateCommandsCache(true)
    console.log('[Commands] 本地应用搜索已' + (enabled ? '开启' : '关闭'))
  }

  /**
   * 加载本地应用搜索设置
   */
  private loadLocalAppSearchSetting(): void {
    try {
      const data = databaseAPI.dbGet('settings-general')
      if (data && typeof data.localAppSearch === 'boolean') {
        this.isLocalAppSearchEnabled = data.localAppSearch
      }
      console.log('[Commands] 加载本地应用搜索设置:', this.isLocalAppSearchEnabled)
    } catch (error) {
      console.error('[Commands] 加载本地应用搜索设置失败:', error)
    }
  }

  /**
   * 获取使用统计
   */
  private getUsageStats(): any[] {
    try {
      const stats = databaseAPI.dbGet('command-usage-stats')
      return stats || []
    } catch (error) {
      console.error('[Commands] 获取使用统计失败:', error)
      return []
    }
  }

  /**
   * 获取系统应用列表，优先使用当前进程发布的部分扫描结果。
   *
   * @returns 运行时列表、有效的数据库缓存或修复性扫描结果。
   */
  public async getApps(): Promise<any[]> {
    console.log('[Commands] 收到获取应用列表请求')

    // 如果本地应用搜索被禁用，直接返回空列表
    if (!this.isLocalAppSearchEnabled) {
      console.log('[Commands] 本地应用搜索已关闭，返回空列表')
      return []
    }

    if (this.partialApps) {
      // 存在部分扫描结果时，关闭再开启本地搜索仍需补做一次后台 UWP 复核。
      if (process.platform === 'win32' && !this.uwpStartupCheckScheduled) {
        this.uwpStartupCheckScheduled = true
        void this.refreshUwpCache('startup')
      }
      this.notifyFirstAppsReady()
      return this.partialApps
    }

    // 尝试从数据库缓存读取
    try {
      const cachedApps = this.readPersistedApps()
      if (cachedApps) {
        if (cachedApps.length === 0 && !this.emptyCacheRepairScheduled) {
          // 空缓存可能是旧会话异常结果，当前进程安排一次后台修复扫描以找回关闭期间新装的应用。
          this.emptyCacheRepairScheduled = true
          void nextTurn().then(() => this.refreshAppsCache())
        } else if (process.platform === 'win32' && !this.uwpStartupCheckScheduled) {
          // 启动复核在缓存返回后运行；后续包变化继续由 AppWatcher 处理。
          this.uwpStartupCheckScheduled = true
          void this.refreshUwpCache('startup')
        }
        this.notifyFirstAppsReady()
        return cachedApps
      }
    } catch (error) {
      console.log('[Commands] 读取应用缓存失败，将进行扫描:', error)
    }

    // 缓存缺失、版本过旧或图标格式失效时执行一次修复性扫描。
    console.log('[Commands] 应用缓存不可用，开始扫描应用...')
    const { result, isLatest } = await this.runTrackedAppScan()
    // 让存储失效事件在来源交给 Worker 之前送达，使旧代次跳过发布。
    if (result.cacheUpdated) await nextTurn()
    this.notifyFirstAppsReady()
    return isLatest && !result.cacheUpdated
      ? result.apps
      : (this.getRuntimeCachedApps() ?? result.apps)
  }

  /**
   * 读取当前格式的持久化应用，不执行平台扫描或图标文件探测。
   * @returns 可直接显示的应用缓存；无有效缓存时返回 null。
   * @throws 存储读取失败时抛出。
   */
  public readPersistedApps(): any[] | null {
    const apps = databaseAPI.dbGet('cached-commands')
    if (
      !Array.isArray(apps) ||
      databaseAPI.dbGet(AppsAPI.APP_CACHE_VERSION_KEY) !== AppsAPI.APP_CACHE_VERSION
    ) {
      return null
    }

    // Linux 主题图标和 Windows 既有 PNG 资源仍是有效的本地 URL。
    const hasOldFormat = apps.some(
      ({ icon }) =>
        icon &&
        (typeof icon !== 'string' ||
          (!/^(ztools-icon:\/\/|data:|http)/.test(icon) &&
            !(
              process.platform === 'linux' &&
              (/^file:\/\//.test(icon) || /^file:.*\.(png|svg|xpm)$/i.test(icon))
            ) &&
            !(process.platform === 'win32' && icon.startsWith('file:') && icon.endsWith('.png'))))
    )
    return hasOldFormat ? null : apps
  }

  /**
   * 扫描当前用户的 UWP 应用并生成缓存命令。
   *
   * @param knownUwpPackageSnapshot 调用方已经读取的包注册快照。
   * @returns UWP 命令和可用的包注册快照。
   * @throws UWP 应用枚举失败时抛出。
   */
  private scanUwpApps(knownUwpPackageSnapshot?: string[]): UwpAppsScanResult {
    const uwpApps = UwpManager.getUwpApps()
    const apps: any[] = []
    const seenPaths = new Set<string>()

    // 同一包可能暴露重复注册项，按稳定的 AppUserModelID 去重。
    for (const uwpApp of uwpApps) {
      const uwpPath = `uwp:${uwpApp.appId}`
      const normalizedPath = uwpPath.toLowerCase()
      if (seenPaths.has(normalizedPath)) continue
      seenPaths.add(normalizedPath)
      apps.push({
        name: uwpApp.name,
        path: uwpPath,
        icon: toZToolsIconUrl(uwpApp.icon)
      })
    }

    let packageSnapshot = knownUwpPackageSnapshot
    if (!packageSnapshot) {
      try {
        // 快照失败不影响本次 UWP 列表使用，但不持久化快照以便后续重试。
        packageSnapshot = UwpManager.getPackageSnapshot()
      } catch (error) {
        console.error('[Commands] 保存 UWP 包注册快照失败:', error)
      }
    }

    console.log(`获取到 ${uwpApps.length} 个 UWP 应用，去重后 ${apps.length} 个`)
    return { apps, packageSnapshot }
  }

  /**
   * 写入应用缓存条目，将数据库结果中的失败交给调用方处理。
   * @param key 缓存键。
   * @param value 待持久化的缓存值。
   * @returns 无返回值。
   * @throws 数据库写入失败时抛出。
   */
  private writeAppCacheEntry(key: string, value: unknown): void {
    const result = databaseAPI.dbPut(key, value)
    if (!result?.ok) throw new Error(`${key}: ${result?.message || '写入失败'}`)
  }

  /**
   * 使用最新 UWP 条目替换缓存中的旧 UWP 条目并持久化。
   *
   * @param cachedApps 已确认版本有效的应用缓存。
   * @param knownUwpPackageSnapshot 调用方已经读取的包注册快照。
   * @returns 替换后仍需要检查图标的 UWP 条目。
   * @throws UWP 枚举或数据库写入失败时抛出。
   */
  private replaceCachedUwpApps(cachedApps: any[], knownUwpPackageSnapshot?: string[]): any[] {
    const uwpScan = this.scanUwpApps(knownUwpPackageSnapshot)

    // 只比较 UWP 内容，原生枚举顺序的变化不应触发目录重建。
    const oldUwpApps = cachedApps.filter(isUwpApp)
    const previous = new Map(oldUwpApps.map((app) => [app.path, app]))
    const changed =
      previous.size !== oldUwpApps.length ||
      previous.size !== uwpScan.apps.length ||
      uwpScan.apps.some((app) => !isDeepStrictEqual(previous.get(app.path), app))
    if (changed) {
      this.writeAppCacheEntry('cached-commands', [
        ...cachedApps.filter((app) => !isUwpApp(app)),
        ...uwpScan.apps
      ])
      if (this.partialApps) {
        this.partialApps = [...this.partialApps.filter((app) => !isUwpApp(app)), ...uwpScan.apps]
      }
      // 统一目录由 LMDB 变更驱动，旧设置页继续接收兼容通知。
      this.notifyRenderer('apps-changed')
    }

    // 应用列表写入成功后才推进用于检测包变化的快照。
    if (
      uwpScan.packageSnapshot &&
      hasUwpPackageSnapshotChanged(
        databaseAPI.dbGet(AppsAPI.UWP_PACKAGE_SNAPSHOT_KEY),
        uwpScan.packageSnapshot
      )
    ) {
      this.writeAppCacheEntry(AppsAPI.UWP_PACKAGE_SNAPSHOT_KEY, uwpScan.packageSnapshot)
    }
    return uwpScan.apps
  }

  /**
   * 获取当前有效的应用列表，优先返回部分扫描发布的运行时列表，否则回退到持久化缓存。
   * @returns 应用条目数组；尚无可用数据时返回 `null`。
   */
  private getRuntimeCachedApps(): any[] | null {
    if (this.partialApps) return this.partialApps
    const cachedApps = databaseAPI.dbGet('cached-commands')
    return Array.isArray(cachedApps) ? cachedApps : null
  }

  /**
   * 完整扫描时更新数据库，部分目录失败时合并运行时列表。
   *
   * @param generation 本次应用扫描的代次。
   * @returns 扫描结果和持久化缓存是否发生更新。
   */
  private async scanAndCacheApps(
    generation = this.appScanGeneration
  ): Promise<AppsCacheRefreshResult> {
    let fallbackApps: any[] = []
    if (this.partialApps !== undefined) {
      // 连续部分扫描时基于最新运行时列表回退，避免交替失败目录恢复成持久化旧版本。
      fallbackApps = this.partialApps
    } else {
      try {
        // 扫描失败时保留进入本次刷新前的最后一份完整缓存。
        const cachedApps = databaseAPI.dbGet('cached-commands')
        if (Array.isArray(cachedApps)) fallbackApps = cachedApps
      } catch (error) {
        console.error('[Commands] 读取扫描失败回退缓存失败:', error)
      }
    }

    const scanResult = await scanApplications()
    const apps = [...scanResult.apps]
    console.log(`扫描到 ${apps.length} 个本地应用`)

    if (!scanResult.complete) {
      console.error('[Commands] 本地应用扫描不完整，不覆盖现有缓存:', scanResult.errors)
      if (fallbackApps.length > 0 || this.partialApps !== undefined) {
        const { failedDirs, readableDirs } = scanResult
        // 区分“成功目录已被清空”与“所有目录均不可读”，仅在至少一个目录可读时更新运行时列表。
        const hasReadableDirs =
          typeof readableDirs === 'number' ? readableDirs > 0 : apps.length > 0
        if (!hasReadableDirs || !failedDirs?.length) {
          return { apps: fallbackApps, cacheUpdated: false }
        }

        // 成功扫描的记录优先，只从失败的目录恢复缓存应用。
        const byPath = new Map(apps.map((app) => [app.path, app]))
        for (const app of fallbackApps) {
          if (typeof app?.path !== 'string' || byPath.has(app.path)) continue
          const inFailedDir = failedDirs.some((dir) => {
            const relative = path.relative(dir, app.path)
            return (
              relative !== '..' &&
              !relative.startsWith(`..${path.sep}`) &&
              !path.isAbsolute(relative)
            )
          })
          if (inFailedDir) byPath.set(app.path, app)
        }
        return { apps: [...byPath.values()], cacheUpdated: false, partial: true }
      }

      // 首次启动或空缓存修复且部分目录成功时，允许发布运行时列表并保持数据库不写脏，待完整扫描再持久化。
      if (process.platform === 'win32') {
        try {
          const uwpScan = this.scanUwpApps()
          apps.push(...uwpScan.apps)
        } catch (error) {
          console.error('[Commands] 部分扫描后获取 UWP 应用失败:', error)
        }
      }
      return apps.length > 0
        ? { apps, cacheUpdated: false, partial: true }
        : { apps, cacheUpdated: false }
    }

    // 过时扫描不能枚举并覆盖较新代次已经发布的应用缓存。
    if (generation !== this.appScanGeneration) return { apps, cacheUpdated: false }

    let uwpPackageSnapshot: string[] | undefined
    let uwpScanSucceeded = false

    // Windows 平台：获取 UWP 应用并合并
    if (process.platform === 'win32') {
      try {
        const uwpScan = this.scanUwpApps()
        apps.push(...uwpScan.apps)
        uwpPackageSnapshot = uwpScan.packageSnapshot
        console.log(`合并 UWP 后共 ${apps.length} 个应用`)
        uwpScanSucceeded = true
      } catch (error) {
        console.error('[Commands] 获取 UWP 应用失败:', error)

        // 优先重新读取数据库最新的 UWP 列表，避免覆盖 Win32 扫描期间已落盘的新版 UWP 缓存。
        let latestUwpFallback = fallbackApps
        try {
          const latestCached = databaseAPI.dbGet('cached-commands')
          if (Array.isArray(latestCached)) latestUwpFallback = latestCached
        } catch {
          // 数据库读取失败时沿用扫描开始前的回退列表。
        }
        apps.push(...latestUwpFallback.filter(isUwpApp))
      }
    }

    // 注意：windowsScanner 已经在扫描时生成了 ztools-icon:// 协议 URL
    // 不需要再进行图标提取或文件转换，直接使用扫描结果即可

    // 应用列表写入成功后才更新版本和 UWP 快照，失败时避免报告刷新成功。
    try {
      this.writeAppCacheEntry('cached-commands', apps)
      this.writeAppCacheEntry(AppsAPI.APP_CACHE_VERSION_KEY, AppsAPI.APP_CACHE_VERSION)
      if (process.platform === 'win32' && uwpScanSucceeded && uwpPackageSnapshot) {
        this.writeAppCacheEntry(AppsAPI.UWP_PACKAGE_SNAPSHOT_KEY, uwpPackageSnapshot)
      }
      console.log('[Commands] 应用列表已缓存到数据库')
      return { apps, cacheUpdated: true }
    } catch (error) {
      console.error('[Commands] 缓存应用列表失败:', error)
      return { apps, cacheUpdated: false }
    }
  }

  /**
   * 分配扫描代次并执行应用扫描，仅当结果仍为最新代次时才发布运行时列表，防止并发扫描逆序覆盖。
   * @returns 扫描结果及本次扫描是否仍为最新代次。
   */
  private async runTrackedAppScan(): Promise<{
    result: AppsCacheRefreshResult
    isLatest: boolean
  }> {
    const generation = ++this.appScanGeneration
    const result = await this.scanAndCacheApps(generation)
    const isLatest = generation === this.appScanGeneration
    if (isLatest) {
      if (result.cacheUpdated) {
        // 完整结果已持久化，后续读取重新使用数据库缓存。
        this.partialApps = undefined
      } else if (result.partial) {
        // 发布合并结果，让本次运行中的索引和历史查询都能识别新发现或已删除的应用。
        this.partialApps = result.apps
      }
    }
    return { result, isLatest }
  }

  /**
   * 刷新应用结果，有可用的完整或部分扫描结果时更新指令索引。
   * @returns 刷新尝试结束后完成的 Promise。
   */
  public async refreshAppsCache(): Promise<void> {
    if (!this.isLocalAppSearchEnabled) {
      console.log('[Commands] 本地应用搜索已关闭，跳过刷新缓存')
      return
    }

    console.log('[Commands] 开始刷新应用缓存...')
    try {
      const { result, isLatest } = await this.runTrackedAppScan()
      if (!isLatest) return
      if (result.cacheUpdated) {
        // 完整结果已通过 LMDB 通知统一目录，仅补发兼容事件。
        this.notifyRenderer('apps-changed')
        console.log('[Commands] 应用缓存刷新成功')
      } else if (result.partial) {
        this.invalidateCommandsCache(true)
      } else {
        console.warn('[Commands] 应用缓存刷新未完成')
      }
    } catch (error) {
      console.error('[Commands] 刷新应用缓存失败:', error)
    }
  }

  /**
   * 仅刷新持久化缓存中的 UWP 应用，避免包事件触发 Win32 快捷方式扫描。
   *
   * @returns 刷新完成后的 Promise；缓存不可用或刷新失败时保留原缓存。
   */
  public async refreshUwpAppsCache(): Promise<void> {
    await this.refreshUwpCache('event')
  }

  /**
   * 在 PackageCatalog 订阅建立后复核包快照，关闭启动扫描与事件监听之间的竞态窗口。
   *
   * @returns 检查及必要刷新完成后的 Promise。
   */
  public async refreshAppsCacheIfUwpPackagesChanged(): Promise<void> {
    await this.refreshUwpCache('watcher')
  }

  /**
   * 合并更高优先级的待补跑 UWP 复核原因（event > watcher > startup）。
   * @param next 新到达的复核原因。
   * @returns 无返回值。
   */
  private enqueuePendingUwpReason(next: 'startup' | 'watcher' | 'event'): void {
    const rank: Record<'startup' | 'watcher' | 'event', number> = {
      startup: 1,
      watcher: 2,
      event: 3
    }
    if (!this.uwpPendingReason || rank[next] > rank[this.uwpPendingReason]) {
      this.uwpPendingReason = next
    }
  }

  /**
   * 在缓存响应之后核对 UWP 注册快照，按触发来源决定是否修复图标或重扫应用。
   * @param reason 启动缓存命中、监听注册后的补偿检查或实时包变化。
   * @returns 本次后台复核（含排队中的后续复核）全部完成后结束的 Promise。
   */
  private async refreshUwpCache(reason: 'startup' | 'watcher' | 'event'): Promise<void> {
    if (process.platform !== 'win32' || !this.isLocalAppSearchEnabled) return
    if (this.uwpCheck) {
      // 复核期间到达新的包事件、监听补偿或重新启用启动复核，记入待补跑队列并等待整条链完成。
      this.enqueuePendingUwpReason(reason)
      while (this.uwpCheck) {
        await this.uwpCheck
      }
      return
    }

    // 单一串行循环消费当前原因及期间排队的新原因，确保所有并发等待者都等到最后一次补跑结束才返回。
    let currentReason: 'startup' | 'watcher' | 'event' | null = reason
    this.uwpCheck = (async () => {
      while (currentReason) {
        const activeReason = currentReason
        currentReason = null
        await nextTurn()
        // 延后读取缓存，避免用任务排队前的数据覆盖期间完成的扫描结果。
        if (!this.isLocalAppSearchEnabled) break
        const cachedApps = this.readPersistedApps()
        if (cachedApps) {
          const generation = this.appScanGeneration

          let currentSnapshot: string[] | undefined
          try {
            currentSnapshot = UwpManager.getPackageSnapshot()
          } catch (error) {
            console.error('[Commands] 校验 UWP 包注册快照失败:', error)
          }
          const changed =
            currentSnapshot &&
            hasUwpPackageSnapshotChanged(
              databaseAPI.dbGet(AppsAPI.UWP_PACKAGE_SNAPSHOT_KEY),
              currentSnapshot
            )
          const snapshotKey = currentSnapshot && JSON.stringify([...currentSnapshot].sort())
          const shouldCheckIcons =
            activeReason === 'startup' &&
            (!snapshotKey || this.failedUwpIconSnapshot !== snapshotKey)
          if (
            activeReason === 'event' ||
            changed ||
            (shouldCheckIcons && (await hasStaleUwpIconCacheAsync(cachedApps)))
          ) {
            // 异步探测期间可能有完整扫描开始或落盘，过期结果不能覆盖当前列表。
            if (
              generation === this.appScanGeneration &&
              this.isLocalAppSearchEnabled &&
              isDeepStrictEqual(this.readPersistedApps(), cachedApps)
            ) {
              // 无法修复的图标在同一包版本内跳过；包变化后允许重新尝试。
              const uwpApps = this.replaceCachedUwpApps(cachedApps, currentSnapshot)
              this.failedUwpIconSnapshot =
                snapshotKey && (await hasStaleUwpIconCacheAsync(uwpApps)) ? snapshotKey : undefined
            }
          }
        }

        if (this.uwpPendingReason && this.isLocalAppSearchEnabled) {
          currentReason = this.uwpPendingReason
          this.uwpPendingReason = null
        }
      }
    })()
      .catch((error) => {
        console.error('[Commands] 后台刷新 UWP 应用失败:', error)
      })
      .finally(() => {
        this.uwpPendingReason = null
        this.uwpCheck = undefined
      })
    return this.uwpCheck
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
    const plugin = this.getPluginsFromDB().find((p: any) => p.path === appPath)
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
        this.mainWindow?.hide()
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
      if (!shouldKeepMainWindowHidden && !this.mainWindow?.isVisible()) {
        // 使用注入的回调（会跟随光标所在屏幕），降级到直接 show()
        if (this.showWindowCallback) {
          this.showWindowCallback()
        } else {
          this.mainWindow?.show()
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
    this.mainWindow?.hide()
  }

  /**
   * 启动应用或插件（统一接口）。
   * @param options 启动目标及可选的插件功能、参数和启动来源。
   * @returns 启动结果或底层启动器返回值。
   * @throws 底层应用或插件启动失败时抛出错误。
   */
  public async launch(options: {
    path: string
    type?: 'direct' | 'plugin' | 'builtin' | 'file'
    featureCode?: string
    param?: any
    name?: string // cmd 名称（用于历史记录显示）
    cmdType?: string // cmd 类型（用于判断是否添加历史记录）
    confirmDialog?: ConfirmDialogOptions // 确认对话框配置
    launchSource?: PluginLaunchSource
  }): Promise<any> {
    const { path: appPath, type, name, cmdType, confirmDialog, launchSource } = options
    const param = structuredClone(options.param || {})
    let { featureCode } = options
    this.launchParam = param || {}

    try {
      // 判断是插件还是直接启动
      if (type === 'plugin') {
        const disabled = databaseAPI.dbGet('disabled-plugins')
        const plugin = this.getPluginsFromDB().find((item) => item.path === appPath)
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
            ? (await import('../../core/superPanelManager')).default
            : null
          const hostWindow = superPanelManager?.getWindow() ?? null
          const result = await executeSystemCommand(
            featureCode || '',
            {
              mainWindow: this.mainWindow,
              pluginManager: this.pluginManager,
              isSuperPanelLaunch,
              hostWindow
            },
            param
          )
          if (result?.success !== false)
            await this.recordSuccessfulPluginLaunch(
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
          await this.recordSuccessfulPluginLaunch(appPath, featureCode || '', name, cmdType, param)
        return result
      } else if (type === 'file') {
        // 先收起搜索界面，再定位文件，避免等待资源管理器响应
        this.hideSearchUi()
        // 文件/文件夹类型：在文件管理器中定位
        console.log('[Commands] 在文件管理器中定位:', appPath)
        shell.showItemInFolder(appPath)

        // 添加到历史记录
        await this.addToHistory({ path: appPath, type: 'file', name, cmdType: 'text' })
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
        await this.addToHistory({ path: appPath, type: type || 'app', name, cmdType: 'text' })
        this.updateUsageStats({ path: appPath, type: 'app', name })

        if (!shouldHideBeforeLaunch) this.hideSearchUi()
      }
    } catch (error) {
      console.error('[Commands] 启动失败:', error)
      throw error
    }
  }

  /**
   * 以管理员身份启动应用（仅 Windows）
   */
  private launchAsAdmin(appPath: string, name?: string): void {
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
      this.addToHistory({ path: appPath, type: 'direct', name, cmdType: 'text' })

      // 隐藏当前插件视图（如果有）
      this.pluginManager?.hidePluginView()
      // 通知渲染进程应用已启动
      this.notifyRenderer('app-launched')
      this.mainWindow?.hide()
    } catch (error) {
      console.error('[Commands] 管理员启动失败:', error)
      throw error
    }
  }

  /**
   * 添加到历史记录
   */
  private async addToHistory(options: {
    path: string
    type?: 'app' | 'direct' | 'plugin' | 'builtin' | 'file'
    featureCode?: string
    param?: any
    name?: string // cmd 名称（用于历史记录显示）
    cmdType?: string // cmd 类型（用于判断是否添加历史记录）
  }): Promise<void> {
    try {
      const { path: appPath, type = 'app', featureCode, name: cmdName, cmdType } = options

      console.log('[Commands] 添加指令到历史记录:', cmdName, '类型:', cmdType || 'text')

      const now = Date.now()

      // 获取应用/插件信息
      let appInfo: any = null

      // 特殊指令和内置指令不需要查找应用信息，前端会处理显示
      if (appPath.startsWith('special:') || appPath.startsWith('builtin:')) {
        // 尝试从运行时或缓存的应用列表中获取完整信息（包括图标）
        const cachedApps = this.getRuntimeCachedApps()
        const cachedBuiltin = cachedApps?.find((a: any) => a.path === appPath)

        appInfo = {
          name: cmdName || appPath,
          path: appPath,
          icon: cachedBuiltin?.icon, // 从缓存中获取图标
          type: 'builtin',
          cmdType: cmdType || 'text'
        }
      } else if (type === 'plugin') {
        // 从插件列表中查找
        const dbPlugins = this.getPluginsFromDB()

        // 先从运行中的插件查找
        const plugin = dbPlugins.find((p: any) => p.path === appPath)

        if (plugin) {
          // 读取插件配置获取完整信息
          const pluginJsonPath = path.join(appPath, 'plugin.json')
          try {
            const pluginConfig = JSON.parse(await fs.readFile(pluginJsonPath, 'utf-8'))

            // 查找对应的 feature（从 plugin.json）
            let feature = pluginConfig.features?.find((f: any) => f.code === featureCode)

            // 如果在 plugin.json 中没找到，尝试从动态 features 中查找
            if (!feature) {
              const dynamicFeatures = pluginFeatureAPI.loadDynamicFeatures(plugin.name)
              feature = dynamicFeatures.find((f: any) => f.code === featureCode)
            }

            // 优先使用 feature 的 icon，如果没有则使用 plugin 的 logo
            let featureIcon = feature?.icon || plugin.logo || ''

            // 标准化 icon 路径（处理相对路径、base64、http等）
            if (featureIcon) {
              featureIcon = normalizeIconPath(featureIcon, appPath)
            }

            appInfo = {
              name: cmdName || pluginConfig.name, // 优先使用传入的 cmd 名称
              path: appPath,
              icon: featureIcon,
              type: 'plugin',
              featureCode: featureCode,
              pluginName: plugin.name, // 有效名（开发版含 __dev 后缀）
              pluginExplain: feature?.explain || '',
              cmdType: cmdType || 'text'
            }
          } catch (error) {
            console.error('[Commands] 读取插件配置失败:', error)
            return
          }
        }
      } else {
        // 优先从当前运行时应用列表查找，确保部分扫描新发现的应用也能正常记录历史。
        const cachedApps = this.getRuntimeCachedApps()
        const app = cachedApps?.find((a: any) => a.path === appPath)

        if (app) {
          appInfo = {
            name: cmdName || app.name, // 优先使用传入的 cmd 名称
            originalName: app.name,
            path: app.path,
            icon: app.icon,
            pinyin: app.pinyin,
            pinyinAbbr: app.pinyinAbbr,
            type: 'direct',
            subType: 'app',
            cmdType: cmdType || 'text'
          }
        } else {
          // 如果不是普通应用，尝试从系统设置中查找
          if (process.platform === 'win32') {
            const setting = systemSettingsAPI.findSetting(appPath, cmdName)

            if (setting) {
              appInfo = {
                name: cmdName || setting.name,
                path: setting.uri,
                icon: setting.icon,
                type: 'direct',
                subType: 'system-setting',
                settingUri: setting.uri,
                category: setting.category,
                confirmDialog: setting.confirmDialog
              }
            }
          }
        }

        // 如果仍未找到，尝试从本地启动项中查找
        if (!appInfo) {
          const localShortcuts = databaseAPI.dbGet('local-shortcuts')
          const shortcut = localShortcuts?.find((s: any) => s.path === appPath)
          if (shortcut) {
            appInfo = {
              name: cmdName || shortcut.alias || shortcut.name,
              path: shortcut.path,
              icon: shortcut.icon || '',
              type: 'direct',
              subType: 'local-shortcut',
              pinyin: shortcut.pinyin || '',
              pinyinAbbr: shortcut.pinyinAbbr || ''
            }
          }
        }
      }

      if (!appInfo) {
        console.warn('[Commands] 未找到应用信息，跳过添加历史记录:', appPath)
        return
      }

      // 读取历史记录
      const history: any[] = databaseAPI.dbGet('command-history') || []

      // 查找是否已存在（非插件类型需要同时匹配 name 和 path，支持同路径不同名应用）
      const historyMatchType =
        appInfo.type === 'direct' && appInfo.subType === 'app' ? 'app' : appInfo.type
      const existingIndex = findCommandIndex(
        history,
        appPath,
        historyMatchType,
        featureCode,
        appInfo.pluginName || appInfo.name
      )

      if (existingIndex >= 0) {
        // 已存在，更新使用时间和次数
        history[existingIndex].lastUsed = now
        history[existingIndex].useCount = (history[existingIndex].useCount || 0) + 1
        // 更新可能变化的信息（包括 path，确保开发/生产模式切换后路径同步）
        history[existingIndex].path = appInfo.path
        history[existingIndex].name = appInfo.name
        history[existingIndex].icon = appInfo.icon
        history[existingIndex].type = appInfo.type
        history[existingIndex].subType = appInfo.subType
        history[existingIndex].cmdType = appInfo.cmdType
        history[existingIndex].pluginName = appInfo.pluginName
        history[existingIndex].pluginExplain = appInfo.pluginExplain
        history[existingIndex].originalName = appInfo.originalName
      } else {
        // 新记录
        history.push({
          ...appInfo,
          lastUsed: now,
          useCount: 1
        })
      }

      // 按最近使用时间排序
      history.sort((a, b) => b.lastUsed - a.lastUsed)

      // 保存历史记录
      databaseAPI.dbPut('command-history', history)

      console.log('[Commands] 历史记录已更新:', appInfo.name)

      // 通知前端重新加载历史记录
      this.notifyRenderer('history-changed')
    } catch (error) {
      console.error('[Commands] 添加历史记录失败:', error)
    }
  }

  /**
   * 更新指令使用统计（独立于历史记录，用于匹配推荐排序）
   */
  private updateUsageStats(options: {
    path: string
    type?: 'app' | 'plugin'
    featureCode?: string
    name?: string
  }): void {
    try {
      const { path: cmdPath, type = 'app', featureCode, name: cmdName } = options

      console.log('[Commands] 更新指令使用统计:', cmdName || cmdPath)

      const now = Date.now()

      // 读取使用统计
      const stats: any[] = databaseAPI.dbGet('command-usage-stats') || []

      // 查找是否已存在（非插件类型需要同时匹配 name 和 path，支持同路径不同名应用）
      const existingIndex = findCommandIndex(stats, cmdPath, type, featureCode, cmdName || cmdPath)

      if (existingIndex >= 0) {
        // 已存在，更新使用时间和次数
        stats[existingIndex].lastUsed = now
        stats[existingIndex].useCount = (stats[existingIndex].useCount || 0) + 1
        console.log(`更新统计: ${cmdName || cmdPath}, 使用${stats[existingIndex].useCount}次`)
      } else {
        // 新记录
        stats.push({
          path: cmdPath,
          type,
          featureCode: featureCode || null,
          name: cmdName || cmdPath,
          lastUsed: now,
          useCount: 1
        })
        console.log(`新增统计: ${cmdName || cmdPath}, 使用1次`)
      }

      // 保存统计数据
      databaseAPI.dbPut('command-usage-stats', stats)

      console.log('[Commands] 使用统计已更新')
    } catch (error) {
      console.error('[Commands] 更新使用统计失败:', error)
    }
  }

  /**
   * 从数据库获取插件列表
   */
  private getPluginsFromDB(): any[] {
    try {
      const plugins = databaseAPI.dbGet('plugins')
      return plugins || []
    } catch (error) {
      console.error('[Commands] 从数据库获取插件列表失败:', error)
      return []
    }
  }

  /**
   * 获取插件的默认 featureCode（第一个非匹配 feature）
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

  /**
   * 从历史记录中删除
   */
  private removeFromHistory(appPath: string, featureCode?: string, name?: string): void {
    try {
      const originalHistory: any[] = databaseAPI.dbGet('command-history') || []

      const history = filterOutCommand(originalHistory, appPath, featureCode, name)

      databaseAPI.dbPut('command-history', history)
      console.log('[Commands] 已从历史记录删除:', appPath, featureCode)

      // 通知前端重新加载历史记录
      this.notifyRenderer('history-changed')
    } catch (error) {
      console.error('[Commands] 从历史记录删除失败:', error)
    }
  }

  /**
   * 固定应用
   */
  public pinApp(app: any): void {
    try {
      const pinnedApps: any[] = databaseAPI.dbGet('pinned-commands') || []

      const isDirectApp = app.type === 'direct' && app.subType === 'app'
      const persistedName = isDirectApp ? app.persistedName || app.name : undefined
      const matchName =
        app.type === 'plugin' ? app.pluginName || app.name : persistedName || app.name

      // 检查是否已固定（非插件类型需要同时匹配 name 和 path，支持同路径不同名应用）
      const exists = hasCommand(pinnedApps, app.path, app.featureCode, matchName)

      if (exists) {
        console.log('[Commands] 应用已固定:', app.path)
        return
      }

      // 添加到固定列表
      pinnedApps.push({
        name: persistedName || app.name,
        path: app.path,
        icon: app.icon,
        type: app.type,
        subType: app.subType,
        featureCode: app.featureCode,
        pluginExplain: app.pluginExplain,
        pinyin: app.pinyin,
        pinyinAbbr: app.pinyinAbbr,
        pluginName: app.pluginName,
        cmdType: app.cmdType,
        originalName: app.originalName,
        persistedName: app.persistedName
      })

      databaseAPI.dbPut('pinned-commands', pinnedApps)
      console.log('[Commands] 已固定应用:', app.name)

      // 通知前端重新加载固定列表
      this.notifyRenderer('pinned-changed')
    } catch (error) {
      console.error('[Commands] 固定应用失败:', error)
    }
  }

  /**
   * 取消固定
   */
  public unpinApp(appPath: string, featureCode?: string, name?: string): void {
    try {
      const originalPinnedApps: any[] = databaseAPI.dbGet('pinned-commands') || []

      const pinnedApps = filterOutCommand(originalPinnedApps, appPath, featureCode, name)

      databaseAPI.dbPut('pinned-commands', pinnedApps)
      console.log('[Commands] 已取消固定:', appPath, featureCode)

      // 通知前端重新加载固定列表
      this.notifyRenderer('pinned-changed')
    } catch (error) {
      console.error('[Commands] 取消固定失败:', error)
    }
  }

  /**
   * 更新固定列表顺序；当客户端仅展示轻量快照子集时，按身份合并保留尚未校准的持久化固定项，避免拖动丢数据。
   * @param newOrder 前端提交的新顺序列表。
   * @returns 无返回值。
   */
  private updatePinnedOrder(newOrder: any[]): void {
    try {
      // 清理数据，只保存必要字段
      const cleanData = newOrder.map((app) => {
        const isDirectApp = app.type === 'direct' && app.subType === 'app'
        return {
          name: isDirectApp ? app.persistedName || app.name : app.name,
          path: app.path,
          icon: app.icon,
          type: app.type,
          subType: app.subType,
          featureCode: app.featureCode,
          pluginExplain: app.pluginExplain,
          pinyin: app.pinyin,
          pinyinAbbr: app.pinyinAbbr,
          pluginName: app.pluginName,
          cmdType: app.cmdType,
          originalName: app.originalName,
          persistedName: app.persistedName
        }
      })

      // 合并持久化列表中尚未出现在当前子集里的固定项（例如轻量快照期间尚未扫描完的应用），防止排序误删。
      const existing: any[] = Array.isArray(databaseAPI.dbGet('pinned-commands'))
        ? databaseAPI.dbGet('pinned-commands')
        : []
      let mergedData = cleanData
      if (existing.length > 0) {
        const matchedCleanIndices = new Set<number>()
        const existingSlotHasMatch = existing.map((item) => {
          const matchType = item.type === 'direct' && item.subType === 'app' ? 'app' : item.type
          const idx = findCommandIndex(
            cleanData,
            item.path,
            matchType,
            item.featureCode,
            item.pluginName || item.name
          )
          if (idx >= 0) {
            matchedCleanIndices.add(idx)
            return true
          }
          return false
        })

        // 仅当持久化列表包含未出现在本次提交中的条目时执行保序槽位合并。
        if (existingSlotHasMatch.some((matched) => !matched)) {
          const orderedSubmitted = cleanData.filter((_, index) => matchedCleanIndices.has(index))
          const extraSubmitted = cleanData.filter((_, index) => !matchedCleanIndices.has(index))
          let cursor = 0
          mergedData = existing.map((item, slotIndex) =>
            existingSlotHasMatch[slotIndex] ? orderedSubmitted[cursor++] : item
          )
          if (extraSubmitted.length > 0) mergedData.push(...extraSubmitted)
        }
      }

      databaseAPI.dbPut('pinned-commands', mergedData)
      console.log('[Commands] 固定列表顺序已更新')

      // 通知前端重新加载固定列表
      this.notifyRenderer('pinned-changed')
    } catch (error) {
      console.error('[Commands] 更新固定列表顺序失败:', error)
    }
  }

  /**
   * 从数据库加载上次匹配状态
   */
  private loadLastMatchState(): void {
    try {
      const state = databaseAPI.dbGet('last-match-state')
      if (state) {
        this.lastMatchState = state
        console.log('[Commands] 加载上次匹配状态:', state)
      }
    } catch (error) {
      console.log('[Commands] 加载上次匹配状态失败:', error)
    }
  }

  /**
   * 保存上次匹配状态到数据库
   */
  private saveLastMatchState(): void {
    try {
      if (this.lastMatchState) {
        databaseAPI.dbPut('last-match-state', this.lastMatchState)
        console.log('[Commands] 保存上次匹配状态到数据库')
      }
    } catch (error) {
      console.error('[Commands] 保存上次匹配状态失败:', error)
    }
  }

  /**
   * 获取上次匹配状态
   */
  private getLastMatchState(): LastMatchState | null {
    return this.lastMatchState
  }

  /**
   * 恢复上次匹配
   */
  private restoreLastMatch(): LastMatchState | null {
    return this.lastMatchState
  }

  /**
   * 在启动编排成功后记录使用与恢复状态，失败启动不污染用户排序。
   * @param appPath 插件路径
   * @param featureCode 实际功能代码
   * @param name 显示名称
   * @param cmdType 原始匹配类型
   * @param param 本次启动快照
   * @returns 持久化结束的 Promise
   */
  private async recordSuccessfulPluginLaunch(
    appPath: string,
    featureCode: string,
    name: string | undefined,
    cmdType: string | undefined,
    param: any
  ): Promise<void> {
    const type = 'plugin'
    // 更新指令使用统计（所有指令都统计，用于匹配推荐排序）
    this.updateUsageStats({ path: appPath, type, featureCode, name })

    // 判断命令类型并决定是否添加历史记录
    if (cmdType === 'window') {
      // window 类型：不记录历史，不保存状态（仅用于窗口匹配）
      console.log('[Commands] window 类型命令，跳过历史记录')
    } else if (['img', 'over', 'files', 'regex'].includes(cmdType || '')) {
      // 匹配指令：保存状态并添加"上次匹配"到历史记录
      // 从param中提取完整的输入状态
      const inputState = param?.inputState || {}

      if (param?.inputState) {
        // 保存上次匹配状态（内存+数据库）
        this.lastMatchState = {
          searchQuery: inputState.searchQuery || '',
          pastedImage: inputState.pastedImage || null,
          pastedFiles: inputState.pastedFiles || null,
          pastedText: inputState.pastedText || null,
          timestamp: Date.now()
        }
        console.log('[Commands] 保存上次匹配状态:', this.lastMatchState)
        // 持久化到数据库
        this.saveLastMatchState()

        // 先删除历史记录中旧的"上次匹配"
        this.removeFromHistory('special:last-match')

        // 将"上次匹配"作为普通指令加入历史记录
        await this.addToHistory({
          path: 'special:last-match',
          type: 'plugin',
          name: '上次匹配',
          cmdType: 'text'
        })
      }
    } else {
      // 非匹配指令，正常添加到历史记录
      await this.addToHistory({ path: appPath, type, featureCode, param, name, cmdType })
    }
  }

  /**
   * 为 AllCommands 和设置页提供统一目录的兼容返回结构。
   * @returns 原始指令、匹配规则与插件列表，不包含内部搜索索引字段
   */
  public async getCommands(): Promise<{
    commands: any[]
    regexCommands: any[]
    plugins: any[]
  }> {
    if (!this.catalogProvider) return { commands: [], regexCommands: [], plugins: [] }
    const catalog = await this.catalogProvider()
    return {
      commands: catalog.canonical.filter((command) => !command.matchCmd),
      regexCommands: catalog.canonical.filter((command) => !!command.matchCmd),
      plugins: catalog.plugins
    }
  }
}

export default new AppsAPI()
