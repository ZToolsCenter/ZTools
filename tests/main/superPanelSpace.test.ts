import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  windows: [] as any[],
  ipc: new Map<string, () => void>(),
  input: new Map<string, (event: any) => void>(),
  acquire: vi.fn(() => true),
  release: vi.fn(),
  mask: vi.fn<(hwnd: Buffer, masked: boolean) => boolean>(() => true),
  material: vi.fn(() => 'none'),
  copy: vi.fn(),
  capture: vi.fn(),
  query: vi.fn(async () => ({ panelResults: [] })),
  releaseSearch: vi.fn(),
  prepare: vi.fn(),
  isSuppressingBlurForHost: vi.fn(() => false),
  platform: { isMacOS: true, isLinux: false, isWindows: false },
  applyBlur: vi.fn(),
  clearBlur: vi.fn(),
  recordShow: vi.fn(),
  recordHide: vi.fn()
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false },
  platform: mocks.platform
}))
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(function () {
    const handlers = new Map<string, (...args: any[]) => void>()
    let visible = false
    const win = {
      webContents: Object.assign(new EventEmitter(), {
        isLoading: vi.fn(() => false),
        executeJavaScript: vi.fn().mockResolvedValue(undefined),
        send: vi.fn()
      }),
      on: vi.fn((event, handler) => handlers.set(event, handler)),
      once: vi.fn((event, handler) => handlers.set(event, handler)),
      emit: (event: string) => handlers.get(event)?.(),
      isVisible: vi.fn(() => visible),
      getNativeWindowHandle: () => Buffer.from([1]),
      isFocused: vi.fn(() => false),
      show: vi.fn(() => {
        visible = true
      }),
      showInactive: vi.fn(() => {
        visible = true
        handlers.get('show')?.()
      }),
      focus: vi.fn(),
      hide: vi.fn(() => {
        visible = false
        handlers.get('hide')?.()
      }),
      loadFile: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
      setPosition: vi.fn(),
      setBounds: vi.fn(),
      getBounds: vi.fn(() => ({ x: 100, y: 100, width: 250, height: 400 })),
      isDestroyed: vi.fn(() => false)
    }
    mocks.windows.push(win)
    return win
  }),
  ipcMain: {
    on: vi.fn((channel, handler) => mocks.ipc.set(channel, handler)),
    handle: vi.fn()
  },
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn(), removeListener: vi.fn() },
  screen: {
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    screenToDipPoint: ({ x, y }: Electron.Point) => ({ x: x / 2, y: y / 2 }),
    getDisplayNearestPoint: vi.fn(() => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 }
    }))
  }
}))
vi.mock('../../src/main/utils/macPanelSpace', () => ({ prepareMacPanelForShow: mocks.prepare }))
vi.mock('../../src/main/utils/windowBlur', () => ({
  applyWindowBlurOnShow: mocks.applyBlur,
  clearWindowBlur: mocks.clearBlur,
  handleWindowMoved: vi.fn()
}))
vi.mock('../../src/main/core/screenCapture', () => ({
  recordWindowShow: mocks.recordShow,
  recordWindowHide: mocks.recordHide
}))
vi.mock('../../src/main/utils/appBundlePath', () => ({
  getPreloadPath: () => '/tmp/preload.js',
  getRendererPath: () => '/tmp/super-panel.html'
}))
vi.mock('../../src/main/core/native/index.js', () => ({
  MouseMonitor: { isMonitoring: false, start: vi.fn(), stop: vi.fn() },
  WindowManager: {
    getActiveWindow: () => ({ app: 'Editor' }),
    simulateKeyboardTap: mocks.copy,
    setNativeWindowRevealMask: mocks.mask
  }
}))
vi.mock('../../src/main/utils/windowMaterial', () => ({
  getWindowsHostWindowOptions: () => ({}),
  initializeWindowsHostWindowMaterial: vi.fn(),
  getHostWindowMaterial: mocks.material,
  MACOS_HOST_WINDOW_OPTIONS: {}
}))
vi.mock('../../src/main/core/globalInputManager.js', () => ({
  default: {
    acquire: mocks.acquire,
    on: (_consumer: string, event: string, handler: (event: any) => void) =>
      mocks.input.set(event, handler),
    release: mocks.release
  }
}))
vi.mock('../../src/main/api/shared/database.js', () => ({ default: { dbGet: vi.fn() } }))
vi.mock('../../src/main/core/dndManager.js', () => ({
  default: { shouldIgnoreHotkeys: () => false }
}))
vi.mock('../../src/main/api/renderer/plugins.js', () => ({
  default: { getDisabledPluginSet: () => new Set() }
}))
vi.mock('../../src/main/managers/windowManager.js', () => ({
  default: { getQuitting: () => false }
}))
vi.mock('../../src/main/managers/clipboardManager.js', () => ({
  default: {
    getCurrentWindow: () => null,
    getLastCopiedSequence: () => 10,
    waitForNextCopiedContent: mocks.capture
  }
}))
vi.mock('../../src/main/utils/windowUtils.js', () => ({ isWindows11: () => false }))
vi.mock('../../src/main/core/provider/providerManager.js', () => ({ default: { invoke: vi.fn() } }))
vi.mock('../../src/main/utils/common', () => ({}))
vi.mock('../../src/main/core/commands/runtime', () => ({
  registerCommandHost: vi.fn(),
  getCommandService: () => ({
    getPanelState: () => [{ name: '固定命令' }],
    query: mocks.query,
    releaseSearch: mocks.releaseSearch,
    cancel: vi.fn()
  })
}))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { isSuppressingBlurForHost: mocks.isSuppressingBlurForHost }
}))

