import { BrowserWindow, nativeTheme, screen, type BrowserWindowConstructorOptions } from 'electron'
import {
  SHARED_FONT_MONO,
  SHARED_FONT_SANS,
  SHARED_SURFACE_TOKENS,
  normalizePrimaryColor,
  resolveContrastForeground,
  resolvePrimaryColorHex,
  resolvePrimarySolidColorHex,
  resolvePrimarySolidForeground,
  resolveSharedSurfaceTokens,
  type PrimaryColorName,
  type SharedSurfaceTokens
} from '../../../shared/theme'

export interface PluginRequestDialogCloseButton {
  /** 绑定给 preload 或窗口脚本的关闭按钮属性片段（仅接受主进程常量）。 */
  attr: string
  /** 关闭按钮无障碍标签，默认「关闭」。 */
  label?: string
}

export interface PluginRequestDialogContent {
  marker: string
  testId: string
  title: string
  subtitle?: string
  /** 保留兼容字段，精简原生子窗头不再渲染大号装饰图标块。 */
  badge?: 'shield' | 'clock' | 'payment'
  body: string
  footer?: string
  styles?: string
  script?: string
  dataImages?: boolean
  /** 可选右上角关闭按钮，对齐 ZDialog / ZConfirmDialog 原生子窗。 */
  closeButton?: PluginRequestDialogCloseButton
}

interface GeneralThemeSettings {
  primaryColor?: unknown
  customColor?: string
}

interface DialogAccentTokens {
  accent: string
  foreground: '#111827' | '#ffffff'
  solid: string
  solidForeground: '#111827' | '#ffffff'
}

let readGeneralThemeSettings: (() => GeneralThemeSettings | null) | null = null

// 仅在非 Vitest 单测环境下异步挂接数据库读取器，避免单测在最小 Electron mock 下触发存储初始化。
if (!process.env.VITEST) {
  void import('../shared/database')
    .then((mod) => {
      const api = mod.default
      if (api && typeof api.dbGet === 'function') {
        readGeneralThemeSettings = () =>
          (api.dbGet('settings-general') as GeneralThemeSettings | null) ?? null
      }
    })
    .catch(() => {})
}

/**
 * 解析当前用户主题色、沉稳实心主按钮色与高对比度前景色，读取失败时回退默认翡翠绿主题。
 *
 * @param isDark 是否处于深色模式。
 * @returns 弹窗强调色、实心按钮色与对应前景色集合。
 */
function resolveDialogThemeAccent(isDark: boolean): DialogAccentTokens {
  let primaryColor: PrimaryColorName = 'green'
  let customColor: string | undefined

  // 安全读取通用设置，避免主进程早期或单测环境阻断弹窗渲染。
  try {
    const settings = readGeneralThemeSettings?.()
    primaryColor = normalizePrimaryColor(settings?.primaryColor)
    if (typeof settings?.customColor === 'string') {
      customColor = settings.customColor
    }
  } catch {
    // 读取失败时沿用默认主题色。
  }

  // 复用共享主题模块计算强调色及沉稳实心主按钮色，与渲染进程设计系统保持一致。
  const accent = resolvePrimaryColorHex(primaryColor, customColor, isDark)
  const solid = resolvePrimarySolidColorHex(primaryColor, customColor, isDark)
  return {
    accent,
    foreground: resolveContrastForeground(accent),
    solid,
    solidForeground: resolvePrimarySolidForeground(primaryColor, customColor, isDark)
  }
}

/**
 * 将单套明或暗表面及强调色令牌格式化为弹窗 CSS 自定义属性声明块。
 *
 * @param surface 共享表面令牌快照。
 * @param accentTokens 对应明暗模式下的用户强调色集合。
 * @param isDark 是否为暗色分支。
 * @returns CSS 变量声明文本。
 */
