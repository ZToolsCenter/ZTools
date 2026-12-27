import os from 'os'
import path from 'path'
import { execSync, fork, spawnSync } from 'child_process'
import { app, clipboard, screen } from 'electron'
import macZToolsNative from '../../../../resources/lib/mac/ztools_native.node?asset'
import winZToolsNative from '../../../../resources/lib/win/ztools_native.node?asset'
import globalInputManager from '../globalInputManager.js'

// 原生日志默认关闭：只有设置里的调试控制台开启时才向临时目录写入日志
// （NativeLogger.setEnabled 联动）。必须在下方 require 原生模块之前设置——
// 原生模块加载时会立即读取该环境变量并写会话起始行；off 时起始行被过滤、
// 日志文件懒创建，临时目录不会出现 ztools-native.log。
// 用户已显式设置 ZTOOLS_LOG_LEVEL 时尊重其取值（排障后门）。
if (!process.env.ZTOOLS_LOG_LEVEL) {
  process.env.ZTOOLS_LOG_LEVEL = 'off'
}

// 根据平台加载对应的原生模块
// 注意：?asset 导入是 Vite 构建期转换，只能做静态导入（得到路径字符串）
// 真正的模块加载在下方 require() 中，按平台各自加载，Linux 不加载任何原生模块
const platform = os.platform()

let addon: any = null
if (platform === 'darwin') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  addon = require(macZToolsNative)
} else if (platform === 'win32') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  addon = require(winZToolsNative)
}

// 原生模块接口类型定义
interface UwpAppInfo {
  name: string
  appId: string
  icon: string
  installLocation: string
}

export interface ExplorerLaunchOptions {
  target: string
  parameters?: string
  workingDirectory?: string
  verb?: string
  showCommand?: number
}

export interface ExplorerLaunchResult {
  success: boolean
  hresult: number
  stage: string
}

export interface WindowsShortcutInfo {
  name: string
  path: string
  icon?: string
  targetPath?: string
  sourceType?: 'lnk' | 'url' | 'lnk-url' | string
}

export interface FileLocationWindowInfo {
  platform?: 'win32' | 'darwin'
  kind?: 'windows-explorer' | 'windows-file-dialog' | 'mac-finder' | 'mac-file-dialog'
  preciseTarget?: boolean
  hwnd?: number
  windowId?: number
  finderId?: number
  pid?: number
  bundleId?: string
  app?: string
  title?: string
  className?: string
  axRole?: string
  axSubrole?: string
  path?: string
  url?: string
}

/** 区域截图选项 */
export interface ScreenCaptureOptions {
  /**
   * 选区确定后直接出图，跳过编辑态（工具栏/标注）。
   * 默认 true：框选/点选完成即出图；传 false 才进入编辑态。
   */
  autoConfirm?: boolean
  /** Windows / macOS 是否允许复用桌面预抓取帧，默认允许。 */
  usePrimedFrame?: boolean
}

/** 区域截图结果 */
export interface ScreenCaptureResult {
  success: boolean
  width?: number
  height?: number
  /** 截图左上角 x 坐标（成功时，屏幕全局逻辑坐标） */
  x?: number
  /** 截图左上角 y 坐标（成功时，屏幕全局逻辑坐标） */
  y?: number
  /** 截图 PNG 的 base64（成功时） */
  base64?: string
}

/** UWP 应用激活结果与前台权限诊断信息。 */
export interface UwpLaunchResult {
  success: boolean
  hresult: number
  foregroundHresult: number
  foregroundPermissionGranted: boolean
  processId: number
  stage: string
}

/** UWP 包安装、更新或卸载完成事件。 */
export interface UwpPackageChangeEvent {
  type: 'install' | 'update' | 'uninstall'
  packageFullName: string
}

/** 系统回收站 / 废纸篓只读查询结果。 */
export interface TrashQueryResult {
  success: boolean
  /** 原生动态库缺少符号导致不支持时为 true（供调用方自动走回退链路）。 */
  unsupported?: boolean
  /** 项目数量；不可用时为 -1。 */
  itemCount: number
  /** 总字节数；不可用（如 macOS Finder 仅返回项目数）时为 -1。 */
  totalSize: number
  /** Windows HRESULT（其他平台缺省）。 */
  hresult?: number
  /** macOS AppleScript 错误码（其他平台缺省）。 */
  errorNumber?: number
  /** 失败原因描述。 */
  error?: string
}

/** 系统回收站 / 废纸篓清空选项。 */
export interface EmptyTrashOptions {
  /** 跳过系统二次确认弹窗，默认 true。 */
  noConfirmation?: boolean
  /** 隐藏 Windows 原生进度弹窗，默认 true。 */
  noProgressUi?: boolean
  /** 禁用 Windows 清空完成音效，默认 false（保留原生音效）。 */
  noSound?: boolean
}

/** 系统回收站 / 废纸篓清空结果。 */
export interface EmptyTrashResult {
  success: boolean
  /** 原生动态库缺少符号导致不支持时为 true（供调用方自动走回退链路）。 */
  unsupported?: boolean
  /** 清空前是否已为空。 */
  alreadyEmpty: boolean
  /** 操作前的项目数量；不可用时为 -1。 */
  itemCount: number
  /** 操作前的总字节数；不可用时为 -1。 */
  totalSize: number
  /** Windows HRESULT（其他平台缺省）。 */
  hresult?: number
  /** macOS AppleScript 错误码（其他平台缺省）。 */
  errorNumber?: number
  /** 失败原因描述。 */
  error?: string
}

