import { EventEmitter } from 'node:events'
import path from 'node:path'
import type { BrowserWindowConstructorOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import pluginToast from '../../src/main/api/plugin/toast'

const { ipcRenderer, nativeTheme } = vi.hoisted(() => ({
  ipcRenderer: new Map<string, (event: unknown, payload: unknown) => void>(),
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn() }
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() },
  BrowserWindow: vi.fn(function (options: BrowserWindowConstructorOptions) {
    const window = new ToastWindow(options)
    windows.push(window)
    return window
  }),
  ipcMain: {},
  ipcRenderer: {
    on: (channel: string, listener: (event: unknown, payload: unknown) => void) =>
      ipcRenderer.set(channel, listener)
  },
  nativeTheme,
  screen: { getPrimaryDisplay: () => ({ bounds: { width: 1024, height: 768 } }) }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: () => ({ primaryColor: 'blue' }) }
}))

const windows: ToastWindow[] = []

class ToastWindow extends EventEmitter {
  readonly webContents = Object.assign(new EventEmitter(), {
    isLoading: vi.fn(() => true),
    setWindowOpenHandler: vi.fn(),
    send: vi.fn()
  })
  readonly loadURL = vi.fn(async (_url: string) => {})
  readonly isDestroyed = vi.fn(() => false)
  readonly setIgnoreMouseEvents = vi.fn()
  readonly setVisibleOnAllWorkspaces = vi.fn()
  readonly setAlwaysOnTop = vi.fn()
  readonly setHasShadow = vi.fn()
  readonly showInactive = vi.fn()
  readonly hide = vi.fn()
  readonly destroy = vi.fn()

  /**
   * 构造可捕获窗口选项、加载内容和平台调用的测试窗口。
   * @param options 主进程传递的窗口配置。
   * @returns 可由用例控制事件的窗口。
   */
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super()
  }
}

class ToastElement {
  id = ''
  innerHTML = ''
  textContent = ''
  children: ToastElement[] = []
  parent: ToastElement | null = null
  readonly setAttribute = vi.fn()
  private classes = new Set<string>()
  readonly classList = {
    add: (name: string) => this.classes.add(name),
    contains: (name: string) => this.classes.has(name)
  }

  /**
   * 读取元素当前的空白分隔类名列表。
   * @returns 空格分隔的类名字符串。
   */
  get className(): string {
    return Array.from(this.classes).join(' ')
  }

  /**
   * 同步更新元素的 className 与 classList 集合，保持与真实 DOM 一致。
   * @param value 待设置的类名字符串。
   */
  set className(value: string) {
    this.classes = new Set(value.split(/\s+/).filter(Boolean))
  }

  /**
   * 按 DOM 顺序插入或移动节点。
   * @param element 待插入的节点。
   * @param before 参考节点，null 表示追加。
   * @returns 无返回值。
   */
  insertBefore(element: ToastElement, before: ToastElement | null): void {
    element.remove()
    const index = before ? this.children.indexOf(before) : this.children.length
    this.children.splice(index, 0, element)
    element.parent = this
  }

  /**
   * 在子列表末尾追加节点。
   * @param elements 待追加的节点。
   * @returns 无返回值。
   */
  append(...elements: ToastElement[]): void {
    elements.forEach((element) => this.insertBefore(element, null))
  }

  /**
   * 将节点从其父元素中移除。
   * @returns 无返回值。
   */
  remove(): void {
    if (!this.parent) return
    this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = null
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  windows.length = 0
  ipcRenderer.clear()
  nativeTheme.shouldUseDarkColors = false
})

