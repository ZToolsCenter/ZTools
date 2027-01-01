import {
  app,
  BrowserWindow,
  dialog,
  webContents,
  type IpcMainEvent,
  type WebFrameMain
} from 'electron'
import type { FloatingDialogAppearance, FloatingMessageBoxPayload } from '@shared/floatingDialog'
import { getPreloadPath } from '../utils/appBundlePath'
import { watchDisplayLayout } from '../utils/displayLayout'
import { getFloatingOverlayAppearance, loadFloatingOverlayWindow } from '../utils/floatingOverlay'
import { getModalWindowOptions, positionModalWindow } from '../utils/modalWindow'
import { attachHostWindowAppearance } from '../utils/windowMaterial'

const WIDTH = 420
const INITIAL_HEIGHT = 200
const MAX_HEIGHT = 560
const READY_TIMEOUT_MS = 10_000
const NO_SELECTION = -1

type MessageBoxOptions = Pick<
  Electron.MessageBoxOptions,
  'type' | 'title' | 'message' | 'detail' | 'defaultId' | 'cancelId'
> & { readonly buttons: readonly string[]; fallbackToSystem?: boolean }

interface MessageBoxHost {
  getMainWindow: () => BrowserWindow | null
  getAppearance: (window: BrowserWindow) => FloatingDialogAppearance
  acquireBlurProtection: () => () => void
}

let host: MessageBoxHost | undefined

/**
 * 接入随宿主重建而更新的窗口上下文与外观。
 * @param value 主窗口和浮层服务提供的能力。
 * @returns 无返回值。
 */
export function setApplicationMessageBoxHost(value: MessageBoxHost): void {
  host = value
}

/**
 * 判断窗口能否接收原生模态约束和后续回焦。
 * @param window 可选的宿主窗口。
 * @returns 宿主及页面仍可交互时返回 true。
 */
function isUsableParent(window?: BrowserWindow | null): window is BrowserWindow {
  return Boolean(
    window &&
    !window.isDestroyed() &&
    window.isVisible() &&
    !window.isMinimized() &&
    !window.webContents.isDestroyed() &&
    !window.webContents.isCrashed()
  )
}

/**
 * 校验按钮索引，保留调用方提供的原始编号。
 * @param index 待校验的按钮索引。
 * @param length 实际按钮数量。
 * @returns 索引是有效整数时返回 true。
 */
function isButtonIndex(index: unknown, length: number): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < length
}

/**
 * 显示应用的独立确认窗，并返回调用方声明的按钮索引。
 * @param options 由主进程提供的只读文案、按钮和默认选项。
 * @param preferredParent 指定宿主，省略时使用当前主窗；null 表示独立显示。
 * @returns 窗口关闭后的响应；关闭或失效时使用有效的取消索引，否则为 -1。
 */
