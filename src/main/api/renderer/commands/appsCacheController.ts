import { setImmediate as nextTurn } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import path from 'path'
import { toZToolsIconUrl } from '../../../common/iconUtils'
import { scanApplications } from '../../../core/commandScanner'
import {
  hasStaleUwpIconCacheAsync,
  hasUwpPackageSnapshotChanged
} from '../../../core/commandScanner/uwpCache'
import { UwpManager } from '../../../core/native'
import databaseAPI from '../../shared/database'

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

interface AppsCacheEvents {
  notifyChanged(): void
  invalidate(): void
}

/** 管理平台应用扫描、持久化缓存和进程内的部分扫描结果。 */
export class AppsCacheController {
  // v7: macOS 收录 WrappedBundle 的默认名称和本地化名称作为搜索别名。
  // v6: Linux 支持 .desktop 符号链接（Flatpak 导出）并按 XDG 数据目录查找图标。
  // v5: Windows Start Menu 整体递归、桌面仅扫描顶层，并废弃可能仅含 UWP 的旧缓存。
  private static readonly APP_CACHE_VERSION = 7
  private static readonly APP_CACHE_VERSION_KEY = 'cached-commands-version'
  private static readonly UWP_PACKAGE_SNAPSHOT_KEY = 'cached-uwp-package-snapshot'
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

  /**
   * 绑定应用扫描完成后可用的目录和渲染通知。
   * @param events 应用列表变化时发出的通知和目录失效操作。
   * @returns 应用缓存控制器。
   */
  constructor(private readonly events: AppsCacheEvents) {}

  /**
   * 设置首批应用可用时执行的一次性回调。
   * @param callback 收到首批应用列表后执行的函数。
   * @returns 无返回值。
   */
  public setAfterFirstAppsReadyCallback(callback: () => void): void {
    this.afterFirstAppsReadyCallback = callback
  }

  /**
   * 将首批应用列表就绪通知安排到后续事件循环。
   * @returns 无返回值。
   */
  private notifyFirstAppsReady(): void {
    if (this.hasNotifiedFirstAppsReady || !this.afterFirstAppsReadyCallback) {
      return
    }

    // 在安排回调前标记已通知，并发读取应用列表时只安排一次。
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
   * 设置本地应用搜索开启状态；从关闭重新开启时复位 UWP 启动复核状态，避免漏掉关闭期间的包变化。
   * @param enabled 是否开启本地应用搜索。
   * @returns 无返回值。
   */
  public setLocalAppSearch(enabled: boolean): void {
    // 保留切换前的状态来区分首次启用和持续启用。
    const wasEnabled = this.isLocalAppSearchEnabled
    this.isLocalAppSearchEnabled = enabled
    if (!wasEnabled && enabled) {
      // 关闭期间忽略了包变化事件，重新启用后允许下一次读取缓存时补做一次后台 UWP 复核。
      this.uwpStartupCheckScheduled = false
    }
    this.events.invalidate()
    console.log('[Commands] 本地应用搜索已' + (enabled ? '开启' : '关闭'))
  }

  /**
   * 读取持久化的本地应用搜索开关。
   * @returns 无返回值。
   */
  public loadLocalAppSearchSetting(): void {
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
      databaseAPI.dbGet(AppsCacheController.APP_CACHE_VERSION_KEY) !==
        AppsCacheController.APP_CACHE_VERSION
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
      this.events.notifyChanged()
    }

    // 应用列表写入成功后才推进用于检测包变化的快照。
    if (
      uwpScan.packageSnapshot &&
      hasUwpPackageSnapshotChanged(
        databaseAPI.dbGet(AppsCacheController.UWP_PACKAGE_SNAPSHOT_KEY),
        uwpScan.packageSnapshot
      )
    ) {
      this.writeAppCacheEntry(AppsCacheController.UWP_PACKAGE_SNAPSHOT_KEY, uwpScan.packageSnapshot)
    }
    return uwpScan.apps
  }

  /**
   * 获取当前有效的应用列表，优先返回部分扫描发布的运行时列表，否则回退到持久化缓存。
   * @returns 应用条目数组；尚无可用数据时返回 `null`。
   */
  public getRuntimeCachedApps(): any[] | null {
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
      this.writeAppCacheEntry(
        AppsCacheController.APP_CACHE_VERSION_KEY,
        AppsCacheController.APP_CACHE_VERSION
      )
      if (process.platform === 'win32' && uwpScanSucceeded && uwpPackageSnapshot) {
        this.writeAppCacheEntry(AppsCacheController.UWP_PACKAGE_SNAPSHOT_KEY, uwpPackageSnapshot)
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
        this.events.notifyChanged()
        console.log('[Commands] 应用缓存刷新成功')
      } else if (result.partial) {
        this.events.invalidate()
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
              databaseAPI.dbGet(AppsCacheController.UWP_PACKAGE_SNAPSHOT_KEY),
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
}