afterEach(() => {
  pluginToast.closeAll()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('toast window', () => {
  it.each(['win32', 'linux', 'darwin'])(
    'creates a sandboxed, non-focusing overlay on %s',
    (platform) => {
      vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }))
      pluginToast.showToast({ message: 'Hello', duration: 2_000 })
      const [window] = windows
      expect(window.options).toMatchObject({
        transparent: true,
        alwaysOnTop: true,
        focusable: false,
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload: path.join(process.cwd(), 'out', 'preload', 'toast.js')
        }
      })
      const html = decodeURIComponent(window.loadURL.mock.calls[0][0].split(',')[1])
      expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'")
      expect(html).not.toMatch(/<script\b/i)
      expect(window.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
      expect(window.showInactive).not.toHaveBeenCalled()
      window.emit('ready-to-show')
      expect(window.showInactive).toHaveBeenCalledOnce()

      if (platform === 'darwin') {
        expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true
        })
        expect(window.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
        expect(window.setHasShadow).toHaveBeenCalledWith(false)
      } else {
        expect(window.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()
        expect(window.setAlwaysOnTop).not.toHaveBeenCalled()
        expect(window.setHasShadow).not.toHaveBeenCalled()
      }

      const contents = window.webContents
      const preventDefault = vi.fn()
      contents.emit('will-navigate', { preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
      expect(contents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
      expect(contents.send).not.toHaveBeenCalled()
      nativeTheme.shouldUseDarkColors = true
      contents.isLoading.mockReturnValue(false)
      contents.emit('did-finish-load')
      expect(contents.send).toHaveBeenCalledWith('sync-toast-theme', {
        isDark: true,
        accent: '#38bdf8'
      })
      expect(contents.send).toHaveBeenCalledWith('update-toasts', [
        expect.objectContaining({ message: 'Hello' })
      ])

      vi.advanceTimersByTime(2_000)
      expect(contents.send).toHaveBeenLastCalledWith('update-toasts', [])
      expect(window.destroy).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1_000)
      expect(window.destroy).toHaveBeenCalledOnce()
    }
  )
})

describe('toast preload', () => {
  it('buffers the latest theme and toasts, renders plugin messages as text, and reorders existing nodes', async () => {
    const document = new EventTarget()
    const top = new ToastElement()
    const bottom = new ToastElement()
    const root = { dataset: {}, style: { setProperty: vi.fn() } }
    vi.stubGlobal(
      'document',
      Object.assign(document, {
        readyState: 'loading',
        documentElement: root,
        createElement: () => new ToastElement(),
        getElementById: (id: string) => (id === 'top-container' ? top : bottom)
      })
    )
    vi.resetModules()
    await import('../../src/preload/toast')

    const applyTheme = ipcRenderer.get('sync-toast-theme')!
    const updateToasts = ipcRenderer.get('update-toasts')!
    const message = '<img src="invalid" onerror="alert(1)">&'
    const first = { id: 'first', position: 'top', type: 'warning', message }
    const second = { id: 'second', position: 'top', type: 'info', message: 'Second' }
    const third = { id: 'third', position: 'bottom', type: 'success', message: 'Bottom' }
    applyTheme({}, { isDark: false, accent: '#0284c7' })
    updateToasts({}, [{ ...first, id: 'stale' }])
    applyTheme({}, { isDark: true, accent: '#38bdf8' })
    updateToasts({}, [first, second, third])
    expect(top.children).toEqual([])
    expect(root.style.setProperty).not.toHaveBeenCalled()

    document.dispatchEvent(new Event('DOMContentLoaded'))
    expect(root.dataset).toEqual({ theme: 'dark' })
    expect(root.style.setProperty).toHaveBeenCalledExactlyOnceWith('--toast-accent', '#38bdf8')
    expect(top.children.map((child) => child.id)).toEqual(['first', 'second'])
    expect(bottom.children.map((child) => child.id)).toEqual(['third'])
    const [firstNode, secondNode] = top.children
    expect(firstNode.innerHTML).toBe('')
    expect(firstNode.children[0].innerHTML).toContain('<svg')
    expect(firstNode.children[0].innerHTML).not.toContain(message)
    expect(firstNode.children[1]).toMatchObject({ textContent: message, innerHTML: '' })

    updateToasts({}, [second, first, third])
    expect(top.children[0]).toBe(secondNode)
    expect(top.children[1]).toBe(firstNode)
    updateToasts({}, [second])
    expect(firstNode.classList.contains('removing')).toBe(true)
    vi.advanceTimersByTime(320)
    expect(top.children).toEqual([secondNode])
    expect(bottom.children).toEqual([])

    // 非法 type（如 'removing'）必须归一回退为 info，不得绕过退场清理守卫。
    const forged = { id: 'forged', position: 'top', type: 'removing', message: 'Forged' }
    updateToasts({}, [forged])
    expect(top.children.map((child) => child.id)).toEqual(['forged', 'second'])
    const forgedNode = top.children[0]
    expect(forgedNode.className).toBe('toast-item info')
    expect(forgedNode.classList.contains('removing')).toBe(false)
    vi.advanceTimersByTime(320)
    expect(top.children).toEqual([forgedNode])
    updateToasts({}, [])
    expect(forgedNode.classList.contains('removing')).toBe(true)
    vi.advanceTimersByTime(320)
    expect(top.children).toEqual([])
  })
})