interface NativeAddon {
  startMonitor: (callback: () => void) => void
  stopMonitor: () => void
  setClipboardPollingBoost?: (intervalMs: number, durationMs: number) => void
  startWindowMonitor: (callback: (windowInfo: WindowInfo) => void) => void
  stopWindowMonitor: () => void
  getActiveWindow: () => ActiveWindowResult | null
  activateWindow: (identifier: string | number) => boolean
  activateOwnWindow: (hwnd: Buffer, show?: () => void) => boolean
  restoreForegroundWindow: (hwnd: number, pid: number) => boolean
  setNativeWindowAcrylic?: (hwnd: Buffer, dark: boolean) => boolean
  setNativeWindowFrameChanged?: (hwnd: Buffer) => boolean
  setNativeWindowRoundedCorners?: (hwnd: Buffer) => boolean
  setNativeWindowRevealMask?: (hwnd: Buffer, masked: boolean) => boolean
  hideNativeWindowForScreenshot?: (hwnd: Buffer, hide: () => void) => boolean
  useAppKitWindowCornerMask?: () => boolean
  simulatePaste: () => boolean
  simulateKeyboardTap: (key: string, ...modifiers: string[]) => boolean
  ensureOptimizedShortcutListener: (
    callback: (payload: { shortcut: string; primed: boolean }) => void
  ) => void
  stopOptimizedShortcutListener: () => void
  registerOptimizedShortcut: (shortcut: string) => { success: boolean; error?: string }
  unregisterOptimizedShortcut: (shortcut: string) => { success: boolean; error?: string }
  getOptimizedShortcutCount: () => number
  primeScreenshotFrame: () => boolean
  startRegionCapture: (
    callback: (result: { success: boolean; width?: number; height?: number }) => void
  ) => void
  startRegionCaptureWithPrimedFrame: (
    options: ScreenCaptureOptions,
    callback: (result: ScreenCaptureResult) => void
  ) => void
  getClipboardFiles: () => ClipboardFile[]
  setClipboardFiles: (files: Array<string | { path: string }>) => boolean
  simulateMouseMove: (x: number, y: number) => boolean
  simulateMouseClick: (x: number, y: number) => boolean
  simulateMouseDoubleClick: (x: number, y: number) => boolean
  simulateMouseRightClick: (x: number, y: number) => boolean
  startMouseMonitor: (
    buttonType: MouseButtonType,
    longPressMs: number,
    callback: () => void | { shouldBlock?: boolean }
  ) => void
  stopMouseMonitor: () => void
  startUwpPackageMonitor: (callback: (event: UwpPackageChangeEvent) => void) => void
  stopUwpPackageMonitor: () => void
  getUwpPackageSnapshot: () => string[]
  getUwpApps: () => UwpAppInfo[]
  launchUwpApp: (appId: string) => UwpLaunchResult
  launchViaExplorer: (options: ExplorerLaunchOptions) => Promise<ExplorerLaunchResult>
  isTrashSupported?: () => boolean
  queryTrash?: () => Promise<TrashQueryResult>
  emptyTrash?: (options?: EmptyTrashOptions) => Promise<EmptyTrashResult>
  getFileIcon: (filePath: string) => Promise<Buffer>
  resolveMuiStrings: (refs: string[]) => { [ref: string]: string }
  resolveWindowsSettingStrings?: (refs: string[]) => Promise<(string | null)[]>
  getWindowsSettingsEnvironment?: (
    conditions: string[]
  ) => Promise<{ language: number; applies: boolean[] }>
  getWindowsSettingIcon?: (source: string) => Promise<Buffer | null>
  scanWindowsShortcuts: (
    scanPaths: string[],
    rootScanPaths: string[],
    skipFolders: string[]
  ) => WindowsShortcutInfo[]
  startColorPicker: (callback: (result: { success: boolean; hex: string | null }) => void) => void
  stopColorPicker: () => void
  /** 通过 Unicode 输入法模拟键入单个字符/字素簇 */
  unicodeType: (segment: string) => boolean
  /** Windows: 通过 COM IShellWindows 查询指定窗口句柄对应的 Explorer 文件夹路径 */
  getExplorerFolderPath: (hwnd: number) => string | null
  /** Windows/macOS: 获取文件管理器窗口 */
  getAllExplorerWindows: () => Array<FileLocationWindowInfo | string>
  /** Windows/macOS: 设置文件管理器或文件选择对话框地址栏路径 */
  setAddressBar: (identifier: number | string | FileLocationWindowInfo, address: string) => boolean
  /** Windows: 判断窗口是否是可安全修改地址栏的文件定位窗口 */
  isFileLocationWindow?: (hwnd: number) => boolean
  /** Windows: 读取指定浏览器窗口的当前 URL，结果通过 callback 返回 */
  readBrowserWindowUrl: (
    browserName: string,
    hwnd: number,
    callback: (url: string | null) => void
  ) => void
  /**
   * 获取当前选中的内容（支持文本、文件、图像）
   * 实现方式：
   * - Windows: 优先使用 UI Automation API，回退到剪贴板方法
   * - macOS: 使用模拟复制方法（Cmd+C）
   * 自动暂停 clipboardMonitor，防止误触发监听
   */
  getSelectedContent: (
    details?: SelectedContentDiagnostics
  ) => Array<
    | { type: 'text'; data: string }
    | { type: 'file'; data: string[] }
    | { type: 'image'; data: string }
  >
  getSelectedContentAsync?: (
    details?: SelectedContentDiagnostics
  ) => Promise<ReturnType<NativeAddon['getSelectedContent']>>
  areModifierKeysPressed?: () => boolean
  launchCuiShell: (shell: string, workingDirectory: string) => boolean
  /** Provider 桥接：注册 JS 分发函数（原生线程经此反向调用 JS，如截图翻译的 OCR/翻译） */
  startProviderBridge?: (dispatcher: (type: string, inputJson: string, seq: number) => void) => void
  /** Provider 桥接：停止并让等待中的原生调用立即失败 */
  stopProviderBridge?: () => void
  /** Provider 桥接：按 seq 回传成功结果（JSON 字符串） */
  resolveProviderBridge?: (seq: number, resultJson: string) => void
  /** Provider 桥接：按 seq 回传失败 */
  rejectProviderBridge?: (seq: number, error: string) => void
  /** Provider 桥接：查询是否就绪 */
  isProviderBridgeReady?: () => boolean
  /** 原生日志：设置输出等级（trace/debug/info/warn/error/off） */
  setLogLevel?: (level: string) => void
  /** 原生日志：查询当前输出等级 */
  getLogLevel?: () => string
}

/**
 * 为受影响的 macOS Electron 运行时启用 AppKit 原生窗口圆角。
 * @returns AppKit 遮罩已在当前进程启用时返回 true。
 */
export function useAppKitWindowCornerMask(): boolean {
  // 私有方法仅在验证过的版本上启用，较旧的原生模块也可以正常启动。
  if (platform !== 'darwin' || process.versions.electron !== '35.0.0-alpha.2') return false
  return (addon as NativeAddon | null)?.useAppKitWindowCornerMask?.() ?? false
}

interface WindowInfo {
  app: string // 应用名称（如 "Finder.app"）
  platform?: 'win32' | 'darwin'
  kind?: FileLocationWindowInfo['kind']
  preciseTarget?: boolean
  bundleId?: string // macOS 独有
  pid?: number // 进程ID (macOS 和 Windows 都有)
  title?: string // 窗口标题
  x?: number // 窗口 x 坐标
  y?: number // 窗口 y 坐标
  width?: number // 窗口宽度
  height?: number // 窗口高度
  isFullscreen?: boolean // macOS 焦点窗口是否处于系统全屏状态
  appPath?: string // 应用路径
  className?: string // Windows 窗口类名（用于区分 CabinetWClass/Progman/WorkerW 等）
  hwnd?: number // Windows 窗口句柄（用于 COM 查询 Explorer 路径）
  windowId?: number
  finderId?: number
  axRole?: string
  axSubrole?: string
  path?: string
  url?: string
}

interface ActiveWindowResult {
  app: string
  appName?: string
  bundleId?: string
  pid?: number
  processId?: number
  title?: string
  x?: number
  y?: number
  width?: number
  height?: number
  appPath?: string
  className?: string
  hwnd?: number
  isFullscreen?: boolean
  error?: string
}

export interface SelectedContentDiagnostics {
  status?: string
  changeCountBefore?: number
  changeCountAfter?: number
}

interface ClipboardFile {
  path: string
  name: string
  isDirectory: boolean
}

// 鼠标按钮类型
type MouseButtonType = 'middle' | 'right' | 'back' | 'forward'

/**
 * 剪贴板监控类
 */
export class ClipboardMonitor {
  private _callback: (() => void) | null = null
  private _isMonitoring = false
  private _pollTimer: ReturnType<typeof setInterval> | null = null

  /**
   * 启动剪贴板监控
   * @param callback - 剪贴板变化时的回调函数（无参数）
   */
  start(callback: () => void): void {
    if (this._isMonitoring) {
      throw new Error('Monitor is already running')
    }

    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function')
    }

    this._callback = callback
    this._isMonitoring = true

    if (platform === 'linux') {
      // Linux 降级：使用 Electron clipboard 轮询（每 500ms 检测一次变化）
      let lastText = clipboard.readText()
      this._pollTimer = setInterval(() => {
        const current = clipboard.readText()
        if (current !== lastText) {
          lastText = current
          if (this._callback) {
            this._callback()
          }
        }
      }, 500)
    } else {
      ;(addon as NativeAddon).startMonitor(() => {
        if (this._callback) {
          this._callback()
        }
      })
    }
  }

  /**
   * 停止剪贴板监控
   */
  stop(): void {
    if (!this._isMonitoring) {
      return
    }

    if (platform === 'linux') {
      if (this._pollTimer !== null) {
        clearInterval(this._pollTimer)
        this._pollTimer = null
      }
    } else {
      ;(addon as NativeAddon).stopMonitor()
    }
    this._isMonitoring = false
    this._callback = null
  }

  /**
   * 是否正在监控
   */
  get isMonitoring(): boolean {
    return this._isMonitoring
  }

  /**
   * macOS: 临时提升剪贴板轮询频率（仅在当前进程内有效）
   * @param intervalMs - 轮询间隔（毫秒），建议设置为 20-50ms
   * @param durationMs - 持续时间（毫秒）
   */
  static setClipboardPollingBoost(intervalMs: number, durationMs: number): void {
    const boostFn = (addon as NativeAddon).setClipboardPollingBoost
    if (platform === 'darwin' && typeof boostFn === 'function') {
      boostFn(intervalMs, durationMs)
    }
  }

  /**
   * 获取剪贴板中的文件列表
   * @returns {Array<{path: string, name: string, isDirectory: boolean}>} 文件列表
   * - path: 文件完整路径
   * - name: 文件名
   * - isDirectory: 是否是目录
   */
  static getClipboardFiles(): ClipboardFile[] {
    if (platform === 'win32') {
      return (addon as NativeAddon).getClipboardFiles()
    } else if (platform === 'darwin') {
      // macOS 暂不支持
      throw new Error('getClipboardFiles is not yet supported on macOS')
    }
    return []
  }

  /**
   * 设置剪贴板中的文件列表
   * @param {Array<string|{path: string}>} files - 文件路径数组
   * - 支持直接传递字符串路径数组: ['C:\\file1.txt', 'C:\\file2.txt']
   * - 支持传递对象数组: [{path: 'C:\\file1.txt'}, {path: 'C:\\file2.txt'}]
   * @returns {boolean} 是否设置成功
   * @example
   * // 使用字符串数组
   * ClipboardMonitor.setClipboardFiles(['C:\\test.txt', 'C:\\folder']);
   *
   * // 使用对象数组（兼容 getClipboardFiles 的返回格式）
   * const files = ClipboardMonitor.getClipboardFiles();
   * ClipboardMonitor.setClipboardFiles(files);
   */
  static setClipboardFiles(files: Array<string | { path: string }>): boolean {
    if (!Array.isArray(files)) {
      throw new TypeError('files must be an array')
    }

    if (files.length === 0) {
      throw new Error('files array cannot be empty')
    }

    if (platform === 'win32' || platform === 'darwin') {
      return (addon as NativeAddon).setClipboardFiles(files)
    }
    return false
  }
}

