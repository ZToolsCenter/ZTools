import { app, BrowserWindow, type BrowserWindowConstructorOptions, type Rectangle } from 'electron'

// 该区域完全位于窗口外，能同步隐藏像素并保留原生窗口的可见状态。
const emptyWindowShape: Rectangle[] = [{ x: -1, y: -1, width: 1, height: 1 }]

interface DocumentOpacity {
  appliedOpacity?: number
  styleKeys: Set<string>
  updating: boolean
}

/**
 * 创建插件窗口，并为 Windows 软件合成透明窗替换会阻断后续重绘的原生透明度。
 * @param options 已补齐会话和 preload 的窗口配置。
 * @returns 可供插件调用透明度 API 的窗口。
 * @throws Electron 创建窗口或设置原生窗口区域失败时抛出原始错误。
 */
export function createPluginBrowserWindow(options: BrowserWindowConstructorOptions): BrowserWindow {
  if (
    process.platform !== 'win32' ||
    options.transparent !== true ||
    (!app.commandLine.hasSwitch('disable-gpu-compositing') &&
      !app.getGPUFeatureStatus().gpu_compositing?.endsWith('_software'))
  ) {
    return new BrowserWindow(options)
  }

  // 构造时传原生 opacity 也会触发问题，先装好裁剪再按原选项显示。
  const { opacity = 1, ...nativeOptions } = options
  const win = new BrowserWindow(opacity === 1 ? nativeOptions : { ...nativeOptions, show: false })
  installOpacityFallback(win)
  if (opacity !== 1) {
    if (typeof opacity === 'number' && !Number.isNaN(opacity)) win.setOpacity(opacity)
    if (nativeOptions.show !== false) win.show()
  }
  return win
}

/**
 * 用原生裁剪保证零透明度即时生效，并用文档样式应用中间值。
 * @param win 已创建的透明插件窗口。
 * @returns 无返回值。
 */
function installOpacityFallback(win: BrowserWindow): void {
  const contents = win.webContents
  const setNativeShape = win.setShape.bind(win)
  let shape: Rectangle[] = []
  let clipped = false
  let opacity = 1
  let navigating = false
  let currentDocument: DocumentOpacity | undefined

  /**
   * 同步遮住窗口，或恢复插件最近一次设置的窗口形状。
   * @param nextClipped 是否裁掉窗口内的像素。
   * @returns 无返回值。
   * @throws Electron 设置窗口区域失败时抛出原始错误。
   */
  function setClipped(nextClipped: boolean): void {
    if (nextClipped === clipped) return
    setNativeShape(nextClipped ? emptyWindowShape : shape)
    clipped = nextClipped
  }

  /**
   * 串行替换文档中的透明度样式，旧文档的回执不能解开当前窗口的裁剪。
   * @param document 发起更新时的主文档状态。
   * @param target 要应用的透明度，零值由原生裁剪处理。
   * @returns 样式处理完成后结束的 Promise。
   */
  async function applyOpacity(document: DocumentOpacity, target: number): Promise<void> {
    document.updating = true
    const previousKeys = [...document.styleKeys]
    let failed = false
    try {
      // 先插入新值再清理旧值，连续调整时页面不会在两次 IPC 之间变回不透明。
      if (target < 1) {
        // contain 阻止 body 背景传播到画布；html 自身的画布背景仍由 Chromium 单独绘制。
        const key = await contents.insertCSS(
          `:root { contain: style !important; opacity: ${target} !important; }`
        )
        if (contents.isDestroyed()) return
        if (document !== currentDocument) {
          await contents.removeInsertedCSS(key)
          return
        }
        document.styleKeys.add(key)
      }
      for (const key of previousKeys) {
        if (contents.isDestroyed() || document !== currentDocument) return
        await contents.removeInsertedCSS(key)
        document.styleKeys.delete(key)
      }
      document.appliedOpacity = target
    } catch (error) {
      // 保留已有样式键，并允许下次请求重试可能只完成了一半的更新。
      document.appliedOpacity = undefined
      failed = true
      if (!win.isDestroyed() && !contents.isDestroyed() && document === currentDocument) {
        console.warn('[pluginWindow:opacity] 设置页面透明度失败:', error)
      }
    } finally {
      document.updating = false
    }
    if (!win.isDestroyed() && !contents.isDestroyed() && document === currentDocument) {
      if (!failed || target !== opacity) {
        syncOpacity()
      } else if (!navigating) {
        // 中间值注入失败时恢复可见，避免窗口持续停在临时裁剪状态。
        setClipped(false)
      }
    }
  }

  /**
   * 根据当前请求和文档状态更新裁剪，或安排下一次样式更新。
   * @returns 无返回值。
   * @throws Electron 设置窗口区域失败时抛出原始错误。
   */
  function syncOpacity(): void {
    if (opacity === 0) {
      setClipped(true)
      return
    }
    const document = currentDocument
    if (!document || navigating) {
      // 新文档尚无样式；中间值就绪以前保持裁剪，避免导航或首次显示时闪现。
      setClipped(opacity < 1 || !!document?.updating || !!document?.styleKeys.size)
      return
    }
    if (!document.updating && document.appliedOpacity === opacity) {
      setClipped(false)
      return
    }
    if (!win.isVisible()) setClipped(true)
    if (!document.updating) void applyOpacity(document, opacity)
  }

  /**
   * 记下插件请求的形状，以便零透明度或等待时继续使用裁剪区域。
   * @param rects 插件请求的原生窗口区域。
   * @returns 无返回值。
   * @throws 参数无效或 Electron 设置窗口区域失败时抛出错误。
   */
  win.setShape = (rects) => {
    if (!clipped) {
      setNativeShape(rects)
    } else if (
      !Array.isArray(rects) ||
      [...rects].some(
        (rect) => !rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      )
    ) {
      throw new TypeError('Invalid window shape')
    }
    shape = rects
  }

  /**
   * 返回插件最近设置的逻辑透明度。
   * @returns 范围为 0 到 1 的透明度。
   */
  win.getOpacity = () => opacity

  /**
   * 同步接收透明度请求并安排像素更新。
   * @param value 请求的透明度，超出范围时截取到 0 或 1。
   * @returns 无返回值。
   * @throws 参数无效或 Electron 设置窗口区域失败时抛出错误。
   */
  win.setOpacity = (value) => {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      throw new TypeError('Invalid window opacity')
    }
    opacity = Math.max(0, Math.min(1, value))
    syncOpacity()
  }

  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument) return
    navigating = true
    syncOpacity()
  })
  contents.on('dom-ready', () => {
    // 真正换文档后旧样式随页面销毁，只对新文档应用最新透明度。
    currentDocument = { appliedOpacity: 1, styleKeys: new Set(), updating: false }
    navigating = false
    syncOpacity()
  })
  contents.on('did-stop-loading', () => {
    // 中止导航可能保留旧文档，也要恢复该文档的显示。
    if (!navigating) return
    navigating = false
    syncOpacity()
  })
}
