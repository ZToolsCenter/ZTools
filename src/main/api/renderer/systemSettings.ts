import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getTempPath } from '../../core/appData/appDataPaths'
import { WindowsSettingsNative } from '../../core/native'
import { WINDOWS_SETTINGS } from '../../core/systemSettings/windowsSettings'
import type { SystemSetting } from '../../core/systemSettings/types'
import {
  buildWindowsSettingsCatalog,
  mergeWindowsIndexes,
  type WindowsSettingsCatalog
} from '../../core/systemSettings/windowsSettingsCatalog'
import type { WindowsSettingTarget } from '../../core/systemSettings/windowsSettingsTargets'
import type { WindowsSettingsIndexSnapshot } from '../../core/systemSettings/windowsSettingsWorker'
import createIndexWorker from '../../core/systemSettings/windowsSettingsWorker?nodeWorker'

/**
 * 读取本机索引，隔离 XML 解析和出错边界。
 * @param root Windows 安装目录。
 * @returns 工作线程解析出的系统索引。
 * @throws 工作线程异常退出或超时时拒绝。
 */
function readIndexSnapshot(root: string): Promise<WindowsSettingsIndexSnapshot> {
  return new Promise((resolve, reject) => {
    const worker = createIndexWorker({ workerData: { root } })
    const timeout = setTimeout(() => {
      reject(new Error('读取 Windows 设置索引超时'))
      void worker.terminate()
    }, 15000)
    worker.unref()
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) => {
      clearTimeout(timeout)
      reject(new Error(`Windows 设置索引线程提前退出 (${code})`))
    })
  })
}

/**
 * 使用本机语言与系统索引指纹缓存资源文本，每次运行重新读取索引并校验可用条件。
 * @param refs 索引真实使用的资源引用。
 * @param key Windows 版本、索引文件和界面语言的组合指纹。
 * @returns 按原始引用索引的本地化字符串。
 * @throws 原生资源解析失败时拒绝。
 */
async function localize(refs: string[], key: string): Promise<Map<string, string>> {
  const directory = getTempPath()
  const file = join(directory, 'windows-settings-localization.json')
  try {
    const cached = JSON.parse(await readFile(file, 'utf8'))
    if (
      cached.key === key &&
      cached.values.length === refs.length &&
      cached.values.every((value: unknown) => value === null || typeof value === 'string')
    ) {
      return makeLocalizationMap(refs, cached.values)
    }
  } catch {
    // 缓存缺失或损坏不影响系统资源读取。
  }
  const values: (string | null)[] = []
  for (let i = 0; i < refs.length; i += 512) {
    const result = await WindowsSettingsNative.resolveStrings(refs.slice(i, i + 512))
    if (!result || result.length !== Math.min(512, refs.length - i)) return new Map()
    values.push(...result)
  }

  // 只缓存文本，启动入口和适用条件使用当前系统索引重新校验。
  if (values.some(Boolean)) {
    const temporary = file + `.${process.pid}.tmp`
    try {
      await mkdir(directory, { recursive: true })
      await writeFile(temporary, JSON.stringify({ key, values }))
      await rename(temporary, file)
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }
  return makeLocalizationMap(refs, values)
}

/**
 * 将原生返回的资源文本与原始引用对齐。
 * @param refs 本次资源解析的输入。
 * @param values 对应位置的本地化结果。
 * @returns 只包含已解析资源的映射。
 */
function makeLocalizationMap(refs: string[], values: (string | null)[]): Map<string, string> {
  const localized = new Map<string, string>()
  for (const [i, ref] of refs.entries()) {
    const value = values[i]
    if (value) localized.set(ref, value)
  }
  return localized
}

export class SystemSettingsAPI {
  private catalog: WindowsSettingsCatalog = { settings: WINDOWS_SETTINGS, targets: new Map() }
  private initialized = false

  /**
   * 后台加载 Windows 设置，并在新目录可用时通知搜索服务。
   * @param onChange 目录发布通知。
   * @returns 无返回值。
   */
  public init(onChange: () => void): void {
    if (!this.isWindows() || this.initialized) return
    this.initialized = true
    // 启动期间立即使用静态目录，索引与启动目标准备完毕后一起发布。
    const root = process.env.SystemRoot || 'C:\\Windows'
    void this.discover(root)
      .then((catalog) => {
        this.catalog = catalog
        onChange()
      })
      .catch((error) => console.warn('[SystemSettings] 保留静态目录，无法读取系统索引:', error))
  }

  /**
   * 本地化系统条目并校验当前设备是否支持它们。
   * @param root Windows 安装目录。
   * @returns 可原子发布的目录快照。
   * @throws 索引或系统资源读取失败时拒绝。
   */
  private async discover(root: string): Promise<WindowsSettingsCatalog> {
    const { fingerprint, indexes } = await readIndexSnapshot(root)
    const { rows, pages } = mergeWindowsIndexes(indexes)
    const conditions = Array.from(new Set(rows.map((row) => row.condition).filter(Boolean)))
    const environment = await WindowsSettingsNative.getEnvironment(conditions)
    if (!environment) return buildWindowsSettingsCatalog([], pages, new Map(), new Set(), root)

    // 条件每次启动时重新检查。本地化缓存覆盖整套索引，可在硬件条件变化后复用。
    const applicable = new Set(conditions.filter((_, i) => environment.applies[i]))
    const refs = new Set<string>()
    for (const row of rows) {
      for (const ref of [row.description, ...row.keywords]) if (ref.startsWith('@')) refs.add(ref)
    }
    const localized = await localize(Array.from(refs), `1:${fingerprint}:${environment.language}`)
    return buildWindowsSettingsCatalog(rows, pages, localized, applicable, root)
  }

  /**
   * 返回已经发布的设置快照。
   * @returns 本机 Windows 设置，非 Windows 平台为空数组。
   */
  public getSystemSettings(): SystemSetting[] {
    return this.isWindows() ? this.catalog.settings : []
  }

  /**
   * 为历史记录恢复显示名、图标和分类，同一页面可有多个任务入口。
   * @param uri 目录中的入口身份。
   * @param name 用户选中的名称或别名。
   * @returns 对应设置；找不到时返回 undefined。
   */
  public findSetting(uri: string, name?: string): SystemSetting | undefined {
    const settings = this.getSystemSettings()
    return (
      settings.find((item) => item.uri === uri && item.name === name) ??
      settings.find((item) => item.uri === uri)
    )
  }

  /**
   * 从主进程快照查找索引入口对应的执行目标。
   * @param id 目录发布的稳定入口身份。
   * @returns 当前系统仍支持的已校验目标。
   */
  public getLaunchTarget(id: string): WindowsSettingTarget | undefined {
    return this.catalog.targets.get(id)
  }

  public isWindows(): boolean {
    return process.platform === 'win32'
  }
}

export const systemSettingsAPI = new SystemSettingsAPI()
