import { EventEmitter } from 'node:events'
import { ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { PluginLifecycleAPI } from '../../src/main/api/plugin/lifecycle'
import detachedWindowManager from '../../src/main/core/detachedWindowManager'
import pluginWindowManager from '../../src/main/core/pluginWindowManager'
import { PluginManager } from '../../src/main/managers/pluginManager'
import { createPluginWebContentsView } from '../../src/main/managers/plugin/pluginViewFactory'
import type { PluginEnterPayload, PluginLaunchSource } from '../../src/shared/pluginLaunch'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
const { settings } = vi.hoisted(() => ({ settings: new Map<string, unknown>() }))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: (key: string) => settings.get(key) }
}))
vi.mock('../../src/main/core/native/index.js', () => ({ WindowManager: {} }))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { closeForWebContents: vi.fn() }
}))
vi.mock('../../src/main/core/aiRequestStatusTracker', () => ({ default: {} }))
vi.mock('../../src/main/utils/devToolsShortcut', () => ({ default: {}, getDevToolsMode: vi.fn() }))
vi.mock('../../src/main/managers/plugin/pluginViewFactory', () => ({
  applyPluginViewStyles: vi.fn(),
  createPluginWebContentsView: vi.fn(),
  getSettingDialogs: vi.fn(),
  setupPluginSession: vi.fn().mockResolvedValue({})
}))
vi.mock('../../src/main/managers/plugin/pluginConfigAndPermissions', () => ({
  buildPluginLogoUrl: vi.fn(),
  fetchPluginInfoFromDB: vi.fn(),
  isFeatureMainHide: () => false,
  readPluginConfig: () => ({ name: 'demo' }),
  resolvePluginUrl: () => ({
    pluginUrl: 'file:///plugins/demo/index.html',
    isConfigHeadless: false
  })
}))

const featureCode = 'record'
const snapshot: PluginEnterPayload = { code: featureCode, type: 'text', payload: '原文本' }
const changed: PluginEnterPayload = { ...snapshot, payload: '新文本' }
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
const detachedWindows = new Map<string, unknown>()
const childWindows = new Map<number, unknown>()

interface PluginFixture {
  path: string
  name: string
  view: {
    webContents: EventEmitter & {
      id: number
      isDestroyed: () => boolean
      isLoading: () => boolean
      isLoadingMainFrame: () => boolean
      send: Mock
      sendInputEvent: Mock
      focus: Mock
      close: Mock
    }
    getBounds: () => { height: number }
    setBounds: Mock
  }
  loading: { isReady: boolean; ready: Promise<boolean> }
}

interface HostFixture {
  manager: PluginManager
  foreground: PluginFixture
  background: PluginFixture
  main: {
    contentView: { addChildView: Mock; removeChildView: Mock }
    webContents: { focus: Mock; send: Mock }
  }
  notifyBackToSearch: Mock
  out: (sender: unknown, kill?: boolean) => boolean
}

interface DetachedFixture {
  plugin: PluginFixture
  state: { visible: boolean; minimized: boolean }
  window: { focus: Mock; show: Mock; restore: Mock; destroy: Mock }
}

/**
 * 为真实插件管理器模拟可复用的页面及进入后的宿主回调。
 * @returns 宿主管理器、可控制的窗口和页面，以及退出 IPC 入口。
 * @throws 退出 IPC 未注册时抛出错误。
 */
function createHost(): HostFixture {
  const manager = new PluginManager()
  const foreground = createPlugin('/plugins/foreground', 1)
  const background = createPlugin('/plugins/background', 2)
  const main = {
    isVisible: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 800, height: 600 }),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    webContents: { send: vi.fn(), focus: vi.fn(), isDestroyed: () => false }
  }
  const notifyBackToSearch = vi.fn()
  const source = main as unknown as Electron.BrowserWindow
  manager.init(source)
  manager.setHost({
    mainWindow: {
      getMainWindowHeaderHeight: () => 60,
      notifyBackToSearch,
      updateFocusTarget: vi.fn(),
      hideWindow: vi.fn()
    },
    resizeWindow: vi.fn(),
    getLaunchParam: () => snapshot,
    launchPlugin: vi.fn()
  })
  // 跳过实际页面加载与模式 IPC，仍由正常创建流程提交视图和进入通知。
  Object.assign(manager, { pluginViews: [foreground, background] })
  vi.spyOn(manager as any, 'getPluginMode').mockResolvedValue(undefined)
  new PluginLifecycleAPI().init(source, manager)
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === 'out-plugin')?.[1]
  if (!handler) throw new Error('未注册 out-plugin')

  /**
   * 经注册的 IPC 处理器提交指定页面的退出请求。
   * @param sender 插件页面或子窗口页面。
   * @param kill 是否终止插件。
   * @returns 退出 IPC 的结果。
   */
  const out = (sender: unknown, kill?: boolean): boolean =>
    handler({ sender } as Electron.IpcMainInvokeEvent, kill)

  return { manager, foreground, background, main, notifyBackToSearch, out }
}

