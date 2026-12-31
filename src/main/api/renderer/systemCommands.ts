import { exec } from 'child_process'
import os from 'os'
import type { PluginManager } from '../../managers/pluginManager'
import { BrowserWindow, clipboard, nativeImage, nativeTheme, Notification, shell } from 'electron'
import { promisify } from 'util'
import { resolveSharedSurfaceTokens } from '../../../shared/theme'
import { screenCapture } from '../../core/screenCapture'
import windowManager from '../../managers/windowManager'
import databaseAPI from '../shared/database'
import * as terminalLauncher from '../../utils/terminalLauncher'
import { ColorPicker } from '../../core/native/index.js'
import { invalidateSystemTrashIconCache } from '../../core/iconProtocol'
import { confirmAndEmptyTrash } from '../../core/trashService'
import { getExplorerFolderPathFromWindow } from '../../utils/common'
import {
  attachPluginRequestThemeSync,
  escapeDialogHTML,
  renderPluginRequestDialog
} from '../plugin/pluginRequestDialog'
import pluginToastAPI from '../plugin/toast'

interface SystemCommandContext {
  mainWindow: Electron.BrowserWindow | null
  pluginManager: PluginManager | null
  /** 指令确认执行后统一释放主窗口插件并重置搜索，默认同时隐藏宿主。 */
  finishLaunch: (hideWindow?: boolean) => void
  /** 是否由超级面板触发本次系统指令。 */
  isSuperPanelLaunch?: boolean
  /** 触发本次系统指令的宿主窗口，例如正在展示的超级面板。 */
  hostWindow?: Electron.BrowserWindow | null
}

function getSingleFilePathParam(param: any): string | undefined {
  if (param?.type !== 'files' || !Array.isArray(param.payload) || param.payload.length !== 1) {
    return undefined
  }

  return typeof param.payload[0]?.path === 'string' ? param.payload[0].path : undefined
}

/**
 * Windows 窗口信息类型
 */
interface WindowsWindowInfo {
  hwnd?: number
  className?: string
}

/**
 * 获取 Windows 资源管理器当前文件夹路径
 * 支持标准 Explorer 窗口（通过 COM）和桌面窗口（回退到桌面路径）
 */
export function getWindowsExplorerPath(windowInfo: WindowsWindowInfo): string | null {
  return getExplorerFolderPathFromWindow(windowInfo, 'SystemCmd')
}

/**
 * 执行系统内置插件指令（含电源控制、回收站清理、截图、取色及文件管理器集成）。
 * @param command 系统插件功能码（对应 `internal-plugins/system/public/plugin.json` 的 `code`）。
 * @param ctx 主窗口、插件管理器与超级面板宿主上下文。
 * @param param 可选的匹配参数或文件列表载荷。
 * @returns 指令执行结果对象的 Promise。
 */
