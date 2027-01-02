import { EventEmitter } from 'node:events'
import { BrowserWindow, ipcMain, screen, session, WebContentsView } from 'electron'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FloatingPopoverOpenRequest, FloatingPopoverWindowOpen } from '@shared/floatingPopover'
import type { ContextMenuOpen } from '@shared/contextMenu'
import manager from '../../src/main/core/floatingOverlayWindowManager'
import { setUiohookModuleForTesting } from '../../src/main/core/globalInputManager'
import { WindowManager as NativeWindowManager } from '../../src/main/core/native/index.js'
import { clampBounds } from '../../src/main/utils/displayLayout'
import {
  FloatingOverlayBlurSuppression,
  getAnchoredBounds,
  hideFloatingOverlayWindow,
  resolveScreenAnchor,
  WINDOW_RESET_DELAY_MS
} from '../../src/main/utils/floatingOverlay'
import {
  attachHostWindowAppearance,
  broadcastToTrustedHostWindows,
  getHostWindowMaterial
} from '../../src/main/utils/windowMaterial'
import { isWindows11 } from '../../src/main/utils/windowUtils'

const platform = vi.hoisted(() => ({ isLinux: true, isWindows: false, isMacOS: false }))
const isTrustedAccessibilityClient = vi.hoisted(() => vi.fn(() => true))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false }, platform }))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  let lastWindowId = 0
  const windows: TestWindow[] = []
  const defaultSession = {}
  const workArea = { x: 0, y: 0, width: 600, height: 400 }
  let focusedWindowId: number | undefined

  class TestContents extends EventEmitter {
    id = ++lastWindowId
    readonly session = defaultSession
    send = vi.fn()
    focus = vi.fn()
    getZoomFactor = vi.fn(() => 1)
    isDestroyed = vi.fn(() => false)
    isCrashed = vi.fn(() => false)
  }

  class TestWindow extends EventEmitter {
    private parent: TestWindow | null = null
    /**
     * 查询复用浮层当前所属的窗口。
     * @returns 当前父窗口，无绑定时为 null。
     */
    getParentWindow = vi.fn(() => this.parent)
    /**
     * 模拟浮层展示时绑定宿主、隐藏时解除绑定。
     * @param parent 当前宿主或用于解绑的 null。
     * @returns 无返回值。
     */
    setParentWindow = vi.fn((parent: TestWindow | null) => {
      this.parent = parent
    })
    visible: boolean
    bounds = workArea
    readonly webContents = new TestContents()
    readonly contentView = { children: [] }
    getContentBounds = vi.fn(() => workArea)
    isDestroyed = vi.fn(() => false)
    isVisible = vi.fn(() => this.visible)
    isFocusable = vi.fn(() => true)
    isFocused = vi.fn(() => this.webContents.id === focusedWindowId)
    getBounds = vi.fn(() => this.bounds)
    setBounds = vi.fn((bounds: typeof workArea) => {
      this.bounds = bounds
    })
    setPosition = vi.fn()
    setOpacity = vi.fn()
    setIgnoreMouseEvents = vi.fn()
    setAlwaysOnTop = vi.fn()
    loadFile = vi.fn(async () => {})
    focus = vi.fn(() => {
      focusedWindowId = this.webContents.id
    })
    show = vi.fn(() => (this.visible = true))
    showInactive = vi.fn(() => (this.visible = true))
    hide = vi.fn(() => {
      this.visible = false
      if (this.isFocused()) focusedWindowId = undefined
      this.emit('hide')
    })
    destroy = vi.fn(() => {
      if (this.isDestroyed()) return
      this.isDestroyed.mockReturnValue(true)
      windows.splice(windows.indexOf(this), 1)
      if (this.isFocused()) focusedWindowId = undefined
      this.emit('closed')
    })

    /**
     * 登记可由浮层查找的测试宿主或浮层窗口。
     * @param options 构造时的窗口可见状态。
     * @returns 无返回值。
     */
    constructor(options?: { show?: boolean }) {
      super()
      this.visible = options?.show ?? true
      windows.unshift(this)
    }

    /**
     * 模拟 Electron 返回活动原生窗口的顺序。
     * @returns 测试假窗口列表。
     */
    static getAllWindows(): TestWindow[] {
      return windows
    }

    /**
     * 读取当前持有焦点的窗口，用于菜单栈失焦判断。
     * @returns 已聚焦的测试窗口或 null。
     */
    static getFocusedWindow(): TestWindow | null {
      return windows.find((win) => win.isFocused()) ?? null
    }
  }

  class TestView {
    children: TestView[] = []
    getBounds = vi.fn(() => ({ x: 20, y: 30, width: 200, height: 200 }))
    webContents = new TestContents()
    addChildView = vi.fn((child: TestView) => this.children.push(child))
  }

  return {
    BrowserWindow: TestWindow,
    ipcMain: new EventEmitter(),
    nativeTheme: { shouldUseDarkColors: false },
    session: { defaultSession },
    systemPreferences: { isTrustedAccessibilityClient },
    WebContentsView: TestView,
    screen: Object.assign(new EventEmitter(), {
      getDisplayNearestPoint: vi.fn(() => ({ workArea })),
      screenToDipPoint: vi.fn(({ x, y }) => ({ x: x / 2, y: y / 2 })),
      getCursorScreenPoint: vi.fn(() => ({ x: 90, y: 90 }))
    })
  }
})

vi.mock('../../src/main/api/shared/database', () => ({ default: { dbGet: () => null } }))
vi.mock('../../src/main/core/native/index.js', () => ({
  WindowManager: {
    hideNativeWindowForScreenshot: vi.fn()
  }
}))
vi.mock('../../src/main/utils/appBundlePath', () => ({
  getPreloadPath: () => '/mock/preload.js',
  getRendererPath: (path: string) => path
}))
vi.mock('../../src/main/utils/windowMaterial', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/utils/windowMaterial')>()),
  attachHostWindowAppearance: vi.fn(),
  getCurrentHostWindowOpacity: vi.fn(() => 1),
  getHostAppearanceWindowOptions: () => ({}),
  getHostWindowMaterial: vi.fn(() => 'none'),
  syncHostWindowAppearanceBeforeShow: vi.fn(),
  syncWindowsHostWindowMaterial: vi.fn()
}))
vi.mock('../../src/main/utils/windowUtils', () => ({ isWindows11: vi.fn(() => false) }))
const windowManager = {
  acquireBlurHideSuppression: vi.fn(() => vi.fn()),
  getMainWindow: vi.fn<() => BrowserWindow | null>(() => null),
  recheckBlurHideAfterFloatingOverlay: vi.fn()
}
const mouseHook = Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn() })
setUiohookModuleForTesting({ uIOhook: mouseHook } as never)
manager.setHost({
  mainWindow: windowManager,
  superPanel: { recheckBlurHideAfterFloatingOverlay: vi.fn() },
  getWindowBackground: vi.fn(() => ({}))
})

const workArea = { x: -600, y: 20, width: 600, height: 400 }
const anchor = { left: -400, top: 80, right: -360, bottom: 100 }
const size = { width: 120, height: 80 }

describe('宿主窗口外观广播', () => {
  it('向所有存活的默认会话宿主发送外观更新', () => {
    const windows = Array.from({ length: 5 }, () => new BrowserWindow())
    const [main, hiddenHost, isolated, destroyedWindow, destroyedContents] = windows
    hiddenHost.hide()
    Object.defineProperty(isolated.webContents, 'session', { value: {} })
    vi.mocked(destroyedWindow.isDestroyed).mockReturnValue(true)
    vi.mocked(destroyedContents.webContents.isDestroyed).mockReturnValue(true)
    const channel = 'update-primary-color'
    const data = { primaryColor: 'custom', customColor: '#123456' }

    try {
      expect(main.webContents.session).toBe(session.defaultSession)
      broadcastToTrustedHostWindows(channel, data)
      expect(main.webContents.send).toHaveBeenCalledExactlyOnceWith(channel, data)
      expect(hiddenHost.webContents.send).toHaveBeenCalledExactlyOnceWith(channel, data)
      expect(isolated.webContents.send).not.toHaveBeenCalled()
      expect(destroyedWindow.webContents.send).not.toHaveBeenCalled()
      expect(destroyedContents.webContents.send).not.toHaveBeenCalled()
    } finally {
      vi.mocked(destroyedWindow.isDestroyed).mockReturnValue(false)
      for (const window of windows) window.destroy()
    }
  })
})

describe('浮层定位与失焦保护', () => {
  it('累加嵌入视图偏移，再按 WebContents 缩放换算锚点', () => {
    const host = new BrowserWindow()
    const outer = new WebContentsView()
    const inner = new WebContentsView()
    Object.defineProperty(host.contentView, 'children', { value: [outer] })
    outer.addChildView(inner)
    vi.mocked(inner.webContents.getZoomFactor).mockReturnValue(1.5)

    expect(
      resolveScreenAnchor(inner.webContents, { left: 10, top: 20, right: 30, bottom: 40 })
    ).toEqual({ left: 55, top: 90, right: 85, bottom: 120 })
  })

  it.each([
    ['start', -400],
    ['center', -440],
    ['end', -480]
  ] as const)('按 %s 对齐到触发器下方', (align, x) => {
    expect(getAnchoredBounds({ workArea, align, sideOffset: 4 }, anchor, size)).toEqual({
      x,
      y: 104,
      ...size
    })
  })

  it('向上翻转溢出的浮层并把超大窗口裁剪到工作区', () => {
    expect(
      getAnchoredBounds(
        { workArea, align: 'start', sideOffset: 4 },
        { left: -42, right: -8, top: 370, bottom: 394 },
        size
      )
    ).toEqual({ x: -126, y: 286, ...size })
    expect(clampBounds({ x: 24, y: -10, width: 900, height: 701 }, workArea)).toEqual(workArea)
  })

  it('旧令牌释放或重复释放时保留新会话的保护', () => {
    const protection = new FloatingOverlayBlurSuppression()
    const releaseMenu = protection.acquire()
    const releasePopover = protection.acquire()
    releaseMenu()
    releaseMenu()
    expect(protection.active).toBe(true)
    releasePopover()
    expect(protection.active).toBe(false)
  })
})