/**
 * 窗口监控类
 */
export class WindowMonitor {
  private _callback: ((windowInfo: WindowInfo) => void) | null = null
  private _isMonitoring = false

  /**
   * 启动窗口监控
   * @param callback - 窗口切换时的回调函数
   * - macOS: { app, bundleId, title, x, y, width, height, appPath, pid }
   * - Windows: { app, pid, title, x, y, width, height, appPath }
   */
  start(callback: (windowInfo: WindowInfo) => void): void {
    if (this._isMonitoring) {
      throw new Error('Window monitor is already running')
    }

    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function')
    }

    this._callback = callback
    this._isMonitoring = true

    if (platform === 'linux') {
      // Linux 降级：暂不支持窗口焦点监控，静默忽略
      console.warn('[WindowMonitor] Linux 平台暂不支持原生窗口监控，功能已降级')
    } else {
      ;(addon as NativeAddon).startWindowMonitor((windowInfo) => {
        if (this._callback) {
          this._callback(windowInfo)
        }
      })
    }
  }

  /**
   * 停止窗口监控
   */
  stop(): void {
    if (!this._isMonitoring) {
      return
    }

    if (platform !== 'linux') {
      ;(addon as NativeAddon).stopWindowMonitor()
    }
    this._isMonitoring = false
    this._callback = null
  }

  /**
   * 是否正在监控
   */
  get isMonitoring(): boolean {
    return this._isMonitoring
  }
}

/**
 * 窗口管理类
 */
export class WindowManager {
  /**
   * 读取快捷键的选区，macOS 在后台等待剪贴板写入。
   * @param details 可选的诊断信息接收对象。
   * @returns 取得选区后解析为内容数组的 Promise。
   */
  static async captureSelectedContent(
    details?: SelectedContentDiagnostics
  ): Promise<ReturnType<NativeAddon['getSelectedContent']>> {
    // 旧版原生模块以及其他平台沿用既有取词路径。
    const native = addon as NativeAddon | null
    if (platform === 'darwin' && native?.getSelectedContentAsync) {
      return native.getSelectedContentAsync(details)
    }
    return WindowManager.getSelectedContent(details)
  }

  /**
   * 读取 macOS 当前会话的修饰键状态，旧版原生模块由调用方回退。
   * @returns 是否仍有修饰键按下，系统键态不可用时为 undefined。
   */
  static areModifierKeysPressed(): boolean | undefined {
    // Windows 和 Linux 继续使用现有键盘监听。
    if (platform !== 'darwin') return undefined
    return (addon as NativeAddon | null)?.areModifierKeysPressed?.()
  }

  /**
   * 为 Electron 窗口应用 Windows 原生亚克力。
   * @param hwnd Electron 返回的原生窗口句柄。
   * @param dark 是否使用暗色主题。
   * @returns 原生调用成功时返回 true；旧版模块或失败时返回 false。
   */
  static setNativeWindowAcrylic(hwnd: Buffer, dark: boolean): boolean {
    // 兼容未包含新入口的旧二进制，由窗口层决定如何回退。
    if (platform !== 'win32' || typeof addon?.setNativeWindowAcrylic !== 'function') return false
    try {
      return (addon as NativeAddon).setNativeWindowAcrylic?.(hwnd, dark) === true
    } catch (error) {
      console.warn('[NativeWindowManager] 应用 Windows 原生亚克力失败:', error)
      return false
    }
  }

  /**
   * 请求 Windows 刷新窗口边框和客户区，不调整窗口位置或焦点。
   * @param hwnd Electron 返回的原生窗口句柄。
   * @returns 原生调用成功时返回 true；旧版模块或失败时返回 false。
   */
  static setNativeWindowFrameChanged(hwnd: Buffer): boolean {
    // 旧版二进制不提供刷新入口，仍可保留已启用的 Accent。
    if (platform !== 'win32') return false
    try {
      return (addon as NativeAddon | null)?.setNativeWindowFrameChanged?.(hwnd) === true
    } catch (error) {
      console.warn('[NativeWindowManager] 刷新 Windows 原生窗口边框失败:', error)
      return false
    }
  }

  /**
   * 为窗口指定 Win11 原生圆角，不禁用窗口过渡。
   * @param hwnd Electron 返回的原生窗口句柄。
   * @returns DWM 接受设置时返回 true，否则返回 false。
   */
  static setNativeWindowRoundedCorners(hwnd: Buffer): boolean {
    if (platform !== 'win32') return false
    return (addon as NativeAddon | null)?.setNativeWindowRoundedCorners?.(hwnd) === true
  }

  /**
   * 临时遮住 Windows 搜索宿主，解除时恢复普通窗口样式。
   * @param hwnd Electron 返回的宿主窗口句柄。
   * @param masked 是否遮住画面。
   * @returns 原生窗口样式切换成功时为 true。
   */
  static setNativeWindowRevealMask(hwnd: Buffer, masked: boolean): boolean {
    return (addon as NativeAddon | null)?.setNativeWindowRevealMask?.(hwnd, masked) === true
  }

  /**
   * 临时停用 Windows 窗口过渡，在截图前同步隐藏并等待桌面合成。
   * @param hwnd Electron 返回的宿主窗口句柄。
   * @param hide 用于同步 Electron 窗口状态和值变更事件的隐藏操作。
   * @returns 隐藏且合成同步成功时为 true，缺少原生入口时为 false。
   * @throws 隐藏操作抛出的异常。
   */
  static hideNativeWindowForScreenshot(hwnd: Buffer, hide: () => void): boolean {
    // 由调用方决定在旧版二进制或 DWM 不可用时如何回退。
    if (platform !== 'win32') return false
    return (addon as NativeAddon | null)?.hideNativeWindowForScreenshot?.(hwnd, hide) === true
  }

  /**
   * 获取当前激活的窗口信息
   * @returns 窗口信息对象
   * - macOS: { app, bundleId, pid, x, y, width, height, isFullscreen }
   * - Windows: { app, pid, x, y, width, height, className, hwnd, isFullscreen }
   */
  static getActiveWindow(): ActiveWindowResult | null {
    if (platform === 'linux') {
      return null
    }

    const result = (addon as NativeAddon).getActiveWindow()
    if (!result || result.error) {
      return null
    }
    return result
  }

  /**
   * 根据标识符激活指定应用的窗口
   * @param identifier - 应用标识符
   * - macOS: bundleId (string)
   * - Windows: processId (number)
   * @returns 是否激活成功
   */
  static activateWindow(identifier: string | number): boolean {
    if (platform === 'linux') {
      // Linux 平台尝试使用 wmctrl 激活窗口
      try {
        if (typeof identifier === 'number') {
          // 如果是 PID，查找对应的窗口 ID
          // 使用 execSync 确保操作同步执行
          const stdout = execSync('wmctrl -lp').toString()
          const lines = stdout.split('\n')
          for (const line of lines) {
            const parts = line.split(/\s+/).filter(Boolean)
            if (parts.length >= 3 && parts[2] === identifier.toString()) {
              const wid = parts[0]
              spawnSync('wmctrl', ['-ia', wid])
              break
            }
          }
        } else if (typeof identifier === 'string' && identifier.startsWith('0x')) {
          // 如果是窗口 ID
          spawnSync('wmctrl', ['-ia', identifier])
        } else {
          // 如果是字符串，尝试按标题/类名激活
          spawnSync('wmctrl', ['-a', identifier])
        }
        return true
      } catch (e) {
        console.error('[Native] Linux activateWindow 失败:', e)
        return false
      }
    }

    if (platform === 'darwin') {
      // macOS: bundleId 是字符串
      if (typeof identifier !== 'string') {
        throw new TypeError('On macOS, identifier must be a bundleId (string)')
      }
    } else if (platform === 'win32') {
      // Windows: processId 是数字
      if (typeof identifier !== 'number') {
        throw new TypeError('On Windows, identifier must be a processId (number)')
      }
    }
    return (addon as NativeAddon).activateWindow(identifier)
  }