export async function executeSystemCommand(
  command: string,
  ctx: SystemCommandContext,
  param?: any
): Promise<any> {
  const execAsync = promisify(exec)

  const platform = process.platform

  let cmd = ''

  switch (command) {
    case 'clear':
      return handleClear(ctx)

    case 'clear-history':
      return handleClearHistory(ctx)

    case 'empty-recycle-bin':
    case 'empty-trash':
      return handleEmptyTrash(ctx)

    case 'reboot':
      if (platform === 'darwin') {
        cmd = 'osascript -e "tell application \\"System Events\\" to restart"'
      } else if (platform === 'win32') {
        cmd = 'shutdown /r /t 0'
      } else if (platform === 'linux') {
        cmd = 'systemctl reboot'
      }
      break

    case 'shutdown':
      if (platform === 'darwin') {
        cmd = 'osascript -e "tell application \\"System Events\\" to shut down"'
      } else if (platform === 'win32') {
        cmd = 'shutdown /s /t 0'
      } else if (platform === 'linux') {
        cmd = 'systemctl poweroff'
      }
      break

    case 'logoff':
      if (platform === 'darwin') {
        cmd = 'osascript -e "tell application \\"System Events\\" to log out"'
      } else if (platform === 'win32') {
        cmd = 'shutdown /l'
      } else if (platform === 'linux') {
        cmd =
          'gnome-session-quit --logout --no-prompt || xfce4-session-logout --logout || qdbus org.kde.ksmserver /KSMServer logout 0 0 0 || loginctl terminate-user $USER'
      }
      break

    case 'sleep':
      if (platform === 'darwin') {
        cmd = 'osascript -e "tell application \\"System Events\\" to sleep"'
      } else if (platform === 'win32') {
        ctx.mainWindow?.hide()
        cmd = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"`
      } else if (platform === 'linux') {
        cmd = 'systemctl suspend'
      }
      break

    // 锁定屏幕：macOS 使用 AppleScript 模拟 Ctrl+Cmd+Q，Windows 调用 user32.dll LockWorkStation
    case 'lock-screen':
      if (platform === 'darwin') {
        cmd =
          'osascript -e "tell application \\"System Events\\" to keystroke \\"q\\" using {control down, command down}"'
      } else if (platform === 'win32') {
        cmd = 'rundll32.exe user32.dll,LockWorkStation'
      } else if (platform === 'linux') {
        cmd = 'xdg-screensaver lock || gnome-screensaver-command -l'
      }
      break

    case 'search':
    case 'bing-search':
      // 旧的硬编码搜索指令，保留向后兼容
      if (command === 'search') {
        return handleTemplateSearch(ctx, param, 'https://www.baidu.com/s?wd={q}', '百度搜索')
      }
      return handleTemplateSearch(ctx, param, 'https://www.bing.com/search?q={q}', '必应搜索')

    case 'open-url':
      return handleOpenUrl(ctx, param)

    case 'open-folder':
      return handleOpenFolder(ctx, param)

    case 'window-info':
      return handleWindowInfo(ctx)

    case 'copy-path':
      return handleCopyPath(ctx, execAsync, param)

    case 'open-terminal':
      return handleOpenTerminal(ctx, execAsync, param)

    case 'color-picker':
      return handleColorPicker(ctx)

    case 'screenshot':
      return handleScreenshot(ctx)

    case 'add-to-wakeup-blacklist':
      return handleAddToWakeupBlacklist(ctx)

    default:
      return { success: false, error: `Unknown system command: ${command}` }
  }

  if (!cmd) {
    return { success: false, error: `Unsupported platform: ${platform}` }
  }

  console.log('[SystemCmd] 执行系统命令:', cmd)

  try {
    const { stdout, stderr } = await execAsync(cmd)
    if (stderr) console.error('[SystemCmd] 系统命令错误输出:', stderr)
    if (stdout) console.log('[SystemCmd] 系统命令输出:', stdout)

    ctx.finishLaunch()

    return { success: true }
  } catch (error) {
    console.error('[SystemCmd] 执行系统命令失败:', error)
    return { success: false, error: String(error) }
  }
}

/**
 * 停止插件并在原窗口显示清空后的搜索页。
 * @param ctx 系统指令上下文。
 * @returns 清理结果。
 */
function handleClear(ctx: SystemCommandContext): any {
  console.log('[SystemCmd] 执行 Clear 指令：停止所有插件')
  if (ctx.pluginManager) {
    ctx.pluginManager.killAllPlugins()
  }
  ctx.finishLaunch(false)
  return { success: true }
}

/**
 * 清除使用记录并在成功后收起宿主。
 * @param ctx 系统指令上下文。
 * @returns 清理结果。
 */
function handleClearHistory(ctx: SystemCommandContext): any {
  console.log('[SystemCmd] 执行清除使用记录')
  try {
    // 清空历史记录
    databaseAPI.dbPut('command-history', [])

    // 通知渲染进程刷新历史记录
    ctx.mainWindow?.webContents.send('history-changed')

    // 使用与普通启动一致的插件退出顺序。
    ctx.finishLaunch()

    console.log('[SystemCmd] 使用记录已清除')
    return { success: true }
  } catch (error) {
    console.error('[SystemCmd] 清除使用记录失败:', error)
    return { success: false, error: String(error) }
  }
}

/**
 * 执行跨平台原生清空回收站 / 清倒废纸篓指令。
 * @param ctx 系统指令执行上下文。
 * @returns 指令执行结果 Promise。
 */