/**
 * 建立已就绪的插件缓存记录，保留可检查的原生发送调用。
 * @param path 对应的插件路径。
 * @param id 插件页面 ID。
 * @returns 测试用插件缓存记录。
 */
function createPlugin(path: string, id: number): PluginFixture {
  return {
    path,
    name: path,
    view: {
      webContents: Object.assign(new EventEmitter(), {
        id,
        isDestroyed: () => false,
        isLoading: () => true,
        isLoadingMainFrame: () => false,
        send: vi.fn(),
        sendInputEvent: vi.fn(),
        focus: vi.fn(),
        close: vi.fn()
      }),
      getBounds: () => ({ height: 0 }),
      setBounds: vi.fn()
    },
    loading: { isReady: true, ready: Promise.resolve(true) }
  }
}

/**
 * 从正常启动入口挂载前台插件并等待进入事件。
 * @param host 测试宿主。
 * @returns 第一次进入提交后结束的 Promise。
 */
async function openForeground(host: HostFixture): Promise<void> {
  await host.manager.createPluginView(host.foreground.path, featureCode, undefined, snapshot)
  await vi.waitFor(() => {
    expect(host.foreground.view.webContents.send).toHaveBeenCalledExactlyOnceWith(
      'on-plugin-enter',
      snapshot
    )
  })
}

/**
 * 在真实分离窗口管理器中登记一扇可模拟隐藏与最小化的窗口。
 * @param path 分离插件的路径。
 * @param id 分离插件的页面 ID。
 * @param single 是否允许单例重用。
 * @param loadingView 已创建且仍在等待首帧的插件视图。
 * @returns 分离插件和窗口替身，以及可修改的可见状态。
 */
function createDetached(
  path = '/plugins/detached',
  id = 10,
  single?: boolean,
  loadingView?: PluginFixture['view']
): DetachedFixture {
  const plugin = createPlugin(path, id)
  if (loadingView) plugin.view = loadingView
  const state = { visible: !loadingView, minimized: false }
  const window = {
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    show: vi.fn(() => {
      state.visible = true
    }),
    hide: vi.fn(() => {
      state.visible = false
    }),
    restore: vi.fn(() => {
      state.minimized = false
    }),
    focus: vi.fn(),
    destroy: vi.fn(() => {
      detachedWindows.delete(String(id))
    })
  }
  detachedWindows.set(String(id), {
    window,
    view: plugin.view,
    pluginPath: path,
    pluginName: plugin.name,
    single,
    waitingForFirstPaint: loadingView !== undefined,
    isClosing: false
  })
  return { plugin, state, window }
}

/**
 * 在真实子窗口管理器中登记由指定页面创建的子窗口。
 * @param parentWebContents 创建子窗口的插件页面。
 * @param id 子窗口的页面 ID。
 * @returns 子窗口的 WebContents 替身。
 */
