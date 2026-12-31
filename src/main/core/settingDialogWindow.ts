import {
  app,
  BrowserWindow,
  screen,
  type HandlerDetails,
  type WebContents,
  type WebContentsView,
  type WindowOpenHandlerResponse
} from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { watchDisplayLayout } from '../utils/displayLayout'
import { getModalWindowOptions, positionModalWindow } from '../utils/modalWindow'
import { attachHostWindowAppearance } from '../utils/windowMaterial'
import floatingOverlayWindowManager from './floatingOverlayWindowManager'
import { getInternalPluginPath } from './internalPlugins'

const DIALOG_NAME =
  /^ztools-setting-dialog-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const DIALOG_SIZE = /^width=([1-9]\d{0,4}),height=([1-9]\d{0,4})$/
const READY_TIMEOUT_MS = 10_000

export interface PluginViewHost {
  name: string
  path: string
  getParent(view: WebContentsView): BrowserWindow | null
  acquireBlurProtection(parent: BrowserWindow): (() => void) | undefined
}

interface Dialog {
  name: string
  window: BrowserWindow
  timer?: ReturnType<typeof setTimeout>
  width: number
  height: number
}

/**
 * 按内置加载器使用的实体目录和运行环境确定可信设置入口。
 * @param host 插件管理器登记的视图身份。
 * @returns 仅随包设置插件可用的入口地址，其他插件返回 undefined。
 */
export function getSettingDialogEntry(host: PluginViewHost): string | undefined {
  if (host.name !== 'setting') return
  const root = getInternalPluginPath('setting')
  if (host.path !== (app.isPackaged ? root : path.join(root, 'public'))) return
  if (app.isPackaged) return pathToFileURL(path.join(root, 'index.html')).href

  // 开发时仅接受本机设置服务器和隔离 E2E 端口，拒绝远程开发入口。
  const entry = URL.parse(process.env.ZTOOLS_SETTING_DEV_SERVER_URL || 'http://localhost:5177')
  if (entry?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(entry.hostname)) {
    return entry.href
  }
  return undefined
}

/** 同一设置文档持有的模态窗口栈，所有 IPC 均绑定原视图。 */
export class SettingDialogWindow {
  private readonly stack: Dialog[] = []
  private readonly caller: WebContents
  private parent?: BrowserWindow
  private releaseBlur?: () => void
  private stopWatchingLayout?: () => void
  private trustedDocument = false

