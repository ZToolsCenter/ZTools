import { BrowserWindow, ipcMain, nativeTheme, screen } from 'electron'
import {
  normalizePrimaryColor,
  resolvePrimaryColorHex,
  type PrimaryColorName
} from '../../../shared/theme'
import databaseAPI from '../shared/database'
import type { PluginManager } from '../../managers/pluginManager'

interface ToastOptions {
  message: string
  type?: 'info' | 'success' | 'warning' | 'error'
  duration?: number // 显示时长(毫秒),默认 3000
  position?: 'top' | 'bottom' // 显示位置,默认 top
}

interface ToastItem {
  id: string
  message: string
  type: 'info' | 'success' | 'warning' | 'error'
  position: 'top' | 'bottom'
}

interface ToastThemeState {
  isDark: boolean
  accent: string
}

interface GeneralThemeSettings {
  primaryColor?: unknown
  customColor?: unknown
}

/**
 * Toast 容器窗口管理器
 */
class ToastManager {
  private containerWindow: BrowserWindow | null = null
  private toasts: ToastItem[] = []
  private toastIdCounter = 0
  private readonly DEFAULT_DURATION = 3000
  private destroyTimer: NodeJS.Timeout | null = null
  private readonly DESTROY_DELAY = 1000 // 延迟销毁时间(毫秒)
  private themeListenerBound = false
  private pendingInitialSync = false

  /**
   * 读取当前系统明暗状态与用户主题色，供 Toast 容器实时同步外观。
   *
   * @returns 当前明暗标识与解析后的主题色十六进制值。
   */
  private resolveThemeState(): ToastThemeState {
    const isDark = nativeTheme.shouldUseDarkColors
    let primaryColor: PrimaryColorName = 'green'
    let customColor: string | undefined

    // 安全读取通用设置，避免数据库未就绪时阻断 Toast 展示。
    try {
      const settings = databaseAPI.dbGet('settings-general') as GeneralThemeSettings | null
      primaryColor = normalizePrimaryColor(settings?.primaryColor)
      if (typeof settings?.customColor === 'string') {
        customColor = settings.customColor
      }
    } catch {
      // 读取失败时回退默认主题色。
    }

    return {
      isDark,
      accent: resolvePrimaryColorHex(primaryColor, customColor, isDark)
    }
  }

  /**
   * 确保仅注册一次原生主题变更监听，在系统切换明暗模式时实时同步容器外观。
   *
   * @returns 无返回值。
   */
  private ensureThemeListener(): void {
    if (this.themeListenerBound || typeof nativeTheme.on !== 'function') return
    this.themeListenerBound = true
    // 系统明暗变化时立即同步到存活的容器窗口。
    nativeTheme.on('updated', () => {
      this.syncTheme()
    })
  }

  /**
   * 将当前明暗主题与用户主题色推送到 Toast 容器窗口。
   *
   * @returns 无返回值。
   */
  private syncTheme(): void {
    const window = this.containerWindow
    if (!window || window.isDestroyed() || window.webContents.isLoading()) return
    window.webContents.send('sync-toast-theme', this.resolveThemeState())
  }

  /**
   * 创建或获取容器窗口。
   *
   * @returns 可用的透明全屏 Toast 容器窗口。
   */
  private getContainerWindow(): BrowserWindow {
    this.ensureThemeListener()

    if (this.containerWindow && !this.containerWindow.isDestroyed()) {
      return this.containerWindow
    }

    // 获取主屏幕尺寸
    const primaryDisplay = screen.getPrimaryDisplay()
    const { width: screenWidth, height: screenHeight } = primaryDisplay.bounds
    // 创建透明全屏容器窗口
    this.containerWindow = new BrowserWindow({
      width: screenWidth,
      height: screenHeight,
      x: 0,
      y: 0,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: false,
      show: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false
      }
    })

    // 设置窗口忽略鼠标事件
    this.containerWindow.setIgnoreMouseEvents(true)

