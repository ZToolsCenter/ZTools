import { MainWindowClient, type MainWindowSource } from '../../common/mainWindowClient'
import { app, ipcMain, shell, type BrowserWindow } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { pinyin as getPinyin } from 'pinyin-pro'
import databaseAPI from '../shared/database'
import { openDialog } from '../../utils/windowUtils'
import { launchApp } from '../../core/commandLauncher'
import { toZToolsIconUrl } from '../../common/iconUtils'
import {
  isScanScopeRootReachable,
  planScanExpansion,
  resolveLocalShortcutType,
  toLocalPathKey,
  type LocalScanChild,
  type LocalShortcutItemType,
  type ScanScopePlanInput,
  type ScanScopeReadError,
  type ScanScopeReadStatus
} from '../../core/localShortcutScan'
import { scanScopeCache } from '../../core/scanScopeCache'

/**
 * 本地启动项类型
 */
export interface LocalShortcut {
  id: string // 唯一标识
  name: string // 显示名称（文件名）
  alias?: string // 别名（用户自定义，优先用于搜索和显示）
  path: string // 完整路径
  type: LocalShortcutItemType // 类型，扫描范围只登记目录本身
  icon?: string // 图标路径（可选）
  keywords?: string[] // 搜索关键词
  pinyin?: string // 拼音（基于 alias || name）
  pinyinAbbr?: string // 拼音首字母（基于 alias || name）
  addedAt: number // 添加时间戳
}

/** 设置页展示的本地启动项，扫描范围附带收录数量与读取状态。 */
export interface LocalShortcutWithScanCount extends LocalShortcut {
  /** 实际收录到指令目录的一级子项数量 */
  scanCount?: number
  /** 目录中可读的一级子项总数（已过滤噪声） */
  scanTotal?: number
  /** 读取状态，failed 表示暂时不可读 */
  scanStatus?: ScanScopeReadStatus
  /** 是否因上限被截断 */
  scanTruncated?: boolean
}

/** 单个扫描范围的收录明细，供目录展开与设置页计数共用。 */
interface ScanScopeExpansionInfo {
  /** 目录中可读的子项总数 */
  total: number
  /** 实际收录的子项数量 */
  included: number
  /** 读取状态 */
  status: ScanScopeReadStatus
  /** 读取失败原因 */
  error?: ScanScopeReadError
  /** 是否发生截断 */
  truncated: boolean
}

const LOCAL_SHORTCUTS_KEY = 'local-shortcuts'

/**
 * 本地启动 API - 主程序专用
 */
export class LocalShortcutsAPI extends MainWindowClient {
  private commandsCacheInvalidator: (() => void) | null = null
  // 已挂上显示事件的宿主窗口，窗口被休眠回收后会重新绑定。
  private showHookWindow: BrowserWindow | null = null

  /**
   * 绑定主窗口来源，初始化本模块的宿主服务。
   * @param mainWindow 主窗口实例或当前宿主提供器。
   * @returns 无返回值。
   */
  public init(mainWindow: MainWindowSource): void {
    this.mainWindow = mainWindow
    // 目录变化后的重建通知复用既有指令缓存失效通道。
    scanScopeCache.setInvalidator(() => this.commandsCacheInvalidator?.())
    this.bindHostWindow()
    this.setupIPC()
  }

  /**
   * 主窗口重建后重新绑定显示事件，确保唤出窗口仍会校验扫描范围。
   * @returns 无返回值。
   */
  public bindHostWindow(): void {
    // 休眠会销毁窗口，残留引用必须先清掉。
    if (this.showHookWindow?.isDestroyed()) this.showHookWindow = null
    const host = this.mainWindow
    if (!host || host.isDestroyed() || host === this.showHookWindow) return
    this.showHookWindow = host
    // 校验只做后台派发，不进入窗口唤出路径。
    host.on('show', () => this.scheduleScanScopeVerification())
    console.log('[LocalShortcut] 已绑定主窗口显示事件，扫描范围随窗口唤出校验')
  }

