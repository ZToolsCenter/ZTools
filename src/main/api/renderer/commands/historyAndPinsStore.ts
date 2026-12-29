import { promises as fs } from 'fs'
import path from 'path'
import { normalizeIconPath } from '../../../common/iconUtils'
import { repairWindowsRecords } from '../../../core/commands/windowsCommandCompat'
import { pluginFeatureAPI } from '../../plugin/feature'
import databaseAPI from '../../shared/database'
import { systemSettingsAPI } from '../systemSettings'
import { findCommandIndex, filterOutCommand, hasCommand } from '../commandMatchers'
import { getPluginsFromDB } from './installedPlugins'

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

type HistoryNotification = 'history-changed' | 'pinned-changed'

/** 持久化最近使用、固定项、使用统计和上次匹配的输入状态。 */
export class HistoryAndPinsStore {
  private lastMatchState: LastMatchState | null = null

  /**
   * 绑定用于解析当前应用条目和发布存储变更的入口。
   * @param getRuntimeCachedApps 读取当前进程或持久化缓存中的应用列表。
   * @param notifyRenderer 历史或固定项变化后的渲染通知。
   * @returns 历史记录与固定项存储。
   */
  constructor(
    private readonly getRuntimeCachedApps: () => any[] | null,
    private readonly notifyRenderer: (channel: HistoryNotification) => void
  ) {}

  /**
   * 读取用于推荐排序的指令使用统计。
   * @returns 已保存的使用统计。
   */
  public getUsageStats(): any[] {
    try {
      // 未保存过使用统计时以空列表响应渲染端。
      const stats = databaseAPI.dbGet('command-usage-stats')
      return stats || []
    } catch (error) {
      console.error('[Commands] 获取使用统计失败:', error)
      return []
    }
  }

  /**
   * 查询启动目标的显示信息并写入最近使用记录。
   * @param options 启动路径、指令身份和用于还原的可选参数。
   * @returns 历史记录写入或跳过后结束的 Promise。
   */
  public async addToHistory(options: {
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
        const dbPlugins = getPluginsFromDB()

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
      const storedHistory: any[] = databaseAPI.dbGet('command-history') || []
      const history = process.platform === 'win32' ? storedHistory.filter(Boolean) : storedHistory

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
   * 更新推荐排序所需的指令使用次数与时间。
   * @param options 指令路径、类型、功能代码与显示名称。
   * @returns 无返回值。
   */
  public updateUsageStats(options: {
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
   * 删除指定指令的最近使用记录。
   * @param appPath 应用或插件路径。
   * @param featureCode 可选的插件功能代码。
   * @param name 用于区分同路径指令的可选名称。
   * @returns 无返回值。
   */
  public removeFromHistory(appPath: string, featureCode?: string, name?: string): void {
    try {
      const originalHistory: any[] = databaseAPI.dbGet('command-history') || []

      // 按指令身份过滤，保留具有相同路径的其它指令。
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
   * 按指令身份保存固定项。
   * @param app 待固定的应用或插件指令。
   * @returns 无返回值。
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

      // 同功能的旧语言入口可能已被禁用而从首页隐藏，重新固定时在原位置替换。
      const replaceIndex =
        exists &&
        process.platform === 'win32' &&
        app.pluginName === 'system' &&
        app.featureCode === 'empty-recycle-bin'
          ? pinnedApps.findIndex(
              (item) =>
                item?.type === 'plugin' &&
                item.pluginName === app.pluginName &&
                item.featureCode === app.featureCode &&
                item.name !== app.name
            )
          : -1
      if (exists && replaceIndex === -1) {
        console.log('[Commands] 应用已固定:', app.path)
        return
      }

      // 添加到固定列表
      pinnedApps[replaceIndex === -1 ? pinnedApps.length : replaceIndex] = {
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
      }

      databaseAPI.dbPut('pinned-commands', pinnedApps)
      console.log('[Commands] 已固定应用:', app.name)

      // 通知前端重新加载固定列表
      this.notifyRenderer('pinned-changed')
    } catch (error) {
      console.error('[Commands] 固定应用失败:', error)
    }
  }

  /**
   * 移除与指令身份匹配的固定项。
   * @param appPath 应用或插件路径。
   * @param featureCode 可选的插件功能代码。
   * @param name 用于区分同路径指令的可选名称。
   * @returns 无返回值。
   */
  public unpinApp(appPath: string, featureCode?: string, name?: string): void {
    try {
      const originalPinnedApps: any[] = databaseAPI.dbGet('pinned-commands') || []

      // 只删除与所选身份匹配的固定项。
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
  public updatePinnedOrder(newOrder: any[]): void {
    try {
      // 清理数据，只保存必要字段
      const cleanData = repairWindowsRecords(newOrder, [], false).map((app) => {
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
      const stored = databaseAPI.dbGet('pinned-commands')
      const existing = Array.isArray(stored) ? repairWindowsRecords(stored, [], false) : []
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
            item.pluginName || item.name,
            process.platform === 'win32' ? matchedCleanIndices : undefined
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
   * 从数据库恢复上次匹配的输入状态。
   * @returns 无返回值。
   */
  public loadLastMatchState(): void {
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
   * 持久化上次匹配的输入状态。
   * @returns 无返回值。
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
   * 读取上次匹配的输入状态。
   * @returns 输入状态，没有历史匹配时为 null。
   */
  public getLastMatchState(): LastMatchState | null {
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
  public async recordSuccessfulPluginLaunch(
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
}