    // 设置窗口级别(macOS)
    if (process.platform === 'darwin') {
      // 跳过进程类型变换，避免每条 toast 创建容器窗口时触发异步变换影响主窗口
      this.containerWindow.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true
      })
      this.containerWindow.setAlwaysOnTop(true, 'screen-saver')
      this.containerWindow.setHasShadow(false)
    }

    // 使用当前最新主题状态初始化容器 HTML
    const html = this.generateContainerHTML(this.resolveThemeState())
    this.pendingInitialSync = false
    this.containerWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)

    // 窗口加载完成后立即显示（但内容为空）
    this.containerWindow.once('ready-to-show', () => {
      if (this.containerWindow && !this.containerWindow.isDestroyed()) {
        this.containerWindow.showInactive() // 显示但不获取焦点
      }
    })

    return this.containerWindow
  }

  /**
   * 同步最新主题并更新容器窗口中的 toast 列表。
   *
   * @returns 无返回值。
   */
  private updateToasts(): void {
    const window = this.getContainerWindow()
    if (window.isDestroyed()) return

    // 发送最新主题状态与 toast 列表的函数，防止容器复用期间主题色过期。
    const sendUpdate = (): void => {
      if (!window.isDestroyed()) {
        window.webContents.send('sync-toast-theme', this.resolveThemeState())
        window.webContents.send('update-toasts', this.toasts)
      }
    }

    // 等待 webContents 准备好后再发送消息，避免并发期间重复挂载一次性监听。
    if (window.webContents.isLoading()) {
      if (!this.pendingInitialSync) {
        this.pendingInitialSync = true
        window.webContents.once('did-finish-load', () => {
          this.pendingInitialSync = false
          sendUpdate()
        })
      }
    } else {
      sendUpdate()
    }
  }

  /**
   * 显示 toast
   */
  public showToast(options: ToastOptions): void {
    const { message, type = 'info', duration = this.DEFAULT_DURATION, position = 'top' } = options

    // 取消待销毁的定时器
    if (this.destroyTimer) {
      clearTimeout(this.destroyTimer)
      this.destroyTimer = null
    }

    // 创建 toast item
    const toastId = `toast-${++this.toastIdCounter}-${Date.now()}`
    const toastItem: ToastItem = {
      id: toastId,
      message,
      type,
      position
    }

    // 添加到列表
    this.toasts.push(toastItem)

    // 更新容器窗口
    this.updateToasts()

    // 自动关闭
    setTimeout(() => {
      this.removeToast(toastId)
    }, duration)
  }

  /**
   * 移除指定的 toast
   */
  private removeToast(toastId: string): void {
    const index = this.toasts.findIndex((t) => t.id === toastId)
    if (index > -1) {
      this.toasts.splice(index, 1)
      this.updateToasts()

      // 如果是最后一个 toast，延迟销毁窗口
      if (this.toasts.length === 0) {
        this.destroyTimer = setTimeout(() => {
          if (this.containerWindow && !this.containerWindow.isDestroyed()) {
            this.containerWindow.hide()
            this.containerWindow.destroy()
            this.containerWindow = null
          }
          this.destroyTimer = null
        }, this.DESTROY_DELAY)
      }
    }
  }

  /**
   * 生成与 ZToaster 视觉令牌对齐的全局 Toast 容器窗口 HTML，支持明暗模式与主题色动态同步。
   *
   * @param initialTheme 初始明暗状态与用户主题色。
   * @returns 完整的容器页面 HTML 字符串。
   */
  private generateContainerHTML(initialTheme: ToastThemeState): string {
    const initialThemeMode = initialTheme.isDark ? 'dark' : 'light'

    return `
      <!DOCTYPE html>
      <html lang="zh-CN" data-theme="${initialThemeMode}" style="--toast-accent: ${initialTheme.accent};">
      <head>
        <meta charset="UTF-8">
        <style>
          :root {
            color-scheme: light;
            --toast-bg: rgba(255, 255, 255, 0.98);
            --toast-fg: #333333;
            --toast-border: rgba(0, 0, 0, 0.08);
            --toast-shadow:
              0 12px 32px rgba(0, 0, 0, 0.13),
              0 2px 8px rgba(0, 0, 0, 0.06),
              inset 0 1px 0 rgba(255, 255, 255, 0.86);
            --toast-success: #10b981;
            --toast-success-soft: #ecfdf5;
            --toast-warning: #f59e0b;
            --toast-warning-soft: #fef3c7;
            --toast-error: #ef4444;
            --toast-error-soft: #fee2e2;
            --toast-info: var(--toast-accent, #059669);
            --toast-info-soft: color-mix(in srgb, var(--toast-info), white 84%);
            --toast-scroll-thumb: rgba(0, 0, 0, 0.16);
            --toast-scroll-thumb-hover: rgba(0, 0, 0, 0.28);
          }
          :root[data-theme='dark'] {
            color-scheme: dark;
            --toast-bg: #24262b;
            --toast-fg: #f3f4f6;
            --toast-border: rgba(255, 255, 255, 0.12);
            --toast-shadow:
              0 14px 36px rgba(0, 0, 0, 0.44),
              0 2px 10px rgba(0, 0, 0, 0.24),
              inset 0 1px 0 rgba(255, 255, 255, 0.09);
            --toast-success: #34d399;
            --toast-success-soft: rgba(52, 211, 153, 0.16);
            --toast-warning: #fbbf24;
            --toast-warning-soft: rgba(251, 191, 36, 0.16);
            --toast-error: #f87171;
            --toast-error-soft: rgba(248, 113, 113, 0.16);
            --toast-info: var(--toast-accent, #34d399);
            --toast-info-soft: color-mix(in srgb, var(--toast-info), transparent 84%);
            --toast-scroll-thumb: rgba(255, 255, 255, 0.18);
            --toast-scroll-thumb-hover: rgba(255, 255, 255, 0.32);
          }
          * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
          }
          html,
          body {
            width: 100vw;
            height: 100vh;
            overflow: hidden;
            user-select: none;
            -webkit-user-select: none;
          }
          body {
            font-family: 'Inter Variable', 'Inter', 'MiSans VF', 'MiSans', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Segoe UI', Roboto, sans-serif;
            font-feature-settings: 'cv02', 'cv03', 'cv04', 'cv11';
            -webkit-font-smoothing: antialiased;
            -moz-osx-font-smoothing: grayscale;
            -webkit-app-region: no-drag;
          }
          .toast-container {
            position: fixed;
            left: 50%;
            transform: translateX(-50%);
            max-width: calc(100vw - 32px);
            display: flex;
            flex-direction: column;
            align-items: center;
            pointer-events: none;
          }
          .toast-container.top {
            top: 60px;
          }
          .toast-container.bottom {
            bottom: 20px;
          }
          .toast-item {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            width: fit-content;
            max-width: min(420px, calc(100vw - 32px));
            padding: 9px 14px;
            margin-bottom: 8px;
            background: var(--toast-bg);
            border-radius: 10px;
            color: var(--toast-fg);
            font-size: 13px;
            font-weight: 500;
            line-height: 1.4;
            box-shadow: var(--toast-shadow);
            border: 1px solid var(--toast-border);
            animation: toast-in 0.16s cubic-bezier(0.22, 1, 0.36, 1);
            transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease, margin-bottom 0.24s ease, background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease;
            will-change: transform, opacity, margin-bottom;
          }
          .toast-item:last-child {
            margin-bottom: 0;
          }
          @keyframes toast-in {
            from {
              opacity: 0;
              transform: translateY(-8px) scale(0.96);
            }
            to {
              opacity: 1;
              transform: translateY(0) scale(1);
            }
          }
          @keyframes toast-out {
            0% {
              opacity: 1;
              transform: scale(1);
              max-height: 300px;
            }
            40% {
              opacity: 0;
              transform: scale(0.96);
              max-height: 300px;
            }
            100% {
              opacity: 0;
              transform: scale(0.96);
              max-height: 0;
              margin-bottom: 0;
              padding-top: 0;
              padding-bottom: 0;
              border-width: 0;
            }
          }
          .toast-item.removing {
            animation: toast-out 0.28s cubic-bezier(0.4, 0, 0.2, 1) forwards;
            overflow: hidden;
          }
          .toast-icon {
            width: 20px;
            height: 20px;
            border-radius: 9999px;
            flex-shrink: 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
          }
          .toast-icon.success {
            color: var(--toast-success);
            background: var(--toast-success-soft);
          }
          .toast-icon.warning {
            color: var(--toast-warning);
            background: var(--toast-warning-soft);
          }
          .toast-icon.error {
            color: var(--toast-error);
            background: var(--toast-error-soft);
          }
          .toast-icon.info {
            color: var(--toast-info);
            background: var(--toast-info-soft);
          }
          .toast-message {
            flex: 1;
            min-width: 0;
            word-break: break-word;
            line-height: 1.4;
            max-height: 268px;
            overflow-y: auto;
          }
          .toast-message::-webkit-scrollbar {
            width: 10px;
          }
          .toast-message::-webkit-scrollbar-track {
            background: transparent;
            margin: 4px 0;
          }
          .toast-message::-webkit-scrollbar-thumb {
            border: 3px solid transparent;
            background-clip: content-box;
            background-color: var(--toast-scroll-thumb);
            border-radius: 9999px;
            transition: background-color 0.2s ease, border-width 0.15s ease;
          }
          .toast-message::-webkit-scrollbar-thumb:hover {
            border-width: 2px;
            background-color: var(--toast-scroll-thumb-hover);
          }
          @media (prefers-reduced-motion: reduce) {
            .toast-item,
            .toast-item.removing {
              animation: none;
              transition: none;
            }
          }
        </style>
      </head>
      <body>
        <div id="top-container" class="toast-container top"></div>
        <div id="bottom-container" class="toast-container bottom"></div>

        <script>
          const { ipcRenderer } = require('electron');

          // 应用主进程同步的最新明暗模式与用户主题色
          function applyTheme(theme) {
            if (!theme) return;
            document.documentElement.dataset.theme = theme.isDark ? 'dark' : 'light';
            if (typeof theme.accent === 'string' && theme.accent) {
              document.documentElement.style.setProperty('--toast-accent', theme.accent);
            }
          }

          ipcRenderer.on('sync-toast-theme', (_event, theme) => {
            applyTheme(theme);
          });

          // 生成与 ZToaster 对齐的 20px 圆形语义图标徽章
          function getIconHTML(type) {
            if (type === 'success') {
              return \`
                <span class="toast-icon success" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="10"/>
                    <path d="m9 12 2 2 4-4"/>
                  </svg>
                </span>
              \`;
            } else if (type === 'warning') {
              return \`
                <span class="toast-icon warning" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/>
                    <path d="M12 9v4"/>
                    <path d="M12 17h.01"/>
                  </svg>
                </span>
              \`;
            } else if (type === 'error') {
              return \`
                <span class="toast-icon error" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="10"/>
                    <line x1="12" x2="12" y1="8" y2="12"/>
                    <line x1="12" x2="12.01" y1="16" y2="16"/>
                  </svg>
                </span>
              \`;
            }
            return \`
              <span class="toast-icon info" aria-hidden="true">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10"/>
                  <path d="M12 16v-4"/>
                  <path d="M12 8h.01"/>
                </svg>
              </span>
            \`;
          }

          // 转义 HTML
          function escapeHTML(text) {
            return String(text)
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
              .replace(/'/g, '&#039;');
          }

          // 更新 toast 列表（增量更新）
          ipcRenderer.on('update-toasts', (_event, toasts) => {
            const topContainer = document.getElementById('top-container');
            const bottomContainer = document.getElementById('bottom-container');

            // 获取当前所有 toast ID
            const currentIds = new Set(
              Array.from(document.querySelectorAll('.toast-item')).map(el => el.id)
            );
            const newIds = new Set(toasts.map(t => t.id));

            // 1. 移除不存在的 toast（添加移除动画）
            currentIds.forEach(id => {
              if (!newIds.has(id)) {
                const el = document.getElementById(id);
                if (el) {
                  el.classList.add('removing');
                  setTimeout(() => el.remove(), 320);
                }
              }
            });

            // 2. 添加新的 toast
            toasts.forEach(toast => {
              if (!currentIds.has(toast.id)) {
                const toastEl = document.createElement('div');
                const normalizedType = toast.type || 'info';
                toastEl.className = \`toast-item \${normalizedType}\`;
                toastEl.id = toast.id;

                toastEl.innerHTML = \`
                  \${getIconHTML(normalizedType)}
                  <div class="toast-message">\${escapeHTML(toast.message)}</div>
                \`;

                if (toast.position === 'top') {
                  topContainer.appendChild(toastEl);
                } else {
                  bottomContainer.appendChild(toastEl);
                }
              }
            });

            // 3. 确保顺序正确（不改变已存在的元素）
            const topToasts = toasts.filter(t => t.position === 'top');
            const bottomToasts = toasts.filter(t => t.position === 'bottom');

            topToasts.forEach((toast, index) => {
              const el = document.getElementById(toast.id);
              if (el && el.parentElement === topContainer) {
                const currentIndex = Array.from(topContainer.children).indexOf(el);
                if (currentIndex !== index) {
                  topContainer.insertBefore(el, topContainer.children[index] || null);
                }
              }
            });

            bottomToasts.forEach((toast, index) => {
              const el = document.getElementById(toast.id);
              if (el && el.parentElement === bottomContainer) {
                const currentIndex = Array.from(bottomContainer.children).indexOf(el);
                if (currentIndex !== index) {
                  bottomContainer.insertBefore(el, bottomContainer.children[index] || null);
                }
              }
            });
          });
        </script>
      </body>
      </html>
    `
  }

  /**
   * 关闭所有 toast
   */
  public closeAll(): void {
    this.toasts = []

    // 取消待销毁的定时器
    if (this.destroyTimer) {
      clearTimeout(this.destroyTimer)
      this.destroyTimer = null
    }

    if (this.containerWindow && !this.containerWindow.isDestroyed()) {
      this.containerWindow.hide()
      this.containerWindow.destroy()
      this.containerWindow = null
    }
  }
}