describe('浮层窗口会话', () => {
  it('过滤组件类型、调用方与复用页面的旧会话，并在确认后恢复焦点', async () => {
    vi.useFakeTimers()
    try {
      const first = new BrowserWindow()
      const second = new BrowserWindow()
      const request: FloatingPopoverOpenRequest = {
        sessionId: 'same-caller-id',
        anchor: { left: 80, top: 120, right: 140, bottom: 160 },
        payload: { kind: 'time-picker', value: '10:00', clearable: false, locale: 'zh-CN' }
      }

      expect(
        manager.openPopover(first.webContents, {
          ...request,
          payload: { ...request.payload, kind: 'unknown' } as typeof request.payload
        })
      ).toBe(false)
      expect(manager.openPopover(first.webContents, request)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      const popover = BrowserWindow.getAllWindows()[0]
      const openMessages = vi.mocked(popover.webContents.send).mock.calls
      const firstOpen: FloatingPopoverWindowOpen = openMessages[0][1]
      expect(manager.closePopover(second.webContents, request.sessionId)).toBe(false)
      expect(manager.openPopover(second.webContents, request)).toBe(true)
      expect(first.webContents.send).toHaveBeenCalledWith('floating-popover:event', {
        sessionId: request.sessionId,
        type: 'closed',
        reason: 'replaced'
      })

      const updated = { ...request.payload, value: '12:00' }
      expect(manager.syncPopover(first.webContents, request.sessionId, updated)).toBe(false)
      expect(manager.syncPopover(second.webContents, request.sessionId, updated)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      const secondOpen: FloatingPopoverWindowOpen = openMessages.at(-1)?.[1]
      expect(secondOpen.sessionId).not.toBe(firstOpen.sessionId)
      expect(secondOpen.payload).toEqual(updated)

      const sender = { sender: popover.webContents }
      ipcMain.emit(
        'floating-popover:ready',
        { sender: second.webContents },
        { sessionId: secondOpen.sessionId, ...size }
      )
      ipcMain.emit('floating-popover:ready', sender, { sessionId: firstOpen.sessionId, ...size })
      expect(popover.show).not.toHaveBeenCalled()

      const sessionId = secondOpen.sessionId
      ipcMain.emit('floating-popover:ready', sender, { sessionId, ...size })
      expect(popover.show).toHaveBeenCalledOnce()
      ipcMain.emit('floating-popover:update', sender, { sessionId, value: '13:00' })
      ipcMain.emit('floating-popover:window-close', sender, { sessionId, reason: 'confirm' })
      expect(second.focus).toHaveBeenCalledOnce()
      expect(vi.mocked(second.webContents.send).mock.calls).toEqual([
        [
          'floating-popover:event',
          { sessionId: request.sessionId, type: 'update', value: '13:00' }
        ],
        [
          'floating-popover:event',
          { sessionId: request.sessionId, type: 'closed', reason: 'confirm' }
        ]
      ])
      expect(manager.isOpen()).toBe(false)
      expect(windowManager.recheckBlurHideAfterFloatingOverlay).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(WINDOW_RESET_DELAY_MS - 1)
      expect(popover.webContents.send).not.toHaveBeenCalledWith('floating-popover:reset', sessionId)
      await vi.advanceTimersByTimeAsync(1)
      expect(popover.webContents.send).toHaveBeenLastCalledWith('floating-popover:reset', sessionId)

      // 原生失焦不抢焦点，等 50ms 后只释放对应会话的保护并复查。
      expect(
        manager.openPopover(second.webContents, { ...request, sessionId: 'blur-session' })
      ).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      const blurOpen: FloatingPopoverWindowOpen = openMessages.at(-1)?.[1]
      ipcMain.emit('floating-popover:ready', sender, { sessionId: blurOpen.sessionId, ...size })
      const release = vi.mocked(windowManager.acquireBlurHideSuppression).mock.results.at(-1)?.value
      popover.emit('blur')
      expect(second.webContents.send).toHaveBeenLastCalledWith('floating-popover:event', {
        sessionId: 'blur-session',
        type: 'closed',
        reason: 'blur'
      })
      expect(second.focus).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(49)
      expect(release).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(release).toHaveBeenCalledOnce()
      expect(windowManager.recheckBlurHideAfterFloatingOverlay).toHaveBeenCalledOnce()

      expect(
        manager.openPopover(second.webContents, { ...request, sessionId: 'host-hidden' })
      ).toBe(true)
      second.hide()
      await vi.advanceTimersByTimeAsync(0)
      expect(second.webContents.send).toHaveBeenLastCalledWith('floating-popover:event', {
        sessionId: 'host-hidden',
        type: 'closed',
        reason: 'host-hidden'
      })
      expect(manager.isOpen()).toBe(false)
      await vi.advanceTimersByTimeAsync(260)
    } finally {
      manager.cleanup()
      vi.useRealTimers()
    }
  })

  it('校验多选载荷与数组更新，并按新锚点和面板尺寸重新定位', async () => {
    vi.useFakeTimers()
    const host = new BrowserWindow()
    try {
      const payload = {
        kind: 'multi-select',
        values: ['one', 2],
        options: [
          { label: '一', value: 'one' },
          { label: '二', value: 2, disabled: false }
        ],
        emptyText: '没有选项',
        mono: true,
        minWidth: 120,
        maxWidth: 220,
        maxHeight: 160
      } satisfies FloatingPopoverOpenRequest['payload']
      const request: FloatingPopoverOpenRequest = {
        sessionId: 'multi-select',
        anchor: { left: 80, top: 120, right: 140, bottom: 160 },
        align: 'start',
        payload
      }

      // 验证载荷白名单覆盖多选值、选项字段、等宽字体开关与尺寸限制。
      const invalidPayloads = [
        { ...payload, values: 'one' },
        { ...payload, values: [true] },
        { ...payload, options: [null] },
        { ...payload, options: [{ value: 1 }] },
        { ...payload, options: [{ label: '一', value: true }] },
        { ...payload, options: [{ label: '一', value: 1, description: 2 }] },
        { ...payload, options: [{ label: '一', value: 1, disabled: 'true' }] },
        { ...payload, emptyText: 0 },
        { ...payload, mono: 'true' },
        { ...payload, minWidth: 0 },
        { ...payload, maxWidth: Infinity },
        { ...payload, maxHeight: '160' }
      ]
      for (const invalid of invalidPayloads) {
        expect(
          manager.openPopover(host.webContents, {
            ...request,
            payload: invalid as FloatingPopoverOpenRequest['payload']
          })
        ).toBe(false)
      }
      expect(manager.openPopover(host.webContents, request)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      const root = BrowserWindow.getAllWindows()[0]
      const { sessionId, payload: windowPayload }: FloatingPopoverWindowOpen = vi.mocked(
        root.webContents.send
      ).mock.calls[0][1]
      expect(windowPayload).toEqual(payload)

      // 非法更新和错误的会话类型不应影响活动窗口或调用方。
      const sender = { sender: root.webContents }
      ipcMain.emit('floating-popover:ready', sender, { sessionId, ...size })
      expect(root.setBounds).toHaveBeenLastCalledWith({ x: 80, y: 164, ...size })
      expect(
        manager.syncPopover(host.webContents, request.sessionId, {
          kind: 'color-picker',
          value: ''
        })
      ).toBe(false)
      ipcMain.emit('floating-popover:update', sender, { sessionId, value: 'one' })
      ipcMain.emit('floating-popover:update', sender, { sessionId, value: [false] })
      ipcMain.emit('floating-popover:update', sender, { sessionId, value: Array(1) })
      expect(host.webContents.send).not.toHaveBeenCalled()
      const value = [2, 'one']
      ipcMain.emit('floating-popover:update', sender, { sessionId, value })
      expect(host.webContents.send).toHaveBeenCalledExactlyOnceWith('floating-popover:event', {
        sessionId: request.sessionId,
        type: 'update',
        value
      })

      // 使用新的缩放与显示器工作区移动浮层，后续测量沿用新锚点。
      vi.mocked(host.webContents.getZoomFactor).mockReturnValue(1.5)
      vi.mocked(screen.getDisplayNearestPoint).mockReturnValueOnce({
        workArea: { x: 100, y: 0, width: 300, height: 450 }
      } as Electron.Display)
      const nextAnchor = { ...request.anchor, bottom: 188 }
      const updatedPayload = { ...payload, values: value, mono: false }
      expect(
        manager.syncPopover(host.webContents, request.sessionId, updatedPayload, nextAnchor)
      ).toBe(true)
      expect(screen.getDisplayNearestPoint).toHaveBeenLastCalledWith({ x: 165, y: 231 })
      expect(root.setBounds).toHaveBeenLastCalledWith({ x: 120, y: 286, ...size })
      expect(root.webContents.send).toHaveBeenLastCalledWith('floating-popover:window-sync', {
        sessionId,
        payload: { ...updatedPayload, minWidth: 180, maxWidth: 330 },
        workArea: { width: 300, height: 450 }
      })
      ipcMain.emit('floating-popover:ready', sender, { sessionId, width: 160, height: 170 })
      expect(root.setBounds).toHaveBeenLastCalledWith({ x: 120, y: 6, width: 160, height: 170 })
      expect(root.show).toHaveBeenCalledOnce()
      expect(root.focus).toHaveBeenCalledOnce()
    } finally {
      manager.cleanup()
      host.destroy()
      vi.useRealTimers()
    }
  })

  it('校验颜色选择器载荷并实时回传字符串色值', async () => {
    vi.useFakeTimers()
    const host = new BrowserWindow()
    try {
      const payload = {
        kind: 'color-picker',
        value: '#112233',
        presets: ['#abcdef'],
        title: '选色'
      } satisfies FloatingPopoverOpenRequest['payload']
      const request: FloatingPopoverOpenRequest = {
        sessionId: 'color-picker',
        anchor: { left: 80, top: 120, right: 140, bottom: 160 },
        payload
      }

      // 打开与同步共用同一载荷校验，错误载荷不能替换当前颜色会话。
      const invalidPayloads = [
        { ...payload, value: 7 },
        { ...payload, presets: '#abcdef' },
        { ...payload, presets: [false] },
        { ...payload, title: 7 }
      ]
      for (const invalid of invalidPayloads) {
        expect(
          manager.openPopover(host.webContents, {
            ...request,
            payload: invalid as FloatingPopoverOpenRequest['payload']
          })
        ).toBe(false)
      }
      expect(manager.openPopover(host.webContents, request)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      const root = BrowserWindow.getAllWindows()[0]
      const { sessionId, payload: windowPayload }: FloatingPopoverWindowOpen = vi.mocked(
        root.webContents.send
      ).mock.calls[0][1]
      expect(windowPayload).toEqual(request.payload)
      for (const invalid of invalidPayloads) {
        expect(
          manager.syncPopover(
            host.webContents,
            request.sessionId,
            invalid as FloatingPopoverOpenRequest['payload']
          )
        ).toBe(false)
      }

      const sender = { sender: root.webContents }
      ipcMain.emit('floating-popover:ready', sender, { sessionId, ...size })
      ipcMain.emit('floating-popover:update', sender, { sessionId, value: ['#abcdef'] })
      ipcMain.emit('floating-popover:update', sender, { sessionId, value: 7 })
      expect(host.webContents.send).not.toHaveBeenCalled()
      ipcMain.emit('floating-popover:update', sender, { sessionId, value: '#abcdef' })
      expect(host.webContents.send).toHaveBeenCalledExactlyOnceWith('floating-popover:event', {
        sessionId: request.sessionId,
        type: 'update',
        value: '#abcdef'
      })
    } finally {
      manager.cleanup()
      host.destroy()
      vi.useRealTimers()
    }
  })

  it('让菜单和组件浮层复用根窗口，仅在展开子菜单时分配更深层级', async () => {
    vi.useFakeTimers()
    try {
      const host = new BrowserWindow()
      const rootItems = [
        { label: '一级', submenu: [{ label: '二级', submenu: [{ id: 'leaf', label: '叶子' }] }] }
      ]
      const request: FloatingPopoverOpenRequest = {
        sessionId: 'shared-root',
        anchor: { left: 80, top: 120, right: 140, bottom: 160 },
        payload: { kind: 'time-picker', value: '10:00', clearable: false, locale: 'zh-CN' }
      }
      const originalWindows = BrowserWindow.getAllWindows().length

      // 根菜单只创建一个窗口，子菜单按请求逐层加入同一窗口池。
      const menu = manager.showMenu(host.webContents, rootItems)
      await vi.advanceTimersByTimeAsync(0)
      const root = BrowserWindow.getAllWindows()[0]
      expect(root.loadFile).toHaveBeenCalledExactlyOnceWith('floating-overlay.html')
      expect(BrowserWindow.getAllWindows()).toHaveLength(originalWindows + 1)
      const menuOpen: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls[0][1]
      ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...menuOpen, ...size })
      const parentRowRect = { top: 8, bottom: 30, height: 22 }
      ipcMain.emit(
        'context-menu:open-submenu',
        { sender: root.webContents },
        {
          ...menuOpen,
          depth: 1,
          items: rootItems[0].submenu,
          parentIndex: 0,
          parentRowRect,
          focusFirst: false
        }
      )
      await vi.advanceTimersByTimeAsync(0)
      const child = BrowserWindow.getAllWindows()[0]
      expect(child).not.toBe(root)
      expect(child.loadFile).toHaveBeenCalledExactlyOnceWith('floating-overlay.html')
      expect(BrowserWindow.getAllWindows()).toHaveLength(originalWindows + 2)
      const childOpen: ContextMenuOpen = vi.mocked(child.webContents.send).mock.calls[0][1]
      ipcMain.emit('context-menu:ready', { sender: child.webContents }, { ...childOpen, ...size })
      expect(child.showInactive).toHaveBeenCalledOnce()
      ipcMain.emit(
        'context-menu:open-submenu',
        { sender: child.webContents },
        {
          ...childOpen,
          depth: 2,
          items: rootItems[0].submenu[0].submenu,
          parentIndex: 0,
          parentRowRect,
          focusFirst: true
        }
      )
      await vi.advanceTimersByTimeAsync(0)
      const grandchild = BrowserWindow.getAllWindows()[0]
      expect(grandchild).not.toBe(child)
      expect(grandchild.loadFile).toHaveBeenCalledExactlyOnceWith('floating-overlay.html')
      expect(BrowserWindow.getAllWindows()).toHaveLength(originalWindows + 3)
      const grandchildOpen: ContextMenuOpen = vi.mocked(grandchild.webContents.send).mock
        .calls[0][1]
      ipcMain.emit(
        'context-menu:ready',
        { sender: grandchild.webContents },
        { ...grandchildOpen, ...size }
      )
      expect(grandchild.focus).toHaveBeenCalledOnce()

      // 组件浮层替换整个菜单栈，复用根窗口并忽略迟到的菜单消息。
      expect(manager.openPopover(host.webContents, request)).toBe(true)
      await expect(menu).resolves.toBeNull()
      await vi.advanceTimersByTimeAsync(0)
      expect(BrowserWindow.getAllWindows()).toHaveLength(originalWindows + 3)
      expect(child.isVisible()).toBe(false)
      expect(grandchild.isVisible()).toBe(false)
      const popoverOpen: FloatingPopoverWindowOpen = vi
        .mocked(root.webContents.send)
        .mock.calls.at(-1)?.[1]
      expect(root.webContents.send).toHaveBeenLastCalledWith('floating-popover:window-open', {
        ...popoverOpen,
        payload: request.payload
      })
      ipcMain.emit('context-menu:close', { sender: root.webContents }, menuOpen)
      ipcMain.emit(
        'floating-popover:ready',
        { sender: root.webContents },
        { ...popoverOpen, ...size }
      )
      await vi.advanceTimersByTimeAsync(260)
      expect(root.isVisible()).toBe(true)
      expect(root.webContents.send).not.toHaveBeenCalledWith('context-menu:reset')
      expect(child.webContents.send).toHaveBeenLastCalledWith('context-menu:reset')
      expect(grandchild.webContents.send).toHaveBeenLastCalledWith('context-menu:reset')

      // 再切回菜单，组件调用方收到 replaced，根窗口仍然只加载过一次页面。
      const nextMenu = manager.showMenu(host.webContents, [{ id: 'selected', label: '选择' }])
      expect(host.webContents.send).toHaveBeenCalledWith('floating-popover:event', {
        type: 'closed',
        sessionId: request.sessionId,
        reason: 'replaced'
      })
      await vi.advanceTimersByTimeAsync(0)
      const nextOpen: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]
      expect(nextOpen.requestId).not.toBe(menuOpen.requestId)
      ipcMain.emit(
        'floating-popover:window-close',
        { sender: root.webContents },
        { sessionId: popoverOpen.sessionId, reason: 'escape' }
      )
      await vi.advanceTimersByTimeAsync(260)
      expect(root.webContents.send).not.toHaveBeenCalledWith(
        'floating-popover:reset',
        popoverOpen.sessionId
      )
      expect(root.loadFile).toHaveBeenCalledExactlyOnceWith('floating-overlay.html')
      ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...nextOpen, ...size })
      ipcMain.emit(
        'context-menu:select',
        { sender: root.webContents },
        { ...nextOpen, id: 'selected' }
      )
      await expect(nextMenu).resolves.toBe('selected')
      expect(manager.isOpen()).toBe(false)

      // 统一退出清理连同仍留在池中的子菜单窗口一起销毁。
      manager.cleanup()
      expect(BrowserWindow.getAllWindows()).toHaveLength(originalWindows)
    } finally {
      manager.cleanup()
      vi.useRealTimers()
    }
  })
})

