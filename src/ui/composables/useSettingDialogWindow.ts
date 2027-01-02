import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
  type ComputedRef
} from 'vue'
import { setupDesktopHover } from '../utils/desktopHover'
import { provideDialogWindowContext } from './useDialogWindowContext'

export interface SettingDialogBridge {
  /** 查询 Windows 子窗实际启用的材质，旧版桥接缺省时使用实色。 */
  __settingDialogMaterial?: (name: string) => Promise<'acrylic' | 'none' | undefined>
  /** 通知主进程独立设置弹窗已完成渲染或尺寸发生变化，由主进程居中限位并显示。 */
  __settingDialogReady: (name: string, width: number, height: number) => void
  /** 通知主进程销毁指定的独立设置弹窗窗口。 */
  __settingDialogClose: (name: string) => void
}

export interface SettingDialogMeasureTargets {
  /** 弹窗外层容器，用于回焦兜底。 */
  dialogEl?: HTMLElement | null
  /** 头部区域元素（可选）。 */
  headerEl?: HTMLElement | null
  /** 可滚动正文外层容器（含上下内边距）。 */
  bodyEl?: HTMLElement | null
  /** 正文内部流式包裹元素，用于测量无裁切的自然内容高度。 */
  bodyInnerEl?: HTMLElement | null
  /** 底部操作栏元素（可选）。 */
  footerEl?: HTMLElement | null
}

export interface UseSettingDialogWindowOptions {
  /** 弹窗当前是否应处于打开状态。 */
  isOpen: () => boolean
  /** 当前弹窗形态是否允许托管给设置独立子窗（例如非 bottom 抽屉、非已外置 window 变体）。 */
  isEligible: () => boolean
  /** 解析当前弹窗的目标宽度（CSS 像素整数）。 */
  getTargetWidth: () => number
  /** 初始 window.open 时使用的默认预估高度（CSS 像素整数）。 */
  initialHeight?: number
  /** 弹窗标题，同步至子窗 document.title。 */
  getTitle: () => string
  /** 读取当前待测量的布局节点集合。 */
  getMeasureTargets: () => SettingDialogMeasureTargets
  /** 子窗内按下 ESC 且未被局部浮层消费时的处理回调。 */
  onEscape: (event: KeyboardEvent) => void
  /** 原生关闭回调。forced 为 true 时子窗已无法继续使用，必须同步关闭状态。 */
  onNativeClose: (forced: boolean) => void
  /** 独立子窗首次就绪显示后执行的初始聚焦逻辑。 */
  onInitialFocus?: (childDoc: Document, childWin: Window) => void
}

export interface UseSettingDialogWindowReturn {
  /** 当前运行环境是否提供内置设置独立子窗桥接。 */
  supported: ComputedRef<boolean>
  /** 当前是否应使用独立无框原生子窗模式（支持桥接、满足形态条件且未触发降级回退）。 */
  active: ComputedRef<boolean>
  /** 仅在没有其他原生模态层时允许回退到页内弹窗。 */
  fallbackToModal: ComputedRef<boolean>
  /** Vue Teleport 的目标容器（子窗内 .z-setting-dialog-root）。 */
  mountTarget: ComputedRef<HTMLElement | null>
  /** 子窗内局部浮层（Tooltip/下拉框）的 Teleport 容器。 */
  portalContainer: ComputedRef<HTMLElement | null>
  /** 子窗 window 对象引用。 */
  targetWindow: ComputedRef<Window | null>
  /** 子窗 document 对象引用。 */
  targetDocument: ComputedRef<Document | null>
  /** 主动请求重测并同步一次子窗尺寸。 */
  scheduleResize: () => void
  /** 仅允许页内弹窗或已就绪的原生栈顶处理确认操作。 */
  canConfirm: () => boolean
}

interface ActiveDialogSession {
  name: string
  window: Window
  document: Document
  mountTarget: HTMLElement
  portalContainer: HTMLElement
  hostStyleEl: HTMLStyleElement
  previousWindow: Window | null
  previousFocusedElement: HTMLElement | null
  getDialogElement: () => HTMLElement | null
  disposed: boolean
  readyReported: boolean
  lastWidth: number
  lastHeight: number
  lastPixelRatio: number
  resizeRafId: number | null
  resizeObserver: ResizeObserver | null
  observedElements: Set<Element>
  cleanups: Array<() => void>
}

const DEFAULT_DIALOG_WIDTH = 420
const COMPACT_DIALOG_WIDTH = 380
const MIN_DIALOG_WIDTH = 280
const MAX_DIALOG_WIDTH = 960
const MIN_DIALOG_HEIGHT = 100
const LINK_LOAD_TIMEOUT_MS = 1500
const SETTING_DIALOG_NAME_PREFIX = 'ztools-setting-dialog-'

// 维护已打开的独立子窗栈，确保嵌套确认框关闭后精准回焦至上一层子窗而非底层设置页。
const activeDialogStack: ActiveDialogSession[] = []

