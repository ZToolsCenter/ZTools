import { ipcRenderer } from 'electron'

const ICON_PATHS = {
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  success: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  warning:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  error:
    '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>'
}

interface ToastItem {
  id: string
  message: string
  type: keyof typeof ICON_PATHS
  position: 'top' | 'bottom'
}

interface ToastThemeState {
  isDark: boolean
  accent: string
}

let domReady = document.readyState !== 'loading'
let pendingTheme: ToastThemeState | undefined
let pendingToasts: ToastItem[] | undefined

/**
 * 创建一条提示的图标与纯文本节点。
 * @param toast 主进程发送的提示条目。
 * @returns 尚未挂载到容器的提示节点。
 */
function createToastElement(toast: ToastItem): HTMLDivElement {
  // 只有校验后的内置提示类型可写入类名与 SVG 模板，插件文本直接写入文本节点。
  const type = Object.hasOwn(ICON_PATHS, toast.type) ? toast.type : 'info'
  const element = document.createElement('div')
  element.id = toast.id
  element.className = `toast-item ${type}`

  const icon = document.createElement('span')
  icon.className = `toast-icon ${type}`
  icon.setAttribute('aria-hidden', 'true')
  icon.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[type]}</svg>`

  const message = document.createElement('div')
  message.className = 'toast-message'
  message.textContent = String(toast.message)
  element.append(icon, message)
  return element
}

/**
 * 增量更新指定位置的提示节点，保留已有节点及退场动画。
 * @param container 待更新的顶部或底部容器。
 * @param toasts 此容器按显示顺序排列的提示列表。
 * @returns 无返回值。
 */
function renderToastList(container: HTMLElement, toasts: ToastItem[]): void {
  const current = new Map(Array.from(container.children, (element) => [element.id, element]))
  const nextIds = new Set(toasts.map((toast) => toast.id))

  // 过期条目只启动一次退场动画，待 240ms 退场与折叠动画完成后卸载节点。
  for (const [id, element] of current) {
    if (nextIds.has(id) || element.classList.contains('removing')) continue
    element.classList.add('removing')
    setTimeout(() => element.remove(), 260)
  }

  // 按顺序插入新条目或移动已有节点，避免重建正在展示的提示。
  toasts.forEach((toast, index) => {
    const element = current.get(toast.id) ?? createToastElement(toast)
    const before = container.children[index] ?? null
    if (element !== before) container.insertBefore(element, before)
  })
}

/**
 * DOM 就绪后应用最新主题和提示列表。
 * @returns 无返回值。
 */
function flushPendingUpdates(): void {
  if (!domReady) return

  // 先应用主题，确保随后挂载的提示使用最新强调色。
  if (pendingTheme) {
    const { isDark, accent } = pendingTheme
    const root = document.documentElement
    root.dataset.theme = isDark ? 'dark' : 'light'
    if (accent) root.style.setProperty('--toast-accent', accent)
    pendingTheme = undefined
  }
  if (pendingToasts) {
    const top = document.getElementById('top-container')
    const bottom = document.getElementById('bottom-container')
    if (!top || !bottom) return
    renderToastList(
      top,
      pendingToasts.filter((toast) => toast.position === 'top')
    )
    renderToastList(
      bottom,
      pendingToasts.filter((toast) => toast.position !== 'top')
    )
    pendingToasts = undefined
  }
}

// 提前接收 IPC，文档解析期间仅保留每个通道的最新快照。
ipcRenderer.on('sync-toast-theme', (_event, theme: ToastThemeState) => {
  pendingTheme = theme
  flushPendingUpdates()
})
ipcRenderer.on('update-toasts', (_event, toasts: ToastItem[]) => {
  pendingToasts = toasts
  flushPendingUpdates()
})

if (!domReady) {
  document.addEventListener(
    'DOMContentLoaded',
    () => {
      domReady = true
      flushPendingUpdates()
    },
    { once: true }
  )
}