async function handleEmptyTrash(ctx: SystemCommandContext): Promise<{
  success: boolean
  cancelled?: boolean
  alreadyEmpty?: boolean
  error?: string
}> {
  console.log('[SystemCmd] 执行清空回收站 / 废纸篓')
  const outcome = await confirmAndEmptyTrash({
    parentWindow: ctx.hostWindow ?? ctx.mainWindow,
    acquireBlurHideSuppression: () => windowManager.acquireBlurHideSuppression(),
    onConfirmed: () => {
      ctx.finishLaunch()
    },
    onEmptied: () => {
      invalidateSystemTrashIconCache()
    },
    onNotify: (payload) => {
      pluginToastAPI.showToast(payload)
    }
  })

  if (outcome.cancelled) {
    return { success: false, cancelled: true }
  }
  return outcome
}

/**
 * 通过浏览器打开模板搜索并在成功后收起宿主。
 * @param ctx 系统指令上下文。
 * @param param 搜索参数。
 * @param urlTemplate 含关键词占位符的网址。
 * @param label 日志中的搜索服务名称。
 * @returns 搜索启动结果。
 * @throws 浏览器启动失败时抛出原始错误。
 */
async function handleTemplateSearch(
  ctx: SystemCommandContext,
  param: any,
  urlTemplate: string,
  label: string
): Promise<any> {
  console.log(`[SystemCmd] 执行${label}:`, param)
  if (param?.payload) {
    const query = encodeURIComponent(param.payload)
    const url = urlTemplate.replace('{q}', query)
    await shell.openExternal(url)
    ctx.finishLaunch()
    return { success: true }
  }
  return { success: false, error: '缺少搜索关键词' }
}

/**
 * 执行截图：autoConfirm=false 进入编辑态由用户标注后再出图；
 * 仍保留写入剪贴板 + 通知的行为，并在返回值中携带 image/bounds 供工具调用链消费。
 * @param ctx 系统指令上下文
 * @returns 截图结果，包含 dataURL 与区域信息
 */
async function handleScreenshot(ctx: SystemCommandContext): Promise<any> {
  console.log('[SystemCmd] 执行截图（编辑态）')

  try {
    // autoConfirm=false：选区确定后进入编辑态，由用户标注/确认后再出图
    // 从超级面板启动截图时不做预截图优化，显式禁用预抓帧并传入面板宿主窗口，
    // 确保面板隐藏稳定后再抓全新帧，避免拍到面板界面。
    const result = await screenCapture(ctx.mainWindow || undefined, {
      autoConfirm: false,
      ...(ctx.isSuperPanelLaunch ? { usePrimedFrame: false } : {}),
      hostWindows: [ctx.hostWindow ?? null]
    })
    if (!result.image) {
      return { success: false, error: '未获取到截图内容' }
    }

    // 保留旧行为：写入剪贴板并通知用户
    clipboard.writeImage(nativeImage.createFromDataURL(result.image))

    new Notification({
      title: 'ZTools',
      body: '截图已复制到剪贴板'
    }).show()

    // 附带 image/bounds，供后续工具调用链使用
    return { success: true, image: result.image, bounds: result.bounds }
  } catch (error) {
    console.error('[SystemCmd] 截图失败:', error)
    return { success: false, error: String(error) }
  }
}

/**
 * 打开网址并在成功后收起宿主。
 * @param ctx 系统指令上下文。
 * @param param 目标网址参数。
 * @returns 打开结果。
 * @throws 浏览器启动失败时抛出原始错误。
 */