describe('浮层窗口预热', () => {
  let host: BrowserWindow

  beforeEach(() => {
    vi.useFakeTimers()
    host = new BrowserWindow()
  })

  afterEach(() => {
    manager.cleanup()
    host.destroy()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('只加载一次隐藏根窗口，首次打开菜单和组件浮层均可复用', async () => {
    const originalWindows = [...BrowserWindow.getAllWindows()]
    manager.warmup(null)
    expect(BrowserWindow.getAllWindows()).toEqual(originalWindows)

    manager.warmup(host)
    const root = BrowserWindow.getAllWindows()[0]
    expect(root).not.toBe(host)
    expect(root.isVisible()).toBe(false)
    manager.warmup(host)
    expect(BrowserWindow.getAllWindows()).toEqual([root, ...originalWindows])
    expect(root.loadFile).toHaveBeenCalledExactlyOnceWith('floating-overlay.html')
    await vi.advanceTimersByTimeAsync(0)

    // 首次菜单会话在已加载的窗口中完成测量和选择。
    const result = manager.showMenu(host.webContents, [{ id: 'item', label: '条目' }])
    await vi.advanceTimersByTimeAsync(0)
    const menuOpen: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls[0][1]
    ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...menuOpen, ...size })
    ipcMain.emit('context-menu:select', { sender: root.webContents }, { ...menuOpen, id: 'item' })
    await expect(result).resolves.toBe('item')

    expect(manager.openPopover(host.webContents, pluginPopoverRequest)).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    const [channel, popoverOpen] = vi.mocked(root.webContents.send).mock.calls.at(-1)!
    expect(channel).toBe('floating-popover:window-open')
    ipcMain.emit(
      'floating-popover:ready',
      { sender: root.webContents },
      { ...popoverOpen, ...size }
    )
    expect(root.isVisible()).toBe(true)
    expect(BrowserWindow.getAllWindows()).toEqual([root, ...originalWindows])
    expect(root.loadFile).toHaveBeenCalledOnce()
  })

  it('记录预热加载失败并释放窗口，下次打开菜单可重新加载', async () => {
    const error = new Error('预热加载失败')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(attachHostWindowAppearance).mockImplementationOnce((win) => {
      vi.mocked(win.loadFile).mockRejectedValueOnce(error)
    })

    manager.warmup(host)
    const failed = BrowserWindow.getAllWindows()[0]
    await vi.advanceTimersByTimeAsync(0)
    expect(warning).toHaveBeenCalledExactlyOnceWith('[FloatingOverlay] 预热浮层窗口失败:', error)
    expect(failed.isDestroyed()).toBe(true)

    const result = manager.showMenu(host.webContents, [{ id: 'item', label: '条目' }])
    await vi.advanceTimersByTimeAsync(0)
    const root = BrowserWindow.getAllWindows()[0]
    expect(root).not.toBe(failed)
    expect(root.loadFile).toHaveBeenCalledExactlyOnceWith('floating-overlay.html')
    const menuOpen: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls[0][1]
    ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...menuOpen, ...size })
    expect(root.isVisible()).toBe(true)
    ipcMain.emit('context-menu:select', { sender: root.webContents }, { ...menuOpen, id: 'item' })
    await expect(result).resolves.toBe('item')
  })

  it('重新调度后仅在最新延迟结束时获取参考窗口', async () => {
    const previous = vi.fn(() => host)
    const current = vi.fn(() => host)
    manager.scheduleWarmup(previous)
    await vi.advanceTimersByTimeAsync(200)
    manager.scheduleWarmup(current)
    await vi.advanceTimersByTimeAsync(299)
    expect(previous).not.toHaveBeenCalled()
    expect(current).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(current).toHaveBeenCalledOnce()
    expect(BrowserWindow.getAllWindows()[0].loadFile).toHaveBeenCalledOnce()
  })

  it('清理时取消尚未执行的预热定时器', async () => {
    const getReferenceWindow = vi.fn(() => host)
    manager.scheduleWarmup(getReferenceWindow)
    manager.cleanup()
    await vi.advanceTimersByTimeAsync(300)
    expect(getReferenceWindow).not.toHaveBeenCalled()
  })
})