  /**
   * 激活 Windows 本进程的指定窗口，首次激活可在附加输入队列后同步显示。
   * @param hwnd Electron 返回的窗口句柄。
   * @param show 首次显示时要同步执行的回调，补激活时省略。
   * @returns 该窗口成为 Win32 前台窗口时为 true。
   */
  static activateOwnWindow(hwnd: Buffer, show?: () => void): boolean {
    return (addon as NativeAddon).activateOwnWindow(hwnd, show)
  }

  /**
   * 将 Windows 前台交还给原窗口，让应用恢复自己的控件焦点。
   * @param hwnd 原窗口句柄。
   * @param pid 捕获时拥有该窗口的进程 ID。
   * @returns 原窗口已在前台或 Windows 接受切换请求时为 true。
   */
  static restoreForegroundWindow(hwnd: number, pid: number): boolean {
    return (addon as NativeAddon).restoreForegroundWindow(hwnd, pid)
  }

  /**
   * 获取当前平台
   * @returns 'darwin' | 'win32'
   */
  static getPlatform(): string {
    return platform
  }

  /**
   * 模拟粘贴操作（Command+V on macOS, Ctrl+V on Windows）
   * @returns {boolean} 是否成功
   */
  static simulatePaste(): boolean {
    if (platform === 'linux') {
      return false
    }
    return (addon as NativeAddon).simulatePaste()
  }

  /**
   * 模拟键盘按键
   * @param {string} key - 要模拟的按键
   * @param {...string} modifiers - 修饰键（shift、ctrl、alt、meta）
   * @returns {boolean} 是否成功
   * @example
   * // 模拟按下字母 'a'
   * WindowManager.simulateKeyboardTap('a');
   *
   * // 模拟 Command+C (macOS) 或 Ctrl+C (Windows)
   * WindowManager.simulateKeyboardTap('c', 'meta');
   *
   * // 模拟 Shift+Tab
   * WindowManager.simulateKeyboardTap('tab', 'shift');
   *
   * // 模拟 Command+Shift+S (macOS)
   * WindowManager.simulateKeyboardTap('s', 'meta', 'shift');
   */
  static simulateKeyboardTap(key: string, ...modifiers: string[]): boolean {
    if (platform === 'linux') {
      return false
    }

    if (typeof key !== 'string' || !key) {
      throw new TypeError('key must be a non-empty string')
    }
    return (addon as NativeAddon).simulateKeyboardTap(key, ...modifiers)
  }

  /**
   * 模拟 Unicode 字符输入（逐字符输入，类似输入法）
   * @param {string} segment - 要输入的字符/字素簇
   * @returns {boolean} 是否成功
   */
  static unicodeType(segment: string): boolean {
    if (platform === 'linux') {
      return false
    }
    return (addon as NativeAddon).unicodeType(segment)
  }

  /**
   * Windows: 通过 COM IShellWindows 查询指定窗口句柄对应的 Explorer 文件夹路径
   * @param hwnd - 窗口句柄（从 WindowInfo.hwnd 获取）
   * @returns 文件夹路径（file:/// URL 格式），失败返回 null
   */
  static getExplorerFolderPath(hwnd: number): string | null {
    if (platform !== 'win32') {
      throw new Error('getExplorerFolderPath is only available on Windows')
    }
    return (addon as NativeAddon).getExplorerFolderPath(hwnd)
  }

  /**
   * Windows/macOS: 获取所有文件管理器窗口
   * @returns 文件管理器窗口列表
   */
  static getAllExplorerWindows(): Array<FileLocationWindowInfo | string> {
    if (platform !== 'win32' && platform !== 'darwin') {
      throw new Error('getAllExplorerWindows is only available on Windows and macOS')
    }
    return (addon as NativeAddon).getAllExplorerWindows()
  }

  static isFileLocationWindow(hwnd: number): boolean {
    if (platform !== 'win32') {
      throw new Error('isFileLocationWindow is only available on Windows')
    }
    if (typeof hwnd !== 'number' || !Number.isFinite(hwnd) || hwnd <= 0) {
      throw new TypeError('hwnd must be a positive number')
    }
    return Boolean((addon as NativeAddon).isFileLocationWindow?.(hwnd))
  }

  /**
   * Windows/macOS: 设置文件管理器或文件选择对话框地址栏路径
   * @param target 目标窗口标识或窗口信息
   * @param address 要跳转的路径或地址
   * @returns 是否设置成功
   */
  static setAddressBar(target: number | string | FileLocationWindowInfo, address: string): boolean {
    if (platform !== 'win32' && platform !== 'darwin') {
      throw new Error('setAddressBar is only available on Windows and macOS')
    }
    if (typeof address !== 'string' || address.trim() === '') {
      throw new TypeError('address must be a non-empty string')
    }

    const identifier =
      typeof target === 'object' && target !== null
        ? platform === 'darwin'
          ? target
          : target.hwnd
        : target

    if (platform === 'win32') {
      if (typeof identifier !== 'number' || !Number.isFinite(identifier) || identifier <= 0) {
        throw new TypeError('target must include a valid hwnd')
      }
    } else if (typeof identifier === 'object' && identifier !== null) {
      if (!identifier.preciseTarget) {
        throw new TypeError('target must include precise macOS window identity')
      }
    } else if (
      (typeof identifier !== 'number' || !Number.isFinite(identifier) || identifier <= 0) &&
      (typeof identifier !== 'string' || identifier.trim() === '')
    ) {
      throw new TypeError('target must include a valid bundleId or pid')
    }

    return Boolean((addon as NativeAddon).setAddressBar(identifier, address))
  }

  /**
   * Windows: 读取指定浏览器窗口的当前 URL
   * @param browserName 浏览器标识（如 chrome/msedge/firefox）
   * @param hwnd 窗口句柄（从 WindowInfo.hwnd 获取）
   * @returns URL 字符串，失败返回 null
   */
  static readBrowserWindowUrl(browserName: string, hwnd: number): Promise<string | null> {
    if (platform !== 'win32') {
      throw new Error('readBrowserWindowUrl is only available on Windows')
    }
    if (typeof browserName !== 'string' || browserName.trim() === '') {
      throw new TypeError('browserName must be a non-empty string')
    }
    if (typeof hwnd !== 'number' || !Number.isFinite(hwnd) || hwnd <= 0) {
      throw new TypeError('hwnd must be a positive number')
    }

    return new Promise((resolve) => {
      ;(addon as NativeAddon).readBrowserWindowUrl(browserName, hwnd, (url) => {
        resolve(typeof url === 'string' && url.trim() !== '' ? url : null)
      })
    })
  }

  /**
   * 模拟鼠标移动到指定屏幕位置
   * @param x 距离屏幕左侧的位置（像素）
   * @param y 距离屏幕顶部的位置（像素）
   * @returns 是否成功
   */
  static simulateMouseMove(x: number, y: number): boolean {
    if (platform === 'linux') {
      return false
    }

    if (typeof x !== 'number' || typeof y !== 'number') {
      throw new TypeError('x and y must be numbers')
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError('x and y must be finite numbers')
    }
    return (addon as NativeAddon).simulateMouseMove(x, y)
  }

  /**
   * 模拟鼠标左键单击
   * @param x 距离屏幕左侧的位置（像素）
   * @param y 距离屏幕顶部的位置（像素）
   * @returns 是否成功
   */
  static simulateMouseClick(x: number, y: number): boolean {
    if (platform === 'linux') {
      return false
    }

    if (typeof x !== 'number' || typeof y !== 'number') {
      throw new TypeError('x and y must be numbers')
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError('x and y must be finite numbers')
    }
    return (addon as NativeAddon).simulateMouseClick(x, y)
  }

  /**
   * 模拟鼠标左键双击
   * @param x 距离屏幕左侧的位置（像素）
   * @param y 距离屏幕顶部的位置（像素）
   * @returns 是否成功
   */
  static simulateMouseDoubleClick(x: number, y: number): boolean {
    if (platform === 'linux') {
      return false
    }

    if (typeof x !== 'number' || typeof y !== 'number') {
      throw new TypeError('x and y must be numbers')
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError('x and y must be finite numbers')
    }
    return (addon as NativeAddon).simulateMouseDoubleClick(x, y)
  }

  /**
   * 模拟鼠标右键单击
   * @param x 距离屏幕左侧的位置（像素）
   * @param y 距离屏幕顶部的位置（像素）
   * @returns 是否成功
   */
  static simulateMouseRightClick(x: number, y: number): boolean {
    if (platform === 'linux') {
      return false
    }

    if (typeof x !== 'number' || typeof y !== 'number') {
      throw new TypeError('x and y must be numbers')
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError('x and y must be finite numbers')
    }
    return (addon as NativeAddon).simulateMouseRightClick(x, y)
  }