export async function showApplicationMessageBox(
  options: MessageBoxOptions,
  preferredParent = host?.getMainWindow()
): Promise<{ response: number }> {
  // 将主进程数据转成仅可展示的快照，关闭分支始终有独立于默认按钮的取消值。
  const buttons = [...options.buttons]
  const cancelId = isButtonIndex(options.cancelId, buttons.length) ? options.cancelId : NO_SELECTION
  const title = options.title || 'ZTools'
  const payload: FloatingMessageBoxPayload = {
    kind: 'message-box',
    title,
    message: [options.message === title ? '' : options.message, options.detail]
      .filter(Boolean)
      .join('\n\n'),
    tone: options.type === 'error' ? 'danger' : options.type === 'warning' ? 'warning' : 'info',
    buttons,
    defaultId: isButtonIndex(options.defaultId, buttons.length) ? options.defaultId : 0,
    cancelId
  }
  if (!app.isReady() || !buttons.length) return { response: cancelId }

  const parent = isUsableParent(preferredParent) ? preferredParent : undefined
  /**
   * 仅在首次显示失败时为显式允许的迁移提示提供系统兜底。
   * @returns 系统提示的原始按钮索引，宿主失效或系统提示失败时按取消处理。
   */
  const recover = async (): Promise<{ response: number }> => {
    const { fallbackToSystem, ...nativeOptions } = options
    // 不能把关闭窗口、切换宿主或缺少取消选项解释成同意操作。
    if (!fallbackToSystem || cancelId < 0 || (parent && !isUsableParent(parent))) {
      return { response: cancelId }
    }
    try {
      const snapshot = { ...nativeOptions, buttons, cancelId }
      const { response } = parent
        ? await dialog.showMessageBox(parent, snapshot)
        : await dialog.showMessageBox(snapshot)
      return { response: isButtonIndex(response, buttons.length) ? response : cancelId }
    } catch (error) {
      console.warn('[ApplicationMessageBox] 系统提示失败', error)
      return { response: cancelId }
    }
  }
  const parentContents = parent?.webContents
  const parentWasFocused = parent?.isFocused()
  const previousFocus = parentWasFocused ? webContents.getFocusedWebContents() : null
  let releaseBlurProtection: (() => void) | undefined
  let window: BrowserWindow
  try {
    // 原生构造也可能转移焦点，先暂缓主窗的失焦隐藏。
    if (parent && parent === host?.getMainWindow()) {
      releaseBlurProtection = host.acquireBlurProtection()
    }
    window = new BrowserWindow({
      ...getModalWindowOptions(parent, WIDTH, INITIAL_HEIGHT),
      title,
      webPreferences: {
        preload: getPreloadPath('floating-dialog.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
  } catch (error) {
    console.warn('[ApplicationMessageBox] 创建窗口失败', error)
    return recover().finally(() => releaseBlurProtection?.())
  }

  return new Promise((resolve) => {
    const contents = window.webContents
    let frame: WebFrameMain | undefined
    let height = INITIAL_HEIGHT
    let shown = false
    let failedBeforeShow = false
    let closing = false
    let response = cancelId
    let restoreFocus = false
    let readyTimer: ReturnType<typeof setTimeout> | undefined
    let stopWatchingLayout: (() => void) | undefined

    /**
     * 销毁已经收到结果或失效的消息框，交由 closed 统一完成收尾。
     * @returns 无返回值。
     */
    const close = (): void => {
      if (closing || window.isDestroyed()) return
      closing = true
      window.destroy()
    }

    /**
     * 记录首次显示失败，待原生模态解除后再决定是否兜底。
     * @param error 加载或显示失败的原因。
     * @returns 无返回值。
     */
    const fail = (error: unknown): void => {
      if (closing || window.isDestroyed()) return
      failedBeforeShow = !shown
      console.warn('[ApplicationMessageBox] 显示窗口失败', error)
      close()
    }

    /**
     * 按宿主或当前指针位置更新显示器工作区内的窗口边界。
     * @returns 无返回值。
     */
    const position = (): void => positionModalWindow(window, parent, WIDTH, height)

    /**
     * 校验 IPC 来自本次加载的独立窗口顶层文档。
     * @param event Electron IPC 事件。
     * @returns 发送窗口及文档均匹配时返回 true。
     */
    const isFromDialog = (event: IpcMainEvent): boolean =>
      Boolean(
        frame &&
        !closing &&
        !window.isDestroyed() &&
        event.sender === contents &&
        event.senderFrame === frame
      )

    /**
     * 在宿主页面退出或刷新时取消原操作。
     * @param _event Electron 导航事件。
     * @param _url 导航目标地址。
     * @param inPlace 是否为同文档导航。
     * @param mainFrame 是否为顶层文档导航。
     * @returns 无返回值。
     */
    const onParentNavigation = (
      _event: Electron.Event,
      _url: string,
      inPlace: boolean,
      mainFrame: boolean
    ): void => {
      if (!inPlace && mainFrame) close()
    }

    window.once('closed', () => {
      // 解除宿主与屏幕监听，在原生模态解除后交还初始焦点。
      clearTimeout(readyTimer)
      stopWatchingLayout?.()
      parent?.removeListener('hide', close)
      parent?.removeListener('minimize', close)
      parent?.removeListener('close', close)
      parent?.removeListener('closed', close)
      parentContents?.removeListener('destroyed', close)
      parentContents?.removeListener('render-process-gone', close)
      parentContents?.removeListener('did-start-navigation', onParentNavigation)
      try {
        if (restoreFocus && parentWasFocused && isUsableParent(parent)) {
          parent.focus()
          if (previousFocus && !previousFocus.isDestroyed()) previousFocus.focus()
        }
      } catch (error) {
        console.warn('[ApplicationMessageBox] 恢复焦点失败', error)
      } finally {
        if (failedBeforeShow) {
          resolve(recover().finally(() => releaseBlurProtection?.()))
        } else {
          resolve({ response })
          releaseBlurProtection?.()
        }
      }
    })

    try {
      parent?.on('hide', close)
      parent?.on('minimize', close)
      parent?.on('close', close)
      parent?.once('closed', close)
      parentContents?.once('destroyed', close)
      parentContents?.once('render-process-gone', close)
      parentContents?.on('did-start-navigation', onParentNavigation)

      // 只允许加载应用入口，阻止页面发起的导航、弹窗和重定向。
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-frame-navigate', (event) => event.preventDefault())
      contents.on('will-redirect', (event) => event.preventDefault())
      // 页面没有可保存的状态，原生关闭应始终完成。
      contents.on('will-prevent-unload', (event) => event.preventDefault())
      contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (frame && !inPlace && mainFrame) close()
      })
      contents.once('render-process-gone', () => fail('渲染进程退出'))
      window.once('unresponsive', () => fail('窗口未响应'))
      window.once('hide', close)
      window.on('close', () => {
        closing = true
        restoreFocus = shown && window.isFocused()
      })

      contents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return
        if (input.key === 'Escape') {
          event.preventDefault()
          restoreFocus = shown && window.isFocused()
          close()
        } else if (input.isAutoRepeat && (input.key === 'Enter' || input.code === 'Space')) {
          // 长按触发宿主命令的按键不能在新弹窗中继续确认。
          event.preventDefault()
        }
      })

      contents.ipc.on('floating-dialog:message-box-ready', (event, desiredHeight: unknown) => {
        if (
          !isFromDialog(event) ||
          shown ||
          typeof desiredHeight !== 'number' ||
          !Number.isFinite(desiredHeight)
        ) {
          return
        }
        if (parent && !isUsableParent(parent)) return close()
        try {
          // 在正文完成后才接管焦点，过长的正文继续在子窗内滚动。
          height = Math.max(100, Math.min(Math.ceil(desiredHeight), MAX_HEIGHT))
          position()
          stopWatchingLayout = watchDisplayLayout(position)
          window.show()
          shown = true
          window.focus()
          clearTimeout(readyTimer)
        } catch (error) {
          fail(error)
        }
      })

      contents.ipc.on('floating-dialog:message-box-response', (event, index: unknown) => {
        if (!isFromDialog(event) || !shown || !isButtonIndex(index, buttons.length)) return
        // 只按本次快照中的按钮索引完成请求，不接受页面提供的操作或其它参数。
        response = index
        restoreFocus = window.isFocused()
        close()
      })
      contents.ipc.on('floating-dialog:cancel', (event) => {
        if (!isFromDialog(event) || !shown) return
        restoreFocus = window.isFocused()
        close()
      })

      attachHostWindowAppearance(window, { referenceWindow: parent })
      position()
      readyTimer = setTimeout(() => fail('等待正文就绪超时'), READY_TIMEOUT_MS)
      void loadFloatingOverlayWindow(window, 'floating-dialog.html')
        .then(() => {
          if (window.isDestroyed()) return
          // 记录已加载的顶层文档，仅向该页面送出文案和当前外观。
          frame = contents.mainFrame
          const appearance =
            host?.getAppearance(window) ?? getFloatingOverlayAppearance(window, () => ({}))
          frame.send('floating-dialog:init', { payload, appearance })
        })
        .catch(fail)
    } catch (error) {
      fail(error)
    }
  })
}