describe('浮层原生隐藏', () => {
  it('只隐藏一次可见窗口，并跳过已经销毁的窗口', () => {
    const win = new BrowserWindow()
    try {
      hideFloatingOverlayWindow(win)
      hideFloatingOverlayWindow(win)
      expect(win.hide).toHaveBeenCalledOnce()
      expect(win.isVisible()).toBe(false)
    } finally {
      win.destroy()
    }
    hideFloatingOverlayWindow(win)
    expect(win.hide).toHaveBeenCalledOnce()
  })
})

const pluginPopoverRequest: FloatingPopoverOpenRequest = {
  sessionId: 'plugin-session',
  anchor: { left: 80, top: 120, right: 140, bottom: 160 },
  payload: { kind: 'time-picker', value: '10:00', clearable: false, locale: 'zh-CN' }
}

describe('浮层原生开合', () => {
  let host: BrowserWindow

  beforeEach(() => {
    vi.useFakeTimers()
    platform.isWindows = true
    platform.isLinux = false
    vi.mocked(NativeWindowManager.hideNativeWindowForScreenshot).mockClear()
    host = new BrowserWindow()
  })

  afterEach(() => {
    manager.cleanup()
    host.destroy()
    vi.mocked(getHostWindowMaterial).mockReturnValue('none')
    platform.isWindows = false
    platform.isMacOS = false
    platform.isLinux = true
    vi.useRealTimers()
  })

  /**
   * 打开并定位一个组件浮层，可复用前一会话的根窗口。
   * @param callerId 调用方传入的会话标识。
   * @returns 根窗口和主进程分配的会话标识。
   */
  async function openPositionedPopover(callerId: string): Promise<{
    root: BrowserWindow
    sessionId: string
  }> {
    expect(
      manager.openPopover(host.webContents, { ...pluginPopoverRequest, sessionId: callerId })
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    // 使用窗口会话 ID 模拟渲染进程完成测量。
    const root = BrowserWindow.getAllWindows()[0]
    const [lastMessage] = vi.mocked(root.webContents.send).mock.calls.slice(-1)
    const { sessionId }: FloatingPopoverWindowOpen = lastMessage[1]
    ipcMain.emit('floating-popover:ready', { sender: root.webContents }, { sessionId, ...size })
    return { root, sessionId }
  }

  /**
   * 打开鼠标锚点菜单并模拟面板就绪，使根菜单向上展开。
   * @param caller 调用方 WebContents，托盘菜单为 null。
   * @returns 根窗口、窗口请求和调用方等待的选择结果。
   */
  async function openPositionedMenu(caller: WebContents | null = host.webContents): Promise<{
    root: BrowserWindow
    request: ContextMenuOpen
    result: Promise<string | null>
  }> {
    const result = manager.showMenu(caller, [{ id: 'item', label: '条目' }], {
      x: 580,
      y: 390
    })
    await vi.advanceTimersByTimeAsync(0)
    // 选择贴近右下角的鼠标位置，覆盖菜单向上展开的边界。
    const root = BrowserWindow.getAllWindows()[0]
    const request: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]
    ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...request, ...size })
    return { root, request, result }
  }

  it('按缩放后的触发器中心选屏，避免取整跨过零坐标的下边和右边', async () => {
    vi.mocked(host.webContents.getZoomFactor).mockReturnValue(1.5)
    const anchor = { left: -0.5, top: -0.5, right: 0, bottom: 0 }
    const result = manager.showMenu(host.webContents, [{ id: 'item', label: '条目' }], { anchor })
    expect(screen.getDisplayNearestPoint).toHaveBeenLastCalledWith({ x: -1, y: -1 })
    // 未完成测量的菜单也必须在显示器移除时失效。
    screen.emit('display-removed', {}, {})
    await expect(result).resolves.toBeNull()
    expect(screen.listenerCount('display-removed')).toBe(0)
    expect(manager.openPopover(host.webContents, { ...pluginPopoverRequest, anchor })).toBe(true)
    expect(screen.getDisplayNearestPoint).toHaveBeenLastCalledWith({ x: -1, y: -1 })
    screen.emit('display-metrics-changed', {}, {}, ['scaleFactor'])
    expect(manager.isOpen()).toBe(false)
    expect(screen.listenerCount('display-metrics-changed')).toBe(0)
  })

  it.each([0.75, 1.25])('根菜单在子窗页面缩放为 %s 时按锚点倍率换算宽度', async (zoom) => {
    const dialog = new BrowserWindow()
    try {
      // 调用方、锚点页面与显示器使用不同倍率，只有锚点页面参与 CSS 像素换算。
      vi.mocked(host.webContents.getZoomFactor).mockReturnValue(1.5)
      vi.mocked(dialog.webContents.getZoomFactor).mockReturnValue(zoom)
      vi.mocked(screen.getDisplayNearestPoint).mockReturnValueOnce({
        workArea: { x: 0, y: 0, width: 600, height: 400 },
        scaleFactor: 2
      } as Electron.Display)
      const result = manager.showMenu(
        host.webContents,
        [{ id: 'item', label: '条目' }],
        {
          anchor: { left: 80, top: 120, right: 160, bottom: 160 },
          align: 'start',
          minWidth: 80,
          maxWidth: 320.5
        },
        undefined,
        dialog.webContents
      )
      await vi.advanceTimersByTimeAsync(0)
      const root = BrowserWindow.getAllWindows()[0]
      const request: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]
      const width = 80 * zoom
      expect(request).toMatchObject({ minWidth: width, maxWidth: 320.5 * zoom })

      // 面板返回浮层窗口测量值，定位时应直接使用其宽度。
      const measuredSize = { ...size, width }
      ipcMain.emit(
        'context-menu:ready',
        { sender: root.webContents },
        { ...request, ...measuredSize }
      )
      expect(root.getBounds()).toEqual({ x: 80 * zoom, y: 160 * zoom + 4, ...measuredSize })
      expect(manager.closeMenu(host.webContents)).toBe(true)
      await expect(result).resolves.toBeNull()
    } finally {
      dialog.destroy()
    }
  })

  it('多选面板持续跟随设置子窗移动和调整尺寸，关闭后解除两种监听', async () => {
    const dialog = new BrowserWindow()
    try {
      const caller = host.webContents
      const viewport = dialog.webContents
      vi.mocked(viewport.getZoomFactor).mockReturnValue(1.5)
      const request: FloatingPopoverOpenRequest = {
        ...pluginPopoverRequest,
        align: 'start',
        payload: { kind: 'multi-select', options: [], values: [], minWidth: 60, maxWidth: 360 }
      }
      expect(manager.openPopover(caller, request, viewport)).toBe(true)

      // 首次测量前已移动的子窗应使用最新原点。
      const contentBounds = dialog.getContentBounds()
      vi.mocked(dialog.getContentBounds).mockReturnValue({ ...contentBounds, x: 12, y: 8 })
      dialog.emit('move')
      await vi.advanceTimersByTimeAsync(0)
      const root = BrowserWindow.getAllWindows()[0]
      const opened = vi.mocked(root.webContents.send).mock.calls.at(-1)
      if (!opened) throw new Error('浮层未收到打开请求')
      const { sessionId, payload }: FloatingPopoverWindowOpen = opened[1]
      expect(payload).toMatchObject({ minWidth: 90, maxWidth: 540 })
      const measuredSize = { width: 90, height: 80 }
      ipcMain.emit(
        'floating-popover:ready',
        { sender: root.webContents },
        {
          sessionId,
          ...measuredSize
        }
      )
      expect(root.getBounds()).toEqual({ x: 132, y: 252, ...measuredSize })

      // 每类宿主事件连续触发两次，浮层始终跟随且复用相同的 DIP 尺寸。
      vi.mocked(root.webContents.send).mockClear()
      for (const [event, x, y] of [
        ['move', 20, 10],
        ['resize', 40, 20],
        ['move', 60, 30],
        ['resize', 80, 40]
      ] as const) {
        vi.mocked(dialog.getContentBounds).mockReturnValue({ ...contentBounds, x, y })
        dialog.emit(event)
        expect(root.getBounds()).toEqual({ x: 120 + x, y: 244 + y, ...measuredSize })
        expect(root.webContents.send).not.toHaveBeenCalled()
      }
      // 页面倍率变化仍需按原始宽度更新，不能被纯位移优化吞掉。
      vi.mocked(viewport.getZoomFactor).mockReturnValue(1)
      dialog.emit('resize')
      expect(root.webContents.send).toHaveBeenLastCalledWith('floating-popover:window-sync', {
        sessionId,
        payload: { ...payload, minWidth: 60, maxWidth: 360 }
      })
      expect(root.show).toHaveBeenCalledOnce()
      expect(root.focus).toHaveBeenCalledOnce()
      expect(dialog.listenerCount('move')).toBe(1)
      expect(dialog.listenerCount('resize')).toBe(1)
      expect(manager.closePopover(caller, request.sessionId)).toBe(true)
      expect(dialog.listenerCount('move')).toBe(0)
      expect(dialog.listenerCount('resize')).toBe(0)
      expect(root.isVisible()).toBe(false)
      expect(root.getParentWindow()).toBeNull()
    } finally {
      dialog.destroy()
    }
  })

  it('鼠标菜单沿用指定坐标，显示器添加时关闭可见菜单并释放订阅', async () => {
    const { root, result } = await openPositionedMenu(null)
    expect(screen.getDisplayNearestPoint).toHaveBeenLastCalledWith({ x: 580, y: 390 })
    screen.emit('display-added', {}, {})
    await expect(result).resolves.toBeNull()
    expect(root.isVisible()).toBe(false)
    expect(screen.listenerCount('display-added')).toBe(0)
  })

  it('没有宿主和调用方的托盘菜单可以打开和清理', async () => {
    const { root, result } = await openPositionedMenu(null)
    expect(root.isVisible()).toBe(true)
    expect(root.webContents.listenerCount('input-event')).toBe(0)
    expect(host.webContents.listenerCount('input-event')).toBe(0)

    // 全局清理时也能结束没有调用方的菜单请求。
    manager.cleanup()
    await expect(result).resolves.toBeNull()
    expect(manager.isOpen()).toBe(false)
  })

  it('macOS 托盘菜单只监听一次全局按下，保留子菜单内点击并在栈外关闭', async () => {
    platform.isWindows = false
    platform.isMacOS = true
    windowManager.recheckBlurHideAfterFloatingOverlay.mockClear()
    const { root, request, result } = await openPositionedMenu(null)
    expect(manager.isSuppressingBlurForHost(null)).toBe(false)
    ipcMain.emit(
      'context-menu:open-submenu',
      { sender: root.webContents },
      {
        ...request,
        depth: 1,
        parentIndex: 0,
        parentRowRect: { top: 8, bottom: 30, height: 22 },
        items: [{ id: 'child', label: '子菜单' }]
      }
    )
    await vi.advanceTimersByTimeAsync(0)
    const child = BrowserWindow.getAllWindows()[0]
    const childRequest = vi.mocked(child.webContents.send).mock.calls[0][1]
    ipcMain.emit('context-menu:ready', { sender: child.webContents }, { ...childRequest, ...size })

    // 父子窗口共用一份监听，两个窗口的左上角都属于活动栈。
    expect(mouseHook.listenerCount('mousedown')).toBe(1)
    mouseHook.emit('mousedown', root.getBounds())
    mouseHook.emit('mousedown', child.getBounds())
    expect(manager.isOpen()).toBe(true)

    // 子菜单收起后，复用池中的旧矩形不能再挡住窗外点击。
    ipcMain.emit('context-menu:close-submenus', { sender: root.webContents }, request)
    mouseHook.emit('mousedown', child.getBounds())
    expect(manager.isOpen()).toBe(false)
    await expect(result).resolves.toBeNull()
    expect(mouseHook.listenerCount('mousedown')).toBe(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(windowManager.recheckBlurHideAfterFloatingOverlay).toHaveBeenCalledOnce()
  })

  it('菜单沿用非主窗口宿主的材质，托盘菜单切回主窗口材质', async () => {
    const main = new BrowserWindow()
    vi.mocked(windowManager.getMainWindow).mockReturnValue(main)
    vi.mocked(getHostWindowMaterial).mockImplementation((window) =>
      window === main ? 'acrylic' : 'none'
    )

    try {
      // 普通菜单使用调用方宿主，托盘菜单使用主窗口并重建材质不同的根窗口。
      const hosted = await openPositionedMenu()
      expect(attachHostWindowAppearance).toHaveBeenCalledWith(
        hosted.root,
        expect.objectContaining({ referenceWindow: host })
      )

      const tray = await openPositionedMenu(null)
      await expect(hosted.result).resolves.toBeNull()
      expect(hosted.root.isDestroyed()).toBe(true)
      expect(attachHostWindowAppearance).toHaveBeenCalledWith(
        tray.root,
        expect.objectContaining({ referenceWindow: main })
      )
      manager.cleanup()
      await expect(tray.result).resolves.toBeNull()
    } finally {
      vi.mocked(windowManager.getMainWindow).mockReturnValue(null)
      main.destroy()
    }
  })

  it.each([
    { scenario: '复用预热的亚克力根窗口', warmup: 'acrylic', sleeping: false },
    { scenario: '直接创建亚克力根窗口', warmup: null, sleeping: false },
    { scenario: '主窗口休眠时保留亚克力根窗口', warmup: 'acrylic', sleeping: true },
    { scenario: '主窗口休眠时替换实色根窗口', warmup: 'none', sleeping: true }
  ])('悬浮球菜单$scenario', async ({ warmup, sleeping }) => {
    const main = new BrowserWindow({ show: false })
    const referenceWindow = sleeping ? null : main
    const materials = new Map<BrowserWindow, 'acrylic' | 'none'>([[main, 'acrylic']])
    const attach = vi.mocked(attachHostWindowAppearance)
    vi.mocked(isWindows11).mockReturnValue(true)
    vi.mocked(windowManager.getMainWindow).mockReturnValue(referenceWindow)
    vi.mocked(host.isFocusable).mockReturnValue(false)
    vi.mocked(getHostWindowMaterial).mockImplementation((window) =>
      window ? (materials.get(window) ?? 'none') : 'none'
    )
    attach.mockImplementation((window, options) => {
      const reference = options?.referenceWindow
      materials.set(window, reference ? getHostWindowMaterial(reference) : 'acrylic')
    })

    try {
      // 实色预热模拟先前为普通窗口准备的根浮层。
      if (warmup) manager.warmup(warmup === 'acrylic' ? main : host)
      const prewarmed = warmup ? BrowserWindow.getAllWindows()[0] : undefined
      const submenu = [{ id: 'child', label: '子项' }]
      const result = manager.showMenu(
        host.webContents,
        [{ id: 'parent', label: '父项', submenu }],
        undefined,
        referenceWindow
      )
      await vi.advanceTimersByTimeAsync(0)
      const root = BrowserWindow.getAllWindows()[0]
      const request: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]
      expect(request.material).toBe('acrylic')
      if (warmup === 'acrylic') {
        expect(root).toBe(prewarmed)
        expect(root.loadFile).toHaveBeenCalledTimes(1)
      } else {
        expect(root).not.toBe(prewarmed)
        if (prewarmed) expect(prewarmed.isDestroyed()).toBe(true)
        expect(attach).toHaveBeenCalledWith(root, expect.objectContaining({ referenceWindow }))
      }

      // 子菜单从同一材质来源创建，根菜单仍由悬浮球宿主管理。
      ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...request, ...size })
      ipcMain.emit(
        'context-menu:open-submenu',
        { sender: root.webContents },
        {
          ...request,
          depth: 1,
          items: submenu,
          parentIndex: 0,
          parentRowRect: { top: 8, bottom: 30, height: 22 }
        }
      )
      await vi.advanceTimersByTimeAsync(0)
      const child = BrowserWindow.getAllWindows()[0]
      const childRequest: ContextMenuOpen = vi.mocked(child.webContents.send).mock.calls.at(-1)?.[1]
      expect(child).not.toBe(root)
      expect(childRequest.material).toBe('acrylic')
      expect(attach).toHaveBeenCalledWith(child, expect.objectContaining({ referenceWindow }))
      ipcMain.emit(
        'context-menu:ready',
        { sender: child.webContents },
        { ...childRequest, ...size }
      )
      expect(root.isVisible()).toBe(true)
      expect(child.isVisible()).toBe(true)

      // 只有悬浮球宿主的隐藏事件会结束这次菜单会话。
      main.emit('hide')
      expect(manager.isOpen()).toBe(true)
      host.hide()
      await expect(result).resolves.toBeNull()
      expect(manager.isOpen()).toBe(false)
      expect(root.isVisible()).toBe(false)
      expect(child.isVisible()).toBe(false)
      expect(root.isDestroyed()).toBe(false)
      expect(host.webContents.listenerCount('input-event')).toBe(0)
      expect(host.listenerCount('hide')).toBe(0)
    } finally {
      manager.cleanup()
      attach.mockReset()
      vi.mocked(isWindows11).mockReturnValue(false)
      vi.mocked(windowManager.getMainWindow).mockReturnValue(null)
      main.destroy()
    }
  })

  it('只允许菜单调用方立即关闭，关闭时保留当前焦点', async () => {
    const other = new BrowserWindow()
    try {
      const { root, result } = await openPositionedMenu()
      expect(manager.closeMenu(other.webContents)).toBe(false)
      expect(root.isVisible()).toBe(true)
      expect(manager.closeMenu(host.webContents)).toBe(true)
      await expect(result).resolves.toBeNull()
      expect(manager.closeMenu(host.webContents)).toBe(false)
      expect(root.isVisible()).toBe(false)
      expect(root.setIgnoreMouseEvents).not.toHaveBeenCalled()
      expect(host.focus).not.toHaveBeenCalled()
      expect(host.listenerCount('move')).toBe(0)
      expect(host.listenerCount('resize')).toBe(0)
    } finally {
      other.destroy()
    }
  })

  it('迟到的取消和测量结果不会影响同一页面的下一次右键', async () => {
    const items = [{ id: 'item', label: '条目' }]
    const first = manager.showMenu(host.webContents, items, { callerRequestId: 1 })
    await vi.advanceTimersByTimeAsync(0)
    const root = BrowserWindow.getAllWindows()[0]
    const oldOpen = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]

    // 本地按下已取消第一轮，后续 IPC 仍可能补发同一轮的关闭。
    host.webContents.emit('input-event', {}, { type: 'mouseDown' })
    await expect(first).resolves.toBeNull()
    const second = manager.showMenu(host.webContents, items, { callerRequestId: 2 })
    await vi.advanceTimersByTimeAsync(0)
    const newOpen = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]
    expect(manager.closeMenu(host.webContents, 1)).toBe(false)
    ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...oldOpen, ...size })
    expect(root.show).not.toHaveBeenCalled()
    ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...newOpen, ...size })
    expect(root.isVisible()).toBe(true)
    expect(manager.closeMenu(host.webContents, 2)).toBe(true)
    await expect(second).resolves.toBeNull()
  })

  it('托盘菜单等待测量时忽略触发按下，后续窗外按下会取消打开', async () => {
    const result = manager.showMenu(null, [{ id: 'item', label: '条目' }], { x: 90, y: 90 })
    await vi.advanceTimersByTimeAsync(0)
    const root = BrowserWindow.getAllWindows()[0]
    const request = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]

    // 测试屏幕缩放为 200%，原生坐标 (180, 180) 对应菜单触发点。
    mouseHook.emit('mousedown', { x: 180, y: 180 })
    expect(manager.isOpen()).toBe(true)
    mouseHook.emit('mousedown', { x: 20, y: 20 })
    await expect(result).resolves.toBeNull()
    ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...request, ...size })
    expect(root.isVisible()).toBe(false)
  })

  it('嵌入插件滚动关闭菜单时立即隐藏且不交还焦点', async () => {
    const pluginView = new WebContentsView()
    Object.defineProperty(host.contentView, 'children', { value: [pluginView] })
    const result = manager.showMenu(pluginView.webContents, [{ id: 'item', label: '条目' }])
    await vi.advanceTimersByTimeAsync(0)
    const root = BrowserWindow.getAllWindows()[0]
    const request: ContextMenuOpen = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]
    ipcMain.emit('context-menu:ready', { sender: root.webContents }, { ...request, ...size })
    expect(root.isVisible()).toBe(true)

    // 模拟嵌入插件在滚动时通过自己的 WebContents 关闭菜单。
    expect(manager.closeMenu(pluginView.webContents)).toBe(true)
    expect(root.isVisible()).toBe(false)
    expect(host.focus).not.toHaveBeenCalled()
    expect(pluginView.webContents.focus).not.toHaveBeenCalled()
    expect(root.setIgnoreMouseEvents).not.toHaveBeenCalled()
    await expect(result).resolves.toBeNull()
  })

  it.each([
    { platformName: 'Windows', isWindows: true, isLinux: false, reason: 'escape' },
    { platformName: 'macOS', isWindows: false, isLinux: false, reason: 'confirm' },
    { platformName: 'Linux', isWindows: false, isLinux: true, reason: 'blur' }
  ] as const)(
    '$platformName 组件浮层在最终位置显示，$reason 时同步隐藏并延后重置',
    async ({ isWindows, isLinux, reason }) => {
      platform.isWindows = isWindows
      platform.isLinux = isLinux
      const { root, sessionId } = await openPositionedPopover('popover')

      expect(root.getBounds()).toEqual({ x: 20, y: 164, ...size })
      expect(root.setBounds).toHaveBeenCalledBefore(root.show)
      expect(root.show).toHaveBeenCalledOnce()
      expect(root.isVisible()).toBe(true)

      // 直接隐藏并结算会话，只有确认或 Escape 才将焦点交还宿主。
      ipcMain.emit(
        'floating-popover:window-close',
        { sender: root.webContents },
        { sessionId, reason }
      )
      expect(root.hide).toHaveBeenCalledOnce()
      expect(root.isVisible()).toBe(false)
      if (reason === 'blur') {
        expect(host.focus).not.toHaveBeenCalled()
      } else {
        expect(host.focus).toHaveBeenCalledOnce()
        expect(root.hide).toHaveBeenCalledBefore(host.focus)
      }
      expect(host.webContents.send).toHaveBeenLastCalledWith('floating-popover:event', {
        sessionId: 'popover',
        type: 'closed',
        reason
      })
      expect(manager.isOpen()).toBe(false)
      expect(host.listenerCount('hide')).toBe(0)
      expect(host.listenerCount('move')).toBe(0)
      expect(host.listenerCount('resize')).toBe(0)

      // 在等待系统隐藏过渡期间保留内容，直到重置计时器到期。
      await vi.advanceTimersByTimeAsync(WINDOW_RESET_DELAY_MS - 1)
      expect(root.webContents.send).not.toHaveBeenCalledWith('floating-popover:reset', sessionId)
      await vi.advanceTimersByTimeAsync(1)
      expect(root.webContents.send).toHaveBeenLastCalledWith('floating-popover:reset', sessionId)
      expect(root.getBounds()).toEqual({ x: 20, y: 164, ...size })
      expect(root.setPosition).not.toHaveBeenCalled()
      expect(root.setOpacity).not.toHaveBeenCalled()
      expect(root.setIgnoreMouseEvents).not.toHaveBeenCalled()
      expect(NativeWindowManager.hideNativeWindowForScreenshot).not.toHaveBeenCalled()
    }
  )

  it.each(['选择', 'Escape', '失焦', '菜单外按下'] as const)(
    'Windows 亚克力菜单直接显示在最终位置，%s时同步隐藏所有层级',
    async (reason) => {
      vi.mocked(getHostWindowMaterial).mockReturnValue('acrylic')
      const { root, request, result } = await openPositionedMenu()
      const identity = { requestId: request.requestId, depth: 0, levelId: request.levelId }
      expect(root.webContents.send).toHaveBeenLastCalledWith('context-menu:positioned', {
        ...identity,
        focusFirst: false
      })
      expect(root.isVisible()).toBe(true)
      expect(root.setBounds).toHaveBeenLastCalledWith({ x: 460, y: 310, ...size })
      expect(root.getBounds()).toEqual({ x: 460, y: 310, ...size })
      expect(root.setBounds).toHaveBeenCalledBefore(root.show)
      expect(root.show).toHaveBeenCalledOnce()

      // 按根菜单的最终边界定位悬停打开的子菜单。
      ipcMain.emit(
        'context-menu:open-submenu',
        { sender: root.webContents },
        {
          ...identity,
          depth: 1,
          items: [{ id: 'child', label: '子条目' }],
          parentIndex: 0,
          parentRowRect: { top: 8, bottom: 30, height: 22 },
          focusFirst: false
        }
      )
      await vi.advanceTimersByTimeAsync(0)
      const child = BrowserWindow.getAllWindows()[0]
      const childOpen: ContextMenuOpen = vi.mocked(child.webContents.send).mock.calls.at(-1)?.[1]
      const childIdentity = { ...identity, depth: 1, levelId: childOpen.levelId }
      ipcMain.emit(
        'context-menu:ready',
        { sender: child.webContents },
        { ...childIdentity, ...size }
      )
      expect(child.webContents.send).toHaveBeenLastCalledWith('context-menu:positioned', {
        ...childIdentity,
        focusFirst: false
      })
      expect(child.setBounds).toHaveBeenCalledBefore(child.showInactive)
      expect(child.showInactive).toHaveBeenCalledOnce()
      expect(child.show).not.toHaveBeenCalled()
      expect(child.isVisible()).toBe(true)
      expect(child.setBounds).toHaveBeenLastCalledWith({ x: 336, y: 314, ...size })
      expect(child.getBounds()).toEqual({ x: 336, y: 314, ...size })

      if (reason === '菜单外按下') {
        // 先命中父、子菜单，再点击两窗之间的间隙，全程不发出 blur。
        vi.mocked(host.getBounds).mockReturnValue({ x: 460, y: 300, width: 140, height: 100 })
        mouseHook.emit('mousedown', { x: 920, y: 620 })
        mouseHook.emit('mousedown', { x: 910, y: 630 })
        expect(root.isVisible()).toBe(true)
        expect(child.isVisible()).toBe(true)
        windowManager.recheckBlurHideAfterFloatingOverlay.mockClear()
        const release = windowManager.acquireBlurHideSuppression.mock.results.at(-1)!.value
        mouseHook.emit('mousedown', { x: 912, y: 630 })
        expect(release).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(50)
        expect(release).toHaveBeenCalledOnce()
        expect(windowManager.recheckBlurHideAfterFloatingOverlay).toHaveBeenCalledOnce()
      } else if (reason === '失焦') {
        // 等待失焦宽限期结束，给父子菜单间的焦点切换留出时间。
        vi.mocked(root.isFocused).mockReturnValue(false)
        root.emit('blur')
        await vi.advanceTimersByTimeAsync(30)
      } else if (reason === 'Escape') {
        ipcMain.emit(
          'context-menu:close',
          { sender: child.webContents },
          {
            ...childIdentity,
            all: true,
            refocusCaller: true
          }
        )
      } else {
        ipcMain.emit(
          'context-menu:select',
          { sender: child.webContents },
          {
            ...childIdentity,
            id: 'child'
          }
        )
      }

      expect(root.isVisible()).toBe(false)
      expect(child.isVisible()).toBe(false)
      expect(root.hide).toHaveBeenCalledOnce()
      expect(child.hide).toHaveBeenCalledOnce()
      expect(NativeWindowManager.hideNativeWindowForScreenshot).not.toHaveBeenCalled()
      if (reason === '失焦' || reason === '菜单外按下') {
        expect(host.focus).not.toHaveBeenCalled()
      } else {
        expect(host.focus).toHaveBeenCalledOnce()
        expect(root.hide).toHaveBeenCalledBefore(host.focus)
        expect(child.hide).toHaveBeenCalledBefore(host.focus)
      }
      for (const win of [root, child]) {
        expect(win.setIgnoreMouseEvents).not.toHaveBeenCalled()
        expect(win.setPosition).not.toHaveBeenCalled()
        expect(win.setOpacity).not.toHaveBeenCalled()
      }
      expect(host.listenerCount('move')).toBe(0)
      expect(host.listenerCount('resize')).toBe(0)
      await expect(result).resolves.toBe(reason === '选择' ? 'child' : null)
    }
  )

  it('在重置计时器到期前复用根窗口时取消旧会话的重置', async () => {
    const { root, sessionId } = await openPositionedPopover('before-menu')
    ipcMain.emit(
      'floating-popover:window-close',
      { sender: root.webContents },
      { sessionId, reason: 'escape' }
    )
    expect(root.hide).toHaveBeenCalledOnce()
    expect(root.isVisible()).toBe(false)
    expect(vi.getTimerCount()).toBe(1)

    const replacement = await openPositionedMenu()
    expect(replacement.root).toBe(root)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(WINDOW_RESET_DELAY_MS)
    expect(root.isVisible()).toBe(true)
    expect(root.hide).toHaveBeenCalledOnce()
    expect(root.getBounds()).toEqual({ x: 460, y: 310, ...size })
    expect(root.webContents.send).not.toHaveBeenCalledWith('floating-popover:reset', sessionId)
    expect(manager.closeMenu(host.webContents)).toBe(true)
    await expect(replacement.result).resolves.toBeNull()
  })

  it('宿主隐藏时同步关闭活动菜单，重新显示宿主后可以复用根窗口', async () => {
    const { root, result } = await openPositionedMenu()
    host.hide()
    expect(root.isVisible()).toBe(false)
    expect(root.hide).toHaveBeenCalledOnce()
    expect(host.focus).not.toHaveBeenCalled()
    expect(host.listenerCount('hide')).toBe(0)
    await expect(result).resolves.toBeNull()

    host.show()
    const next = await openPositionedPopover('after-menu')
    expect(next.root).toBe(root)
    await vi.advanceTimersByTimeAsync(WINDOW_RESET_DELAY_MS)
    expect(root.isVisible()).toBe(true)
    expect(root.webContents.send).not.toHaveBeenCalledWith('context-menu:reset')
  })
})