function buildDialogCssVariables(
  surface: SharedSurfaceTokens,
  accentTokens: DialogAccentTokens,
  isDark: boolean
): string {
  // 按 tokens.css 与 theme.ts 同等混色方向派生强调色、实心主按钮三态与细框焦点环。
  const solidMix = accentTokens.solidForeground === '#111827' ? 'white' : 'black'
  return `
          color-scheme: ${isDark ? 'dark' : 'light'};
          --font-sans: ${SHARED_FONT_SANS};
          --font-mono: ${SHARED_FONT_MONO};
          --bg: ${surface.canvas};
          --window-border: ${surface.border};
          --card-bg: ${surface.cardBg};
          --surface-subtle: ${surface.surfaceSubtle};
          --card-shadow: ${surface.cardShadow};
          --text: ${surface.fg};
          --text-secondary: ${surface.fgSecondary};
          --text-muted: ${surface.fgMuted};
          --border: ${surface.cardBorder};
          --border-strong: ${surface.borderStrong};
          --divider: ${surface.divider};
          --control-bg: ${surface.controlBg};
          --control-hover: ${surface.controlHover};
          --control-active: ${surface.controlActive};
          --control-border: ${surface.controlBorder};
          --control-shadow: ${surface.controlShadow};
          --check-border: ${isDark ? 'rgba(255, 255, 255, 0.28)' : 'rgba(0, 0, 0, 0.26)'};
          --check-border-hover: ${isDark ? 'rgba(255, 255, 255, 0.46)' : 'rgba(0, 0, 0, 0.44)'};
          --hover: ${surface.hover};
          --active: ${surface.active};
          --primary: ${accentTokens.accent};
          --primary-fg: ${accentTokens.foreground};
          --primary-hover: color-mix(in srgb, var(--primary), ${isDark ? 'white 12%' : 'black 10%'});
          --primary-solid: ${accentTokens.solid};
          --primary-solid-fg: ${accentTokens.solidForeground};
          --primary-solid-mix: ${solidMix};
          --primary-solid-hover: color-mix(in srgb, var(--primary-solid), var(--primary-solid-mix) 9%);
          --primary-solid-active: color-mix(in srgb, var(--primary-solid), var(--primary-solid-mix) 17%);
          --primary-soft: color-mix(in srgb, var(--primary), ${isDark ? 'transparent 88%' : 'white 84%'});
          --primary-border: color-mix(in srgb, var(--primary) ${isDark ? '34%' : '32%'}, transparent);
          --primary-ring: color-mix(in srgb, var(--primary) ${isDark ? '30%' : '20%'}, transparent);
          --focus-inset-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--primary) 42%, transparent);
          --focus-outline: color-mix(in srgb, var(--primary) 88%, transparent);
          --solid-shadow: 0 1px 2px color-mix(in srgb, var(--primary-solid) ${isDark ? '24%' : '20%'}, rgba(0, 0, 0, ${isDark ? '0.26' : '0.11'})), inset 0 1px 0 rgba(255, 255, 255, ${isDark ? '0.16' : '0.22'});
          --selection-bg: ${surface.selectionBg};
          --selection-border: ${surface.selectionBorder};
          --danger: ${surface.danger};
          --danger-soft: ${surface.dangerSoft};
          --danger-border: ${surface.dangerBorder};
          --scrollbar-thumb: ${surface.scrollbarThumb};
          --scrollbar-thumb-hover: ${surface.scrollbarThumbHover};
          --scrollbar-thumb-active: ${surface.scrollbarThumbActive};
  `
}

/**
 * 为主进程自绘无框弹窗绑定系统明暗切换时的底色同步监听，并在窗口销毁时自动解绑防泄漏。
 *
 * @param window 需要随系统明暗实时同步原生底色的独立窗口。
 * @returns 无返回值。
 */
export function attachPluginRequestThemeSync(window: BrowserWindow): void {
  // 单测环境可能只提供最小 nativeTheme 替身，缺少事件接口时安全跳过。
  if (typeof nativeTheme?.on !== 'function') return

  const syncWindowBackground = (): void => {
    if (window.isDestroyed() || typeof window.setBackgroundColor !== 'function') return
    window.setBackgroundColor(
      resolveSharedSurfaceTokens(Boolean(nativeTheme?.shouldUseDarkColors)).canvas
    )
  }

  // 注册系统主题更新监听，并在窗口关闭后立即释放。
  nativeTheme.on('updated', syncWindowBackground)
  window.once('closed', () => {
    if (typeof nativeTheme.off === 'function') {
      nativeTheme.off('updated', syncWindowBackground)
    } else if (typeof nativeTheme.removeListener === 'function') {
      nativeTheme.removeListener('updated', syncWindowBackground)
    }
  })
}