  /**
   * 获取当前选中的内容（支持文本、文件、图像）
   *
   * 实现方式：
   * - Windows: 优先使用 UI Automation API，回退到剪贴板方法（适用于 Cursor/VS Code 等编辑器）
   * - macOS: 使用模拟复制方法（Cmd+C）
   *
   * 在模拟复制时会自动暂停内部的 clipboardMonitor，防止误触发监听自身发起的事件
   *
   * @param details macOS 可选的诊断对象，用于返回失败阶段和剪贴板计数。
   * @returns {Array<{type: string, data: any}>} 选中内容数组
   * - type: 'text' | 'file' | 'image'
   * - data: 根据类型不同：
   *   - text: 字符串
   *   - file: 文件路径字符串数组
   *   - image: base64 编码的 PNG 图像（带 format 和 encoding 字段）
   *
   * @example
   * const contents = WindowManager.getSelectedContent();
   * contents.forEach(item => {
   *   switch (item.type) {
   *     case 'text':
   *       console.log('Selected text:', item.data);
   *       break;
   *     case 'file':
   *       console.log('Selected files:', item.data);
   *       break;
   *     case 'image':
   *       console.log('Selected image (base64):', item.data.substring(0, 50) + '...');
   *       break;
   *   }
   * });
   */
  static getSelectedContent(
    details?: SelectedContentDiagnostics
  ): Array<
    | { type: 'text'; data: string }
    | { type: 'file'; data: string[] }
    | { type: 'image'; data: string }
  > {
    if (platform === 'linux') {
      return []
    }
    // 诊断信息由 macOS 取词接口填充，Windows 继续沿用无参调用。
    return platform === 'darwin'
      ? (addon as NativeAddon).getSelectedContent(details)
      : (addon as NativeAddon).getSelectedContent()
  }
}

/**
 * 鼠标监控类
 */
export type MouseMonitorResult = { shouldBlock?: boolean } | void

// uiohook 鼠标按键编号：1=左，2=右，3=中，4=后退，5=前进。
const UIOHOOK_MOUSE_BUTTONS: Record<MouseButtonType, number> = {
  middle: 3,
  right: 2,
  back: 4,
  forward: 5
}

// 超级面板在 Linux 下通过该消费者身份共享 uiohook 全局鼠标监听。
const MOUSE_MONITOR_CONSUMER = 'super-panel-mouse-monitor'

export class MouseMonitor {
  private static _callback: ((cursor?: { x: number; y: number }) => MouseMonitorResult) | null =
    null
  private static _isMonitoring = false
  private static _linuxButtonNumber = 0
  private static _linuxLongPressMs = 0
  private static _linuxTimer: NodeJS.Timeout | null = null
  private static _linuxPressActive = false
  // Linux 下记录按压位置，供触发时定位面板（screen.getCursorScreenPoint 可能失真）。
  private static _linuxPoint: { x: number; y: number } | null = null

  /**
   * 启动鼠标监控
   * @param buttonType - 按钮类型：'middle' | 'right' | 'back' | 'forward'
   * @param longPressMs - 长按阈值（毫秒）
   *   - 0: 监听点击（mouseUp 时触发）
   *   - >0: 监听长按（按住达到该时长后触发）
   *   - 注意：'right' 只支持长按（longPressMs 必须 > 0）
   * @param callback - 鼠标事件回调函数；Linux 下会收到触发位置坐标
   * - 返回值: 无返回值或 { shouldBlock?: boolean }
   *   - shouldBlock: true 时 C++ 侧拦截原始鼠标事件，不传递给目标窗口
   */
  static start(
    buttonType: MouseButtonType,
    longPressMs: number,
    callback: (cursor?: { x: number; y: number }) => MouseMonitorResult
  ): void {
    if (MouseMonitor._isMonitoring) {
      throw new Error('Mouse monitor is already running')
    }

    const validButtons: MouseButtonType[] = ['middle', 'right', 'back', 'forward']
    if (!validButtons.includes(buttonType)) {
      throw new TypeError(`buttonType must be one of: ${validButtons.join(', ')}`)
    }

    if (typeof longPressMs !== 'number' || longPressMs < 0) {
      throw new TypeError('longPressMs must be a non-negative number')
    }

    if (buttonType === 'right' && longPressMs === 0) {
      throw new TypeError("'right' button only supports long press (longPressMs must be > 0)")
    }

    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function')
    }

    MouseMonitor._callback = callback
    MouseMonitor._isMonitoring = true
    if (platform === 'linux') {
      // Linux 无原生 addon，改用 uiohook 全局鼠标事件实现按压/长按触发。
      MouseMonitor.startLinuxMonitor(buttonType, longPressMs)
      return
    }
    ;(addon as NativeAddon).startMouseMonitor(buttonType, longPressMs, () => {
      if (MouseMonitor._callback) {
        return MouseMonitor._callback()
      }
    })
  }

  /**
   * 在 Linux 下用 uiohook 全局鼠标事件实现触发。
   * 长按模式到达阈值即触发；点击模式在抬起时触发一次。
   * @param buttonType 触发按钮类型。
   * @param longPressMs 长按阈值，0 表示点击触发。
   * @returns 无返回值。
   */
  private static startLinuxMonitor(buttonType: MouseButtonType, longPressMs: number): void {
    MouseMonitor._linuxButtonNumber = UIOHOOK_MOUSE_BUTTONS[buttonType]
    MouseMonitor._linuxLongPressMs = longPressMs
    MouseMonitor._linuxPressActive = false

    globalInputManager.on(MOUSE_MONITOR_CONSUMER, 'mousedown', (event) => {
      if (Number(event.button) !== MouseMonitor._linuxButtonNumber) return
      // 记录按压位置：uiohook 坐标为屏幕像素，与 Electron 在 scale=1 时一致。
      MouseMonitor._linuxPoint = { x: event.x, y: event.y }
      // 上一次抬起事件可能丢失：清理残留长按计时后按新的按压处理。
      if (MouseMonitor._linuxPressActive && MouseMonitor._linuxTimer) {
        clearTimeout(MouseMonitor._linuxTimer)
        MouseMonitor._linuxTimer = null
      }
      MouseMonitor._linuxPressActive = true

      if (MouseMonitor._linuxLongPressMs > 0) {
        MouseMonitor._linuxTimer = setTimeout(() => {
          MouseMonitor._linuxTimer = null
          MouseMonitor.fireLinuxTrigger()
        }, MouseMonitor._linuxLongPressMs)
      }
    })

    globalInputManager.on(MOUSE_MONITOR_CONSUMER, 'mouseup', (event) => {
      if (Number(event.button) !== MouseMonitor._linuxButtonNumber) return
      const pressed = MouseMonitor._linuxPressActive
      MouseMonitor._linuxPressActive = false

      // 长按未达阈值就松开：取消本次触发。
      if (MouseMonitor._linuxTimer) {
        clearTimeout(MouseMonitor._linuxTimer)
        MouseMonitor._linuxTimer = null
        return
      }

      // 点击模式：抬起时触发一次。
      if (MouseMonitor._linuxLongPressMs <= 0 && pressed) {
        MouseMonitor.fireLinuxTrigger()
      }
    })

    globalInputManager.acquire(MOUSE_MONITOR_CONSUMER)
    console.log(`[MouseMonitor] Linux 全局鼠标监听已启动: ${buttonType}, ${longPressMs}ms`)
  }

  /**
   * 释放 Linux 全局鼠标监听并清理按压状态。
   * @returns 无返回值。
   */
  private static stopLinuxMonitor(): void {
    if (MouseMonitor._linuxTimer) {
      clearTimeout(MouseMonitor._linuxTimer)
      MouseMonitor._linuxTimer = null
    }
    MouseMonitor._linuxPressActive = false
    MouseMonitor._linuxPoint = null
    globalInputManager.release(MOUSE_MONITOR_CONSUMER)
  }

  /**
   * 将 uiohook 的物理像素坐标换算为 Electron 的 DIP 坐标。
   * @param point uiohook 提供的 X11 屏幕物理像素坐标。
   * @returns 与窗口 setPosition 坐标系一致的 DIP 坐标。
   */
  private static toDipPoint(point: { x: number; y: number }): { x: number; y: number } {
    // 按物理矩形匹配所在显示器，再用其缩放因子还原 DIP。
    for (const display of screen.getAllDisplays()) {
      const scale = display.scaleFactor || 1
      const originX = display.bounds.x * scale
      const originY = display.bounds.y * scale
      const width = display.bounds.width * scale
      const height = display.bounds.height * scale
      if (
        point.x >= originX &&
        point.x < originX + width &&
        point.y >= originY &&
        point.y < originY + height
      ) {
        return {
          x: display.bounds.x + Math.round((point.x - originX) / scale),
          y: display.bounds.y + Math.round((point.y - originY) / scale)
        }
      }
    }

    // 未命中任何显示器时按主屏缩放换算，保证仍落在可视范围。
    const scale = screen.getPrimaryDisplay().scaleFactor || 1
    return { x: Math.round(point.x / scale), y: Math.round(point.y / scale) }
  }

  /**
   * 触发已注册的鼠标回调。Linux 无法拦截原始事件，故忽略 shouldBlock 返回值。
   * @returns 无返回值。
   */
  private static fireLinuxTrigger(): void {
    try {
      // 携带换算为 DIP 的按压坐标，主进程据此把面板放到光标处。
      const point = MouseMonitor._linuxPoint
      MouseMonitor._callback?.(point ? MouseMonitor.toDipPoint(point) : undefined)
    } catch (error) {
      console.error('[MouseMonitor] Linux 鼠标回调执行失败:', error)
    }
  }

  /**
   * 停止鼠标监控
   */
  static stop(): void {
    if (!MouseMonitor._isMonitoring) {
      return
    }

    if (platform === 'linux') {
      MouseMonitor.stopLinuxMonitor()
    } else {
      ;(addon as NativeAddon).stopMouseMonitor()
    }
    MouseMonitor._isMonitoring = false
    MouseMonitor._callback = null
  }

  /**
   * 是否正在监控
   */
  static get isMonitoring(): boolean {
    return MouseMonitor._isMonitoring
  }
}