async function handleOpenUrl(ctx: SystemCommandContext, param: any): Promise<any> {
  console.log('[SystemCmd] 打开网址:', param)
  if (param?.payload) {
    let url = param.payload.trim()
    if (!url.match(/^https?:\/\//i)) {
      url = `https://${url}`
    }
    await shell.openExternal(url)
    ctx.finishLaunch()
    return { success: true }
  }
  return { success: false, error: '缺少网址' }
}

/**
 * 展示前一个活动窗口的坐标、尺寸与进程信息弹窗，视觉复用 ZDialog 原生子窗精简风格。
 *
 * @param ctx 系统指令执行上下文。
 * @returns 展示结果对象。
 */
function handleWindowInfo(ctx: SystemCommandContext): any {
  console.log('[SystemCmd] 执行窗口信息')
  const winInfo = windowManager.getPreviousActiveWindow()

  ctx.mainWindow?.hide()

  const items = [
    { label: '窗口标题', value: winInfo?.title || '未知' },
    { label: '坐标 X', value: winInfo?.x ?? '未知' },
    { label: '坐标 Y', value: winInfo?.y ?? '未知' },
    { label: '窗口宽度', value: winInfo?.width ?? '未知' },
    { label: '窗口高度', value: winInfo?.height ?? '未知' },
    { label: '进程 ID', value: winInfo?.pid ?? '未知' },
    { label: '应用', value: winInfo?.app || '未知' },
    { label: '应用位置', value: winInfo?.appPath || '未知' }
  ]

  // macOS 平台补充应用 Bundle ID，便于定位系统包信息。
  if (process.platform === 'darwin' && winInfo?.bundleId) {
    items.push({ label: '应用 ID', value: winInfo.bundleId })
  }

  // 对窗口标题与路径等外部文本执行 HTML 转义，防止特殊字符破坏布局或注入脚本。
  const infoRows = items
    .map(
      (item) =>
        `<div><dt>${escapeDialogHTML(item.label)}</dt><dd>${escapeDialogHTML(String(item.value))}</dd></div>`
    )
    .join('')

  const isDark = Boolean(nativeTheme?.shouldUseDarkColors)
  const html = renderPluginRequestDialog(
    {
      marker: 'ztools-window-info-dialog',
      testId: 'window-info-dialog',
      title: '窗口信息',
      closeButton: { attr: 'data-window-close', label: '关闭窗口' },
      styles: `
        .info-card {
          border: 1px solid var(--border);
          border-radius: 10px;
          background: var(--card-bg);
          padding: 2px 14px;
          font-size: 13px;
          line-height: 1.55;
        }
        .info-card > div {
          display: grid;
          grid-template-columns: 76px minmax(0, 1fr);
          gap: 12px;
          align-items: start;
          padding: 9px 0;
        }
        .info-card > div + div { border-top: 1px solid var(--divider); }
        .info-card dt {
          font-size: 12px;
          color: var(--text-secondary);
        }
        .info-card dd {
          font-family: var(--font-mono);
          font-size: 12px;
          color: var(--text);
          text-align: right;
          overflow-wrap: anywhere;
          word-break: break-all;
          user-select: text;
          -webkit-user-select: text;
          cursor: text;
        }
        .dialog-footer {
          justify-content: space-between;
        }
        .footer-hint {
          font-size: 12px;
          color: var(--text-muted);
        }
      `,
      body: `<dl class="info-card">${infoRows}</dl>`,
      footer: `
        <span class="footer-hint">点击窗口外部或按 Esc 关闭</span>
        <button type="button" class="btn btn-secondary" data-window-close>关闭</button>
      `,
      script: `
        document.addEventListener('click', (event) => {
          if (event.target instanceof HTMLButtonElement && event.target.hasAttribute('data-window-close')) {
            window.close()
          }
        })
        document.addEventListener('keydown', (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            window.close()
          }
        })
      `
    },
    isDark
  )

  // 创建独立无框信息窗，首帧绘制完成后再显示以避免闪白，并保持沙箱权限隔离。
  const infoWindow = new BrowserWindow({
    width: 500,
    height: 460,
    center: true,
    frame: false,
    show: false,
    hasShadow: true,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: resolveSharedSurfaceTokens(isDark).canvas,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true
    }
  })

  // 随系统切换明暗模式同步窗口原生底色，并阻断页面导航与外部开窗。
  attachPluginRequestThemeSync(infoWindow)
  infoWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  infoWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  infoWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && !infoWindow.isDestroyed()) {
      event.preventDefault()
      infoWindow.close()
    }
  })
  infoWindow.once('ready-to-show', () => {
    if (!infoWindow.isDestroyed()) infoWindow.show()
  })

  void infoWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {
    if (!infoWindow.isDestroyed()) infoWindow.destroy()
  })

  // 保留点击外部失焦即关的轻量查阅交互。
  infoWindow.on('blur', () => {
    if (!infoWindow.isDestroyed()) {
      infoWindow.close()
    }
  })

  return { success: true }
}