// 注入到子窗 head 末尾的宿主样式：覆盖设置页嵌入视图的透明画布，恢复各平台独立无框窗材质叠色与拖动边界。
const CHILD_WINDOW_HOST_CSS = `
html,
body {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden !important;
}

body {
  background-color: var(--z-dialog-bg);
  color: var(--z-fg);
}

.z-setting-dialog-root {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.z-setting-dialog-portal {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 30050;
}

/* macOS Vibrancy 独立无框子窗背景叠色 */
html.os-mac body {
  background-color: var(--window-background-light, #f4f4f45c);
}

/* Linux 透明无框子窗背景叠色与 8px 圆角裁切 */
html.os-linux body {
  background-color: var(--window-background-light, var(--z-dialog-bg));
  border-radius: 8px;
  overflow: hidden;
}

/* Windows 11 亚克力独立子窗叠色与 8px 圆角裁切 */
html.os-windows[data-material='acrylic'] body {
  background-color: var(--window-background-light, rgba(245, 245, 247, 0.72));
  border-radius: 8px;
  overflow: hidden;
}

/* Windows 11 Mica 子窗保持透明以透出系统云母材质 */
html.os-windows[data-material='mica'] body {
  background-color: transparent;
}

/* Windows 实色模式（Win10 / 无特效）去除外框圆角并保留不透明底色 */
html.os-windows[data-material='none'] {
  background-color: #f4f4f4;
}

html.os-windows[data-material='none'] body {
  background-color: var(--window-background-light, #f4f4f4);
  border-radius: 0;
  overflow: hidden;
}

@media (prefers-color-scheme: dark) {
  html.os-mac:not(.light) body {
    background-color: var(--window-background-dark, #3031335c);
  }

  html.os-linux:not(.light) body {
    background-color: var(--window-background-dark, var(--z-dialog-bg));
  }

  html.os-windows[data-material='acrylic']:not(.light) body {
    background-color: var(--window-background-dark, rgba(22, 22, 22, 0.72));
  }

  html.os-windows[data-material='none']:not(.light) {
    background-color: #303133;
  }

  html.os-windows[data-material='none']:not(.light) body {
    background-color: var(--window-background-dark, #303133);
  }
}

html.os-mac.dark body {
  background-color: var(--window-background-dark, #3031335c);
}

html.os-linux.dark body {
  background-color: var(--window-background-dark, var(--z-dialog-bg));
}

html.os-windows[data-material='acrylic'].dark body {
  background-color: var(--window-background-dark, rgba(22, 22, 22, 0.72));
}

html.os-windows[data-material='none'].dark {
  background-color: #303133;
}

html.os-windows[data-material='none'].dark body {
  background-color: var(--window-background-dark, #303133);
}

/* 允许标题栏内交互元素保持可点击，不被窗口拖动区域吞掉。 */
[data-z-window-drag-header='true']
  :is(button, input, textarea, select, a, [role='button'], [tabindex]:not([tabindex='-1'])) {
  -webkit-app-region: no-drag;
}

/* 无标题栏的 fullBleed 独立子窗允许在非交互区域拖动窗口，同时保持内部控件可点击输入。 */
[data-z-window-drag-body='true'] {
  -webkit-app-region: drag;
}

[data-z-window-drag-body='true']
  :is(
    button,
    input,
    textarea,
    select,
    a,
    label,
    form,
    [role='button'],
    [role='combobox'],
    [role='checkbox'],
    [role='switch'],
    [role='radio'],
    [role='option'],
    [contenteditable='true'],
    [tabindex]:not([tabindex='-1']),
    .select-text,
    [data-selectable='true']
  ) {
  -webkit-app-region: no-drag;
}
`

/**
 * 探测当前页面是否具备内置设置插件专用的独立弹窗子窗桥接。
 *
 * @returns 同时存在 `__settingDialogReady` 与 `__settingDialogClose` 时返回绑定后的桥接对象，否则返回 null。
 */
export function resolveSettingDialogBridge(): SettingDialogBridge | null {
  // 非浏览器环境或未注入桥接时直接返回 null，保持原页内行为。
  if (typeof window === 'undefined') return null
  const ztools = (window as unknown as { ztools?: Partial<SettingDialogBridge> }).ztools
  if (
    !ztools ||
    typeof ztools.__settingDialogReady !== 'function' ||
    typeof ztools.__settingDialogClose !== 'function'
  ) {
    return null
  }
  return {
    __settingDialogMaterial: ztools.__settingDialogMaterial?.bind(ztools),
    __settingDialogReady: ztools.__settingDialogReady.bind(ztools),
    __settingDialogClose: ztools.__settingDialogClose.bind(ztools)
  }
}

/**
 * 将弹窗 CSS 宽度配置解析为合法的独立子窗像素整数宽度。
 *
 * @param width 可选 CSS 宽度字符串（如 "460px"、"600px"）。
 * @param compact 是否为紧凑弹窗规格。
 * @returns 限制在安全范围内的正整数像素宽度。
 */
export function parseSettingDialogWidth(width?: string, compact = false): number {
  const fallback = compact ? COMPACT_DIALOG_WIDTH : DEFAULT_DIALOG_WIDTH
  if (!width) return fallback
  const match = /^(\d+(?:\.\d+)?)px$/i.exec(width.trim())
  if (!match) return fallback
  const parsed = Math.round(Number(match[1]))
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.max(MIN_DIALOG_WIDTH, Math.min(MAX_DIALOG_WIDTH, parsed))
}

/**
 * 生成符合主进程契约前缀的全局唯一设置弹窗子窗名称。
 *
 * @returns 形如 `ztools-setting-dialog-<uuid>` 的窗口名。
 */