export class OptimizedShortcutManager {
  private static _callback: ((payload: { shortcut: string; primed: boolean }) => void) | null = null
  private static _isListening = false

  /**
   * 启动 native 优化快捷键监听。
   */
  static ensureListener(callback: (payload: { shortcut: string; primed: boolean }) => void): void {
    if (platform !== 'win32') {
      return
    }

    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function')
    }

    OptimizedShortcutManager._callback = callback
    if (OptimizedShortcutManager._isListening) {
      return
    }

    try {
      ;(addon as NativeAddon).ensureOptimizedShortcutListener((payload) => {
        OptimizedShortcutManager._callback?.(payload)
      })
      OptimizedShortcutManager._isListening = true
    } catch (error) {
      OptimizedShortcutManager._callback = null
      OptimizedShortcutManager._isListening = false
      throw error
    }
  }

  /**
   * 停止 native 优化快捷键监听。
   */
  static stopListener(): void {
    if (platform !== 'win32') {
      return
    }
    if (!OptimizedShortcutManager._isListening) {
      return
    }

    ;(addon as NativeAddon).stopOptimizedShortcutListener()
    OptimizedShortcutManager._isListening = false
    OptimizedShortcutManager._callback = null
  }

  /**
   * 注册一个由 native 接管监听的优化快捷键。
   */
  static registerShortcut(shortcut: string): { success: boolean; error?: string } {
    if (platform !== 'win32') {
      return { success: false, error: 'optimized shortcut is only supported on Windows' }
    }
    return (addon as NativeAddon).registerOptimizedShortcut(shortcut)
  }

  /**
   * 注销一个由 native 接管监听的优化快捷键。
   */
  static unregisterShortcut(shortcut: string): { success: boolean; error?: string } {
    if (platform !== 'win32') {
      return { success: false, error: 'optimized shortcut is only supported on Windows' }
    }
    return (addon as NativeAddon).unregisterOptimizedShortcut(shortcut)
  }

  /**
   * 获取当前由 native 接管的优化快捷键数量。
   */
  static getShortcutCount(): number {
    if (platform !== 'win32') {
      return 0
    }
    return (addon as NativeAddon).getOptimizedShortcutCount()
  }
}

/**
 * 区域截图类（Windows/macOS 原生实现；Linux 无原生模块）
 */
export class ScreenCapture {
  /**
   * 预抓取当前虚拟屏幕帧（2 秒 TTL，start 时命中即用）
   */
  static prime(): boolean {
    if (platform === 'linux') {
      throw new Error('ScreenCapture is not supported on Linux')
    }

    return (addon as NativeAddon).primeScreenshotFrame()
  }

  /**
   * 启动区域截图
   * @param options 截图选项；直接传函数时按旧签名 start(callback) 处理
   *   - autoConfirm: 选区确定后直接出图，跳过编辑态（工具栏/标注/翻译），默认 true
   * @param callback 截图完成时的回调函数
   * - 参数: { success: boolean, width?: number, height?: number, x?: number, y?: number, base64?: string }
   * - success: 是否成功截图
   * - width: 截图宽度（成功时）
   * - height: 截图高度（成功时）
   * - x/y: 截图左上角坐标（成功时，屏幕全局逻辑坐标）
   * - base64: 截图 PNG 的 base64（成功时）
   *
   * @example
   * // 默认：框选/点选完成即出图，不再二次编辑
   * ScreenCapture.start((result) => { ... });
   *
   * // 进入编辑态：选区确定后停留在工具栏，可标注/调整/翻译
   * ScreenCapture.start({ autoConfirm: false }, (result) => { ... });
   */
  static start(
    options: ScreenCaptureOptions | ((result: ScreenCaptureResult) => void),
    callback?: (result: ScreenCaptureResult) => void
  ): void {
    if (platform === 'linux') {
      throw new Error('ScreenCapture is not supported on Linux')
    }

    // 兼容旧签名 start(callback)
    let opts: ScreenCaptureOptions | undefined
    let cb: ((result: ScreenCaptureResult) => void) | undefined
    if (typeof options === 'function') {
      cb = options
    } else {
      opts = options
      cb = callback
    }

    if (typeof cb !== 'function') {
      throw new TypeError('Callback must be a function')
    }

    ;(addon as NativeAddon).startRegionCaptureWithPrimedFrame(opts ?? {}, (result) => {
      cb!(result)
    })
  }
}

/**
 * UWP 应用管理类
 */
export class UwpManager {
  /**
   * 启动当前用户 UWP 包安装、更新和卸载完成事件监听。
   *
   * @param callback 包变化完成时调用的回调函数。
   * @returns 无返回值。
   * @throws 当前平台不是 Windows、回调无效或原生监听初始化失败时抛出。
   */
  static startPackageMonitor(callback: (event: UwpPackageChangeEvent) => void): void {
    if (platform !== 'win32') {
      throw new Error('startPackageMonitor is only supported on Windows')
    }
    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function')
    }

    ;(addon as NativeAddon).startUwpPackageMonitor(callback)
  }

  /**
   * 停止当前用户 UWP 包变化监听。
   *
   * @returns 无返回值。
   */
  static stopPackageMonitor(): void {
    if (platform === 'win32') {
      ;(addon as NativeAddon).stopUwpPackageMonitor()
    }
  }

  /**
   * 获取当前用户已注册包的稳定快照。
   *
   * @returns 按包完整名排序的快照。
   * @throws 当前平台不是 Windows 或包注册表不可读时抛出。
   */
  static getPackageSnapshot(): string[] {
    if (platform !== 'win32') {
      throw new Error('getPackageSnapshot is only supported on Windows')
    }

    return (addon as NativeAddon).getUwpPackageSnapshot()
  }

  /**
   * 获取已安装的 UWP 应用列表
   * @returns {Array<{name: string, appId: string, icon: string, installLocation: string}>} 应用列表
   * - name: 应用显示名称
   * - appId: AppUserModelID（用于启动应用）
   * - icon: 应用图标路径
   * - installLocation: 应用安装目录
   */
  static getUwpApps(): UwpAppInfo[] {
    if (platform !== 'win32') {
      throw new Error('getUwpApps is only supported on Windows')
    }
    return (addon as NativeAddon).getUwpApps()
  }

  /**
   * 启动 UWP 应用
   * @param {string} appId - AppUserModelID（从 getUwpApps 获取）
   * @returns 启动结果与前台权限诊断信息
   * @throws 当前平台不是 Windows，或 appId 不是非空字符串时抛出
   */
  static launchUwpApp(appId: string): UwpLaunchResult {
    if (platform !== 'win32') {
      throw new Error('launchUwpApp is only supported on Windows')
    }
    if (typeof appId !== 'string' || !appId) {
      throw new TypeError('appId must be a non-empty string')
    }
    return (addon as NativeAddon).launchUwpApp(appId)
  }
}