async function handleCopyPath(
  ctx: SystemCommandContext,
  execAsync: (cmd: string) => Promise<{ stdout: string; stderr: string }>,
  param?: any
): Promise<any> {
  const filePath = getSingleFilePathParam(param)
  console.log('[SystemCmd] 执行复制路径', filePath ? `(剪贴板文件: ${filePath})` : '(从窗口获取)')

  if (filePath) {
    clipboard.writeText(filePath)
    console.log('[SystemCmd] 已复制路径:', filePath)
    ctx.mainWindow?.hide()
    return { success: true, path: filePath }
  }

  const windowInfo =
    (param?.type === 'window' && param?.payload) || windowManager.getPreviousActiveWindow()

  if (!windowInfo) {
    return { success: false, error: '无法获取当前窗口信息' }
  }

  if (process.platform === 'win32') {
    const folderPath = getWindowsExplorerPath(windowInfo as WindowsWindowInfo)
    if (!folderPath) {
      return { success: false, error: '未读取到当前 "文件资源管理器" 窗口目录' }
    }

    clipboard.writeText(folderPath)
    console.log('[SystemCmd] 已复制路径:', folderPath)
    ctx.mainWindow?.hide()
    return { success: true, path: folderPath }
  }

  if (process.platform === 'darwin') {
    try {
      const script = `
      tell application "Finder"
        if (count of Finder windows) is 0 then
          return POSIX path of (desktop as alias)
        else
          return POSIX path of (target of front window as alias)
        end if
      end tell
    `
      const { stdout } = await execAsync(`osascript -e '${script}'`)
      const folderPath = stdout.trim()
      clipboard.writeText(folderPath)
      console.log('[SystemCmd] 已复制路径:', folderPath)
      ctx.mainWindow?.hide()
      return { success: true, path: folderPath }
    } catch (error) {
      console.error('[SystemCmd] 获取 Finder 路径失败:', error)
      return { success: false, error: String(error) }
    }
  }
  return { success: false, error: `不支持的平台: ${process.platform}` }
}

/**
 * 从窗口信息获取 macOS 访达当前目录路径
 */
async function getMacFinderPath(
  execAsync: (cmd: string) => Promise<{ stdout: string; stderr: string }>
): Promise<string> {
  const script = `
    tell application "Finder"
      if (count of Finder windows) is 0 then
        return POSIX path of (desktop as alias)
      else
        return POSIX path of (target of front window as alias)
      end if
    end tell
  `
  const { stdout } = await execAsync(`osascript -e '${script}'`)
  return stdout.trim()
}

/**
 * 在指定目录启动终端并在成功后收起宿主。
 * @param ctx 系统指令上下文。
 * @param execAsync 查询系统文件管理器所用的执行器。
 * @param param 文件或窗口参数。
 * @returns 终端启动结果。
 */
async function handleOpenTerminal(
  ctx: SystemCommandContext,
  execAsync: (cmd: string) => Promise<{ stdout: string; stderr: string }>,
  param?: any
): Promise<any> {
  const folderPath = getSingleFilePathParam(param)
  console.log(
    '[SystemCmd] 执行在终端打开',
    folderPath ? `(剪贴板文件夹: ${folderPath})` : '(从窗口获取)'
  )

  try {
    let targetPath: string | null = folderPath ?? null

    // 如果没有提供路径，从窗口获取
    if (!targetPath) {
      const windowInfo =
        (param?.type === 'window' && param?.payload) || windowManager.getPreviousActiveWindow()
      if (!windowInfo) {
        return { success: false, error: '无法获取当前窗口信息' }
      }

      if (process.platform === 'darwin') {
        targetPath = await getMacFinderPath(execAsync)
      } else if (process.platform === 'win32') {
        targetPath = getWindowsExplorerPath(windowInfo as WindowsWindowInfo)
        if (!targetPath) {
          return { success: false, error: '无法获取资源管理器路径' }
        }
      } else if (process.platform === 'linux') {
        // linux获取当前目录路径的方式待定，先写home目录
        targetPath = os.homedir()
      }
    }

    if (!targetPath) {
      return { success: false, error: '无法确定目标路径' }
    }

    // 打开终端（统一走 terminalLauncher，按用户配置分发）
    const launched = await terminalLauncher.openInTerminal(targetPath)
    if (!launched) {
      return { success: false, error: '无法启动终端' }
    }

    console.log('[SystemCmd] 已在终端打开:', targetPath)
    ctx.finishLaunch()
    return { success: true }
  } catch (error) {
    console.error('[SystemCmd] 在终端打开失败:', error)
    return { success: false, error: String(error) }
  }
}