describe.each(['菜单', '组件浮层'] as const)('%s 的宿主保护', (kind) => {
  const acquire = vi.mocked(windowManager.acquireBlurHideSuppression)
  let host: BrowserWindow
  let pluginView: WebContentsView
  let menuResult: Promise<string | null> | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    acquire.mockClear()
    windowManager.recheckBlurHideAfterFloatingOverlay.mockClear()
    host = new BrowserWindow()
    host.focus()
    pluginView = new WebContentsView()
    Object.defineProperty(host.contentView, 'children', { value: [pluginView], writable: true })
  })

  afterEach(() => {
    manager.cleanup()
    host.destroy()
    platform.isMacOS = false
    platform.isLinux = true
    menuResult = undefined
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  /**
   * 打开由嵌入视图发起的浮层，等待主进程发布就绪请求。
   * @param caller 发起请求的插件 WebContents。
   * @returns 用于模拟渲染进程就绪的窗口和消息。
   */
  async function openOverlay(caller: WebContents): Promise<{
    root: BrowserWindow
    readyChannel: string
    readyMessage: ContextMenuOpen | FloatingPopoverWindowOpen
  }> {
    if (kind === '菜单') {
      menuResult = manager.showMenu(caller, [{ id: 'item', label: '条目' }])
    } else {
      expect(manager.openPopover(caller, pluginPopoverRequest)).toBe(true)
    }
    await vi.advanceTimersByTimeAsync(0)
    // 浮层完成加载，仍等待渲染进程发回面板测量结果。
    const root = BrowserWindow.getAllWindows()[0]
    const readyChannel = kind === '菜单' ? 'context-menu:ready' : 'floating-popover:ready'
    const readyMessage = vi.mocked(root.webContents.send).mock.calls.at(-1)?.[1]
    return { root, readyChannel, readyMessage }
  }

  it('拒绝从缓存中的插件打开浮层', async () => {
    host.contentView.children.length = 0
    if (kind === '菜单') {
      await expect(
        manager.showMenu(pluginView.webContents, [{ id: 'item', label: '条目' }])
      ).resolves.toBeNull()
    } else {
      expect(manager.openPopover(pluginView.webContents, pluginPopoverRequest)).toBe(false)
    }
    expect(manager.isOpen()).toBe(false)
    expect(acquire).not.toHaveBeenCalled()
  })

  it.each(['移除插件', '迁移插件', '关闭插件浮层', '宿主失焦', '宿主失焦事件延迟'] as const)(
    '等待就绪时%s会取消打开',
    async (reason) => {
      const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
      const replacementHost = new BrowserWindow()
      try {
        expect(acquire).not.toHaveBeenCalled()
        if (reason === '移除插件' || reason === '迁移插件') {
          host.contentView.children.length = 0
          if (reason === '迁移插件') {
            Object.defineProperty(replacementHost.contentView, 'children', { value: [pluginView] })
          }
        } else if (reason === '关闭插件浮层') {
          manager.closeForWebContents(pluginView.webContents)
          expect(manager.isOpen()).toBe(false)
        } else {
          replacementHost.focus()
          if (reason === '宿主失焦') {
            host.emit('blur')
            expect(manager.isOpen()).toBe(false)
          }
        }

        // 即使复用页面随后发回已取消的请求，也不能显示或夺走焦点。
        ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
        expect(manager.isOpen()).toBe(false)
        if (menuResult) await expect(menuResult).resolves.toBeNull()
        expect(host.listenerCount('blur')).toBe(0)
        expect(root.show).not.toHaveBeenCalled()
        expect(root.focus).not.toHaveBeenCalled()
        expect(acquire).not.toHaveBeenCalled()
      } finally {
        replacementHost.destroy()
      }
    }
  )

  it('交接焦点前启用保护，交接后可按调用方立即关闭', async () => {
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    expect(manager.isSuppressingBlurForHost(host)).toBe(false)
    expect(acquire).not.toHaveBeenCalled()
    expect(host.listenerCount('blur')).toBe(1)
    vi.mocked(root.focus).mockImplementationOnce(() => {
      expect(acquire).toHaveBeenCalledOnce()
      expect(manager.isSuppressingBlurForHost(host)).toBe(true)
      expect(manager.isSuppressingBlurForHost(root)).toBe(false)
      host.emit('blur')
      host.emit('focus')
      host.webContents.emit('input-event', {}, { type: 'mouseDown' })
    })

    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(root.show).toHaveBeenCalledOnce()
    expect(root.focus).toHaveBeenCalledOnce()
    expect(host.listenerCount('blur')).toBe(0)
    expect(manager.isOpen()).toBe(true)

    manager.closeForWebContents(pluginView.webContents)
    expect(manager.isOpen()).toBe(false)
    expect(manager.isSuppressingBlurForHost(host)).toBe(false)
    expect(root.hide).toHaveBeenCalledOnce()
    if (menuResult) await expect(menuResult).resolves.toBeNull()
  })

  it.each(['E2E', '未授权'] as const)('macOS %s 时跳过全局钩子并保留关闭途径', async (mode) => {
    platform.isMacOS = true
    platform.isLinux = false
    vi.stubEnv('ZTOOLS_E2E', mode === 'E2E' ? '1' : undefined)
    isTrustedAccessibilityClient.mockClear()
    if (mode === '未授权') isTrustedAccessibilityClient.mockReturnValueOnce(false)
    mouseHook.start.mockClear()
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(root.isVisible()).toBe(true)
    expect(mouseHook.start).not.toHaveBeenCalled()
    expect(mouseHook.listenerCount('mousedown')).toBe(mode === 'E2E' ? 1 : 0)

    // E2E 可回放窗外点击，未授权时仍能通过浮层失焦结束会话。
    if (mode === 'E2E') {
      expect(isTrustedAccessibilityClient).not.toHaveBeenCalled()
      mouseHook.emit('mousedown', { x: -100, y: -100 })
    } else {
      expect(isTrustedAccessibilityClient).toHaveBeenCalledExactlyOnceWith(false)
      vi.mocked(root.isFocused).mockReturnValue(false)
      root.emit('blur')
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(mouseHook.listenerCount('mousedown')).toBe(0)
    expect(manager.isOpen()).toBe(false)
    expect(root.isVisible()).toBe(false)
    if (menuResult) await expect(menuResult).resolves.toBeNull()
  })

  it.each(['宿主内', '宿主外'] as const)('macOS 不可聚焦宿主在%s按下时关闭浮层', async (area) => {
    platform.isMacOS = true
    platform.isLinux = false
    vi.mocked(host.isFocusable).mockReturnValue(false)
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    expect(mouseHook.listenerCount('mousedown')).toBe(kind === '菜单' ? 1 : 0)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(mouseHook.listenerCount('mousedown')).toBe(1)
    mouseHook.emit('mousedown', root.getBounds())
    expect(root.isVisible()).toBe(true)

    // 新挂载的嵌入页面与原生拖拽区均不依赖宿主焦点或页面输入通知。
    host.contentView.children.push(new WebContentsView())
    mouseHook.emit('mousedown', { x: area === '宿主内' ? 30 : 600, y: 40 })
    expect(root.isVisible()).toBe(false)
    expect(mouseHook.listenerCount('mousedown')).toBe(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(windowManager.recheckBlurHideAfterFloatingOverlay).toHaveBeenCalledTimes(
      area === '宿主外' ? 1 : 0
    )
  })

  it('macOS 复用窗口后忽略旧监听，退出时释放全局按下监听', async () => {
    platform.isMacOS = true
    platform.isLinux = false
    const first = await openOverlay(pluginView.webContents)
    ipcMain.emit(
      first.readyChannel,
      { sender: first.root.webContents },
      { ...first.readyMessage, ...size }
    )
    const [staleListener] = mouseHook.listeners('mousedown')
    manager.closeForWebContents(pluginView.webContents)

    // 模拟前一次会话已进入派发队列的全局事件。
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    staleListener({ x: -1, y: -1 })
    expect(root.isVisible()).toBe(true)
    manager.cleanup()
    expect(mouseHook.listenerCount('mousedown')).toBe(0)
  })

  it('定位前忽略原始点击的全局按下、页面松开和宿主焦点事件', async () => {
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    expect(host.listenerCount('focus')).toBe(0)

    // 全局钩子可能迟到，页面中打开浮层的那次按下已经先于打开请求派发。
    mouseHook.emit('mousedown', { x: 90, y: 90 })
    for (const contents of [host.webContents, pluginView.webContents]) {
      contents.emit('input-event', {}, { type: 'mouseUp' })
    }
    host.emit('focus')
    expect(manager.isOpen()).toBe(true)
    expect(root.isVisible()).toBe(false)

    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(root.isVisible()).toBe(true)
  })

  it.each(['宿主', '调用方'])('测量期间%s的下一次按下只取消菜单', async (source) => {
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    const contents = source === '宿主' ? host.webContents : pluginView.webContents
    contents.emit('input-event', {}, { type: 'mouseDown' })
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(root.isVisible()).toBe(kind === '组件浮层')
    if (menuResult) {
      await expect(menuResult).resolves.toBeNull()
      expect(mouseHook.listenerCount('mousedown')).toBe(0)
    }
  })

  it.each(['宿主页面', '调用方', '嵌入的同级视图', '宿主焦点'] as const)(
    '%s 收到交互时，无需浮层失焦即可关闭并清理监听',
    async (source) => {
      const container = new WebContentsView()
      const sibling = new WebContentsView()
      container.addChildView(sibling)
      Object.defineProperty(host.contentView, 'children', { value: [pluginView, container] })
      const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
      ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
      vi.mocked(host.focus).mockClear()
      expect(root.isVisible()).toBe(true)
      expect(host.isFocused()).toBe(false)
      expect(host.listenerCount('focus')).toBe(1)

      // 模拟 NSPanel 未派发浮层 blur 的宿主交互。
      if (source === '宿主焦点') {
        host.focus()
        vi.mocked(host.focus).mockClear()
        host.emit('focus')
      } else {
        const contents = {
          宿主页面: host.webContents,
          调用方: pluginView.webContents,
          嵌入的同级视图: sibling.webContents
        }[source]
        contents.emit('input-event', {}, { type: 'mouseDown' })
      }

      expect(manager.isOpen()).toBe(false)
      expect(root.isVisible()).toBe(false)
      expect(host.focus).not.toHaveBeenCalled()
      expect(host.listenerCount('focus')).toBe(0)
      for (const view of [host, pluginView, container, sibling]) {
        expect(view.webContents.listenerCount('input-event')).toBe(0)
      }
      if (menuResult) {
        await expect(menuResult).resolves.toBeNull()
      } else {
        expect(pluginView.webContents.send).toHaveBeenCalledWith('floating-popover:event', {
          sessionId: pluginPopoverRequest.sessionId,
          type: 'closed',
          reason: 'blur'
        })
      }
      await vi.advanceTimersByTimeAsync(50)
      expect(windowManager.recheckBlurHideAfterFloatingOverlay).not.toHaveBeenCalled()
    }
  )

  it('清理宿主交互监听时跳过已销毁的同级视图', async () => {
    const sibling = new WebContentsView()
    host.contentView.children.push(sibling)
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(sibling.webContents.listenerCount('input-event')).toBe(1)

    // 同级视图已销毁，关闭会话只需清理其他仍存活的页面。
    vi.mocked(sibling.webContents.isDestroyed).mockReturnValue(true)
    const remove = vi.spyOn(sibling.webContents, 'removeListener')
    manager.closeForWebContents(pluginView.webContents)
    expect(remove).not.toHaveBeenCalled()
    expect(host.webContents.listenerCount('input-event')).toBe(0)
  })

  it.each(['宿主', '浮层', '调用方'] as const)('%s 销毁时清理宿主交互监听', async (target) => {
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(host.listenerCount('focus')).toBe(1)

    // 覆盖窗口和调用页面先于会话终止的清理路径。
    if (target === '调用方') pluginView.webContents.emit('destroyed')
    else (target === '宿主' ? host : root).destroy()

    expect(manager.isOpen()).toBe(false)
    expect(host.listenerCount('focus')).toBe(0)
    for (const contents of [host.webContents, pluginView.webContents]) {
      expect(contents.listenerCount('input-event')).toBe(0)
    }
    if (menuResult) await expect(menuResult).resolves.toBeNull()
  })

  it.each(['move', 'resize'] as const)('宿主 %s 时立即隐藏浮层并清理监听', async (event) => {
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    vi.mocked(host.focus).mockClear()

    expect(host.listenerCount('move')).toBe(1)
    expect(host.listenerCount('resize')).toBe(1)
    host.emit(event)

    expect(manager.isOpen()).toBe(false)
    expect(root.isVisible()).toBe(false)
    expect(root.setIgnoreMouseEvents).not.toHaveBeenCalled()
    expect(host.focus).not.toHaveBeenCalled()
    expect(host.listenerCount('move')).toBe(0)
    expect(host.listenerCount('resize')).toBe(0)
    if (menuResult) {
      await expect(menuResult).resolves.toBeNull()
    } else {
      expect(pluginView.webContents.send).toHaveBeenCalledWith('floating-popover:event', {
        sessionId: pluginPopoverRequest.sessionId,
        type: 'closed',
        reason: 'host-moved'
      })
    }
  })

  it.each([
    ['插件', 'mouseWheel'],
    ['插件', 'gestureScrollBegin'],
    ['宿主', 'mouseWheel'],
    ['宿主', 'gestureScrollBegin'],
    ['插件', 'touchScrollStarted'],
    ['宿主', 'touchScrollStarted']
  ])('%s 收到 %s 时立即隐藏浮层并清理监听', async (source, type) => {
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    vi.mocked(host.focus).mockClear()
    expect(root.isVisible()).toBe(true)

    // 模拟滚动到达插件视图或宿主窗口的页面。
    const contents = source === '插件' ? pluginView.webContents : host.webContents
    contents.emit('input-event', {}, { type })

    expect(manager.isOpen()).toBe(false)
    expect(root.isVisible()).toBe(false)
    expect(host.focus).not.toHaveBeenCalled()
    expect(root.setIgnoreMouseEvents).not.toHaveBeenCalled()
    for (const target of [pluginView.webContents, host.webContents]) {
      expect(target.listenerCount('input-event')).toBe(0)
      expect(target.listenerCount('did-start-navigation')).toBe(0)
      expect(target.listenerCount('did-navigate-in-page')).toBe(0)
    }
    if (menuResult) {
      await expect(menuResult).resolves.toBeNull()
    } else {
      expect(pluginView.webContents.send).toHaveBeenCalledWith('floating-popover:event', {
        sessionId: pluginPopoverRequest.sessionId,
        type: 'closed',
        reason: 'host-moved'
      })
    }
  })

  it('宿主鼠标移动和浮层内点击、滚动时保持浮层打开', async () => {
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })

    // 鼠标移动及上一次平滑滚动余波不改变锚点，浮层内的输入用于操作浮层。
    for (const type of ['mouseMove', 'gestureScrollUpdate']) {
      pluginView.webContents.emit('input-event', {}, { type })
      expect(manager.isOpen()).toBe(true)
      expect(root.isVisible()).toBe(true)
    }
    root.webContents.emit('input-event', {}, { type: 'mouseDown' })
    root.webContents.emit('input-event', {}, { type: 'mouseWheel' })
    expect(manager.isOpen()).toBe(true)
    expect(root.isVisible()).toBe(true)
  })

  it.each(['did-start-navigation', 'did-navigate-in-page'] as const)(
    '调用方收到 %s 时立即隐藏浮层并清理监听',
    async (event) => {
      const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
      ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
      expect(root.isVisible()).toBe(true)

      // 导航会使当前调用方提供的锚点失效。
      pluginView.webContents.emit(event, {})

      expect(manager.isOpen()).toBe(false)
      expect(root.isVisible()).toBe(false)
      for (const target of [pluginView.webContents, host.webContents]) {
        expect(target.listenerCount('input-event')).toBe(0)
        expect(target.listenerCount('did-start-navigation')).toBe(0)
        expect(target.listenerCount('did-navigate-in-page')).toBe(0)
      }
    }
  )

  it('调用方与宿主共用页面时只注册一次滚动监听', async () => {
    const { root, readyChannel, readyMessage } = await openOverlay(host.webContents)
    expect(host.webContents.listenerCount('input-event')).toBe(1)
    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(host.webContents.listenerCount('input-event')).toBe(2)
    host.webContents.emit('input-event', {}, { type: 'mouseWheel' })

    expect(root.isVisible()).toBe(false)
    expect(host.webContents.listenerCount('input-event')).toBe(0)
  })

  it('不可聚焦的可见宿主可以打开浮层', async () => {
    vi.mocked(host.isFocusable).mockReturnValue(false)
    vi.mocked(host.isFocused).mockReturnValue(false)
    const { root, readyChannel, readyMessage } = await openOverlay(pluginView.webContents)
    expect(host.listenerCount('blur')).toBe(0)

    ipcMain.emit(readyChannel, { sender: root.webContents }, { ...readyMessage, ...size })
    expect(root.show).toHaveBeenCalledOnce()
    expect(root.focus).toHaveBeenCalledOnce()
  })
})