describe('super panel Space summons', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.prepare.mockReset()
    mocks.platform.isMacOS = true
    mocks.platform.isLinux = false
    mocks.platform.isWindows = false
    mocks.windows = []
  })

  describe('Windows 非激活唤起', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      mocks.platform.isMacOS = false
      mocks.platform.isWindows = true
      mocks.ipc.clear()
      mocks.input.clear()
      mocks.release.mockImplementation(() => mocks.input.clear())
      mocks.capture.mockReset()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    /**
     * 注册真实 IPC 处理器，通过模拟的原生回调触发，避免启动系统钩子。
     * @returns 使用单击模式的面板管理器。
     */
    async function setupWindowsPanel(): Promise<any> {
      const { default: manager } = await import('../../src/main/core/superPanelManager')
      manager.init(() => null)
      Object.assign((manager as any).config, { enabled: true, longPressMs: 0 })
      return manager
    }

    it('停用会取消单击预热，再次启用只建立一个隐藏窗口且不触发复制', async () => {
      const manager = await setupWindowsPanel()
      manager.startMonitor()
      manager.updateConfig({ enabled: false })
      await vi.advanceTimersByTimeAsync(700)
      expect(mocks.windows).toHaveLength(0)
      manager.updateConfig({ enabled: true })
      await vi.advanceTimersByTimeAsync(700)
      const win = mocks.windows[0]
      win.emit('ready-to-show')
      mocks.ipc.get('super-panel:ready')!()
      expect(win.isVisible()).toBe(false)
      expect(mocks.copy).not.toHaveBeenCalled()

      // 预热完成后同步提交固定列表和亚克力首帧，不推进时钟也先于模拟复制。
      mocks.material.mockReturnValueOnce('acrylic')
      const reveal = vi.spyOn(manager, 'revealWindowsPanel')
      const capture = Promise.withResolvers<unknown>()
      mocks.capture.mockReturnValueOnce(capture.promise)
      manager.onMouseTrigger({ x: 300, y: 200 })
      expect(win.setBounds).toHaveBeenCalledBefore(win.webContents.send)
      expect(win.webContents.send).toHaveBeenCalledWith('super-panel-data', {
        type: 'pinned-pending',
        commands: [{ name: '固定命令' }],
        windowInfo: { app: 'Editor' }
      })
      expect(win.webContents.send).toHaveBeenCalledBefore(win.showInactive)
      expect(win.showInactive).toHaveBeenCalledBefore(mocks.copy)
      expect(mocks.copy).toHaveBeenCalledBefore(mocks.capture)
      expect(win.showInactive).toHaveBeenCalledOnce()
      capture.resolve(null)
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      expect(win.webContents.send).toHaveBeenLastCalledWith('super-panel-data', {
        type: 'clipboard-settled'
      })
      expect(reveal).toHaveBeenCalledOnce()
      expect(win.webContents.executeJavaScript).toHaveBeenCalledOnce()
      expect(mocks.windows).toHaveLength(1)
      expect(win.showInactive).toHaveBeenCalledOnce()
    })

    it('冷启动无选区时把等待状态合并到首帧，保留完整固定列表', async () => {
      const manager = await setupWindowsPanel()
      mocks.capture.mockResolvedValueOnce({ type: 'text', data: '  ' })
      manager.onMouseTrigger({ x: 100, y: 100 })
      const win = mocks.windows[0]
      await vi.advanceTimersByTimeAsync(180)
      expect(win.webContents.send).not.toHaveBeenCalled()
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send).toHaveBeenCalledOnce()
      expect(win.webContents.send).toHaveBeenCalledWith('super-panel-data', {
        type: 'pinned',
        commands: [{ name: '固定命令' }],
        windowInfo: { app: 'Editor' }
      })
      expect(win.showInactive).toHaveBeenCalledOnce()
      expect(mocks.query).not.toHaveBeenCalled()
    })

    it('连击立即更新位置和等待状态，迟到选区只更新最新会话一次', async () => {
      const manager = await setupWindowsPanel()
      const stale = Promise.withResolvers<unknown>()
      const current = Promise.withResolvers<unknown>()
      mocks.capture.mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise)
      manager.onMouseTrigger({ x: 100, y: 100 })
      const win = mocks.windows[0]
      win.emit('ready-to-show')
      mocks.ipc.get('super-panel:ready')!()
      expect(mocks.copy).toHaveBeenCalledWith('c', 'ctrl')
      expect(mocks.capture).toHaveBeenCalledWith(10, 180)
      expect(win.webContents.executeJavaScript).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.showInactive).toHaveBeenCalledOnce()

      // 第二次点击同步发布新列表，且按目标屏幕工作区夹紧坐标。
      manager.onMouseTrigger({ x: 1400, y: 800 })
      expect(win.setBounds).toHaveBeenLastCalledWith({ x: 1190, y: 500, width: 250, height: 400 })
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      expect(win.webContents.send).toHaveBeenLastCalledWith(
        'super-panel-data',
        expect.objectContaining({ type: 'pinned-pending' })
      )
      expect(win.webContents.send).toHaveBeenCalledBefore(win.showInactive)
      expect(win.showInactive).toHaveBeenCalledOnce()
      expect(win.show).not.toHaveBeenCalled()
      expect(win.focus).not.toHaveBeenCalled()

      // 旧捕获失效，当前捕获在固定列表已发布后仍然有效。
      stale.resolve({ type: 'text', data: 'old' })
      await vi.advanceTimersByTimeAsync(170)
      expect(mocks.query).not.toHaveBeenCalled()
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      current.resolve({ type: 'text', data: 'new' })
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send).toHaveBeenCalledTimes(3)
      expect(win.webContents.send).toHaveBeenLastCalledWith(
        'super-panel-data',
        expect.objectContaining({
          type: 'search',
          clipboardContent: { type: 'text', text: 'new' }
        })
      )
      expect(win.showInactive).toHaveBeenCalledOnce()
    })

    it('无遮罩首帧不等查询，查询完成后只替换内容且不重复显示', async () => {
      const manager = await setupWindowsPanel()
      const capture = Promise.withResolvers<unknown>()
      const query = Promise.withResolvers<{ panelResults: [] }>()
      const frame = Promise.withResolvers<void>()
      mocks.capture.mockReturnValueOnce(capture.promise)
      mocks.query.mockReturnValueOnce(query.promise)
      manager.openAtCursor()
      const win = mocks.windows[0]
      win.webContents.executeJavaScript.mockReturnValueOnce(frame.promise)
      mocks.ipc.get('super-panel:ready')!()
      capture.resolve({ type: 'text', data: 'selection' })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.query).toHaveBeenCalledOnce()
      expect(manager.panelContext.pastedText).toBeNull()

      // 查询已切换请求版本，固定列表绘制完成仍应立即显示。
      frame.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.showInactive).toHaveBeenCalledOnce()
      expect(win.webContents.send).toHaveBeenCalledOnce()
      expect(win.webContents.send.mock.calls[0][1].type).toBe('pinned-pending')
      query.resolve({ panelResults: [] })
      await vi.advanceTimersByTimeAsync(0)
      expect(manager.panelContext.pastedText).toBe('selection')
      expect(win.webContents.send.mock.calls[1][1].type).toBe('search')
      expect(win.showInactive).toHaveBeenCalledOnce()
    })

    it('冷启动查询期间页面就绪可先操作固定列表，聚焦后丢弃查询并释放快照', async () => {
      const manager = await setupWindowsPanel()
      const query = Promise.withResolvers<{ panelResults: [] }>()
      mocks.capture.mockResolvedValueOnce({ type: 'text', data: 'selection' })
      mocks.query.mockReturnValueOnce(query.promise)
      manager.openAtCursor()
      const win = mocks.windows[0]
      await vi.advanceTimersByTimeAsync(0)
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.showInactive).toHaveBeenCalledOnce()
      expect(win.webContents.send.mock.calls[0][1].type).toBe('pinned-pending')
      win.isFocused.mockReturnValue(true)
      win.emit('focus')
      expect(win.webContents.send).toHaveBeenLastCalledWith('super-panel-data', {
        type: 'clipboard-settled'
      })
      manager.onMouseTrigger({ x: 300, y: 200 })
      query.resolve({ panelResults: [] })
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      expect(mocks.copy).toHaveBeenCalledOnce()
      expect(mocks.releaseSearch).toHaveBeenCalledWith('super-panel', 'content', expect.any(Number))
      expect(manager.panelContext.pastedText).toBeNull()
    })

    it('复制、捕获或查询失败只结束当前选区等待，旧异常不打断新会话', async () => {
      const manager = await setupWindowsPanel()
      const stale = Promise.withResolvers<unknown>()
      const current = Promise.withResolvers<unknown>()
      mocks.capture.mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise)
      manager.openAtCursor()
      const win = mocks.windows[0]
      mocks.ipc.get('super-panel:ready')!()
      manager.openAtCursor()
      stale.reject(new Error('旧捕获失败'))
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      current.reject(new Error('捕获失败'))
      await vi.advanceTimersByTimeAsync(0)

      // 模拟复制直接失败时不应等待无关的剪贴板事件。
      mocks.copy.mockReturnValueOnce(false)
      manager.openAtCursor()
      expect(mocks.capture).toHaveBeenCalledTimes(2)
      mocks.capture.mockResolvedValueOnce({ type: 'text', data: 'selection' })
      mocks.query.mockRejectedValueOnce(new Error('查询失败'))
      manager.openAtCursor()
      await vi.advanceTimersByTimeAsync(0)
      const messages: [string, { type: string }][] = win.webContents.send.mock.calls
      expect(messages.map(([, data]) => data.type)).toEqual([
        'pinned-pending',
        'pinned-pending',
        'clipboard-settled',
        'pinned-pending',
        'clipboard-settled',
        'pinned-pending',
        'clipboard-settled'
      ])
      expect(manager.panelContext.pastedText).toBeNull()
      expect(win.showInactive).toHaveBeenCalledOnce()
    })

    it('快捷键冷启动优先交付已有搜索结果，面板聚焦后重复触发只移动且不复制', async () => {
      const manager = await setupWindowsPanel()
      mocks.capture.mockResolvedValueOnce({ type: 'text', data: 'selection' })
      manager.openAtCursor()
      const win = mocks.windows[0]
      const frame = Promise.withResolvers<void>()
      win.webContents.executeJavaScript.mockReturnValueOnce(frame.promise)
      await vi.advanceTimersByTimeAsync(60)
      expect(win.webContents.send).not.toHaveBeenCalled()
      mocks.ipc.get('super-panel:ready')!()
      expect(win.webContents.send).toHaveBeenCalledOnce()
      expect(win.webContents.send.mock.calls[0][1].type).toBe('search')
      expect(win.showInactive).not.toHaveBeenCalled()
      frame.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.showInactive).toHaveBeenCalledOnce()
      expect(win.focus).not.toHaveBeenCalled()

      // 已可见但未聚焦时仍按最新点击移动并捕获前台选区。
      mocks.capture.mockResolvedValueOnce(null)
      manager.onMouseTrigger({ x: 300, y: 200 })
      expect(win.setBounds).toHaveBeenLastCalledWith({ x: 300, y: 200, width: 250, height: 400 })
      expect(manager.panelContext).toEqual({
        searchQuery: '',
        pastedText: null,
        pastedImage: null,
        pastedFiles: null,
        windowInfo: { app: 'Editor' }
      })
      await vi.advanceTimersByTimeAsync(0)
      win.isFocused.mockReturnValue(true)
      manager.onMouseTrigger({ x: 400, y: 300 })
      expect(win.setBounds).toHaveBeenLastCalledWith({ x: 400, y: 300, width: 250, height: 400 })
      expect(mocks.copy).toHaveBeenCalledTimes(2)
      expect(win.showInactive).toHaveBeenCalledOnce()
    })

    it('按 DIP 判断外部点击，跳过触发键与浮层，隐藏后丢弃迟到选区并释放监听', async () => {
      const manager = await setupWindowsPanel()
      const capture = Promise.withResolvers<unknown>()
      mocks.capture.mockReturnValueOnce(capture.promise)
      manager.onMouseTrigger({ x: 100, y: 100 })
      const win = mocks.windows[0]
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(40)
      const down = mocks.input.get('mousedown')!
      down({ button: 1, x: 600, y: 600 })
      down({ button: 3, x: 900, y: 900 })
      mocks.isSuppressingBlurForHost.mockReturnValueOnce(true)
      down({ button: 1, x: 900, y: 900 })
      expect(win.hide).not.toHaveBeenCalled()
      down({ button: 1, x: 900, y: 900 })
      expect(win.hide).toHaveBeenCalledOnce()
      expect(mocks.input.size).toBe(0)
      capture.resolve({ type: 'text', data: 'late' })
      await vi.advanceTimersByTimeAsync(180)
      expect(mocks.query).not.toHaveBeenCalled()
      expect(win.showInactive).toHaveBeenCalledOnce()
    })

    it('亚克力首帧先遮罩再非激活显示，旧回执不会提前揭开新面板', async () => {
      const manager = await setupWindowsPanel()
      mocks.material.mockReturnValueOnce('acrylic').mockReturnValueOnce('acrylic')
      mocks.capture.mockResolvedValue(null)
      manager.onMouseTrigger({ x: 100, y: 100 })
      const win = mocks.windows[0]
      const first = Promise.withResolvers<void>()
      const second = Promise.withResolvers<void>()
      win.webContents.executeJavaScript
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.mask).toHaveBeenCalledBefore(win.showInactive)
      expect(mocks.mask).toHaveBeenCalledWith(win.getNativeWindowHandle(), true)
      expect(win.focus).not.toHaveBeenCalled()

      // 隐藏立即释放，第二次显示由自己的超时保护兜底。
      manager.hideWindow()
      manager.onMouseTrigger({ x: 200, y: 200 })
      await vi.advanceTimersByTimeAsync(0)
      first.resolve()
      await vi.advanceTimersByTimeAsync(1)
      expect(mocks.mask.mock.calls.map((call) => call[1])).toEqual([true, false, true])
      await vi.advanceTimersByTimeAsync(120)
      expect(mocks.mask).toHaveBeenLastCalledWith(win.getNativeWindowHandle(), false)
      second.resolve()
    })

    it('全局监听不可用时聚焦面板，点击外部仍能正常收起', async () => {
      const manager = await setupWindowsPanel()
      mocks.acquire.mockReturnValueOnce(false)
      mocks.capture.mockResolvedValueOnce(null)
      manager.openAtCursor()
      const win = mocks.windows[0]
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.focus).toHaveBeenCalledOnce()
      expect(mocks.input.size).toBe(0)
      win.emit('blur')
      expect(win.hide).toHaveBeenCalledOnce()
    })

    it('服务返回带错误的空结果时保留固定列表及无选区上下文', async () => {
      const manager = await setupWindowsPanel()
      mocks.capture.mockResolvedValueOnce({ type: 'text', data: 'selection' })
      const failed = { panelResults: [], error: '查询失败' }
      mocks.query.mockResolvedValueOnce(failed)
      manager.openAtCursor()
      const win = mocks.windows[0]
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      expect(win.webContents.send).toHaveBeenLastCalledWith('super-panel-data', {
        type: 'clipboard-settled'
      })
      expect(manager.panelContext.pastedText).toBeNull()
    })

    it('长按先展示固定列表，搜索完成前聚焦会保留导航和原命令上下文', async () => {
      const manager = await setupWindowsPanel()
      manager.config.longPressMs = 500
      const capture = Promise.withResolvers<unknown>()
      const query = Promise.withResolvers<{ panelResults: [] }>()
      mocks.capture.mockReturnValueOnce(capture.promise)
      mocks.query.mockReturnValueOnce(query.promise)
      manager.openAtCursor()
      const win = mocks.windows[0]
      await vi.advanceTimersByTimeAsync(32)
      capture.resolve({ type: 'text', data: 'selection' })
      await vi.advanceTimersByTimeAsync(0)
      // 冷启动页面在查询期间才就绪，仍应先收到完整的固定列表。
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send.mock.calls[0][1].type).toBe('pinned-pending')
      expect(manager.panelContext.pastedText).toBeNull()
      win.emit('focus')
      query.resolve({ panelResults: [] })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.releaseSearch).toHaveBeenCalledWith('super-panel', 'content', expect.any(Number))
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      expect(win.webContents.send).toHaveBeenLastCalledWith('super-panel-data', {
        type: 'clipboard-settled'
      })
      expect(manager.panelContext.pastedText).toBeNull()
    })

    it('长按保留原有等待期限，超时后只结束等待而不重复交付列表', async () => {
      const manager = await setupWindowsPanel()
      manager.config.longPressMs = 500
      const capture = Promise.withResolvers<unknown>()
      mocks.capture.mockReturnValueOnce(capture.promise)
      manager.openAtCursor()
      const win = mocks.windows[0]
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(31)
      expect(win.webContents.send).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(win.webContents.send.mock.calls[0][1].type).toBe('pinned-pending')
      expect(win.showInactive).toHaveBeenCalledOnce()
      capture.resolve(null)
      await vi.advanceTimersByTimeAsync(0)
      expect(win.webContents.send).toHaveBeenCalledTimes(2)
      expect(win.webContents.send).toHaveBeenLastCalledWith('super-panel-data', {
        type: 'clipboard-settled'
      })
    })

    it('取消待绘制首帧后不重开，长按再次唤出后仅在未聚焦时由全局 Esc 关闭', async () => {
      const manager = await setupWindowsPanel()
      manager.config.longPressMs = 500
      mocks.capture.mockResolvedValue(null)
      manager.onMouseTrigger({ x: 100, y: 100 })
      const win = mocks.windows[0]
      const frame = Promise.withResolvers<void>()
      win.webContents.executeJavaScript.mockReturnValueOnce(frame.promise)
      mocks.ipc.get('super-panel:ready')!()
      await vi.advanceTimersByTimeAsync(0)
      manager.hideWindow()
      frame.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(win.showInactive).not.toHaveBeenCalled()

      manager.onMouseTrigger({ x: 100, y: 100 })
      await vi.advanceTimersByTimeAsync(0)
      expect(win.showInactive).toHaveBeenCalledOnce()
      expect(win.focus).not.toHaveBeenCalled()
      win.isFocused.mockReturnValueOnce(true)
      mocks.input.get('keydown')!({ keycode: 1 })
      expect(win.hide).not.toHaveBeenCalled()
      mocks.input.get('keydown')!({ keycode: 1 })
      expect(win.hide).toHaveBeenCalledOnce()
      expect(mocks.input.size).toBe(0)
    })
  })

  it('migrates both a newly loaded panel and its cached instance before showing', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    win.emit('ready-to-show')
    expect(mocks.prepare).toHaveBeenCalledWith(win)
    expect(win.show).toHaveBeenCalledTimes(1)
    ;(manager as any).showWindow(200, 200)
    expect(mocks.windows).toHaveLength(1)
    expect(mocks.prepare).toHaveBeenCalledTimes(2)
    expect(win.show).toHaveBeenCalledTimes(2)
  })

  it('shows the panel after failed migration and resumes normal blur handling', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    mocks.prepare.mockImplementationOnce(() => {
      win.emit('blur')
      throw new Error('migration failed')
    })

    win.emit('ready-to-show')
    expect(win.show).toHaveBeenCalledTimes(1)
    expect(win.hide).not.toHaveBeenCalled()
    win.emit('blur')
    expect(win.hide).toHaveBeenCalledTimes(1)
    expect(mocks.recordHide).toHaveBeenCalledWith(win)
  })

  it('本面板浮层尚未就绪时，切换应用会正常隐藏面板', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    win.emit('ready-to-show')

    // 浮层尚未获得保护，取消后也不会补发焦点复查。
    win.emit('blur')
    expect(mocks.isSuppressingBlurForHost).toHaveBeenCalledWith(win)
    expect(win.hide).toHaveBeenCalledOnce()
  })

  it('失焦和延迟复查都只接受当前面板已定位的浮层保护', async () => {
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]
    win.emit('ready-to-show')

    // 菜单接管面板焦点时，原生失焦和旧会话的延迟复查均不能隐藏面板。
    mocks.isSuppressingBlurForHost.mockReturnValueOnce(true).mockReturnValueOnce(true)
    win.emit('blur')
    manager.recheckBlurHideAfterFloatingOverlay()
    expect(win.hide).not.toHaveBeenCalled()

    // 只有其他宿主持有浮层时，复查应隐藏已失焦的面板。
    manager.recheckBlurHideAfterFloatingOverlay()
    expect(mocks.isSuppressingBlurForHost.mock.calls).toEqual([[win], [win], [win]])
    expect(win.hide).toHaveBeenCalledOnce()
  })

  it('Linux 面板等毛玻璃快照就绪才记录显示时刻，隐藏时记录并释放快照', async () => {
    mocks.platform.isMacOS = false
    mocks.platform.isLinux = true
    const { default: manager } = await import('../../src/main/core/superPanelManager')
    const capture = Promise.withResolvers<void>()
    mocks.applyBlur.mockReturnValueOnce(capture.promise)
    ;(manager as any).showWindow(100, 100)
    const win = mocks.windows[0]

    // 复现 X11 下 ready-to-show 先于 did-stop-loading 的首次唤出。
    win.webContents.isLoading.mockReturnValueOnce(true)
    win.emit('ready-to-show')
    expect(mocks.applyBlur).not.toHaveBeenCalled()
    win.webContents.emit('did-stop-loading')
    await vi.waitFor(() => expect(mocks.applyBlur).toHaveBeenCalledOnce())

    // 快照尚未完成时，截图入口仍应把面板视为未显示。
    expect(mocks.applyBlur).toHaveBeenCalledWith(win, expect.any(Function))
    expect(mocks.recordShow).not.toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()

    // 记录应紧邻真正的显示，隐藏时同时更新截图状态和毛玻璃缓存。
    capture.resolve()
    await vi.waitFor(() => expect(win.show).toHaveBeenCalledOnce())
    expect(mocks.recordShow).toHaveBeenCalledWith(win)
    expect(mocks.recordShow).toHaveBeenCalledBefore(win.show)
    win.emit('hide')
    expect(mocks.recordHide).toHaveBeenCalledWith(win)
    expect(mocks.clearBlur).toHaveBeenCalledWith(win)
  })
})