/**
 * 通过系统文件管理器定位目标，成功后收起宿主。
 * @param ctx 系统指令上下文。
 * @param param 文件或目录路径参数。
 * @returns 定位结果。
 * @throws 系统文件管理器调用异常时抛出原始错误。
 */
async function handleOpenFolder(ctx: SystemCommandContext, param: any): Promise<any> {
  console.log('[SystemCmd] 前往文件夹:', param)
  if (!param?.payload) {
    return { success: false, error: '缺少路径' }
  }

  let targetPath: string = param.payload.trim()

  // 展开 ~ 为用户主目录
  if (targetPath.startsWith('~')) {
    const os = await import('os')
    targetPath = os.homedir() + targetPath.slice(1)
  }

  const fs = await import('fs')
  let stat: import('fs').Stats | null = null
  try {
    stat = fs.statSync(targetPath)
  } catch {
    // 路径不存在，仍尝试 openPath（让系统报错）
  }

  if (stat && stat.isFile()) {
    // 是文件：在 Finder/Explorer 中高亮显示文件
    shell.showItemInFolder(targetPath)
    ctx.finishLaunch()
    return { success: true }
  }

  const errorMessage = await shell.openPath(targetPath)
  if (errorMessage) {
    console.error('[SystemCmd] 前往文件夹失败:', errorMessage)
    return { success: false, error: errorMessage }
  }

  ctx.finishLaunch()
  return { success: true }
}

function handleColorPicker(ctx: SystemCommandContext): Promise<any> {
  console.log('[SystemCmd] 执行屏幕取色')
  ctx.mainWindow?.hide()

  return new Promise((resolve) => {
    try {
      ColorPicker.start((result) => {
        if (result.success && result.hex) {
          clipboard.writeText(result.hex)
          console.log('[SystemCmd] 已复制颜色值:', result.hex)
          if (Notification.isSupported()) {
            new Notification({ title: 'ZTools', body: `已复制颜色值: ${result.hex}` }).show()
          }
          resolve({ success: true, hex: result.hex })
        } else {
          console.log('[SystemCmd] 取色已取消')
          resolve({ success: false, error: '取色已取消' })
        }
      })
    } catch (error) {
      console.error('[SystemCmd] 取色失败:', error)
      resolve({ success: false, error: String(error) })
    }
  })
}

/**
 * 添加到唤醒黑名单：将唤醒前活动窗口的应用加入黑名单
 */
function handleAddToWakeupBlacklist(ctx: SystemCommandContext): any {
  const winInfo = windowManager.getPreviousActiveWindow()
  if (!winInfo?.app) {
    return { success: false, error: '无法获取当前窗口信息' }
  }

  const settings = databaseAPI.dbGet('settings-general') || {}
  const blacklist: Array<{ app: string; bundleId?: string; label?: string }> =
    settings.wakeupBlacklist ?? []

  const appName = winInfo.app

  // 去重：macOS 按 bundleId，Windows 按 app 名称
  const isDuplicate =
    process.platform === 'darwin' && winInfo.bundleId
      ? blacklist.some((item) => item.bundleId === winInfo.bundleId)
      : blacklist.some((item) => item.app.toLowerCase() === appName.toLowerCase())

  if (isDuplicate) {
    ctx.mainWindow?.hide()
    if (Notification.isSupported()) {
      new Notification({ title: 'ZTools', body: `${appName} 已在唤醒黑名单中` }).show()
    }
    return { success: false, error: '该应用已在唤醒黑名单中' }
  }

  const label = appName.replace(/\.(exe|app)$/i, '')
  blacklist.push({
    app: appName,
    bundleId: winInfo.bundleId,
    label
  })

  databaseAPI.dbPut('settings-general', { ...settings, wakeupBlacklist: blacklist })
  windowManager.updateWakeupBlacklist(blacklist)

  ctx.mainWindow?.hide()
  if (Notification.isSupported()) {
    new Notification({
      title: 'ZTools',
      body: `已将 ${label} 添加到唤醒黑名单`
    }).show()
  }
  return { success: true }
}