  /**
   * 绑定设置主文档的就绪、关闭和销毁通知。
   * @param view 内置设置插件的主视图。
   * @param host 动态解析主窗或分离宿主的接口。
   * @param entry 从实体目录和运行环境得到的可信入口。
   * @returns 无返回值。
   */
  constructor(
    private readonly view: WebContentsView,
    private readonly host: PluginViewHost,
    private readonly entry: string
  ) {
    const caller = view.webContents
    this.caller = caller
    // 子窗只承载 DOM，尺寸和关闭请求始终来自原设置页面的顶层框架。
    caller.ipc.on('setting-dialog:ready', (event, name, width, height) => {
      if (event.senderFrame !== caller.mainFrame || this.resolveParent() !== this.parent) return
      const dialog = this.stack.find((item) => item.name === name)
      if (
        !dialog ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return
      }

      // 首次挂载解除超时，后续观察到正文变化时只调整尺寸，不抢回焦点。
      const first = !!dialog.timer
      clearTimeout(dialog.timer)
      dialog.timer = undefined
      dialog.width = Math.ceil(width)
      dialog.height = Math.ceil(height)
      if (first) this.show()
      else this.position(dialog)
    })
    caller.ipc.on('setting-dialog:close', (event, name) => {
      if (event.senderFrame !== caller.mainFrame || this.resolveParent() !== this.parent) return
      const dialog = this.stack.find((item) => item.name === name)
      if (dialog) this.closeFrom(dialog)
    })
    caller.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      // 被外链拦截器取消的导航仍沿用原始文档，只有提交后才更新入口身份。
      if (isMainFrame && !isSameDocument) this.closeAll()
    })
    caller.on('did-navigate', (_event, url) => {
      // 按实际提交的文档授权，避免其他页面用 history 修改地址后取得权限。
      this.trustedDocument = url.split('#')[0] === this.entry
    })
    caller.on('render-process-gone', this.closeAll)
    caller.once('destroyed', this.closeAll)
  }

  /**
   * 确认原设置入口仍是可接收消息的顶层文档，包含后台缓存中的设置页。
   * @returns 当前设置 WebContents 存活且文档身份可信时为 true。
   */
  private isTrustedCaller(): boolean {
    const { caller } = this
    // 新建弹窗与投递通知都以原 WebContents 的存活状态和已提交入口为准。
    return (
      this.trustedDocument &&
      !caller.isDestroyed() &&
      !caller.isCrashed() &&
      caller.getURL().split('#')[0] === this.entry
    )
  }

  /**
   * 确认当前文档仍是已挂载的设置主视图，排除后台缓存和正在关闭的宿主。
   * @returns 当前实际宿主，无效时返回 null。
   */
  private resolveParent(): BrowserWindow | null {
    if (!this.isTrustedCaller()) return null
    const parent = this.host.getParent(this.view)
    if (!parent || parent.isDestroyed() || !parent.contentView.children.includes(this.view)) {
      return null
    }
    return parent
  }

  /**
   * 解析原设置文档为浮层指定的栈顶子窗。
   * @param name 原设置文档提交的子窗名称，由主进程与已登记的栈顶窗口核对。
   * @returns 可交互子窗的页面，名称、宿主或文档失效时返回 null。
   */
  public resolveOverlayAnchor(name: string): WebContents | null {
    const parent = this.resolveParent()
    const dialog = this.stack.at(-1)
    // 只接受就绪且可交互的最上层，拒绝后台、旧子窗和未登记的窗口。
    if (
      !parent ||
      parent !== this.parent ||
      !parent.isVisible() ||
      parent.isMinimized() ||
      this.view.getBounds().height <= 0 ||
      !dialog ||
      dialog.name !== name ||
      dialog.timer ||
      dialog.window.isDestroyed() ||
      !dialog.window.isVisible()
    ) {
      return null
    }
    return dialog.window.webContents
  }

  /**
   * 只接受设置主文档按约定发起的空白窗口，不解析任何额外窗口选项。
   * @param details Electron 解析后的开窗请求。
   * @returns 拒绝请求或由 Electron 关联原生子窗与同源 WindowProxy 的配置。
   */
  public open(details: HandlerDetails): WindowOpenHandlerResponse {
    const { url, frameName, features, postBody } = details
    const size = DIALOG_SIZE.exec(features)
    const parent = this.resolveParent()
    // Electron 的开窗回调不带发起帧，文档包含子框架时拒绝授权。
    if (
      !parent ||
      !parent.isVisible() ||
      parent.isMinimized() ||
      this.view.getBounds().height <= 0 ||
      this.view.webContents.mainFrame.frames.length ||
      (this.parent && this.parent !== parent) ||
      url !== 'about:blank' ||
      postBody ||
      !DIALOG_NAME.test(frameName) ||
      !size ||
      this.stack.some((item) => item.name === frameName)
    ) {
      return { action: 'deny' }
    }

    // 原生窗口在正文就绪前也可能分配渲染表面，初始尺寸同样限制在宿主工作区内。
    const { workArea } = screen.getDisplayMatching(parent.getBounds())
    const width = Math.min(Number(size[1]), workArea.width)
    const height = Math.min(Number(size[2]), workArea.height)
    const owner = this.stack.at(-1)?.window ?? parent
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...getModalWindowOptions(owner, width, height),
        title: '设置',
        webPreferences: {
          nodeIntegration: false,
          webviewTag: false,
          allowRunningInsecureContent: false,
          backgroundThrottling: false,
          additionalArguments: []
        }
      },
      /**
       * 沿用原始 WebContents，重新 loadURL 会丢失 opener 与 Teleport 目标。
       * @param options Electron 合并并关联原始页面后的窗口参数。
       * @returns 已绑定防护和生命周期的原始子页面。
       * @throws 原生窗口或外观初始化失败时清理资源并重新抛出。
       */
      createWindow: (options) => {
        let window: BrowserWindow | undefined
        try {
          if (!this.parent) this.bindParent(parent)
          window = new BrowserWindow(options)
          this.bindDialog({ name: frameName, window, width: 0, height: 0 })
          attachHostWindowAppearance(window, { referenceWindow: parent })
          return window.webContents
        } catch (error) {
          // 构造失败也必须归还失焦保护，嵌套失败时保留已打开的父级表单。
          if (window && !window.isDestroyed()) window.destroy()
          if (!this.stack.length) this.closeAll()
          throw error
        }
      }
    }
  }

  /**
   * 在第一个原生窗口构造前绑定宿主，防止焦点移交触发主窗隐藏。
   * @param parent 当前设置视图实际所属的宿主。
   * @returns 无返回值。
   */
  private bindParent(parent: BrowserWindow): void {
    this.parent = parent
    this.releaseBlur = this.host.acquireBlurProtection(parent)
    this.stopWatchingLayout = watchDisplayLayout(this.layout)
    parent.on('move', this.layout)
    parent.on('hide', this.hide)
    parent.on('minimize', this.hide)
    parent.on('show', this.show)
    parent.on('restore', this.show)
    parent.on('closed', this.closeAll)
    app.on('before-quit', this.closeAll)
  }

  /**
   * 限制空白子窗的导航和原生操作，将系统关闭交还 Vue 的受控关闭逻辑。
   * @param dialog 新建且尚未显示的模态子窗。
   * @returns 无返回值。
   */
  private bindDialog(dialog: Dialog): void {
    const { window } = dialog
    const contents = window.webContents
    // 新模态层接管交互前收起旧栈顶的原生浮层，避免其覆盖确认框。
    const previous = this.stack.at(-1)?.window ?? this.parent
    if (previous) floatingOverlayWindowManager.closeForHiddenHost(previous)
    this.stack.push(dialog)
    window.once('closed', () => this.closeFrom(dialog))
    dialog.timer = setTimeout(() => this.closeFrom(dialog), READY_TIMEOUT_MS)

    // about:blank 可能继承 opener 选项，禁止进入其他页面、挂载 webview 或继续开窗。
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-frame-navigate', (event) => event.preventDefault())
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.on('content-bounds-updated', (event) => event.preventDefault())
    contents.on('did-start-navigation', ({ url, isMainFrame }) => {
      if (isMainFrame && (url !== 'about:blank' || !dialog.timer)) this.closeFrom(dialog)
    })
    contents.once('render-process-gone', () => this.closeFrom(dialog))
    window.on('close', (event) => {
      event.preventDefault()
      if (dialog !== this.stack.at(-1)) return
      if (dialog.timer || contents.isDestroyed()) return this.closeFrom(dialog)
      // 固定事件名，不拼接来自插件或表单的脚本文本。
      void contents
        .executeJavaScript("window.dispatchEvent(new Event('ztools-dialog-close'))")
        .catch(() => this.closeFrom(dialog))
    })
  }

  /**
   * 宿主临时隐藏时保留登录轮询、表单和窗口引用。
   * @returns 无返回值。
   */
  private hide = (): void => {
    for (const { window } of [...this.stack].reverse()) {
      if (!window.isDestroyed()) window.hide()
    }
  }

  /**
   * 从栈底依次恢复就绪窗口，只聚焦当前可操作的最上层。
   * @returns 无返回值。
   */
  private show = (): void => {
    const parent = this.resolveParent()
    if (!parent || parent !== this.parent) return this.closeAll()
    if (!parent.isVisible() || parent.isMinimized()) return
    let top: BrowserWindow | undefined
    for (const dialog of this.stack) {
      if (dialog.timer || dialog.window.isDestroyed()) break
      this.position(dialog)
      if (!dialog.window.isVisible()) dialog.window.show()
      top = dialog.window
    }
    top?.focus()
  }

  /**
   * 在跨屏或工作区变化时重新限位整个窗口栈。
   * @returns 无返回值。
   */
  private layout = (): void => {
    for (const dialog of this.stack) this.position(dialog)
  }

  /**
   * 按宿主所在显示器安放已挂载正文的窗口。
   * @param dialog 需要限位的模态窗口。
   * @returns 无返回值。
   */
  private position(dialog: Dialog): void {
    if (!dialog.timer && this.parent) {
      positionModalWindow(dialog.window, this.parent, dialog.width, dialog.height)
    }
  }

  /**
   * 获取是否仍有表单占用设置实例，避免临时隐藏期间触发空闲回收。
   * @returns 存在待就绪或已显示的模态窗口时为 true。
   */
  public isOpen(): boolean {
    return this.stack.length > 0
  }

  /**
   * 销毁指定表单及其上层确认框，通知原设置页清理，并在失焦保护内恢复有效父级的焦点。
   * @param dialog 开始关闭的窗口，缺省时清空整个栈且不恢复焦点。
   * @returns 无返回值。
   */
  private closeFrom(dialog?: Dialog): void {
    const index = dialog ? this.stack.indexOf(dialog) : 0
    if (index < 0) return
    // 先移出栈再销毁，避免同步 closed 回调重复释放资源。
    const closed = this.stack.splice(index).reverse()
    for (const item of closed) {
      clearTimeout(item.timer)
      // 先解除复用浮层的父子关系，再销毁它的模态宿主。
      floatingOverlayWindowManager.closeForHiddenHost(item.window)
      if (!item.window.isDestroyed()) item.window.destroy()
    }
    // destroy 不保证触发子窗 pagehide；缓存设置页仍须按嵌套顺序清理对应会话。
    if (closed.length && this.isTrustedCaller()) {
      try {
        this.caller.send(
          'setting-dialog:closed',
          closed.map((item) => item.name)
        )
      } catch {
        // 文档恰好退出时仍继续释放宿主监听和失焦保护。
      }
    }
    const parent = this.parent
    if (!parent) return
    try {
      if (
        dialog &&
        this.resolveParent() === parent &&
        parent.isVisible() &&
        !parent.isMinimized()
      ) {
        if (this.stack.length) this.show()
        else {
          parent.focus()
          this.view.webContents.focus()
        }
      }
    } finally {
      if (!this.stack.length) {
        this.parent = undefined
        parent.off('move', this.layout)
        parent.off('hide', this.hide)
        parent.off('minimize', this.hide)
        parent.off('show', this.show)
        parent.off('restore', this.show)
        parent.off('closed', this.closeAll)
        app.off('before-quit', this.closeAll)
        this.stopWatchingLayout?.()
        this.releaseBlur?.()
        this.stopWatchingLayout = undefined
        this.releaseBlur = undefined
      }
    }
  }

  /**
   * 宿主退出、视图切换或页面失效时销毁所有子窗，不向旧页面交还焦点。
   * @returns 无返回值。
   */
  public closeAll = (): void => this.closeFrom()
}