export class WindowsShellLauncher {
  static launch(options: ExplorerLaunchOptions): Promise<ExplorerLaunchResult> {
    if (platform !== 'win32') {
      throw new Error('launchViaExplorer is only supported on Windows')
    }
    if (!options || typeof options.target !== 'string' || options.target.trim() === '') {
      throw new TypeError('target must be a non-empty string')
    }
    for (const field of ['parameters', 'workingDirectory', 'verb'] as const) {
      const value = options[field]
      if (value !== undefined && typeof value !== 'string') {
        throw new TypeError(`${field} must be a string`)
      }
    }
    if (
      options.showCommand !== undefined &&
      (!Number.isInteger(options.showCommand) ||
        options.showCommand < 0 ||
        options.showCommand > 11)
    ) {
      throw new RangeError('showCommand must be an integer between 0 and 11')
    }

    return (addon as NativeAddon).launchViaExplorer(options)
  }
}

/**
 * 应用图标提取类
 */
export class IconExtractor {
  /**
   * 异步获取文件/应用的图标（PNG 格式 Buffer）
   * @param {string} filePath - 文件路径（可以是 .exe、.lnk、.dll 或任何文件类型）
   * @returns {Promise<Buffer>} Promise，resolve 为 PNG 格式的图标数据
   * @example
   * // 获取 exe 的图标
   * const icon = await IconExtractor.getFileIcon('C:\\Windows\\notepad.exe');
   *
   * // 保存为文件
   * const fs = require('fs');
   * const icon = await IconExtractor.getFileIcon('C:\\Windows\\notepad.exe');
   * if (icon) fs.writeFileSync('icon.png', icon);
   */
  static getFileIcon(filePath: string): Promise<Buffer> {
    if (platform !== 'win32' && platform !== 'darwin') {
      throw new Error('getFileIcon is only supported on Windows and macOS')
    }
    if (typeof filePath !== 'string' || !filePath) {
      throw new TypeError('filePath must be a non-empty string')
    }
    return (addon as NativeAddon).getFileIcon(filePath)
  }
}

export const WindowsSettingsNative = {
  /**
   * 读取系统界面语言并批量判断设置条件。
   * @param conditions Windows 索引条件。
   * @returns 界面语言和与输入对齐的条件结果，旧版原生模块返回 undefined。
   */
  getEnvironment(
    conditions: string[]
  ): Promise<{ language: number; applies: boolean[] }> | undefined {
    return (addon as NativeAddon | null)?.getWindowsSettingsEnvironment?.(conditions)
  },

  /**
   * 在原生工作线程解析本地化资源。
   * @param refs Windows 索引的间接字符串引用。
   * @returns 与输入对齐的字符串，旧版原生模块返回 undefined。
   */
  resolveStrings(refs: string[]): Promise<(string | null)[]> | undefined {
    return (addon as NativeAddon | null)?.resolveWindowsSettingStrings?.(refs)
  },

  /**
   * 在原生工作线程读取 Windows 设置图标。
   * @param source 受原生层校验的 Shell 项或系统模块资源。
   * @returns PNG 内容，不可用时返回 null 或 undefined。
   */
  getIcon(source: string): Promise<Buffer | null> | undefined {
    return (addon as NativeAddon | null)?.getWindowsSettingIcon?.(source)
  }
}

/**
 * MUI 资源字符串解析类
 */
export class MuiResolver {
  /**
   * 批量解析 MUI 资源字符串
   * @param refs - MUI 引用字符串数组，如 ['@%SystemRoot%\\system32\\shell32.dll,-22067']
   * @returns 解析结果 Map，key 为原始引用，value 为解析后的本地化字符串
   */
  static resolve(refs: string[]): Map<string, string> {
    if (platform !== 'win32') {
      throw new Error('MuiResolver is only supported on Windows')
    }
    if (!Array.isArray(refs)) {
      throw new TypeError('refs must be an array of strings')
    }
    const result = (addon as NativeAddon).resolveMuiStrings(refs)
    return new Map(Object.entries(result))
  }
}

export class WindowsShortcutScanner {
  /**
   * 在隔离的 Node 子进程中扫描 Windows 快捷方式。
   *
   * @param scanPaths 递归扫描的目录路径。
   * @param rootScanPaths 仅扫描根层的目录路径。
   * @param skipFolders 递归时需要跳过的目录名称。
   * @returns 扫描完成后解析为快捷方式条目数组的 Promise。
   * @throws 子进程启动失败、超时、native 报错或异常退出时抛出。
   */
  static scan(
    scanPaths: string[],
    rootScanPaths: string[],
    skipFolders: string[]
  ): Promise<WindowsShortcutInfo[]> {
    if (platform !== 'win32') {
      throw new Error('WindowsShortcutScanner is only supported on Windows')
    }
    if (!Array.isArray(scanPaths) || !Array.isArray(rootScanPaths) || !Array.isArray(skipFolders)) {
      throw new TypeError('scanPaths, rootScanPaths and skipFolders must be arrays')
    }

    return new Promise((resolve, reject) => {
      const runnerStartedAt = process.hrtime.bigint()

      // packaged runner 位于 asarUnpack，开发环境则直接使用仓库 resources。
      const runnerPath = app.isPackaged
        ? path.join(
            process.resourcesPath,
            'app.asar.unpacked',
            'resources',
            'windows-shortcut-scanner-runner.cjs'
          )
        : path.join(app.getAppPath(), 'resources', 'windows-shortcut-scanner-runner.cjs')
      const child = fork(runnerPath, [winZToolsNative], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1'
        },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
      })
      let settled = false

      /**
       * 统一完成 Promise 并释放 runner，防止多个进程事件重复结算。
       *
       * @param error 失败原因；为 null 时使用扫描结果完成。
       * @param entries 成功时的快捷方式结果。
       * @param nativeElapsedMs runner 内 native 调用耗时（毫秒）。
       * @returns 无返回值。
       */
      const finish = (
        error: Error | null,
        entries: WindowsShortcutInfo[] = [],
        nativeElapsedMs?: number
      ): void => {
        if (settled) return
        settled = true
        clearTimeout(timeout)

        // 记录包含进程启动、native 扫描和 IPC 返回在内的完整耗时。
        const elapsedMs = Number(process.hrtime.bigint() - runnerStartedAt) / 1_000_000
        const resultLabel = error ? '失败' : `完成，共 ${entries.length} 个条目`
        const nativeLabel =
          typeof nativeElapsedMs === 'number'
            ? `，native 扫描 ${nativeElapsedMs.toFixed(2)} ms`
            : ''
        console.log(
          `[WindowsShortcutScanner] 子进程扫描 ${resultLabel}，总耗时 ${elapsedMs.toFixed(2)} ms${nativeLabel}`
        )

        child.removeAllListeners('message')
        child.removeAllListeners('exit')
        child.stderr?.removeAllListeners()

        // 清理 IPC 时仍保留 error 监听，避免迟到的进程错误成为未处理事件。
        child.removeAllListeners('error')
        child.on('error', () => {})
        if (child.connected) child.disconnect()
        if (!child.killed) child.kill()

        if (error) {
          reject(error)
        } else {
          resolve(entries)
        }
      }

      // OneDrive 或异常 shell 扩展不能无限阻塞应用列表初始化。
      const timeout = setTimeout(() => {
        finish(new Error('Windows shortcut scan timed out after 20 seconds'))
      }, 20_000)

      child.stderr?.on('data', (data: Buffer) => {
        console.error(`[WindowsShortcutScanner:runner] ${data.toString().trim()}`)
      })

      child.once('error', (error) => {
        finish(new Error(`Windows shortcut scanner failed to start: ${error.message}`))
      })

      child.once('exit', (code, signal) => {
        finish(
          new Error(
            `Windows shortcut scanner exited before returning a result: code=${code}, signal=${signal}`
          )
        )
      })

      child.once('message', (message: unknown) => {
        if (typeof message !== 'object' || message === null || !('type' in message)) {
          finish(new Error('Windows shortcut scanner returned an invalid response'))
          return
        }

        const response = message as {
          type: string
          entries?: WindowsShortcutInfo[]
          error?: string
          nativeElapsedMs?: number
        }
        if (response.type === 'result' && Array.isArray(response.entries)) {
          finish(null, response.entries, response.nativeElapsedMs)
          return
        }

        finish(
          new Error(response.error || 'Windows shortcut scanner failed'),
          [],
          response.nativeElapsedMs
        )
      })

      // 所有监听器和超时保护就绪后再发送请求，避免快速失败事件丢失。
      child.send({ type: 'scan', scanPaths, rootScanPaths, skipFolders }, (error) => {
        if (error) {
          finish(new Error(`Failed to send Windows shortcut scan request: ${error.message}`))
        }
      })
    })
  }
}

/**
 * 取色器类（仅 macOS）
 * 进入取色模式后，鼠标附近会出现 9x9 像素放大网格
 * 点击鼠标左键确认取色，按 ESC 键取消
 */
