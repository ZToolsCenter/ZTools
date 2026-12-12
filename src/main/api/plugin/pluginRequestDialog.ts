import { BrowserWindow, nativeTheme, screen, type BrowserWindowConstructorOptions } from 'electron'

interface PluginRequestDialogContent {
  marker: string
  testId: string
  title: string
  subtitle: string
  badge: 'shield' | 'clock' | 'payment'
  body: string
  footer: string
  styles: string
  script?: string
  dataImages?: boolean
}

const badgePaths = {
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  payment: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12 0h4v-4M4 12h16"/>'
}

/**
 * 创建插件请求弹窗，使用统一的窗口规格并定位在宿主附近。
 * @param options 弹窗高度、定位窗口及页面权限设置
 * @returns 未显示的弹窗实例
 */
export function createPluginRequestWindow(options: {
  anchor: BrowserWindow | null
  height: number
  modal?: boolean
  webPreferences: BrowserWindowConstructorOptions['webPreferences']
}): BrowserWindow {
  const { anchor, height, modal, webPreferences } = options
  const width = 460
  // 宿主不可见时使用主屏工作区，避免后台插件唤起隐藏的宿主。
  const parent = anchor && !anchor.isDestroyed() && anchor.isVisible() ? anchor : undefined
  const bounds = parent?.getBounds() ?? screen.getPrimaryDisplay().workArea
  return new BrowserWindow({
    width,
    height,
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: Math.round(bounds.y + (bounds.height - height) / 2),
    parent: modal ? parent : undefined,
    modal: !!(modal && parent),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#303133' : '#f4f4f4',
    webPreferences
  })
}

/**
 * 使用授权弹窗的共用布局渲染插件请求。
 * @param content 主进程生成的页面片段，外部文本应先转义
 * @param isDark 是否使用深色主题
 * @returns 可在弹窗中加载的 HTML
 */
export function renderPluginRequestDialog(
  content: PluginRequestDialogContent,
  isDark: boolean
): string {
  const { marker, testId, title, subtitle, badge, body, footer, styles, script, dataImages } =
    content
  const imagePolicy = dataImages ? '; img-src data:' : ''

  return `
    <!DOCTYPE html>
    <html lang="zh-CN">
    <head>
      <meta charset="UTF-8" />
      <meta name="${marker}" content="1" />
      ${script ? '' : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'${imagePolicy}" />`}
      <title>${title}</title>
      <style>
        :root {
          color-scheme: ${isDark ? 'dark' : 'light'};
          --bg: ${isDark ? '#303133' : '#f4f4f4'};
          --card-bg: ${isDark ? 'rgba(255,255,255,0.05)' : '#ffffff'};
          --text: ${isDark ? '#f3f4f6' : '#333333'};
          --text-secondary: ${isDark ? '#bfc0c3' : '#616161'};
          --border: ${isDark ? '#374151' : '#e5e7eb'};
          --primary: ${isDark ? '#34d399' : '#059669'};
          --primary-hover: ${isDark ? '#10b981' : '#047857'};
          --danger: ${isDark ? '#f87171' : '#ef4444'};
          --danger-hover: ${isDark ? 'rgba(248,113,113,0.12)' : '#fee2e2'};
          --control-bg: ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.04)'};
        }
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body { width: 100%; height: 100%; overflow: hidden; }
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', sans-serif;
          background: var(--bg);
          color: var(--text);
          display: flex;
          flex-direction: column;
          border-radius: 12px;
          -webkit-app-region: no-drag;
        }
        .dialog-header {
          padding: 20px 24px 14px;
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .dialog-badge {
          width: 38px; height: 38px;
          border-radius: 10px;
          display: flex; align-items: center; justify-content: center;
          flex-shrink: 0;
        }
        .dialog-badge.shield {
          color: var(--danger);
          background: ${isDark ? 'rgba(248,113,113,0.15)' : '#fee2e2'};
        }
        .dialog-badge.clock, .dialog-badge.payment {
          color: var(--primary);
          background: ${isDark ? 'rgba(52,211,153,0.15)' : '#d1fae5'};
        }
        .dialog-titles { flex: 1; min-width: 0; }
        .dialog-title { font-size: 15px; font-weight: 600; }
        .dialog-subtitle {
          font-size: 12px;
          color: var(--text-secondary);
          margin-top: 2px;
          overflow-wrap: anywhere;
        }
        .plugin-name { font-weight: 600; color: var(--text); }
        .dialog-body { flex: 1; overflow-y: auto; padding: 0 24px; }
        .dialog-footer {
          padding: 14px 24px 18px;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 10px;
          border-top: 1px solid var(--border);
        }
        .btn {
          border-radius: 8px;
          font-size: 13px;
          padding: 8px 18px;
          cursor: pointer;
          border: 1px solid transparent;
          transition: background 0.15s;
        }
        .dialog-footer button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
        .btn-secondary { background: none; border-color: var(--border); color: var(--text); }
        .btn-secondary:hover { background: var(--control-bg); }
        .btn-approve { background: var(--primary); color: #fff; font-weight: 600; }
        .btn-approve:hover { background: var(--primary-hover); }
        .btn-approve:disabled { opacity: 0.5; cursor: not-allowed; }
        ${styles}
      </style>
    </head>
    <body data-testid="${testId}">
      <header class="dialog-header">
        <div class="dialog-badge ${badge}" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            ${badgePaths[badge]}
          </svg>
        </div>
        <div class="dialog-titles">
          <h1 class="dialog-title">${title}</h1>
          <p class="dialog-subtitle">${subtitle}</p>
        </div>
      </header>
      <main class="dialog-body">${body}</main>
      <footer class="dialog-footer">${footer}</footer>
      ${script ? `<script>${script}</script>` : ''}
    </body>
    </html>
  `
}

/**
 * 将插件提供的文本安全地插入弹窗 HTML。
 * @param text 原始字符串
 * @returns 转义后的文本
 */
export function escapeDialogHTML(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}