function createChild(
  parentWebContents: unknown,
  id = 20
): { id: number; send: Mock; destroy: Mock } {
  const contents = { id, send: vi.fn(), destroy: vi.fn() }
  const window = { webContents: contents, isDestroyed: () => false, destroy: contents.destroy }
  childWindows.set(id, { window, parentWebContents })
  return contents
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  settings.clear()
  detachedWindows.clear()
  childWindows.clear()
  Object.assign(detachedWindowManager, { detachedWindowMap: detachedWindows })
  Object.assign(pluginWindowManager, { windowInfoMap: childWindows })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('前台插件重入', () => {
  it('复用同一文本功能时只聚焦，并保留子输入框的值', async () => {
    const host = createHost()
    await openForeground(host)
    const { manager, foreground } = host
    manager.setSubInputValue('已输入的搜索词')

    const expected = { mode: 'focus', subInputValue: '已输入的搜索词' }
    expect(manager.getMainWindowLaunchState(foreground.path, featureCode, snapshot)).toEqual(
      expected
    )
    expect(
      manager.getMainWindowLaunchState(foreground.path, featureCode, snapshot, 'search')
    ).toEqual(expected)
    await manager.createPluginView(
      foreground.path,
      featureCode,
      undefined,
      snapshot,
      undefined,
      'search'
    )
    expect(foreground.view.webContents.send).toHaveBeenCalledExactlyOnceWith(
      'on-plugin-enter',
      snapshot
    )
    expect(manager.getMainWindowLaunchState(foreground.path, featureCode, snapshot)).toEqual(
      expected
    )
  })

  it('输入文本变化时重新进入，重复选择新文本只恢复新进入的子输入', async () => {
    const host = createHost()
    await openForeground(host)
    const { manager, foreground } = host
    manager.setSubInputValue('apple')
    expect(
      manager.getMainWindowLaunchState(foreground.path, featureCode, changed, 'search')
    ).toEqual({
      mode: 'enter',
      subInputValue: ''
    })
    await manager.createPluginView(
      foreground.path,
      featureCode,
      undefined,
      changed,
      undefined,
      'search'
    )
    await vi.waitFor(() => {
      expect(foreground.view.webContents.send).toHaveBeenNthCalledWith(
        2,
        'on-plugin-enter',
        changed
      )
    })
    expect(
      manager.getMainWindowLaunchState(foreground.path, featureCode, changed, 'search')
    ).toEqual({
      mode: 'focus',
      subInputValue: ''
    })
    await manager.createPluginView(foreground.path, featureCode, undefined, changed)
    expect(foreground.view.webContents.send).toHaveBeenCalledTimes(2)
  })

  it('同一文本经全局快捷键、面板、定时任务或带来源与选项的指令重入', async () => {
    const host = createHost()
    await openForeground(host)
    const { manager, foreground } = host
    const expected = { mode: 'enter', subInputValue: '' }
    for (const source of ['global-shortcut', 'super-panel', 'scheduled-task'] as const) {
      expect(
        manager.getMainWindowLaunchState(foreground.path, featureCode, snapshot, source)
      ).toEqual(expected)
    }
    for (const from of ['main', 'hotkey', 'panel', 'redirect'] as const) {
      expect(
        manager.getMainWindowLaunchState(
          foreground.path,
          featureCode,
          { ...snapshot, from },
          'search'
        )
      ).toEqual(expected)
    }
    expect(
      manager.getMainWindowLaunchState(
        foreground.path,
        featureCode,
        { ...snapshot, option: null },
        'search'
      )
    ).toEqual(expected)
  })
})

describe.each(['win32', 'linux'] as const)('分离单例窗口重入 (%s)', (platform) => {
  it('仅复用可见窗口的同一搜索，隐藏、最小化或显式启动时重新进入', () => {
    Object.defineProperty(process, 'platform', { value: platform })
    const { manager } = createHost()
    const { plugin, state, window } = createDetached()
    const enter = plugin.view.webContents.send
    /**
     * 经真实分离窗口预检重用同一实例。
     * @param input 本次文本指令。
     * @param source 启动来源。
     * @returns 是否成功复用已有分离窗口。
     */
    const reuse = (input = snapshot, source: PluginLaunchSource = 'search'): boolean =>
      manager.reuseDetachedSingletonIfExists(
        plugin.path,
        featureCode,
        'launch-precheck',
        input,
        source
      )

    expect(reuse()).toBe(true)
    expect(enter).toHaveBeenCalledExactlyOnceWith('on-plugin-enter', snapshot)
    enter.mockClear()
    window.focus.mockClear()

    expect(reuse()).toBe(true)
    expect(window.focus).toHaveBeenCalledOnce()
    expect(window.show).not.toHaveBeenCalled()
    expect(enter).not.toHaveBeenCalled()

    state.visible = false
    window.focus.mockClear()
    expect(reuse()).toBe(true)
    expect(window.show).toHaveBeenCalledBefore(window.focus)
    expect(state.visible).toBe(true)
    expect(enter).toHaveBeenNthCalledWith(1, 'on-plugin-enter', snapshot)

    state.minimized = true
    window.focus.mockClear()
    expect(reuse()).toBe(true)
    expect(window.restore).toHaveBeenCalledBefore(window.focus)
    expect(state.minimized).toBe(false)
    expect(enter).toHaveBeenNthCalledWith(2, 'on-plugin-enter', snapshot)

    expect(reuse(snapshot, 'global-shortcut')).toBe(true)
    expect(enter).toHaveBeenNthCalledWith(3, 'on-plugin-enter', snapshot)
    expect(reuse(changed)).toBe(true)
    expect(enter).toHaveBeenNthCalledWith(4, 'on-plugin-enter', changed)
    expect(reuse(changed)).toBe(true)
    expect(enter).toHaveBeenCalledTimes(4)
  })
})

describe('out-plugin IPC', () => {
  it('卸载等待宽限期内的主视图和同路径分离实例全部销毁，且不重复通知退出', async () => {
    const host = createHost()
    await openForeground(host)
    const { manager, foreground } = host
    const main = foreground.view.webContents
    const detached = createDetached(foreground.path, 10, false).plugin.view.webContents
    main.send.mockClear()

    // 主视图已从缓存移除，但在退出宽限期内仍可能占用插件文件。
    expect(manager.killMainWindowPlugin(foreground.path)).toBe(true)
    const finished = vi.fn()
    const stopping = manager.stopPluginForUninstall(foreground.path).then(finished)
    expect(main.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)
    expect(detached.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)

    // 分离实例先销毁时，卸载仍要等待旧主视图释放文件句柄。
    await vi.advanceTimersByTimeAsync(200)
    detached.emit('destroyed')
    await vi.advanceTimersByTimeAsync(0)
    expect(finished).not.toHaveBeenCalled()
    main.emit('destroyed')
    await stopping
    expect(finished).toHaveBeenCalledOnce()
  })

  it('主窗口快捷键仅终止当前实例，路径级终止仍可结束同路径分离实例', async () => {
    const host = createHost()
    const { foreground, manager, notifyBackToSearch } = host
    Object.assign(foreground, { single: false })
    await openForeground(host)
    const { plugin, window } = createDetached(foreground.path, 10, false)
    const mainContents = foreground.view.webContents
    const detachedContents = plugin.view.webContents
    const mainChild = createChild(mainContents, 20)
    const detachedChild = createChild(detachedContents, 21)
    mainContents.send.mockClear()

    manager.killCurrentPlugin()
    expect(notifyBackToSearch).toHaveBeenCalledOnce()
    expect(mainContents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)
    expect(mainChild.destroy).toHaveBeenCalledOnce()
    expect(detachedContents.send).not.toHaveBeenCalled()
    expect(detachedChild.destroy).not.toHaveBeenCalled()
    expect(manager.getPluginWebContentsByPath(foreground.path)).toBe(detachedContents)
    await vi.advanceTimersByTimeAsync(200)
    expect(mainContents.close).toHaveBeenCalledOnce()
    expect(window.destroy).not.toHaveBeenCalled()

    expect(manager.killPlugin(foreground.path)).toBe(true)
    expect(detachedContents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)
    await vi.advanceTimersByTimeAsync(200)
    expect(window.destroy).toHaveBeenCalledOnce()
    expect(detachedChild.destroy).toHaveBeenCalledOnce()
  })

  it.each([false, true])(
    '分离插件等待首帧时退出 (%s)，首载及后续导航都不补发进入',
    async (kill) => {
      const { manager, out } = createHost()
      const { path, view } = createPlugin('/plugins/loading', 10)
      const load = Promise.withResolvers<void>()
      const contents = Object.assign(new EventEmitter(), view.webContents, {
        loadURL: vi.fn(() => load.promise)
      })
      const loadingView = { ...view, webContents: contents }
      vi.mocked(createPluginWebContentsView).mockReturnValueOnce(
        loadingView as unknown as Electron.WebContentsView
      )
      vi.spyOn(detachedWindowManager, 'createDetachedWindow').mockImplementationOnce(() => {
        const detached = createDetached(path, contents.id, undefined, loadingView)
        return detached.window as unknown as Electron.BrowserWindow
      })
      await expect(
        manager.createPluginInDetachedWindow(path, featureCode, snapshot)
      ).resolves.toEqual({ success: true })
      expect(contents.loadURL).toHaveBeenCalledOnce()

      // 此时原生窗口已经登记，但正文的首次导航仍未完成。
      expect(out(contents, kill)).toBe(true)
      load.resolve()
      await load.promise
      contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      contents.emit('did-finish-load')
      expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', kill)
    }
  )

  it('分离插件首载期间退出后以新指令重入，首载完成不补发旧快照且后续导航沿用新快照', async () => {
    const { manager, out } = createHost()
    const { path, view } = createPlugin('/plugins/loading-reenter', 12)
    const load = Promise.withResolvers<void>()
    const contents = Object.assign(new EventEmitter(), view.webContents, {
      loadURL: vi.fn(() => load.promise)
    })
    const loadingView = { ...view, webContents: contents }
    vi.mocked(createPluginWebContentsView).mockReturnValueOnce(
      loadingView as unknown as Electron.WebContentsView
    )
    vi.spyOn(detachedWindowManager, 'createDetachedWindow').mockImplementationOnce(() => {
      const detached = createDetached(path, contents.id, undefined, loadingView)
      return detached.window as unknown as Electron.BrowserWindow
    })
    const initialSnapshot = { code: featureCode, type: 'text', payload: 'A' }
    const nextSnapshot = { code: featureCode, type: 'text', payload: 'B' }
    await expect(
      manager.createPluginInDetachedWindow(path, featureCode, initialSnapshot)
    ).resolves.toEqual({ success: true })

    // 首次导航尚未结束时退出并立刻用新指令 B 重入，旧首载完成后不得覆盖 B。
    expect(out(contents, false)).toBe(true)
    expect(
      manager.reuseDetachedSingletonIfExists(
        path,
        featureCode,
        'launch-precheck',
        nextSnapshot,
        'search'
      )
    ).toBe(true)
    load.resolve()
    await load.promise
    expect(contents.send.mock.calls).toEqual([
      ['plugin-out', false],
      ['on-plugin-enter', nextSnapshot]
    ])

    // 后续文档导航应沿用最新快照 B，不能回放过期的初始快照 A。
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    contents.emit('did-finish-load')
    expect(contents.send.mock.calls).toEqual([
      ['plugin-out', false],
      ['on-plugin-enter', nextSnapshot],
      ['on-plugin-enter', nextSnapshot]
    ])
  })

  it('重复调用主窗口实例终止不会波及同路径分离实例', async () => {
    const host = createHost()
    await openForeground(host)
    const { foreground, manager } = host
    const { plugin, window } = createDetached(foreground.path, 13)
    const detachedContents = plugin.view.webContents

    expect(manager.killMainWindowPlugin(foreground.path)).toBe(true)
    // 第二次重复或过期请求应直接返回 false，不能误杀仍在运行的分离实例。
    expect(manager.killMainWindowPlugin(foreground.path)).toBe(false)
    expect(detachedContents.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(window.destroy).not.toHaveBeenCalled()
  })

  it('终止宽限期内按路径查找和定时任务都跳过已退出的分离实例', async () => {
    const { manager, out } = createHost()
    const { plugin, window } = createDetached()
    const contents = plugin.view.webContents
    const trigger = { code: 'task', title: '定时执行', scheduledAt: 1 }
    const invoke = vi.spyOn(manager as any, 'invokePluginCallback').mockResolvedValue(undefined)
    const preload = vi.spyOn(manager, 'preloadPlugin').mockResolvedValue(undefined)

    expect(manager.getPluginWebContentsByPath(plugin.path)).toBe(contents)
    expect(out(contents, true)).toBe(true)
    expect(window.destroy).not.toHaveBeenCalled()
    expect(manager.getPluginWebContentsByPath(plugin.path)).toBeNull()
    await expect(
      manager.runScheduledTask(plugin.path, 'task-1', trigger, () => true)
    ).rejects.toThrow('插件后台页面未就绪')
    expect(preload).toHaveBeenCalledExactlyOnceWith(plugin.path)
    expect(invoke).not.toHaveBeenCalled()

    // 同路径的另一分离实例已有可用正文时直接把后台请求交给它。
    const next = createDetached(plugin.path, 11).plugin.view.webContents
    expect(manager.getPluginWebContentsByPath(plugin.path)).toBe(next)
    await expect(
      manager.runScheduledTask(plugin.path, 'task-2', trigger, () => true)
    ).resolves.toBe(true)
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      next,
      'plugin:scheduled-tasks:run',
      { trigger },
      'task-2'
    )
    expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)
  })

  it('配置退出即终止的前台插件普通退出时只发终止通知', async () => {
    const host = createHost()
    await openForeground(host)
    const { foreground, main, manager, notifyBackToSearch, out } = host
    settings.set('out-kill-plugin', [foreground.name])
    const contents = foreground.view.webContents
    contents.send.mockClear()

    expect(out(contents, false)).toBe(true)
    expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)
    expect(main.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(foreground.view)
    expect(manager.getCurrentPluginView()).toBeNull()
    expect(notifyBackToSearch).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(200)
    expect(contents.close).toHaveBeenCalledOnce()
  })

  it.each([false, true])('待挂载插件退出 (%s) 清除占位且不允许后续就绪回复挂载', async (kill) => {
    const { background, main, manager, notifyBackToSearch, out } = createHost()
    const readiness = Promise.withResolvers<boolean>()
    background.loading = { isReady: false, ready: readiness.promise }
    const contents = background.view.webContents
    await manager.createPluginView(background.path, featureCode, undefined, snapshot)
    expect(manager.getCurrentPluginPath()).toBe(background.path)
    expect(manager.getCurrentPluginView()).toBeNull()

    expect(out(contents, kill)).toBe(true)
    expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', kill)
    expect(main.webContents.send).toHaveBeenCalledWith('plugin-closed')
    expect(notifyBackToSearch).toHaveBeenCalledOnce()
    expect(manager.getCurrentPluginPath()).toBeNull()
    readiness.resolve(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(main.contentView.addChildView).not.toHaveBeenCalled()
    expect(contents.send).toHaveBeenCalledTimes(1)
    expect(contents.close).toHaveBeenCalledTimes(kill ? 1 : 0)
  })

  it.each([false, true])('前台退出只发一次 plugin-out(%s)，并返回搜索', async (kill) => {
    const host = createHost()
    await openForeground(host)
    const { foreground, main, manager, notifyBackToSearch, out } = host
    const contents = foreground.view.webContents
    contents.send.mockClear()

    expect(out(contents, kill)).toBe(true)
    expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', kill)
    expect(main.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(foreground.view)
    expect(notifyBackToSearch).toHaveBeenCalledOnce()
    expect(main.webContents.focus).toHaveBeenCalledOnce()
    expect(manager.getCurrentPluginView()).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(contents.close).toHaveBeenCalledTimes(kill ? 1 : 0)
  })

  it('后台缓存退出只通知该插件，前台视图继续显示', async () => {
    const host = createHost()
    await openForeground(host)
    const { foreground, background, main, manager, notifyBackToSearch, out } = host

    expect(out(background.view.webContents)).toBe(true)
    expect(background.view.webContents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', false)
    expect(foreground.view.webContents.send).toHaveBeenCalledTimes(1)
    expect(main.contentView.removeChildView).not.toHaveBeenCalled()
    expect(notifyBackToSearch).not.toHaveBeenCalled()
    expect(main.webContents.focus).not.toHaveBeenCalled()
    expect(manager.getCurrentPluginView()).toBe(foreground.view)
  })

  it('子窗口能退出创建它的前台实例', async () => {
    const host = createHost()
    await openForeground(host)
    const { foreground, notifyBackToSearch, out } = host
    const contents = foreground.view.webContents
    const child = createChild(contents)
    contents.send.mockClear()

    expect(out(child)).toBe(true)
    expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', false)
    expect(child.send).not.toHaveBeenCalled()
    expect(notifyBackToSearch).toHaveBeenCalledOnce()
  })

  it('终止分离实例时保留同路径的主窗口、分离实例和它们的子窗口', async () => {
    const host = createHost()
    await openForeground(host)
    const { foreground, manager, notifyBackToSearch, out } = host
    const target = createDetached(foreground.path, 10)
    const sibling = createDetached(foreground.path, 11)
    const targetChild = createChild(target.plugin.view.webContents, 20)
    const siblingChild = createChild(sibling.plugin.view.webContents, 21)
    const mainChild = createChild(foreground.view.webContents, 22)

    expect(out(targetChild, true)).toBe(true)
    expect(target.plugin.view.webContents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)
    expect(out(targetChild, true)).toBe(false)
    expect(target.window.destroy).not.toHaveBeenCalled()
    expect(detachedWindowManager.getViewByPlugin(foreground.path)).toBe(sibling.plugin.view)
    expect(
      manager.reuseDetachedSingletonIfExists(
        foreground.path,
        featureCode,
        'launch-precheck',
        snapshot,
        'search'
      )
    ).toBe(true)
    expect(target.window.focus).not.toHaveBeenCalled()
    expect(sibling.window.focus).toHaveBeenCalledOnce()

    await vi.advanceTimersByTimeAsync(199)
    expect(target.window.destroy).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(target.window.destroy).toHaveBeenCalledOnce()
    expect(targetChild.destroy).toHaveBeenCalledOnce()
    expect(sibling.window.destroy).not.toHaveBeenCalled()
    expect(siblingChild.destroy).not.toHaveBeenCalled()
    expect(mainChild.destroy).not.toHaveBeenCalled()
    expect(foreground.view.webContents.send).toHaveBeenCalledExactlyOnceWith(
      'on-plugin-enter',
      snapshot
    )
    expect(manager.getCurrentPluginView()).toBe(foreground.view)
    expect(notifyBackToSearch).not.toHaveBeenCalled()
  })

  it.each(['退出即终止', '允许多开'])('分离插件普通退出时按 %s 策略直接终止', async (policy) => {
    const { manager, notifyBackToSearch, out } = createHost()
    const { plugin, window } = createDetached(
      '/plugins/detached',
      10,
      policy === '允许多开' ? false : undefined
    )
    if (policy === '退出即终止') settings.set('out-kill-plugin', [plugin.name])
    const contents = plugin.view.webContents

    expect(out(contents, false)).toBe(true)
    expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', true)
    expect(
      manager.reuseDetachedSingletonIfExists(
        plugin.path,
        featureCode,
        'launch-precheck',
        snapshot,
        'search'
      )
    ).toBe(false)
    expect(notifyBackToSearch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(window.destroy).toHaveBeenCalledOnce()
  })

  it('分离单例持有子窗口时普通退出保留实例，唤醒取消回收并从下次退出重新计时', async () => {
    const { manager, out } = createHost()
    const { plugin, window } = createDetached()
    const contents = plugin.view.webContents
    const child = createChild(contents)
    settings.set('out-kill-plugin', [plugin.name])
    settings.set('settings-general', { pluginCloseDelay: { value: 1, unit: 'seconds' } })

    expect(out(contents)).toBe(true)
    expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(window.destroy).not.toHaveBeenCalled()
    expect(child.destroy).not.toHaveBeenCalled()
    expect(
      manager.reuseDetachedSingletonIfExists(
        plugin.path,
        featureCode,
        'launch-precheck',
        snapshot,
        'search'
      )
    ).toBe(true)
    childWindows.delete(child.id)
    await vi.advanceTimersByTimeAsync(1200)
    expect(window.destroy).not.toHaveBeenCalled()

    settings.delete('out-kill-plugin')
    expect(out(contents)).toBe(true)
    await vi.advanceTimersByTimeAsync(1199)
    expect(window.destroy).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(contents.send).toHaveBeenLastCalledWith('plugin-out', true)
    expect(window.destroy).toHaveBeenCalledOnce()
  })

  it.each([false, true])(
    '分离插件及其子窗口普通退出只隐藏所属分离实例 (child=%s)',
    async (fromChild) => {
      const host = createHost()
      await openForeground(host)
      const { foreground, manager, notifyBackToSearch, out } = host
      // 同路径多开的分离实例不能用路径命中前台实例。
      const { plugin, state, window } = createDetached(foreground.path)
      const contents = plugin.view.webContents
      const sender = fromChild ? createChild(contents) : contents

      expect(out(sender, false)).toBe(true)
      expect(contents.send).toHaveBeenCalledExactlyOnceWith('plugin-out', false)
      expect(state.visible).toBe(false)
      expect(window.destroy).not.toHaveBeenCalled()
      expect(manager.getCurrentPluginView()).toBe(foreground.view)
      expect(notifyBackToSearch).not.toHaveBeenCalled()
    }
  )
})