  /**
   * 设置本地启动项变化时使用的命令缓存失效回调。
   * @param invalidator 命令缓存失效函数
   * @returns 无返回值
   */
  public setCommandsCacheInvalidator(invalidator: () => void): void {
    this.commandsCacheInvalidator = invalidator
  }

  /**
   * 通知渲染进程本地启动项已变化，并使指令缓存失效。
   * 使指令缓存失效后，快捷键设置页重新获取 getCommands 时才能拿到最新的本地启动项。
   * @returns 无返回值
   */
  private notifyShortcutsChanged(): void {
    this.mainWindow?.webContents.send('local-shortcuts-changed')
    this.commandsCacheInvalidator?.()
  }

  private setupIPC(): void {
    ipcMain.handle('local-shortcuts:get-all', () => this.getShortcutsWithScanCount())
    ipcMain.handle('local-shortcuts:add', (_event, type: 'file' | 'folder' | 'scan') =>
      this.addShortcut(type)
    )
    ipcMain.handle('local-shortcuts:add-by-path', (_event, filePath: string) =>
      this.addShortcutByPath(filePath)
    )
    ipcMain.handle('local-shortcuts:delete', (_event, id: string) => this.deleteShortcut(id))
    ipcMain.handle('local-shortcuts:delete-when-not-exist', (_event) =>
      this.deleteNotExistShortcut()
    )
    ipcMain.handle('local-shortcuts:open', (_event, shortcutPath: string) =>
      this.openShortcut(shortcutPath)
    )
    ipcMain.handle('local-shortcuts:update-alias', (_event, id: string, alias: string) =>
      this.updateAlias(id, alias)
    )
    ipcMain.handle('local-shortcuts:rescan', (_event, id: string) => this.rescanScanScope(id))
    ipcMain.handle('local-shortcuts:verify-scan-scopes', () => {
      // 设置页进入本地启动页时触发，同样只做后台派发。
      this.scheduleScanScopeVerification()
      return { success: true }
    })
  }

  /**
   * 在后台校验所有扫描范围的签名，不阻塞调用方。
   * @returns 无返回值。
   */
  private scheduleScanScopeVerification(): void {
    // 设置页每次进入都会调用，顺带补挂窗口重建后的显示事件。
    this.bindHostWindow()
    const scopePaths = this.getAllShortcuts()
      .filter((shortcut) => shortcut.type === 'scan')
      .map((shortcut) => shortcut.path)
    if (!scopePaths.length) return
    // setImmediate 派发，确保校验不进入窗口显示与页面渲染的关键路径。
    setImmediate(() => {
      void scanScopeCache.verifyAll(scopePaths).catch((error) => {
        console.warn('[LocalShortcut] 校验扫描范围失败:', error)
      })
    })
  }

