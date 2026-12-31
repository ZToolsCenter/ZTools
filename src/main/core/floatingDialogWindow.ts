import { BrowserWindow, screen, type WebContents } from 'electron'
import type {
  FloatingDialogAppearance,
  FloatingDialogClosed,
  FloatingDialogCommandAppearance,
  FloatingDialogRequest,
  FloatingDialogSubmitResult
} from '@shared/floatingDialog'
import { getPreloadPath } from '../utils/appBundlePath'
import { clampBounds, watchDisplayLayout } from '../utils/displayLayout'
import { loadFloatingOverlayWindow } from '../utils/floatingOverlay'
import { attachHostWindowAppearance, getHostAppearanceWindowOptions } from '../utils/windowMaterial'

const WIDTH = 440
const HEIGHT = 360
const READY_TIMEOUT_MS = 10_000
const OPEN_ERROR = '无法打开外观编辑窗口'

interface FloatingDialogHost {
  acquireBlurHideSuppression: () => () => void
  getWindowAppearance: (window: BrowserWindow) => FloatingDialogAppearance
}

interface DialogSession {
  id: number
  window: BrowserWindow
  contents: WebContents
  releaseBlurProtection: () => void
  stopWatchingLayout?: () => void
  readyTimer?: ReturnType<typeof setTimeout>
  ready: boolean
  saving: boolean
  result: Omit<FloatingDialogClosed, 'id'>
}

/**
 * 校验从窗口发送的指令外观草稿，只接受显示标题和组件生成的 PNG。
 * @param value 弹窗提交的草稿，null 表示恢复默认。
 * @returns 提取后的草稿，无效时返回 undefined。
 */
function parseAppearance(value: unknown): FloatingDialogCommandAppearance | null | undefined {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  // 仅转发可编辑字段，限制 IPC 传输的图标体积及格式。
  const { title, icon } = value as FloatingDialogCommandAppearance
  if (title !== undefined && (typeof title !== 'string' || title.length > 80)) return undefined
  if (
    icon !== undefined &&
    (typeof icon !== 'string' ||
      icon.length > 64 * 1024 ||
      !icon.startsWith('data:image/png;base64,'))
  ) {
    return undefined
  }
  return { title, icon }
}

/** 管理主搜索页面发起的独立原生模态窗口。 */
export class FloatingDialogWindow {
  private session?: DialogSession
  private readonly caller: WebContents

