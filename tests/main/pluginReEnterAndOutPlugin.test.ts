import { ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { PluginLifecycleAPI } from '../../src/main/api/plugin/lifecycle'
import detachedWindowManager from '../../src/main/core/detachedWindowManager'
import pluginWindowManager from '../../src/main/core/pluginWindowManager'
import { PluginManager } from '../../src/main/managers/pluginManager'
import type { PluginEnterPayload, PluginLaunchSource } from '../../src/shared/pluginLaunch'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../src/main/api/shared/database', () => ({ default: { dbGet: () => null } }))
vi.mock('../../src/main/core/native/index.js', () => ({ WindowManager: {} }))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({
  default: { closeForWebContents: vi.fn() }
}))
vi.mock('../../src/main/core/aiRequestStatusTracker', () => ({ default: {} }))
vi.mock('../../src/main/utils/devToolsShortcut', () => ({ default: {}, getDevToolsMode: vi.fn() }))
vi.mock('../../src/main/managers/plugin/pluginViewFactory', () => ({}))
vi.mock('../../src/main/managers/plugin/pluginConfigAndPermissions', () => ({
  buildPluginLogoUrl: vi.fn(),
  fetchPluginInfoFromDB: vi.fn(),
  isFeatureMainHide: () => false,
  readPluginConfig: () => ({ name: 'demo' })
}))

const featureCode = 'record'
const snapshot: PluginEnterPayload = { code: featureCode, type: 'text', payload: '原文本' }
const changed: PluginEnterPayload = { ...snapshot, payload: '新文本' }
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!

interface PluginFixture {
  path: string
  name: string
  view: {
    webContents: {
      id: number
      isDestroyed: () => boolean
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
  main: { contentView: { removeChildView: Mock }; webContents: { focus: Mock } }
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
      webContents: {
        id,
        isDestroyed: () => false,
        send: vi.fn(),
        sendInputEvent: vi.fn(),
        focus: vi.fn(),
        close: vi.fn()
      },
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
 * @returns 分离插件和窗口替身，以及可修改的可见状态。
 */
function createDetached(path = '/plugins/detached'): DetachedFixture {
  const plugin = createPlugin(path, 10)
  const state = { visible: true, minimized: false }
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
    destroy: vi.fn()
  }
  const info = { window, view: plugin.view, pluginPath: path, isClosing: false }
  Object.assign(detachedWindowManager, { detachedWindowMap: new Map([['detached', info]]) })
  return { plugin, state, window }
}

/**
 * 在真实子窗口管理器中登记由指定页面创建的子窗口。
 * @param parentWebContents 创建子窗口的插件页面。
 * @returns 子窗口的 WebContents 替身。
 */
function createChild(parentWebContents: unknown): { id: number; send: Mock } {
  const contents = { id: 20, send: vi.fn() }
  const window = { webContents: contents, isDestroyed: () => false, destroy: vi.fn() }
  Object.assign(pluginWindowManager, {
    windowInfoMap: new Map([[20, { window, parentWebContents }]])
  })
  return contents
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  Object.assign(detachedWindowManager, { detachedWindowMap: new Map() })
  Object.assign(pluginWindowManager, { windowInfoMap: new Map() })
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

  it('输入文本变化时进入插件并交付新文本', async () => {
    const host = createHost()
    await openForeground(host)
    const { manager, foreground } = host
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