/**
 * 创建插件请求弹窗，使用统一的窗口规格定位在宿主附近，并随系统主题实时同步原生窗口底色。
 *
 * @param options 弹窗高度、定位窗口及页面权限设置。
 * @returns 未显示的弹窗实例。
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
  const window = new BrowserWindow({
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
    backgroundColor: resolveSharedSurfaceTokens(Boolean(nativeTheme?.shouldUseDarkColors)).canvas,
    webPreferences
  })

  // 随系统切换明暗模式实时刷新原生窗口底色，避免边缘闪烁。
  attachPluginRequestThemeSync(window)

  return window
}

/**
 * 使用对齐 ZDialog / ZConfirmDialog 原生子窗精简风格的共用布局渲染主进程 HTML 弹窗，
 * 同时内嵌亮/暗双轨 CSS 令牌以支持弹窗存活期间实时切换主题而不丢失交互状态。
 *
 * @param content 主进程生成的页面片段，外部文本应先转义。
 * @param isDark 初始是否使用深色主题。
 * @returns 可在弹窗中加载的 HTML。
 */
export function renderPluginRequestDialog(
  content: PluginRequestDialogContent,
  isDark: boolean
): string {
  const {
    marker,
    testId,
    title,
    subtitle,
    body,
    footer,
    styles = '',
    script,
    dataImages,
    closeButton
  } = content
  const imagePolicy = dataImages ? '; img-src data:' : ''
  const scriptPolicy = script ? "; script-src 'unsafe-inline'" : ''
  // 同时预计算亮色与暗色两套表面及强调色变量，由 prefers-color-scheme 与可选 data-theme 双轨驱动。
  const lightCss = buildDialogCssVariables(
    SHARED_SURFACE_TOKENS.light,
    resolveDialogThemeAccent(false),
    false
  )
  const darkCss = buildDialogCssVariables(
    SHARED_SURFACE_TOKENS.dark,
    resolveDialogThemeAccent(true),
    true
  )
  // 仅当调用方传入的初始明暗与当前 nativeTheme 不一致时写入显式 data-theme，常规跟随系统时交由媒体查询实时切换。
  const explicitThemeAttr =
    isDark !== Boolean(nativeTheme?.shouldUseDarkColors)
      ? ` data-theme="${isDark ? 'dark' : 'light'}"`
      : ''
  const closeLabel = closeButton ? escapeDialogHTML(closeButton.label ?? '关闭') : ''
  const closeButtonHtml = closeButton
    ? `
      <button
        type="button"
        class="dialog-close"
        ${closeButton.attr}
        aria-label="${closeLabel}"
        title="${closeLabel}"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 6 6 18" /><path d="m6 6 12 12" />
        </svg>
      </button>`
    : ''

  return `
    <!DOCTYPE html>
    <html lang="zh-CN"${explicitThemeAttr}>
    <head>
      <meta charset="UTF-8" />
      <meta name="${marker}" content="1" />
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'${scriptPolicy}${imagePolicy}" />
      <title>${title}</title>
      <style>
        :root {${lightCss}}
        @media (prefers-color-scheme: dark) {
          :root:where(:not([data-theme='light'])) {${darkCss}}
        }
        :root[data-theme='dark'] {${darkCss}}
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body {
          width: 100%;
          height: 100%;
          overflow: hidden;
          user-select: none;
          -webkit-user-select: none;
        }
        body {
          position: relative;
          font-family: var(--font-sans);
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
          background: var(--bg);
          color: var(--text);
          display: flex;
          flex-direction: column;
          border: 1px solid var(--window-border);
          transition: background-color 0.15s ease-out, border-color 0.15s ease-out, color 0.15s ease-out;
          -webkit-app-region: no-drag;
        }
        code, pre, .select-text, [data-selectable='true'] {
          user-select: text;
          -webkit-user-select: text;
        }
        button, input, select, textarea, kbd {
          font-family: inherit;
        }
        code, pre, samp, tt {
          font-family: var(--font-mono);
        }
        .dialog-header {
          flex-shrink: 0;
          padding: 16px 20px 8px;
          display: flex;
          flex-direction: column;
          gap: 4px;
          text-align: left;
          -webkit-app-region: drag;
          user-select: none;
        }
        .dialog-header.has-close {
          padding-right: 48px;
        }
        .dialog-title {
          font-size: 16px;
          font-weight: 600;
          line-height: 1.375;
          color: var(--text);
        }
        .dialog-subtitle {
          font-size: 13px;
          line-height: 1.55;
          color: var(--text-secondary);
          overflow-wrap: anywhere;
        }
        .plugin-name { font-weight: 600; color: var(--text); }
        .dialog-close {
          appearance: none;
          position: absolute;
          top: 12px;
          right: 14px;
          z-index: 2;
          width: 28px;
          height: 28px;
          padding: 0;
          border: 1px solid transparent;
          border-radius: 7px;
          background: transparent;
          color: var(--text-secondary);
          opacity: 0.75;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          -webkit-app-region: no-drag;
          transition: opacity 0.15s ease-out, background-color 0.15s ease-out, border-color 0.15s ease-out, color 0.15s ease-out, box-shadow 0.15s ease-out;
        }
        .dialog-close svg {
          display: block;
          pointer-events: none;
        }
        .dialog-close:hover {
          opacity: 1;
          color: var(--text);
          background: var(--hover);
        }
        .dialog-close:active {
          opacity: 1;
          background: var(--active);
        }
        .dialog-close:focus-visible {
          outline: none;
          opacity: 1;
          border-color: var(--primary);
          box-shadow: var(--focus-inset-shadow);
        }
        .dialog-body {
          flex: 1;
          min-height: 0;
          overflow-y: auto;
          padding: 10px 20px 16px;
          -webkit-app-region: no-drag;
        }
        .dialog-body::-webkit-scrollbar { width: 10px; height: 10px; }
        .dialog-body::-webkit-scrollbar-track { background: transparent; margin: 4px 0; }
        .dialog-body::-webkit-scrollbar-thumb {
          border: 3px solid transparent;
          background-clip: content-box;
          background-color: var(--scrollbar-thumb);
          border-radius: 9999px;
          transition: background-color 0.2s ease, border-width 0.15s ease;
        }
        .dialog-body::-webkit-scrollbar-thumb:hover {
          border-width: 2px;
          background-color: var(--scrollbar-thumb-hover);
        }
        .dialog-body::-webkit-scrollbar-thumb:active {
          background-color: var(--scrollbar-thumb-active);
        }
        .dialog-body::-webkit-scrollbar-corner { background: transparent; }
        .dialog-footer {
          flex-shrink: 0;
          padding: 14px 20px;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
          border-top: 1px solid var(--divider);
          -webkit-app-region: no-drag;
        }
        .btn {
          height: 32px;
          min-width: 72px;
          border-radius: 7px;
          font-family: inherit;
          font-size: 13px;
          font-weight: 500;
          line-height: 1;
          padding: 0 14px;
          cursor: pointer;
          border: 1px solid transparent;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          white-space: nowrap;
          user-select: none;
          outline: none;
          transition: background-color 0.15s ease-out, border-color 0.15s ease-out, color 0.15s ease-out, box-shadow 0.15s ease-out, transform 0.15s ease-out;
        }
        .btn:active:not(:disabled) { transform: scale(0.985); }
        .btn:focus-visible {
          border-color: var(--primary);
          box-shadow: var(--focus-inset-shadow);
        }
        .btn-secondary {
          background: var(--control-bg);
          border-color: var(--control-border);
          color: var(--text);
          box-shadow: var(--control-shadow);
        }
        .btn-secondary:hover:not(:disabled) {
          background: var(--control-hover);
          border-color: var(--border-strong);
        }
        .btn-secondary:active:not(:disabled) { background: var(--control-active); }
        .btn-approve {
          background: var(--primary-solid);
          color: var(--primary-solid-fg);
          font-weight: 500;
          box-shadow: var(--solid-shadow);
        }
        .btn-approve:hover:not(:disabled) { background: var(--primary-solid-hover); }
        .btn-approve:active:not(:disabled) { background: var(--primary-solid-active); }
        .btn-approve:focus-visible {
          border-color: transparent;
          box-shadow: var(--solid-shadow);
          outline: 1.5px solid var(--focus-outline);
          outline-offset: 2px;
        }
        .btn-approve:disabled { opacity: 0.45; cursor: not-allowed; }
        @media (prefers-reduced-motion: reduce) {
          body,
          .dialog-close,
          .btn { transition: none; }
          .btn:active:not(:disabled) { transform: none; }
        }
        ${styles}
      </style>
    </head>
    <body data-testid="${testId}">
      <header class="dialog-header${closeButton ? ' has-close' : ''}">
        <h1 class="dialog-title">${title}</h1>
        ${subtitle ? `<p class="dialog-subtitle">${subtitle}</p>` : ''}
      </header>
      <main class="dialog-body">${body}</main>
      ${footer ? `<footer class="dialog-footer">${footer}</footer>` : ''}
      ${closeButtonHtml}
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