  /**
   * 将弹窗 IPC 与主搜索页面及其生命周期绑定。
   * @param parent 当前主搜索宿主。
   * @param host 宿主提供的外观及失焦保护能力。
   * @returns 无返回值。
   */
  public constructor(
    private readonly parent: BrowserWindow,
    private readonly host: FloatingDialogHost
  ) {
    const caller = parent.webContents
    this.caller = caller
    // 使用宿主专属 IPC，只接受该窗口顶层页面发起或完成的请求。
    caller.ipc.on('floating-dialog:open', (event, request?: FloatingDialogRequest) => {
      if (event.senderFrame === caller.mainFrame) void this.open(request)
    })
    caller.ipc.on('floating-dialog:host-close', (event, id?: number) => {
      if (event.senderFrame === caller.mainFrame && this.session?.id === id) this.close(false)
    })
    caller.ipc.on('floating-dialog:submit-result', (event, result?: FloatingDialogSubmitResult) => {
      const session = this.session
      if (event.senderFrame !== caller.mainFrame || !session?.saving || session.id !== result?.id) {
        return
      }
      // 只有宿主确认写入后才关闭，失败保留当前窗口并允许再次提交。
      if (typeof result.error === 'string' && result.error) {
        session.saving = false
        session.contents.send('floating-dialog:error', result.error)
      } else if (result.error === undefined) {
        this.close(true)
      }
    })

    /**
     * 宿主离开时销毁弹窗并释放失焦保护。
     * @returns 无返回值。
     */
    const invalidate = (): void => this.close(false)
    parent.on('hide', invalidate)
    parent.on('minimize', invalidate)
    parent.on('close', invalidate)
    parent.once('closed', invalidate)
    caller.on('render-process-gone', invalidate)
    caller.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) invalidate()
    })
  }

  /**
   * 检查宿主是否有一个正在准备或显示的独立弹窗。
   * @returns 活动会话存在时返回 true。
   */
  public isOpen(): boolean {
    return this.session !== undefined
  }

  /**
   * 创建并加载单个弹窗会话，待正文挂载后再显示。
   * @param request 宿主的弹窗类型、数据及请求标识。
   * @returns 入口加载完成或失败后结束的 Promise。
   */
  private async open(request?: FloatingDialogRequest): Promise<void> {
    if (!request || !Number.isSafeInteger(request.id) || request.id < 1) return
    const { id, payload } = request
    const appearance = payload?.appearance
    // 拒绝重入与隐藏宿主，仅接受受支持的弹窗数据。
    if (this.session?.id === id) return
    if (
      this.session ||
      this.parent.isDestroyed() ||
      !this.parent.isVisible() ||
      this.parent.isMinimized() ||
      payload?.kind !== 'command-appearance' ||
      typeof payload.name !== 'string' ||
      (payload.icon !== undefined && typeof payload.icon !== 'string') ||
      (appearance !== undefined &&
        (!appearance ||
          typeof appearance !== 'object' ||
          (appearance.title !== undefined && typeof appearance.title !== 'string') ||
          (appearance.icon !== undefined && typeof appearance.icon !== 'string')))
    ) {
      this.notifyClosed({ id, restoreFocus: false, error: OPEN_ERROR })
      return
    }

    let session: DialogSession | undefined
    let window: BrowserWindow | undefined
    // 构造原生模态窗口本身也可能转移焦点，提前持有宿主的失焦保护。
    const releaseBlurProtection = this.host.acquireBlurHideSuppression()
    try {
      // 使用共享材质，普通模态子窗由 Electron 管理层级和父窗输入。
      window = new BrowserWindow({
        ...getHostAppearanceWindowOptions(this.parent),
        type: undefined,
        parent: this.parent,
        modal: true,
        show: false,
        frame: false,
        width: WIDTH,
        height: HEIGHT,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        title: '自定义外观',
        webPreferences: {
          preload: getPreloadPath('floating-dialog.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false
        }
      })
      const contents = window.webContents
      session = {
        id,
        window,
        contents,
        releaseBlurProtection,
        ready: false,
        saving: false,
        result: { restoreFocus: false, error: OPEN_ERROR }
      }
      this.session = session
      window.once('closed', () => this.finishClose(id))
      this.bindDialog(session)

      // 等待页面注册监听并绘制正文，超时也回收保护和原生窗口。
      attachHostWindowAppearance(window, { referenceWindow: this.parent })
      session.readyTimer = setTimeout(() => this.close(false, OPEN_ERROR), READY_TIMEOUT_MS)
      await loadFloatingOverlayWindow(window, 'floating-dialog.html')
      if (this.session !== session) return
      contents.send('floating-dialog:init', {
        payload: {
          kind: payload.kind,
          name: payload.name,
          icon: payload.icon,
          appearance: appearance && { title: appearance.title, icon: appearance.icon }
        },
        appearance: this.host.getWindowAppearance(window)
      })
    } catch (error) {
      // 已登记的会话统一从 closed 清理，构造中失败的窗口直接销毁。
      console.warn('[FloatingDialog] 打开窗口失败', error)
      if (session && this.session === session) this.close(false, OPEN_ERROR)
      if (!session) {
        releaseBlurProtection()
        if (window && !window.isDestroyed()) window.destroy()
        this.notifyClosed({ id, restoreFocus: false, error: OPEN_ERROR })
      }
    }
  }

  /**
   * 绑定独立窗口的渲染消息及原生关闭行为。
   * @param session 当前已注册的弹窗会话。
   * @returns 无返回值。
   */
  private bindDialog(session: DialogSession): void {
    const { window, contents, id } = session
    // 仅当前独立窗口的顶层文档可以通知宿主保存或取消。
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (session.ready && isMainFrame && !isInPlace) this.close(false, OPEN_ERROR)
    })
    contents.once('render-process-gone', () => this.close(false, OPEN_ERROR))
    contents.ipc.on('floating-dialog:ready', (event) => {
      if (event.senderFrame !== contents.mainFrame || this.session !== session || session.ready)
        return
      try {
        // 正文已挂载，按宿主所在显示器的可用工作区定位，再交接焦点。
        clearTimeout(session.readyTimer)
        this.position(window)
        session.stopWatchingLayout = watchDisplayLayout(() => this.position(window))
        window.show()
        // 右键菜单关闭会把焦点交还宿主，显式激活编辑窗口以接收首次按键。
        window.focus()
        session.ready = true
        session.result = { restoreFocus: false }
      } catch (error) {
        console.warn('[FloatingDialog] 显示窗口失败', error)
        this.close(false, OPEN_ERROR)
      }
    })
    contents.ipc.on('floating-dialog:submit', (event, draft: unknown) => {
      if (
        event.senderFrame !== contents.mainFrame ||
        this.session !== session ||
        !session.ready ||
        session.saving
      ) {
        return
      }
      const value = parseAppearance(draft)
      if (value === undefined) {
        contents.send('floating-dialog:error', '指令外观数据无效')
        return
      }
      // 宿主按会话中原始的搜索项保存，弹窗仅提供可编辑数据。
      session.saving = true
      this.caller.send('floating-dialog:host-submit', { id, value })
    })
    contents.ipc.on('floating-dialog:cancel', (event) => {
      if (event.senderFrame === contents.mainFrame && this.session === session && !session.saving) {
        this.close(true)
      }
    })
    window.on('close', (event) => {
      // 系统关闭键与取消按钮遵守同一条保存期间的关闭规则。
      event.preventDefault()
      if (!session.saving) this.close(session.ready)
    })
  }

  /**
   * 将窗口定位在宿主所在显示器的工作区中央。
   * @param window 正在定位的独立窗口。
   * @returns 无返回值。
   */
  private position(window: BrowserWindow): void {
    if (window.isDestroyed() || this.parent.isDestroyed()) return
    const { workArea } = screen.getDisplayMatching(this.parent.getBounds())
    // 工作区小于默认尺寸时分别裁剪宽高，正文仍可滚动。
    const width = Math.min(WIDTH, workArea.width)
    const height = Math.min(HEIGHT, workArea.height)
    window.setBounds(
      clampBounds(
        {
          x: workArea.x + (workArea.width - width) / 2,
          y: workArea.y + (workArea.height - height) / 2,
          width,
          height
        },
        workArea
      )
    )
  }

  /**
   * 销毁当前会话窗口，由原生 closed 事件完成清理和焦点交接。
   * @param restoreFocus 是否在关闭后聚焦仍可见的宿主。
   * @param error 可选错误提示。
   * @returns 无返回值。
   */
  private close(restoreFocus: boolean, error?: string): void {
    const session = this.session
    if (!session || session.window.isDestroyed()) return
    session.result = { restoreFocus, error }
    session.window.destroy()
  }

  /**
   * 清理已关闭的会话，解除原生模态后恢复仍可见的宿主焦点。
   * @param id 已关闭的请求标识。
   * @returns 无返回值。
   */
  private finishClose(id: number): void {
    const session = this.session
    if (!session || session.id !== id) return

    // 先解除本会话监听，保留失焦保护直至原生交接完成。
    this.session = undefined
    clearTimeout(session.readyTimer)
    session.stopWatchingLayout?.()
    const restoreFocus =
      session.result.restoreFocus &&
      !this.caller.isDestroyed() &&
      !this.parent.isDestroyed() &&
      this.parent.isVisible() &&
      !this.parent.isMinimized()
    try {
      if (restoreFocus) {
        this.parent.focus()
        this.caller.focus()
      }
    } finally {
      session.releaseBlurProtection()
      this.notifyClosed({ id, ...session.result, restoreFocus })
    }
  }

  /**
   * 通知存活的搜索页面结束请求。
   * @param result 关闭结果及焦点交接状态。
   * @returns 无返回值。
   */
  private notifyClosed(result: FloatingDialogClosed): void {
    if (!this.caller.isDestroyed() && !this.caller.isCrashed()) {
      this.caller.send('floating-dialog:closed', result)
    }
  }
}
