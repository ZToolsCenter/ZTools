import { WebContentsView, type WebContents } from 'electron'
import mainPreload from '../../../../resources/preload.js?asset'
import { getPluginSessionPartition } from '../../../shared/pluginRuntimeNamespace'
import databaseAPI from '../../api/shared/database'
import { GLOBAL_SCROLLBAR_CSS } from '../../core/globalStyles'
import { registerIconProtocolForSession } from '../../core/iconProtocol'
import { isBundledInternalPlugin } from '../../core/internalPlugins'
import { registerExternalLinkInterceptor } from '../../core/pluginExternalLinks'
import { ensurePluginSessionPreload } from '../../core/pluginSessionPreload'
import {
  getSettingDialogEntry,
  SettingDialogWindow,
  type PluginViewHost
} from '../../core/settingDialogWindow'
import { buildPluginThemeCSS, getCurrentPluginThemeState } from '../../core/pluginTheme'
import devToolsShortcut from '../../utils/devToolsShortcut'
import { openPluginSession } from '../../utils/pluginSessionStorage'
import proxyManager from '../proxyManager'

console.log('[Plugin] mainPreload', mainPreload)

const PLUGIN_PROXY_TIMEOUT_MS = 3000
const settingDialogs = new WeakMap<WebContents, SettingDialogWindow>()

/**
 * 读取视图创建时登记的设置窗口栈，不为普通插件分配管理器。
 * @param view 插件主视图或该视图的 WebContents。
 * @returns 该视图独有的模态管理器，普通插件返回 undefined。
 */
export function getSettingDialogs(
  view: WebContentsView | WebContents
): SettingDialogWindow | undefined {
  // 只登记原始视图，独立子窗无法凭自己的发送者身份查到栈。
  return settingDialogs.get(view instanceof WebContentsView ? view.webContents : view)
}

interface MainWindowViewEvents {
  isCurrentView(): boolean
  canOpenDevTools(): boolean
  toggleDevTools(): void
  focus(): void
  detach(): void
  kill(): void
  renderExit(): void
}

/**
 * 创建并配置插件共享的 Session，包括 preload、代理和图标协议。
 * @param pluginName 插件名称。
 * @param pluginPath 插件实体路径。
 * @returns 完成配置的插件 Session。
 * @throws Session 创建、preload 注册或图标协议配置失败时抛出原始错误。
 */
export async function setupPluginSession(
  pluginName: string,
  pluginPath: string
): Promise<Electron.Session> {
  const partition = getPluginSessionPartition(pluginName)
  console.log('[Plugin] 设置插件 Session:', { pluginName, pluginPath, partition })
  const sess = openPluginSession(pluginName)
  // 主视图重建和独立窗口共享会话，宿主 preload 只注册一次。
  ensurePluginSessionPreload(sess, mainPreload)
  // 代理配置先于页面就绪计时，单独限制等待时间以便插件继续启动。
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const proxySetup = Promise.resolve().then(() =>
      proxyManager.applyProxyToSession(sess, `插件 ${pluginName}`)
    )
    // 超时后若底层代理配置延迟拒绝，吞掉二次拒绝避免触发未处理异常。
    proxySetup.catch(() => {})
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('代理配置超时')), PLUGIN_PROXY_TIMEOUT_MS)
    })
    await Promise.race([proxySetup, timeout])
  } catch (error) {
    console.warn('[Plugin] 插件 Session 代理配置失败:', { pluginName, pluginPath, error })
  } finally {
    clearTimeout(timer)
  }
  if (isBundledInternalPlugin(pluginName)) {
    registerIconProtocolForSession(sess)
  }
  return sess
}

/**
 * 使用插件会话和可选的插件 preload 创建视图。
 * @param sess 插件共享的 Session。
 * @param preloadPath 插件自定义 preload 的绝对路径。
 * @param host 视图身份及宿主窗口查询接口。
 * @returns 尚未挂载到宿主的插件视图。
 */