// 单例
const toastManager = new ToastManager()

/**
 * Toast API 模块
 */
class PluginToastAPI {
  private pluginManager: PluginManager | null = null

  public init(pluginManager: PluginManager): void {
    this.pluginManager = pluginManager
    this.setupIPC()
  }

  private setupIPC(): void {
    // 显示 toast
    ipcMain.handle('plugin:show-toast', async (event, options: ToastOptions) => {
      try {
        // 验证调用来源
        if (!this.pluginManager) {
          throw new Error('PluginManager not initialized')
        }

        // 可选:获取插件信息用于日志
        const pluginInfo = this.pluginManager.getPluginInfoByWebContents(event.sender)
        if (pluginInfo) {
          console.log(`[Toast] 插件 ${pluginInfo.name} 显示 toast:`, options.message)
        }

        // 显示 toast
        toastManager.showToast(options)

        return { success: true }
      } catch (error) {
        console.error('[Toast] 显示 toast 失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })
  }

  /**
   * 显示全局 Toast 提示（供宿主窗口或主进程调用）。
   *
   * @param options Toast 消息文本、类型、时长与位置选项。
   * @returns 无返回值。
   */
  public showToast(options: ToastOptions): void {
    // 复用全局容器窗口管理器展示提示。
    toastManager.showToast(options)
  }

  /**
   * 关闭所有 toast(供主进程使用)
   *
   * @returns 无返回值。
   */
  public closeAll(): void {
    toastManager.closeAll()
  }
}

export default new PluginToastAPI()