  /**
   * 手动重新扫描单个扫描范围，校验后强制失效。
   * @param id 扫描范围条目 ID。
   * @returns 重新扫描结果与当前状态。
   */
  private async rescanScanScope(
    id: string
  ): Promise<{ success: boolean; scanStatus?: ScanScopeReadStatus; error?: string }> {
    const shortcut = this.getAllShortcuts().find((item) => item.id === id)
    if (!shortcut || shortcut.type !== 'scan') {
      return { success: false, error: '未找到该扫描范围' }
    }
    try {
      const result = await scanScopeCache.rescan(shortcut.path)
      // 未读取过的 unknown 状态对上层等价于不可读。
      return { success: true, scanStatus: result.status === 'ok' ? 'ok' : 'failed' }
    } catch (error) {
      console.error('[LocalShortcut] 重新扫描失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 获取所有本地启动项
   */
  public getAllShortcuts(): LocalShortcut[] {
    try {
      const shortcuts = databaseAPI.dbGet(LOCAL_SHORTCUTS_KEY)
      return shortcuts || []
    } catch (error) {
      console.error('[LocalShortcut] 获取本地启动项失败:', error)
      return []
    }
  }

  /**
   * 持久化本地启动项列表，写入失败时阻止后续的变更通知。
   * @param shortcuts 待保存的启动项列表。
   * @returns 无返回值。
   * @throws 数据库写入失败时抛出。
   */
  private saveShortcuts(shortcuts: LocalShortcut[]): void {
    const result = databaseAPI.dbPut(LOCAL_SHORTCUTS_KEY, shortcuts)
    if (!result?.ok) throw new Error(result?.message || '保存本地启动项失败')
  }

  /**
   * 展开所有扫描范围，先做去重再应用单范围与全局预算限制。
   * 范围之间并发读取并共享总预算，单个范围异常只影响自身。
   * @param shortcuts 当前全部本地启动项。
   * @returns 每个扫描范围的收录明细，以及去重限额后的子项。
   */
  private async buildScanExpansion(shortcuts: LocalShortcut[]): Promise<{
    scopes: Map<string, ScanScopeExpansionInfo>
    children: Array<{ parent: LocalShortcut; child: LocalScanChild }>
  }> {
    const scanShortcuts = shortcuts.filter(
      (shortcut) => shortcut?.type === 'scan' && typeof shortcut.path === 'string'
    )
    if (!scanShortcuts.length) return { scopes: new Map(), children: [] }

    // 并发读取并共享总预算，避免多范围串行把首屏与首次搜索拖成 范围数 × 超时。
    const views = await scanScopeCache.ensureMany(scanShortcuts.map((shortcut) => shortcut.path))
    const inputs: ScanScopePlanInput[] = scanShortcuts.map((shortcut) => ({
      scopePath: shortcut.path,
      children: views.get(toLocalPathKey(shortcut.path))?.snapshot?.children ?? []
    }))

    // 显式条目优先且不占预算，多范围按登记顺序消耗全局预算。
    const plan = planScanExpansion(
      shortcuts.map((shortcut) => shortcut.path),
      inputs
    )
    const parents = new Map(
      scanShortcuts.map((shortcut) => [toLocalPathKey(shortcut.path), shortcut])
    )
    const scopes = new Map<string, ScanScopeExpansionInfo>()
    const children: Array<{ parent: LocalShortcut; child: LocalScanChild }> = []
    for (const entry of plan) {
      const key = toLocalPathKey(entry.scopePath)
      const parent = parents.get(key)
      // 计划里可能跳过脏路径，按路径取父条目而不是按下标。
      if (!parent) continue
      const view = views.get(key)
      for (const child of entry.children) children.push({ parent, child })
      scopes.set(key, {
        total: entry.total,
        included: entry.children.length,
        status: view?.status === 'ok' ? 'ok' : 'failed',
        error: view?.error,
        truncated: entry.truncated
      })
    }
    return { scopes, children }
  }

  /**
   * 获取所有本地启动项，并为扫描范围补充收录数量与读取状态。
   * @returns 设置页展示用的启动项列表。
   */
  public async getShortcutsWithScanCount(): Promise<LocalShortcutWithScanCount[]> {
    // 目录重建是窗口唤醒后的必经路径，一并补挂显示事件。
    this.bindHostWindow()
    const shortcuts = this.getAllShortcuts()
    const expansion = await this.buildScanExpansion(shortcuts)
    return shortcuts.map((shortcut): LocalShortcutWithScanCount => {
      if (shortcut.type !== 'scan') return shortcut
      const info = expansion.scopes.get(toLocalPathKey(shortcut.path))
      return {
        ...shortcut,
        scanCount: info?.included ?? 0,
        scanTotal: info?.total ?? 0,
        scanStatus: info?.status ?? 'failed',
        scanTruncated: info?.truncated ?? false
      }
    })
  }

  /**
   * 返回指令目录使用的本地启动项，扫描范围展开为一级子项。
   * @returns 原始启动项与扫描范围一级子项组成的列表。
   */
  public async getCatalogShortcuts(): Promise<LocalShortcut[]> {
    // 目录重建是窗口唤醒后的必经路径，一并补挂显示事件。
    this.bindHostWindow()
    const shortcuts = this.getAllShortcuts()
    const expansion = await this.buildScanExpansion(shortcuts)
    const result: LocalShortcut[] = [...shortcuts]
    for (const { parent, child } of expansion.children) {
      result.push({
        id: `${parent.id}-scan-${toLocalPathKey(child.path)}`,
        name: child.name,
        path: child.path,
        type: child.type,
        // 图标按需通过图标协议解析，避免为整个目录批量抽取系统图标。
        icon: toZToolsIconUrl(child.path),
        keywords: [child.name],
        addedAt: parent.addedAt
      })
    }
    return result
  }

  /**
   * 提取本地启动项图标。
   * @param targetPath 需要提取图标的完整路径。
   * @param itemType 已判定的启动项类型。
   * @returns 图标地址，提取失败时返回 undefined。
   */
  private async resolveIcon(
    targetPath: string,
    itemType: Exclude<LocalShortcutItemType, 'scan'>
  ): Promise<string | undefined> {
    // 应用与 Windows 文件夹使用 ztools-icon:// 协议按需解析系统图标。
    if (itemType === 'app' || (itemType === 'folder' && process.platform === 'win32')) {
      return toZToolsIconUrl(targetPath)
    }
    // 其他情况（macOS 文件夹、普通文件）使用 app.getFileIcon 获取系统图标。
    try {
      const iconData = await app.getFileIcon(targetPath, { size: 'normal' })
      return iconData.toDataURL()
    } catch (error) {
      console.warn('[LocalShortcut] 获取文件图标失败:', error)
      return undefined
    }
  }

  /**
   * 按路径构造可持久化的本地启动项。
   * @param targetPath 选择的完整路径。
   * @param itemType 启动项类型。
   * @param icon 已解析的图标地址。
   * @returns 待写入数据库的启动项。
   */
  private createShortcut(
    targetPath: string,
    itemType: LocalShortcutItemType,
    icon?: string
  ): LocalShortcut {
    // 去掉后缀名，保持搜索名称与原有本地启动项一致。
    const fileName = path.parse(path.basename(targetPath)).name
    // 生成拼音，供主搜索与设置页共用同一套读音索引。
    const pinyinFull = getPinyin(fileName, { toneType: 'none', type: 'array' }).join('')
    const pinyinAbbr = getPinyin(fileName, { pattern: 'first', toneType: 'none' })
      .split(' ')
      .join('')
    return {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      name: fileName,
      path: targetPath,
      type: itemType,
      icon,
      keywords: [fileName],
      pinyin: pinyinFull,
      pinyinAbbr,
      addedAt: Date.now()
    }
  }

  /**
   * 追加本地启动项并持久化。
   * @param shortcut 待写入的启动项。
   * @returns 添加结果或失败原因。
   * @throws 数据库写入失败时抛出。
   */
  private appendShortcut(shortcut: LocalShortcut): { success: boolean; error?: string } {
    // 读取现有列表，规范化路径后判断重复。
    const shortcuts = this.getAllShortcuts()
    const pathKey = toLocalPathKey(shortcut.path)
    const exists = shortcuts.some((item) => toLocalPathKey(item.path) === pathKey)
    if (exists) return { success: false, error: '该项目已存在' }

    shortcuts.push(shortcut)

    // 持久化成功后才通知指令列表刷新。
    this.saveShortcuts(shortcuts)

    console.log('[LocalShortcut] 添加本地启动项成功:', shortcut.name)

    // 通知渲染进程刷新本地启动项
    this.notifyShortcutsChanged()

    return { success: true }
  }

  /**
   * 通过文件选择对话框添加本地启动项。
   * @param type 可选项目的类型，扫描范围只选择目录。
   * @returns 添加结果或失败原因。
   */
  private async addShortcut(
    type: 'file' | 'folder' | 'scan'
  ): Promise<{ success: boolean; error?: string }> {
    try {
      // 扫描范围与文件夹一样只接受目录选择
      const properties: Array<'openFile' | 'openDirectory'> =
        type === 'file' ? ['openFile'] : ['openDirectory']
      // 打开文件选择对话框，扫描范围沿用文件夹选择器标题
      const result = await openDialog(
        this.mainWindow,
        {
          title: type === 'file' ? '选择文件或应用' : '选择文件夹',
          properties
        },
        '用户取消选择'
      )
      if (!result.success) {
        return result
      }
      const selectedPath = result.data!.filePaths[0]

      // 获取文件信息
      const stats = await fs.stat(selectedPath)
      // 扫描范围直接登记目录本身，子项在读取目录时实时展开
      const itemType: LocalShortcutItemType =
        type === 'scan' ? 'scan' : resolveLocalShortcutType(selectedPath, stats.isDirectory())
      // 扫描范围使用设置页统一的扫描标识，不写入文件夹图标
      const icon = itemType === 'scan' ? undefined : await this.resolveIcon(selectedPath, itemType)

      return this.appendShortcut(this.createShortcut(selectedPath, itemType, icon))
    } catch (error) {
      console.error('[LocalShortcut] 添加本地启动项失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 通过文件路径添加本地启动项。
   * @param selectedPath 选择的文件、文件夹或应用路径。
   * @returns 添加结果或失败原因。
   */
  private async addShortcutByPath(
    selectedPath: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      // 获取文件信息
      const stats = await fs.stat(selectedPath)
      // 类型由路径本身决定，拖拽添加不支持扫描范围
      const itemType = resolveLocalShortcutType(selectedPath, stats.isDirectory())
      const icon = await this.resolveIcon(selectedPath, itemType)

      return this.appendShortcut(this.createShortcut(selectedPath, itemType, icon))
    } catch (error) {
      console.error('[LocalShortcut] 添加本地启动项失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 删除指定本地启动项。
   * @param id 待删除的启动项 ID。
   * @returns 删除结果或失败原因。
   */
  private async deleteShortcut(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      const shortcuts = this.getAllShortcuts()
      const removed = shortcuts.find((s) => s.id === id)
      const filtered = shortcuts.filter((s) => s.id !== id)

      if (filtered.length === shortcuts.length) {
        return { success: false, error: '未找到该项目' }
      }

      // 持久化成功后才通知指令列表刷新。
      this.saveShortcuts(filtered)

      // 扫描范围被删除后释放其快照，避免内存长期占用。
      if (removed?.type === 'scan') scanScopeCache.forget(removed.path)

      console.log('[LocalShortcut] 删除本地启动项成功:', id)

      // 通知渲染进程刷新本地启动项
      this.notifyShortcutsChanged()

      return { success: true }
    } catch (error) {
      console.error('[LocalShortcut] 删除本地启动项失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 更新本地启动项别名及其搜索拼音。
   * @param id 待更新的启动项 ID。
   * @param alias 新别名，空字符串表示清除。
   * @returns 更新结果或失败原因。
   */
  private async updateAlias(
    id: string,
    alias: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const shortcuts = this.getAllShortcuts()
      const shortcut = shortcuts.find((s) => s.id === id)

      if (!shortcut) {
        return { success: false, error: '未找到该项目' }
      }

      // 设置别名（空字符串则清除别名）
      const trimmedAlias = alias.trim()
      shortcut.alias = trimmedAlias || undefined

      // 重新生成拼音（基于 alias || name）
      const displayName = shortcut.alias || shortcut.name
      shortcut.pinyin = getPinyin(displayName, { toneType: 'none', type: 'array' }).join('')
      shortcut.pinyinAbbr = getPinyin(displayName, { pattern: 'first', toneType: 'none' })
        .split(' ')
        .join('')

      // 持久化成功后才通知指令列表刷新。
      this.saveShortcuts(shortcuts)

      console.log(
        '[LocalShortcut] 更新本地启动项别名成功:',
        shortcut.name,
        '->',
        shortcut.alias || '(无别名)'
      )

      // 通知渲染进程刷新本地启动项
      this.notifyShortcutsChanged()

      return { success: true }
    } catch (error) {
      console.error('[LocalShortcut] 更新本地启动项别名失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 打开本地启动项
   */
  private async openShortcut(shortcutPath: string): Promise<{ success: boolean; error?: string }> {
    try {
      const shortcut = this.getAllShortcuts().find((item) => item.path === shortcutPath)
      if (process.platform === 'win32' && shortcut?.type === 'app') {
        await launchApp(shortcutPath)
        return { success: true }
      }

      // 文件和文件夹保持系统默认打开行为。
      const result = await shell.openPath(shortcutPath)

      if (result) {
        // 如果返回非空字符串，表示有错误
        console.error('[LocalShortcut] 打开失败:', result)
        return { success: false, error: result }
      }

      return { success: true }
    } catch (error) {
      console.error('[LocalShortcut] 打开本地启动项失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }

  /**
   * 探测单个本地启动项是否仍然存在。
   * 扫描范围额外交叉判定卷根：盘符拔出时目标自身同样返回 ENOENT，不能据此删除。
   * @param shortcut 待探测的启动项。
   * @returns 存在、已不存在或暂时不可读。
   */
  private async probeShortcut(
    shortcut: LocalShortcut
  ): Promise<'exists' | 'missing' | 'unreadable'> {
    if (shortcut?.type !== 'scan' || typeof shortcut.path !== 'string') {
      try {
        await fs.access(shortcut.path)
        return 'exists'
      } catch {
        // 其他类型保持原有的存在性判定，不追加盘符容错。
        return 'missing'
      }
    }
    // 复用快照并强制做一次带超时的读取，避免逐项串行等待目录 IO。
    await scanScopeCache.verifySignature(shortcut.path, { force: true })
    const view = scanScopeCache.getView(shortcut.path)
    if (view.status === 'ok') return 'exists'
    if (view.status === 'failed' && view.error === 'enoent') {
      // 只有卷根仍可达时才认定目录确实被删除。
      if (await isScanScopeRootReachable(shortcut.path)) return 'missing'
      console.warn('[LocalShortcut] 扫描范围所在卷不可达，保留条目:', shortcut.path)
      return 'unreadable'
    }
    return 'unreadable'
  }

  /**
   * 批量移除路径已失效的本地启动项。
   * 扫描范围只在卷根可达且目录确实不存在（ENOENT）时移除，权限不足、读取超时、盘符不可达等情况保留并单独统计。
   * @returns 清理结果，包含已移除与暂时不可读的条目数量。
   * @throws 持久化失败时抛出。
   */
  private async deleteNotExistShortcut(): Promise<{
    success: boolean
    removed?: number
    unreadable?: number
    error?: string
  }> {
    try {
      const shortcuts = this.getAllShortcuts()
      // 并发探测所有条目，避免逐项等待目录读取。
      const outcomes = await Promise.all(
        shortcuts.map(async (shortcut) => ({
          id: shortcut.id,
          state: await this.probeShortcut(shortcut)
        }))
      )
      const removalIds = new Set(
        outcomes.filter((outcome) => outcome.state === 'missing').map((outcome) => outcome.id)
      )
      const unreadableCount = outcomes.filter((outcome) => outcome.state === 'unreadable').length

      // 回写前重新读取一次，按 id 差集删除，避免覆盖期间的新增与别名修改。
      const latest = this.getAllShortcuts()
      const retained = latest.filter((shortcut) => !removalIds.has(shortcut.id))
      for (const shortcut of latest) {
        if (removalIds.has(shortcut.id) && shortcut.type === 'scan') {
          scanScopeCache.forget(shortcut.path)
        }
      }
      this.saveShortcuts(retained)

      const removedIds = latest
        .filter((shortcut) => removalIds.has(shortcut.id))
        .map((shortcut) => shortcut.id)

      console.log(
        '[LocalShortcut] 删除失效本地启动项成功:',
        removedIds.toString(),
        '暂时不可读保留:',
        unreadableCount
      )

      // 通知渲染进程刷新本地启动项
      this.notifyShortcutsChanged()

      return { success: true, removed: removedIds.length, unreadable: unreadableCount }
    } catch (error) {
      console.error('[LocalShortcut] 删除失效本地启动项失败:', error)
      return { success: false, error: error instanceof Error ? error.message : '未知错误' }
    }
  }
}

export default new LocalShortcutsAPI()