export function createPluginWebContentsView(
  sess: Electron.Session,
  preloadPath: string | undefined,
  host: PluginViewHost
): WebContentsView {
  // 只有真实设置主视图的 preload 需要暴露私有消息桥。
  const entry = getSettingDialogEntry(host)
  const view = new WebContentsView({
    webPreferences: {
      ...(entry ? { additionalArguments: ['--ztools-setting-dialog-host'] } : {}),
      backgroundThrottling: false,
      contextIsolation: false,
      nodeIntegration: false,
      webSecurity: false,
      sandbox: false,
      allowRunningInsecureContent: true,
      webviewTag: true,
      preload: preloadPath,
      session: sess,
      defaultFontSize: 14
    }
  })
  view.setBackgroundColor('#00000000')
  // 外链拦截随视图而非宿主注册，分离后继续使用同一份权限与事件监听。
  const dialogs = entry ? new SettingDialogWindow(view, host, entry) : undefined
  if (dialogs) settingDialogs.set(view.webContents, dialogs)
  registerExternalLinkInterceptor(view.webContents, dialogs)
  return view
}

/**
 * 为新的插件文档注入滚动条样式和当前主题变量。
 * @param view 所属插件视图。
 * @returns 无返回值。
 */
export function applyPluginViewStyles(view: WebContentsView): void {
  void view.webContents.insertCSS(GLOBAL_SCROLLBAR_CSS)
  void view.webContents.insertCSS(buildPluginThemeCSS(getCurrentPluginThemeState()))
}

/**
 * 为主窗口插件注册快捷键、焦点和退出监听。
 * @param view 主窗口中的插件视图。
 * @param pluginPath 实例对应的插件路径。
 * @param callbacks 由插件管理器提供的宿主操作。
 * @returns 无返回值。
 */
export function registerMainWindowPluginEvents(
  view: WebContentsView,
  pluginPath: string,
  callbacks: MainWindowViewEvents
): void {
  view.webContents.on('devtools-opened', () => {
    if (!callbacks.canOpenDevTools() && !view.webContents.isDestroyed()) {
      console.warn('[Plugin] 已阻止闭源插件开发者工具:', pluginPath)
      view.webContents.closeDevTools()
      return
    }
    console.log('[Plugin] 插件开发者工具已打开')
  })

  view.webContents.on('focus', () => {
    // 分离会复用页面，之后的焦点跟踪由独立宿主接管。
    if (!callbacks.isCurrentView()) return
    callbacks.focus()
    if (!view.webContents.isDestroyed()) {
      devToolsShortcut.register(view.webContents, callbacks.toggleDevTools)
    }
  })

  view.webContents.on('blur', () => {
    if (callbacks.isCurrentView()) devToolsShortcut.unregister()
  })

  // Cmd+D / Ctrl+D 和 Cmd+Q / Ctrl+Q 快捷键。
  view.webContents.on('before-input-event', (event, input) => {
    // 不能按路径判断：同一路径可能另有主窗口实例。也不要吞掉分离页面自己的按键。
    if (!callbacks.isCurrentView()) return
    if (
      input.type === 'keyDown' &&
      (input.key === 'd' || input.key === 'D') &&
      (input.meta || input.control)
    ) {
      event.preventDefault()
      console.log('[Plugin] 插件视图检测到 Cmd+D 快捷键')
      callbacks.detach()
    }

    if (
      input.type === 'keyDown' &&
      (input.key === 'q' || input.key === 'Q') &&
      (input.meta || input.control)
    ) {
      const settings = databaseAPI.dbGet('settings-general') || {}
      if (settings?.builtinAppShortcutsEnabled?.killPlugin === false) {
        // 禁用时让按键传到渲染进程，供快捷键输入框录制。
        return
      }
      event.preventDefault()
      console.log('[Plugin] 插件视图检测到 Cmd+Q 快捷键，终止插件')
      callbacks.kill()
    }
  })

  view.webContents.on('render-process-gone', (_event, details) => {
    console.log('[Plugin] 插件进程已退出:', {
      pluginPath,
      reason: details.reason,
      exitCode: details.exitCode
    })
    callbacks.renderExit()
  })
}