function createSettingDialogWindowName(): string {
  // 优先使用标准 Web Crypto UUID，兼容缺少 randomUUID 的测试环境。
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${SETTING_DIALOG_NAME_PREFIX}${suffix}`
}

/**
 * 判断候选元素是否具备有效的可聚焦 HTMLElement 能力。
 *
 * @param candidate 待检测节点。
 * @returns 可安全调用 focus 方法且非禁用态的元素。
 */
function asFocusableElement(candidate: unknown): HTMLElement | null {
  if (!candidate || typeof candidate !== 'object') return null
  const el = candidate as Partial<HTMLElement> & { disabled?: boolean }
  if (typeof el.focus !== 'function' || el.disabled === true) return null
  if (el.getAttribute?.('aria-disabled') === 'true') return null
  return el as HTMLElement
}

/**
 * 同步宿主节点上的全部自定义 CSS 变量与可选 color-scheme 属性到子窗对应节点。
 *
 * @param source 宿主文档节点（html 或 body）。
 * @param target 子窗文档对应节点。
 * @param includeColorScheme 是否同步 color-scheme 属性。
 * @returns 无返回值。
 */
function syncInlineThemeVariables(
  source: HTMLElement,
  target: HTMLElement,
  includeColorScheme: boolean
): void {
  const sourceStyle = source.style
  const targetStyle = target.style

  // 先清理子窗中已不存在于宿主的旧自定义变量，防止切回预设主题色或清空背景色时残留覆盖。
  for (let i = targetStyle.length - 1; i >= 0; i -= 1) {
    const prop = targetStyle.item(i)
    if (prop.startsWith('--') && !sourceStyle.getPropertyValue(prop)) {
      targetStyle.removeProperty(prop)
    }
  }

  // 复制宿主当前生效的全部自定义 CSS 变量。
  for (let i = 0; i < sourceStyle.length; i += 1) {
    const prop = sourceStyle.item(i)
    if (!prop.startsWith('--')) continue
    targetStyle.setProperty(
      prop,
      sourceStyle.getPropertyValue(prop),
      sourceStyle.getPropertyPriority(prop)
    )
  }

  if (includeColorScheme) {
    if (sourceStyle.colorScheme) {
      targetStyle.colorScheme = sourceStyle.colorScheme
    } else {
      targetStyle.removeProperty('color-scheme')
    }
  }
}

/**
 * 同步宿主主题类名与 CSS 变量，保留子窗自身的原生材质。
 *
 * @param openerDoc 宿主设置页 document。
 * @param childDoc 独立子窗 document。
 * @returns 无返回值。
 */
function syncDocumentAppearance(openerDoc: Document, childDoc: Document): void {
  const openerHtml = openerDoc.documentElement
  const childHtml = childDoc.documentElement
  if (openerHtml && childHtml) {
    childHtml.className = openerHtml.className
    const lang = openerHtml.getAttribute('lang')
    if (lang !== null) {
      childHtml.setAttribute('lang', lang)
    }
    syncInlineThemeVariables(openerHtml, childHtml, true)
  }

  const openerBody = openerDoc.body
  const childBody = childDoc.body
  if (openerBody && childBody) {
    // 仅同步 body 主题类名与自定义变量，避免意外拷贝 Reka 滚动锁或 pointer-events。
    childBody.className = openerBody.className
    syncInlineThemeVariables(openerBody, childBody, false)
  }
}

/**
 * 提取宿主 `<style>` 或 `<link>` 样式表的 CSS 文本内容，兼容仅通过 CSSOM insertRule 写入的规则。
 *
 * @param sourceStyle 宿主文档中的样式元素。
 * @returns 提取出的 CSS 文本。
 */
function readStyleText(sourceStyle: HTMLStyleElement): string {
  if (sourceStyle.textContent && sourceStyle.textContent.trim().length > 0) {
    return sourceStyle.textContent
  }
  try {
    const rules = sourceStyle.sheet?.cssRules
    if (rules && rules.length > 0) {
      return Array.from(rules, (rule) => rule.cssText).join('\n')
    }
  } catch {
    // 跨域样式表无法读取 cssRules 时安全回退空串。
  }
  return sourceStyle.textContent ?? ''
}

/**
 * 判断宿主 head 中的元素是否为需要同步到子窗的样式节点。
 *
 * @param node 待检查 DOM 节点。
 * @returns 是 `<style>` 或 `<link rel="stylesheet">` 时返回 true。
 */
function isStylesheetElement(node: Node): node is HTMLStyleElement | HTMLLinkElement {
  if (node.nodeType !== 1) return false
  const tag = (node as Element).tagName
  if (tag === 'STYLE') return true
  if (tag === 'LINK') {
    const rel = (node as HTMLLinkElement).rel?.toLowerCase() ?? ''
    return rel.split(/\s+/).includes('stylesheet')
  }
  return false
}

/**
 * 在子窗中为宿主样式节点创建镜像，并返回可选的外部样式表加载等待 Promise。
 *
 * @param sourceNode 宿主文档的 `<style>` 或 `<link rel="stylesheet">` 节点。
 * @param childDoc 独立子窗 document。
 * @param hostStyleEl 位于子窗 head 末尾的宿主覆盖样式锚点。
 * @returns 克隆出的子窗样式元素及（若为 `<link>`）加载完成 Promise。
 */
function cloneStylesheetIntoChild(
  sourceNode: HTMLStyleElement | HTMLLinkElement,
  childDoc: Document,
  hostStyleEl: HTMLStyleElement
): { element: HTMLElement; readyPromise?: Promise<void> } {
  if (sourceNode.tagName === 'STYLE') {
    const styleEl = childDoc.createElement('style')
    const viteId = sourceNode.getAttribute('data-vite-dev-id')
    if (viteId) styleEl.setAttribute('data-vite-dev-id', viteId)
    if (sourceNode.media) styleEl.media = sourceNode.media
    styleEl.textContent = readStyleText(sourceNode as HTMLStyleElement)
    childDoc.head.insertBefore(styleEl, hostStyleEl)
    return { element: styleEl }
  }

  const sourceLink = sourceNode as HTMLLinkElement
  const linkEl = childDoc.createElement('link')
  linkEl.rel = 'stylesheet'
  // 使用已解析的绝对 URL，避免 about:blank 下相对路径解析偏移。
  linkEl.href = sourceLink.href
  if (sourceLink.media) linkEl.media = sourceLink.media
  if (sourceLink.getAttribute('crossorigin') !== null) {
    linkEl.crossOrigin = sourceLink.crossOrigin
  }
  linkEl.disabled = sourceLink.disabled

  const readyPromise = new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, LINK_LOAD_TIMEOUT_MS)
    linkEl.addEventListener('load', finish, { once: true })
    linkEl.addEventListener(
      'error',
      () => {
        // 外部样式表在特殊协议下加载失败时，尝试回退序列化宿主已解析的 CSS 规则。
        try {
          const rules = sourceLink.sheet?.cssRules
          if (rules && rules.length > 0 && childDoc.head.contains(hostStyleEl)) {
            const fallbackStyle = childDoc.createElement('style')
            fallbackStyle.textContent = Array.from(rules, (rule) => rule.cssText).join('\n')
            childDoc.head.insertBefore(fallbackStyle, hostStyleEl)
          }
        } catch {
          // 无法读取规则时忽略，不阻塞弹窗显示。
        }
        finish()
      },
      { once: true }
    )
  })

  childDoc.head.insertBefore(linkEl, hostStyleEl)
  return { element: linkEl, readyPromise }
}

/**
 * 等待宿主渲染进程的一帧重排，避免在隐藏子窗上调用 childWin.requestAnimationFrame 导致挂起死锁。
 *
 * @returns 下一动画帧或短超时结束后解析的 Promise。
 */
function waitForOpenerFrame(): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      resolve()
    }
    const timer = setTimeout(finish, 32)
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        clearTimeout(timer)
        finish()
      })
    }
  })
}

/**
 * 管理内置设置弹窗的独立无框原生子窗完整生命周期：
 * 打开 about:blank 子窗、复制并持续同步 Vite dev/生产样式与背景主题、按内容自适应高度上报、
 * 处理原生关闭与分层 ESC、维护嵌套焦点栈，并在初始化失败时选择安全回退或取消。
 *
 * @param options 弹窗状态读取、测量节点、事件处理与聚焦配置。
 * @returns 子窗挂载目标、状态标志与尺寸重测触发器。
 */
export function useSettingDialogWindow(
  options: UseSettingDialogWindowOptions
): UseSettingDialogWindowReturn {
  const fallbackToModal = ref(false)
  const mountTarget = shallowRef<HTMLElement | null>(null)
  const portalContainer = shallowRef<HTMLElement | null>(null)
  const targetWindow = shallowRef<Window | null>(null)
  const targetDocument = shallowRef<Document | null>(null)

  const overlayStack: Array<() => boolean> = []
  let activeSession: ActiveDialogSession | null = null
  let isComponentUnmounted = false

  const supported = computed(() => resolveSettingDialogBridge() !== null)
  const active = computed(() => supported.value && options.isEligible() && !fallbackToModal.value)
  const isChildWindow = computed(() => active.value && targetWindow.value !== null)

  /**
   * 校验确认操作的来源是否仍是可交互的弹窗。
   * @returns 未被原生模态窗阻塞的页内弹窗，或已就绪且未关闭的栈顶原生会话返回 true。
   */
  function canConfirm(): boolean {
    if (!active.value) return activeDialogStack.length === 0
    // 直接读取会话和 WindowProxy，避免响应式状态更新前执行迟到的点击。
    return Boolean(
      activeSession?.readyReported &&
      !activeSession.disposed &&
      !activeSession.window.closed &&
      activeDialogStack.at(-1) === activeSession
    )
  }

  /**
   * 注册当前子窗内的浮层 ESC 关闭处理，包括等待焦点交接的原生浮层。
   *
   * @param close 尝试关闭浮层的回调函数，关闭成功返回 true。
   * @returns 注销该浮层监听的清理函数。
   */
  function registerOverlay(close: () => boolean): () => void {
    overlayStack.push(close)
    return () => {
      const idx = overlayStack.lastIndexOf(close)
      if (idx >= 0) overlayStack.splice(idx, 1)
    }
  }

  // 使用 ComputedRef 暴露只读引用，避免 readonly() 将 DOM / Window 包装为 DeepReadonly 破坏严格类型兼容。
  const readonlyFallbackToModal = computed(() => fallbackToModal.value)
  const readonlyMountTarget = computed(() => mountTarget.value)
  const readonlyPortalContainer = computed(() => portalContainer.value)
  const readonlyTargetWindow = computed(() => targetWindow.value)
  const readonlyTargetDocument = computed(() => targetDocument.value)

  // 向 Teleport 子树提供子窗上下文，供浮层定位及子窗内工具使用。
  provideDialogWindowContext({
    targetWindow: readonlyTargetWindow,
    targetDocument: readonlyTargetDocument,
    portalContainer: readonlyPortalContainer,
    isChildWindow,
    registerOverlay
  })

  /**
   * 按当前布局节点测量弹窗完整自然高度，避免受限于子窗当前视口高度。
   *
   * @param session 当前活动的独立子窗会话。
   * @returns 包含目标整数宽度与自然整数高度的对象；节点未就绪时返回 null。
   */
  function measureDesiredSize(
    session: ActiveDialogSession
  ): { width: number; height: number } | null {
    const targets = options.getMeasureTargets()
    const { headerEl, bodyEl, bodyInnerEl, footerEl } = targets
    if (!headerEl && !bodyEl && !bodyInnerEl && !footerEl) return null

    const width = options.getTargetWidth()
    const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 0
    const footerHeight = footerEl ? footerEl.getBoundingClientRect().height : 0

    let bodyHeight = 0
    if (bodyEl) {
      const computedStyle = session.window.getComputedStyle(bodyEl)
      const paddingY =
        (parseFloat(computedStyle.paddingTop) || 0) + (parseFloat(computedStyle.paddingBottom) || 0)
      const borderY =
        (parseFloat(computedStyle.borderTopWidth) || 0) +
        (parseFloat(computedStyle.borderBottomWidth) || 0)
      const innerHeight = bodyInnerEl
        ? bodyInnerEl.getBoundingClientRect().height
        : bodyEl.scrollHeight
      bodyHeight = paddingY + borderY + innerHeight
    } else if (bodyInnerEl) {
      bodyHeight = bodyInnerEl.getBoundingClientRect().height
    }

    // 向上取整防止半像素裁切诱发多余纵向滚动条。
    const height = Math.max(MIN_DIALOG_HEIGHT, Math.ceil(headerHeight + bodyHeight + footerHeight))
    return { width, height }
  }

  /**
   * 通知主进程更新当前子窗的宽高，并在尺寸未变化时去重跳过。
   *
   * @param session 当前活动的独立子窗会话。
   * @param force 是否忽略尺寸去重强制上报（用于首次就绪显示）。
   * @returns 成功上报或无需上报时返回 true；首次挂载缺失或桥接失败时返回 false。
   */
  function reportSizeToHost(session: ActiveDialogSession, force = false): boolean {
    if (session.disposed || session !== activeSession || session.window.closed) return true
    const bridge = resolveSettingDialogBridge()
    if (!bridge) return false

    // 首次就绪必须已有可交互的子窗正文，避免空白窗口锁住宿主输入。
    if (force && !session.mountTarget.contains(session.getDialogElement())) return false
    const targetSize = measureDesiredSize(session)
    if (!targetSize) return !force
    const { width, height } = targetSize

    // 页面缩放也会触发 resize，即使 CSS 尺寸没变，主进程仍需按新缩放重新换算。
    const pixelRatio = session.window.devicePixelRatio
    if (
      !force &&
      session.readyReported &&
      pixelRatio === session.lastPixelRatio &&
      width === session.lastWidth &&
      height === session.lastHeight
    ) {
      return true
    }

    try {
      session.lastWidth = width
      session.lastHeight = height
      session.lastPixelRatio = pixelRatio
      bridge.__settingDialogReady(session.name, width, height)
      session.readyReported = true
      return true
    } catch (error) {
      console.warn('[SettingDialogWindow] 上报子窗尺寸失败:', error)
      return false
    }
  }

  /**
   * 使用宿主动画帧合并短时间内的多次尺寸变化，避免连续重绘抖动。
   *
   * @returns 无返回值。
   */
  function scheduleResize(): void {
    const session = activeSession
    if (!session || session.disposed || !session.readyReported || session.window.closed) return
    if (session.resizeRafId !== null) return

    const run = (): void => {
      session.resizeRafId = null
      if (session.disposed || session !== activeSession || session.window.closed) return
      syncResizeObserverTargets(session)
      reportSizeToHost(session, false)
    }

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      session.resizeRafId = window.requestAnimationFrame(run)
    } else {
      session.resizeRafId = window.setTimeout(run, 16) as unknown as number
    }
  }

  /**
   * 将当前活动的 header/bodyInner/footer 节点纳入 ResizeObserver 监听。
   *
   * @param session 当前活动的独立子窗会话。
   * @returns 无返回值。
   */
  function syncResizeObserverTargets(session: ActiveDialogSession): void {
    const observer = session.resizeObserver
    if (!observer || session.disposed) return

    const targets = options.getMeasureTargets()
    const nextTargets = new Set<Element>()
    for (const el of [targets.headerEl, targets.bodyInnerEl, targets.footerEl]) {
      if (el) nextTargets.add(el)
    }

    for (const existing of session.observedElements) {
      if (!nextTargets.has(existing)) {
        observer.unobserve(existing)
        session.observedElements.delete(existing)
      }
    }
    for (const el of nextTargets) {
      if (!session.observedElements.has(el)) {
        observer.observe(el)
        session.observedElements.add(el)
      }
    }
  }

  /**
   * 销毁当前独立子窗会话、释放全部监听并在顶层关闭时将焦点归还上层子窗或设置页。
   *
   * @param restoreFocus 是否在销毁后执行焦点归还。
   * @param alreadyDestroyed 主进程已销毁该窗口，只需清理渲染端状态。
   * @returns 无返回值。
   */
  function closeWindow(restoreFocus = true, alreadyDestroyed = false): void {
    const session = activeSession
    if (!session) return

    // 先让后续事件和观察器失去当前会话，再释放跨窗 DOM 与监听。
    activeSession = null
    session.disposed = true

    if (session.resizeRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(session.resizeRafId)
      } else {
        clearTimeout(session.resizeRafId)
      }
      session.resizeRafId = null
    }

    session.resizeObserver?.disconnect()
    session.resizeObserver = null
    session.observedElements.clear()

    for (const cleanup of session.cleanups) {
      try {
        cleanup()
      } catch {
        // 清理阶段忽略已关闭子窗引发的 DOM 异常。
      }
    }
    session.cleanups.length = 0

    // 清空挂载引用，通知组件子树脱离跨窗状态。
    mountTarget.value = null
    portalContainer.value = null
    targetWindow.value = null
    targetDocument.value = null

    // 判断本次关闭的会话是否处于嵌套栈顶，再将其移出栈。
    const stackIndex = activeDialogStack.indexOf(session)
    const wasTopmost = stackIndex >= 0 && stackIndex === activeDialogStack.length - 1
    if (stackIndex >= 0) {
      activeDialogStack.splice(stackIndex, 1)
    }

    // 主进程主动销毁时已处理原生窗口与焦点，无需再发送关闭请求。
    if (alreadyDestroyed) return

    // 通过约定桥接通知主进程 destroy 子窗；无桥接时兜底 window.close。
    const bridge = resolveSettingDialogBridge()
    try {
      if (bridge) {
        bridge.__settingDialogClose(session.name)
      } else if (!session.window.closed) {
        session.window.close()
      }
    } catch {
      try {
        if (!session.window.closed) session.window.close()
      } catch {
        // 忽略关闭已销毁窗口的异常。
      }
    }

    // 仅当关闭的是最顶层弹窗且调用方允许回焦时，恢复上一层子窗或设置页焦点。
    if (!restoreFocus || !wasTopmost) return
    const nextTopSession = activeDialogStack.at(-1)
    const focusWin = nextTopSession ? nextTopSession.window : session.previousWindow
    if (!focusWin || focusWin.closed) return
    const focusEl =
      session.previousFocusedElement &&
      session.previousFocusedElement.ownerDocument === focusWin.document &&
      session.previousFocusedElement.isConnected
        ? session.previousFocusedElement
        : (nextTopSession?.getDialogElement() ?? null)

    /**
     * 在回焦目标仍有效且栈顶未变化时恢复焦点。
     * @returns 无返回值。
     */
    const restore = (): void => {
      // 延迟回焦期间可能打开另一个子窗，保留新会话取得的焦点。
      if (focusWin.closed || activeDialogStack.at(-1) !== nextTopSession) return
      try {
        // 原生窗口激活由主进程按宿主可见性处理，渲染层只恢复文档内焦点。
        const target = asFocusableElement(focusEl)
        if (target && target.isConnected) {
          target.focus({ preventScroll: true })
        }
      } catch {
        // 忽略窗口销毁竞态引发的聚焦异常。
      }
    }
    restore()
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(restore)
    }
  }

  /**
   * 初始化失败时回收残余窗口，仅在没有其他原生模态层时回退到设置页。
   *
   * @param error 可选失败原因。
   * @returns 无返回值。
   */
  function fallbackWithCleanup(error?: unknown): void {
    if (error) console.warn('[SettingDialogWindow] 独立子窗打开失败:', error)
    const session = activeSession
    // 原设置页在模态栈存在时无法接收输入，嵌套失败必须按取消结算确认请求。
    const nested =
      activeDialogStack.some((item) => item !== session) ||
      (session && session.previousWindow !== window)
    if (!isComponentUnmounted && options.isOpen()) {
      if (nested) {
        if (session) session.disposed = true
        options.onNativeClose(true)
      } else {
        fallbackToModal.value = true
      }
    }
    // 等受控关闭或页内回退完成 Teleport 卸载后再销毁子窗。
    if (session && mountTarget.value && !isComponentUnmounted) {
      session.disposed = true
      void nextTick(() => {
        if (activeSession === session) closeWindow(false)
      })
      return
    }
    closeWindow(false)
  }

  /**
   * 打开 about:blank 同源子窗，完成样式与主题复制同步，并在正文就绪后通知主进程显示。
   *
   * @returns 无返回值。
   */
  function openWindow(): void {
    if (activeSession || !active.value || !options.isOpen()) return
    const bridge = resolveSettingDialogBridge()
    if (!bridge || typeof document === 'undefined') return

    const windowName = createSettingDialogWindowName()
    const targetWidth = options.getTargetWidth()
    const initialHeight = Math.max(MIN_DIALOG_HEIGHT, Math.round(options.initialHeight ?? 320))

    try {
      // 在创建原生窗口前保存焦点，避免模态约束生效后丢失父窗的活动元素。
      const previousWindow = activeDialogStack.at(-1)?.window ?? window
      const previousFocusedElement = asFocusableElement(previousWindow.document?.activeElement)
      const childWin = window.open(
        'about:blank',
        windowName,
        `width=${targetWidth},height=${initialHeight}`
      )
      if (!childWin || childWin.closed) throw new Error('window.open 返回空窗口')
      const childDoc = childWin.document
      if (!childDoc || !childDoc.head || !childDoc.body) {
        throw new Error('子窗文档根节点未就绪')
      }
      childDoc.title = options.getTitle() || 'ZTools'
      childDoc.head.innerHTML = ''
      childDoc.body.innerHTML = ''

      // 优先插入字符集与 <base href>，保证 /logo.png 与相对资源路径在 dev 和生产下均可解析。
      const metaCharset = childDoc.createElement('meta')
      metaCharset.setAttribute('charset', 'UTF-8')
      childDoc.head.appendChild(metaCharset)

      if (document.baseURI) {
        const baseEl = childDoc.createElement('base')
        baseEl.href = document.baseURI
        childDoc.head.appendChild(baseEl)
      }

      // 预先挂载位于 head 末尾的宿主样式节点，所有复制样式均插在其之前以保证独立窗叠色优先级。
      const hostStyleEl = childDoc.createElement('style')
      hostStyleEl.setAttribute('data-z-setting-dialog-host', '')
      hostStyleEl.textContent = CHILD_WINDOW_HOST_CSS
      childDoc.head.appendChild(hostStyleEl)

      // 同步宿主主题和背景变量，Windows 子窗在首次排版前单独查询实际材质。
      syncDocumentAppearance(document, childDoc)
      // 子窗指针事件不会冒泡到宿主，不能依赖宿主的触摸标记。
      setupDesktopHover(childDoc)

      // 复制宿主 head 中的全部 <style>（Vite dev）与 <link rel="stylesheet">（生产），并跟踪加载完成态。
      const mirroredStyles = new WeakMap<Node, HTMLElement>()
      const linkPromises: Promise<void>[] = []
      for (const child of Array.from(document.head.childNodes)) {
        if (!isStylesheetElement(child)) continue
        const { element, readyPromise } = cloneStylesheetIntoChild(child, childDoc, hostStyleEl)
        mirroredStyles.set(child, element)
        if (readyPromise) linkPromises.push(readyPromise)
      }

      // 若宿主存在 adoptedStyleSheets，一并序列化进子窗样式。
      if (Array.isArray(document.adoptedStyleSheets) && document.adoptedStyleSheets.length > 0) {
        const adoptedCss: string[] = []
        for (const sheet of document.adoptedStyleSheets) {
          try {
            adoptedCss.push(Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n'))
          } catch {
            // 忽略不可读规则。
          }
        }
        if (adoptedCss.length > 0) {
          const adoptedStyle = childDoc.createElement('style')
          adoptedStyle.setAttribute('data-z-adopted-styles', '')
          adoptedStyle.textContent = adoptedCss.join('\n')
          childDoc.head.insertBefore(adoptedStyle, hostStyleEl)
        }
      }

      // 创建 Teleport 正文根节点与位于其上的局部浮层容器节点。
      const rootEl = childDoc.createElement('div')
      rootEl.className = 'z-setting-dialog-root'
      const portalEl = childDoc.createElement('div')
      portalEl.className = 'z-setting-dialog-portal'
      childDoc.body.appendChild(rootEl)
      childDoc.body.appendChild(portalEl)

      const session: ActiveDialogSession = {
        name: windowName,
        window: childWin,
        document: childDoc,
        mountTarget: rootEl,
        portalContainer: portalEl,
        hostStyleEl,
        previousWindow,
        previousFocusedElement,
        getDialogElement: () => options.getMeasureTargets().dialogEl ?? null,
        disposed: false,
        readyReported: false,
        lastWidth: targetWidth,
        lastHeight: initialHeight,
        lastPixelRatio: childWin.devicePixelRatio,
        resizeRafId: null,
        resizeObserver: null,
        observedElements: new Set<Element>(),
        cleanups: []
      }
      activeSession = session
      activeDialogStack.push(session)

      // 持续同步宿主 html / body 的主题和背景色变量变更。
      if (typeof MutationObserver !== 'undefined') {
        const rootObserver = new MutationObserver(() => {
          if (session.disposed || childWin?.closed) return
          syncDocumentAppearance(document, childDoc)
        })
        rootObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'style', 'lang']
        })
        if (document.body) {
          rootObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'style']
          })
        }
        session.cleanups.push(() => rootObserver.disconnect())

        // 监听宿主 head 样式热更新与按需路由样式注入（兼容 Vite dev HMR 与动态 chunk）。
        const headObserver = new MutationObserver((mutations) => {
          if (session.disposed || childWin?.closed) return
          let styleMutated = false
          for (const mutation of mutations) {
            if (mutation.type === 'childList') {
              if (mutation.target === document.head) {
                for (const removed of Array.from(mutation.removedNodes)) {
                  const mirrored = mirroredStyles.get(removed)
                  if (mirrored) {
                    mirrored.remove()
                    mirroredStyles.delete(removed)
                    styleMutated = true
                  }
                }
                for (const added of Array.from(mutation.addedNodes)) {
                  if (!isStylesheetElement(added) || mirroredStyles.has(added)) continue
                  const { element, readyPromise } = cloneStylesheetIntoChild(
                    added,
                    childDoc,
                    hostStyleEl
                  )
                  mirroredStyles.set(added, element)
                  styleMutated = true
                  readyPromise?.then(() => scheduleResize())
                }
              } else if (
                mutation.target.nodeType === 1 &&
                (mutation.target as Element).tagName === 'STYLE'
              ) {
                const mirrored = mirroredStyles.get(mutation.target)
                if (mirrored) {
                  mirrored.textContent = readStyleText(mutation.target as HTMLStyleElement)
                  styleMutated = true
                }
              }
            } else if (mutation.type === 'characterData') {
              const parentStyle = mutation.target.parentNode
              if (
                parentStyle &&
                parentStyle.nodeType === 1 &&
                (parentStyle as Element).tagName === 'STYLE'
              ) {
                const mirrored = mirroredStyles.get(parentStyle)
                if (mirrored) {
                  mirrored.textContent = readStyleText(parentStyle as HTMLStyleElement)
                  styleMutated = true
                }
              }
            } else if (mutation.type === 'attributes' && isStylesheetElement(mutation.target)) {
              const mirrored = mirroredStyles.get(mutation.target)
              if (mirrored && mutation.target.tagName === 'LINK') {
                const sourceLink = mutation.target as HTMLLinkElement
                const targetLink = mirrored as HTMLLinkElement
                targetLink.href = sourceLink.href
                targetLink.media = sourceLink.media
                targetLink.disabled = sourceLink.disabled
                styleMutated = true
              }
            }
          }
          if (styleMutated) scheduleResize()
        })
        headObserver.observe(document.head, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['href', 'media', 'disabled', 'rel']
        })
        session.cleanups.push(() => headObserver.disconnect())
      }

      // 缩放变化时复用尺寸去重，设备像素比只用于检测变化，不参与 DIP 换算。
      childWin.addEventListener('resize', scheduleResize)
      session.cleanups.push(() => childWin.removeEventListener('resize', scheduleResize))

      /**
       * 仅在当前栈顶处理退出键，优先让局部浮层消费事件。
       * @param event 子窗捕获到的键盘事件。
       * @returns 无返回值。
       */
      const handleChildKeydown = (event: KeyboardEvent): void => {
        // 嵌套切换时可能仍有父窗事件排队。
        if (
          session.disposed ||
          activeDialogStack.at(-1) !== session ||
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.isComposing ||
          event.keyCode === 229
        ) {
          return
        }
        for (let i = overlayStack.length - 1; i >= 0; i -= 1) {
          if (overlayStack[i]()) {
            event.preventDefault()
            event.stopImmediatePropagation()
            return
          }
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        options.onEscape(event)
      }
      childWin.addEventListener('keydown', handleChildKeydown, true)
      session.cleanups.push(() =>
        childWin?.removeEventListener('keydown', handleChildKeydown, true)
      )

      /**
       * 响应系统关闭按钮，交由组件按当时的可取消条件处理。
       * @returns 无返回值。
       */
      const handleNativeClose = (): void => {
        // 已清理的会话可能还有排队的系统事件。
        if (session.disposed || activeSession !== session) return
        options.onNativeClose(false)
      }
      childWin.addEventListener('ztools-dialog-close', handleNativeClose)
      session.cleanups.push(() =>
        childWin?.removeEventListener('ztools-dialog-close', handleNativeClose)
      )

      /**
       * 回收不可继续使用的子窗会话，并同步受控开关状态和取消回调。
       * @param alreadyDestroyed 主进程是否已确认原生子窗销毁。
       * @returns 无返回值。
       */
      const handleUnexpectedClose = (alreadyDestroyed: boolean): void => {
        // 先清理再通知业务，保证重复事件和回调中重开的窗口都可安全处理。
        if (session.disposed || activeSession !== session) return
        closeWindow(false, alreadyDestroyed)
        if (options.isOpen()) options.onNativeClose(true)
      }

      /**
       * 在子窗主动离开文档时请求主进程回收该窗口。
       * @returns 无返回值。
       */
      const handleChildPageHide = (): void => {
        handleUnexpectedClose(false)
      }
      childWin.addEventListener('pagehide', handleChildPageHide)
      session.cleanups.push(() => childWin?.removeEventListener('pagehide', handleChildPageHide))

      /**
       * 在仍存活的设置主页面处理原生窗口销毁通知。
       * @param event preload 转发的窗口名事件。
       * @returns 无返回值。
       */
      const handleHostWindowClosed = (event: Event): void => {
        // 窗口名只对应一次打开，迟到消息不能关闭已经重开的会话。
        if ((event as CustomEvent<string>).detail === session.name) handleUnexpectedClose(true)
      }
      window.addEventListener('ztools-setting-dialog-closed', handleHostWindowClosed)
      session.cleanups.push(() =>
        window.removeEventListener('ztools-setting-dialog-closed', handleHostWindowClosed)
      )

      // 图片加载完成后补测高度，确保无固定尺寸图片不导致底部裁切。
      const handleImageLoad = (event: Event): void => {
        const target = event.target as HTMLElement | null
        if (target?.tagName === 'IMG') {
          scheduleResize()
        }
      }
      rootEl.addEventListener('load', handleImageLoad, true)
      session.cleanups.push(() => rootEl.removeEventListener('load', handleImageLoad, true))

      // 宿主页面刷新或离开前主动回收所有独立子窗，防止残留孤儿窗口。
      const handleOpenerBeforeUnload = (): void => {
        closeWindow(false)
      }
      window.addEventListener('beforeunload', handleOpenerBeforeUnload)
      session.cleanups.push(() =>
        window.removeEventListener('beforeunload', handleOpenerBeforeUnload)
      )

      // 激活响应式挂载引用，驱动 Vue <Teleport> 将弹窗内容挂载进子窗。
      targetWindow.value = childWin
      targetDocument.value = childDoc
      mountTarget.value = rootEl
      portalContainer.value = portalEl

      // 异步等待外部样式加载与首帧排版完成后上报初始尺寸并显示子窗。
      void finalizeSessionReady(session, linkPromises).catch((error) => {
        // 旧会话的异步异常不能取消已重开的新弹窗。
        if (activeSession === session && !session.disposed) fallbackWithCleanup(error)
      })
    } catch (error) {
      // 文档准备阶段失败时还没有会话可供 closeWindow 回收，按本次名称清理原生窗口。
      if (!activeSession) {
        try {
          bridge.__settingDialogClose(windowName)
        } catch {
          // 主进程仍有未就绪超时保护，继续结算调用方的取消请求。
        }
      }
      fallbackWithCleanup(error)
    }
  }

  /**
   * 等待样式加载与首帧 DOM 排版完成，上报初始内容尺寸、启动自适应高度观察并设置初始焦点。
   *
   * @param session 当前正在初始化的独立子窗会话。
   * @param linkPromises 外部 `<link rel="stylesheet">` 的加载 Promise 列表。
   * @returns 初始化与首次尺寸上报完成后结束的 Promise。
   * @throws 子窗正文未挂载、尺寸上报失败或初始化过程中出现异常时交由调用方清理。
   */
  async function finalizeSessionReady(
    session: ActiveDialogSession,
    linkPromises: Promise<void>[]
  ): Promise<void> {
    // 每个 Windows 子窗都可能独立降级；旧桥接或查询失败时保留实色底色。
    const root = session.document.documentElement
    if (root.classList.contains('os-windows')) {
      const material = await resolveSettingDialogBridge()
        ?.__settingDialogMaterial?.(session.name)
        .catch(() => undefined)
      if (session.disposed || session !== activeSession || session.window.closed) return
      root.setAttribute('data-material', material === 'acrylic' ? 'acrylic' : 'none')
    }
    if (linkPromises.length > 0) {
      await Promise.all(linkPromises)
    }
    if (session.disposed || session !== activeSession || session.window.closed) return

    await nextTick()
    if (session.disposed || session !== activeSession || session.window.closed) return

    await waitForOpenerFrame()
    if (session.disposed || session !== activeSession || session.window.closed) return

    // 不显示缺少正文或未能完成尺寸握手的原生窗口。
    if (!reportSizeToHost(session, true)) {
      throw new Error('子窗正文挂载或尺寸上报失败')
    }

    // 启动 ResizeObserver 监听头/正文/底内容尺寸变动，持续同步窗口高度。
    const ObserverCtor =
      (session.window as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ??
      (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined)
    if (ObserverCtor) {
      session.resizeObserver = new ObserverCtor(() => {
        scheduleResize()
      })
      syncResizeObserverTargets(session)
    }

    /**
     * 仅向仍处于栈顶的子窗分配文档焦点。
     * @returns 无返回值。
     */
    const applyFocus = (): void => {
      // 下层表单可能晚于嵌套确认框完成排版，不能抢回焦点。
      if (session.disposed || activeDialogStack.at(-1) !== session || session.window.closed) return
      options.onInitialFocus?.(session.document, session.window)
    }
    applyFocus()

    const handleFirstWindowFocus = (): void => {
      if (session.disposed || session !== activeSession) return
      const activeEl = session.document.activeElement
      if (
        !activeEl ||
        activeEl === session.document.body ||
        activeEl === session.document.documentElement
      ) {
        applyFocus()
      }
    }
    session.window.addEventListener('focus', handleFirstWindowFocus, { once: true })
    session.cleanups.push(() => session.window.removeEventListener('focus', handleFirstWindowFocus))
  }

  /**
   * 依据最新 open / eligible / fallback 状态决定打开或关闭子窗，并同步观察节点。
   *
   * @returns 无返回值。
   */
  function syncLifecycle(): void {
    const open = options.isOpen()
    if (!open) {
      // 关闭后复位降级标记，使下次重新打开仍优先走独立无框原生子窗。
      closeWindow(true)
      fallbackToModal.value = false
      return
    }

    if (!active.value) {
      closeWindow(false)
      return
    }

    if (!activeSession) {
      openWindow()
      return
    }

    // 已打开状态下若动态 slot/尺寸变化，刷新观察节点并按需上报新高度。
    syncResizeObserverTargets(activeSession)
    scheduleResize()
  }

  onMounted(() => {
    syncLifecycle()
  })

  // 使用 post flush，确保 open 变为 false 时 Vue 先完成 <Teleport> 卸载再 destroy 子窗。
  watch(
    () => [options.isOpen(), active.value] as const,
    () => {
      syncLifecycle()
    },
    { flush: 'post' }
  )

  // 弹窗标题或目标宽度在打开期间动态变更时，同步更新子窗标题与窗口尺寸。
  watch(
    () => options.getTitle(),
    (nextTitle) => {
      if (activeSession && !activeSession.disposed && !activeSession.window.closed) {
        activeSession.document.title = nextTitle || 'ZTools'
      }
    }
  )

  watch(
    () => options.getTargetWidth(),
    () => {
      scheduleResize()
    },
    { flush: 'post' }
  )

  onUnmounted(() => {
    isComponentUnmounted = true
    closeWindow(true)
  })

  return {
    supported,
    active,
    fallbackToModal: readonlyFallbackToModal,
    mountTarget: readonlyMountTarget,
    portalContainer: readonlyPortalContainer,
    targetWindow: readonlyTargetWindow,
    targetDocument: readonlyTargetDocument,
    scheduleResize,
    canConfirm
  }
}