export class ColorPicker {
  private static _callback: ((result: { success: boolean; hex: string | null }) => void) | null =
    null
  private static _isActive = false

  /**
   * 启动取色器
   * @param callback - 取色完成时的回调函数
   * - 成功: { success: true, hex: '#59636E' }
   * - 取消: { success: false, hex: null }
   */
  static start(callback: (result: { success: boolean; hex: string | null }) => void): void {
    if (ColorPicker._isActive) {
      throw new Error('Color picker is already active')
    }

    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function')
    }

    ColorPicker._callback = callback
    ColorPicker._isActive = true

    if (platform === 'linux') {
      // Linux 暂不支持 ColorPicker，直接返回失败
      ColorPicker._isActive = false
      if (ColorPicker._callback) {
        const cb = ColorPicker._callback
        ColorPicker._callback = null
        cb({ success: false, hex: null })
      }
      return
    }

    ;(addon as NativeAddon).startColorPicker((result) => {
      ;(addon as NativeAddon).stopColorPicker()

      ColorPicker._isActive = false
      if (ColorPicker._callback) {
        const cb = ColorPicker._callback
        ColorPicker._callback = null
        cb(result)
      }
    })
  }

  /**
   * 停止取色器（手动取消）
   */
  static stop(): void {
    if (!ColorPicker._isActive) {
      return
    }

    if (platform !== 'linux') {
      ;(addon as NativeAddon).stopColorPicker()
    }
    ColorPicker._isActive = false
    ColorPicker._callback = null
  }

  /**
   * 是否正在取色
   */
  static get isActive(): boolean {
    return ColorPicker._isActive
  }
}

export class CuiProcess {
  static async launchPowerShell(workingDirectory: string): Promise<boolean> {
    if (platform !== 'win32' || !addon || typeof addon.launchCuiShell !== 'function') {
      return false
    }
    try {
      return addon.launchCuiShell('powershell', workingDirectory)
    } catch (err) {
      console.error('[CuiProcess] Failed to launch PowerShell:', err)
      return false
    }
  }
  static async launchCmd(workingDirectory: string): Promise<boolean> {
    if (platform !== 'win32' || !addon || typeof addon.launchCuiShell !== 'function') {
      return false
    }
    try {
      return addon.launchCuiShell('cmd', workingDirectory)
    } catch (err) {
      console.error('[CuiProcess] Failed to launch Cmd:', err)
      return false
    }
  }
}

/**
 * 跨平台回收站 / 废纸篓原生管理封装。
 * - Windows: 基于 shell32.dll 的 SHQueryRecycleBinW / SHEmptyRecycleBinW（零命令行弹窗）
 * - macOS: 基于 Swift / Finder AppleScript（覆盖多卷且无需完全磁盘访问权限）
 */
export class TrashManager {
  /**
   * 检测当前已加载的原生模块（含 macOS Swift 动态库）是否真实导出回收站查询接口。
   * @returns 原生模块支持 `queryTrash` 时返回 true。
   */
  static isQuerySupported(): boolean {
    const native = addon as NativeAddon | null
    if (platform === 'linux' || !native || typeof native.queryTrash !== 'function') {
      return false
    }
    if (typeof native.isTrashSupported === 'function') {
      return Boolean(native.isTrashSupported())
    }
    return true
  }

  /**
   * 检测当前已加载的原生模块（含 macOS Swift 动态库）是否真实导出回收站清空接口。
   * @returns 原生模块支持 `emptyTrash` 时返回 true。
   */
  static isEmptySupported(): boolean {
    const native = addon as NativeAddon | null
    if (platform === 'linux' || !native || typeof native.emptyTrash !== 'function') {
      return false
    }
    if (typeof native.isTrashSupported === 'function') {
      return Boolean(native.isTrashSupported())
    }
    return true
  }

  /**
   * 异步查询系统回收站 / 废纸篓的项目数与大小。
   * @returns 包含项目数和字节数的查询结果 Promise。
   */
  static async query(): Promise<TrashQueryResult> {
    const native = addon as NativeAddon | null
    if (platform === 'linux' || !native || typeof native.queryTrash !== 'function') {
      return {
        success: false,
        itemCount: -1,
        totalSize: -1,
        error: 'queryTrash is not supported by the current native module'
      }
    }
    return native.queryTrash()
  }

  /**
   * 异步清空系统回收站 / 废纸篓。
   * @param options 清空行为选项（确认框、进度条、音效）。
   * @returns 包含执行状态和清空前统计信息的 Promise。
   */
  static async empty(options: EmptyTrashOptions = {}): Promise<EmptyTrashResult> {
    const native = addon as NativeAddon | null
    if (platform === 'linux' || !native || typeof native.emptyTrash !== 'function') {
      return {
        success: false,
        alreadyEmpty: false,
        itemCount: -1,
        totalSize: -1,
        error: 'emptyTrash is not supported by the current native module'
      }
    }
    return native.emptyTrash(options)
  }
}

/**
 * Provider 桥接：让原生层（任意 native 线程上的 C++ 代码）反向调用 JS 侧注册的方法。
 *
 * 典型用法（主进程把 provider 能力交给原生业务，如 Windows 截图工具栏「翻译」按钮）：
 *   ProviderBridge.start(async (type, input) => providerManager.invoke(type, input))
 * 返回值 / 抛错信息会 JSON 序列化后回传给发起调用的原生线程。
 * 旧版原生模块无此能力时 start 会抛错，调用方需自行捕获降级。
 */
export class ProviderBridge {
  /**
   * 启动桥接，注册 JS 侧 handler。重复启动会抛错；stop 之后可重新 start。
   * @param handler (type, input) => Promise 结果；input 为原生传入 JSON 的解析值
   */
  static start(handler: (type: string, input: unknown) => unknown): void {
    if (typeof handler !== 'function') {
      throw new TypeError('ProviderBridge.start requires a handler function')
    }
    const native = addon as NativeAddon
    if (platform === 'linux' || !native || typeof native.startProviderBridge !== 'function') {
      throw new Error('ProviderBridge is not supported by the current native module')
    }
    native.startProviderBridge((type, inputJson, seq) => {
      Promise.resolve()
        .then(() => handler(type, safeParseBridgeJson(inputJson)))
        .then((result) => {
          native.resolveProviderBridge?.(seq, JSON.stringify(result === undefined ? null : result))
        })
        .catch((err: unknown) => {
          native.rejectProviderBridge?.(seq, err instanceof Error ? err.message : String(err))
        })
    })
  }

  /** 停止桥接；等待中的原生调用立即收到 "provider bridge stopped" 错误 */
  static stop(): void {
    ;(addon as NativeAddon).stopProviderBridge?.()
  }

  /** 桥接是否已 start 且未 stop */
  static isReady(): boolean {
    return Boolean((addon as NativeAddon).isProviderBridgeReady?.())
  }
}

/** 桥接入参 JSON 解析：原生侧保证为合法 JSON，异常时兜底空对象避免分发器崩溃 */
function safeParseBridgeJson(inputJson: string): unknown {
  try {
    return JSON.parse(inputJson)
  } catch {
    return {}
  }
}

/**
 * 原生层日志控制类
 *
 * 原生日志写入系统临时目录（ztools-native.log，10MB 轮转），默认关闭
 * （见本文件顶部的 ZTOOLS_LOG_LEVEL 默认值），仅当设置里的调试控制台开启时
 * 由 NativeLogger.setEnabled(true) 打开，关闭调试控制台时停止写入。
 * 只影响原生层自己的日志，与 JS 侧 logCollector 的调试输出互不干扰。
 * Linux 无原生模块、旧版二进制无日志导出时，所有方法安全降级为 no-op。
 */
export class NativeLogger {
  /**
   * 调试控制台开关联动入口：开启时以 debug 等级写入临时目录，关闭时停止写入
   * @param enabled 调试控制台是否开启
   */
  static setEnabled(enabled: boolean): void {
    NativeLogger.setLevel(enabled ? 'debug' : 'off')
  }

  /**
   * 设置原生日志输出等级
   * @param level 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'off'
   */
  static setLevel(level: string): void {
    ;(addon as NativeAddon | null)?.setLogLevel?.(level)
  }

  /**
   * 查询原生日志当前输出等级
   * @returns 等级字符串；原生模块不可用或无日志导出时返回 'off'
   */
  static getLevel(): string {
    return (addon as NativeAddon | null)?.getLogLevel?.() ?? 'off'
  }
}

// 为了向后兼容，默认导出 ClipboardMonitor
export default ClipboardMonitor

// 导出类型
export type { ClipboardFile, WindowInfo, ActiveWindowResult, MouseButtonType, UwpAppInfo }
