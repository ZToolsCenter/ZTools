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

const badgePaths = {
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  payment: '<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12 0h4v-4M4 12h16"/>'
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
  // 按 tokens.css 同等混合公式派生强调色悬停、柔光底与焦点环。
  return `
          color-scheme: ${isDark ? 'dark' : 'light'};
          --font-sans: ${SHARED_FONT_SANS};
          --font-mono: ${SHARED_FONT_MONO};
          --bg: ${surface.canvas};
          --window-border: ${surface.border};
          --specular: ${surface.specular};
          --badge-specular: ${surface.badgeSpecular};
          --card-bg: ${surface.cardBg};
          --surface-subtle: ${surface.surfaceSubtle};
          --card-shadow: ${surface.cardShadow};
          --text: ${surface.fg};
          --text-secondary: ${surface.fgSecondary};
          --border: ${surface.cardBorder};
          --border-strong: ${surface.borderStrong};
          --divider: ${surface.divider};
          --control-bg: ${surface.controlBg};
          --control-hover: ${surface.controlHover};
          --control-active: ${surface.controlActive};
          --control-border: ${surface.controlBorder};
          --control-shadow: ${surface.controlShadow};
          --hover: ${surface.hover};
          --active: ${surface.active};
          --primary: ${accentTokens.accent};
          --primary-fg: ${accentTokens.foreground};
          --primary-hover: color-mix(in srgb, var(--primary), ${isDark ? 'var(--primary-fg) 10%' : 'black 10%'});
          --primary-solid: ${accentTokens.solid};
          --primary-solid-fg: ${accentTokens.solidForeground};
          --primary-solid-hover: color-mix(in srgb, var(--primary-solid), ${isDark ? 'white 11%' : 'black 9%'});
          --primary-solid-active: color-mix(in srgb, var(--primary-solid), ${isDark ? 'black 11%' : 'black 17%'});
          --primary-soft: color-mix(in srgb, var(--primary), ${isDark ? 'transparent 88%' : 'white 84%'});
          --primary-border: color-mix(in srgb, var(--primary) ${isDark ? '34%' : '32%'}, transparent);
          --primary-ring: color-mix(in srgb, var(--primary) ${isDark ? '30%' : '26%'}, transparent);
          --selection-bg: ${surface.selectionBg};
          --selection-border: ${surface.selectionBorder};
          --danger: ${surface.danger};
          --danger-hover: ${surface.dangerSoft};
          --danger-border: ${surface.dangerBorder};
          --scrollbar-thumb: ${surface.scrollbarThumb};
          --scrollbar-thumb-hover: ${surface.scrollbarThumbHover};
          --scrollbar-thumb-active: ${surface.scrollbarThumbActive};
  `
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
    backgroundColor: resolveSharedSurfaceTokens(Boolean(nativeTheme.shouldUseDarkColors)).canvas,
    webPreferences
  })

  // 在系统切换明暗模式时实时同步窗口底色，无需重载页面即可配合双轨 CSS 变量无损刷新，并在关闭时解绑防泄漏。
  if (typeof nativeTheme.on === 'function') {
    const syncWindowBackground = (): void => {
      if (window.isDestroyed() || typeof window.setBackgroundColor !== 'function') return
      window.setBackgroundColor(
        resolveSharedSurfaceTokens(Boolean(nativeTheme.shouldUseDarkColors)).canvas
      )
    }
    nativeTheme.on('updated', syncWindowBackground)
    window.once('closed', () => {
      if (typeof nativeTheme.off === 'function') {
        nativeTheme.off('updated', syncWindowBackground)
      } else if (typeof nativeTheme.removeListener === 'function') {
        nativeTheme.removeListener('updated', syncWindowBackground)
      }
    })
  }

  return window
}

/**
 * 使用授权弹窗的共用布局渲染插件请求，同时内嵌亮/暗双轨 CSS 令牌以支持弹窗存活期间实时切换主题而不丢失勾选态。
 *
 * @param content 主进程生成的页面片段，外部文本应先转义。
 * @param isDark 初始是否使用深色主题。
 * @returns 可在弹窗中加载的 HTML。
 */
export function renderPluginRequestDialog(
  content: PluginRequestDialogContent,
  isDark: boolean
): string {
  const { marker, testId, title, subtitle, badge, body, footer, styles, script, dataImages } =
    content
  const imagePolicy = dataImages ? '; img-src data:' : ''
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
    isDark !== Boolean(nativeTheme.shouldUseDarkColors)
      ? ` data-theme="${isDark ? 'dark' : 'light'}"`
      : ''

  return `
    <!DOCTYPE html>
    <html lang="zh-CN"${explicitThemeAttr}>
    <head>
      <meta charset="UTF-8" />
      <meta name="${marker}" content="1" />
      ${script ? '' : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'${imagePolicy}" />`}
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
          font-family: var(--font-sans);
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
          background: var(--bg);
          color: var(--text);
          display: flex;
          flex-direction: column;
          border: 1px solid var(--window-border);
          box-shadow: var(--specular);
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
          padding: 18px 20px 14px;
          display: flex;
          align-items: center;
          gap: 12px;
          -webkit-app-region: drag;
          user-select: none;
        }
        .dialog-badge {
          width: 40px; height: 40px;
          border-radius: 10px;
          display: flex; align-items: center; justify-content: center;
          flex-shrink: 0;
          border: 1px solid transparent;
          box-shadow: var(--badge-specular);
        }
        .dialog-badge.shield {
          color: var(--danger);
          background: var(--danger-hover);
          border-color: var(--danger-border);
        }
        .dialog-badge.clock, .dialog-badge.payment {
          color: var(--primary);
          background: var(--primary-soft);
          border-color: var(--primary-border);
        }
        .dialog-titles { flex: 1; min-width: 0; }
        .dialog-title {
          font-size: 16px;
          font-weight: 600;
          letter-spacing: -0.015em;
          line-height: 1.35;
        }
        .dialog-subtitle {
          font-size: 12px;
          line-height: 1.45;
          color: var(--text-secondary);
          margin-top: 2px;
          overflow-wrap: anywhere;
        }
        .plugin-name { font-weight: 600; color: var(--text); }
        .dialog-body {
          flex: 1;
          overflow-y: auto;
          padding: 0 20px;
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
          padding: 14px 20px 16px;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
          border-top: 1px solid var(--divider);
          -webkit-app-region: no-drag;
        }
        .btn {
          height: 32px;
          border-radius: 6px;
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
          transition: background-color 0.15s ease-out, border-color 0.15s ease-out, color 0.15s ease-out, box-shadow 0.15s ease-out, transform 0.15s ease-out;
        }
        .btn:active:not(:disabled) { transform: scale(0.985); }
        .dialog-footer button:focus-visible {
          outline: none;
          border-color: var(--primary);
          box-shadow: 0 0 0 2.5px var(--primary-ring);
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
          box-shadow: 0 1px 2px rgba(0,0,0,0.2), inset 0 1px 0 rgba(255,255,255,0.18);
        }
        .btn-approve:hover:not(:disabled) { background: var(--primary-solid-hover); }
        .btn-approve:active:not(:disabled) { background: var(--primary-solid-active); }
        .btn-approve:disabled { opacity: 0.45; cursor: not-allowed; }
        @media (prefers-reduced-motion: reduce) {
          body,
          .btn { transition: none; }
        }
        ${styles}
      </style>
    </head>
    <body data-testid="${testId}">
      <header class="dialog-header">
        <div class="dialog-badge ${badge}" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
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
