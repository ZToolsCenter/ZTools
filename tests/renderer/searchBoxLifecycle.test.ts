import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, reactive, shallowRef } from 'vue'
import { useSearchBoxMenusAndWindow } from '../../src/renderer/src/components/search/composables/useSearchBoxMenusAndWindow'
import { useSearchBoxPluginUpgrade } from '../../src/renderer/src/components/search/composables/useSearchBoxPluginUpgrade'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

type UpdateResult = Awaited<ReturnType<Window['ztools']['pluginUpdates']['check']>>
type ProgressListener = Parameters<Window['ztools']['pluginUpdates']['onProgress']>[0]

const update: UpdateResult = {
  success: true,
  updateAvailable: true,
  currentVersion: '1.0.0',
  latestVersion: '2.0.0'
}
const plugin = { name: 'demo', path: '/plugins/demo', logo: '' }

/**
 * 挂载 composable 以执行挂载与卸载钩子。
 * @param init 用于初始化 composable 的组件 setup 函数。
 * @returns composable 暴露的状态与卸载函数。
 */
function mountComposable<T>(init: () => T): { state: T; unmount: () => void } {
  let state!: T
  const component = defineComponent({
    /**
     * 在真实 Vue 作用域内初始化测试对象。
     * @returns 用于挂载测试组件的渲染函数。
     */
    setup() {
      state = init()
      return () => h('div')
    }
  })
  const { unmount } = mountInVirtualDom(component)
  return { state, unmount }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('搜索框插件升级', () => {
  it('忽略同名插件旧路径的查询结果，并在卸载时停止进度监听', async () => {
    const oldCheck = Promise.withResolvers<UpdateResult>()
    const newCheck = Promise.withResolvers<UpdateResult>()
    const unmountedCheck = Promise.withResolvers<UpdateResult>()
    const check = vi
      .fn()
      .mockReturnValueOnce(oldCheck.promise)
      .mockReturnValueOnce(newCheck.promise)
      .mockReturnValueOnce(unmountedCheck.promise)
    const unsubscribe = vi.fn()
    vi.stubGlobal('window', {
      ztools: { pluginUpdates: { check, onProgress: () => unsubscribe } }
    })
    const store = reactive({ currentPlugin: plugin })
    const { state, unmount } = mountComposable(() => useSearchBoxPluginUpgrade(store, vi.fn()))
    try {
      expect(check).toHaveBeenCalledWith('demo', '/plugins/demo')
      store.currentPlugin = { ...plugin, path: '/other/demo' }
      await nextTick()
      expect(check).toHaveBeenLastCalledWith('demo', '/other/demo')

      newCheck.resolve(update)
      await nextTick()
      oldCheck.resolve({ ...update, latestVersion: '9.0.0' })
      await nextTick()
      expect(state.hasPluginUpdate.value).toBe(true)
      expect(state.pluginUpgradeTitle.value).toBe('发现新版本 2.0.0，当前版本 1.0.0')

      store.currentPlugin = { ...plugin, path: '/unmounted/demo' }
      await nextTick()
      expect(state.pluginUpdateStatus.value).toBe('idle')
    } finally {
      unmount()
    }
    unmountedCheck.resolve(update)
    await nextTick()
    expect(state.pluginUpdateStatus.value).toBe('idle')
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('查询失败时保持空闲，升级失败时显示错误并允许重试', async () => {
    const check = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(update)
    const install = Promise.withResolvers<{ success: boolean; error?: string }>()
    const upgrade = vi.fn().mockReturnValueOnce(install.promise).mockResolvedValueOnce({
      success: true
    })
    const onProgress = vi.fn<(_listener: ProgressListener) => () => void>(() => vi.fn())
    const toast = vi.fn()
    vi.stubGlobal('window', { ztools: { pluginUpdates: { check, upgrade, onProgress } } })
    const store = reactive({ currentPlugin: plugin })
    const { state, unmount } = mountComposable(() => useSearchBoxPluginUpgrade(store, toast))
    try {
      await nextTick()
      expect(state.hasPluginUpdate.value).toBe(false)
      expect(toast).not.toHaveBeenCalled()

      store.currentPlugin = { ...plugin }
      await nextTick()
      await nextTick()
      expect(state.pluginUpdateStatus.value).toBe('available')

      const installResult = state.handleUpgradePlugin()
      const progress = onProgress.mock.calls[0][0]
      progress({ pluginName: 'other', taskId: 'task', status: 'downloading', progress: 99 })
      expect(state.pluginUpgradeActionText.value).toBe('正在安装')
      progress({ pluginName: 'demo', taskId: 'task', status: 'downloading', progress: 41.6 })
      expect(state.pluginUpgradeActionText.value).toBe('升级 42%')
      install.resolve({ success: false, error: '安装出错' })
      await installResult
      expect(state.pluginUpgradeActionText.value).toBe('重试升级')
      expect(state.pluginUpgradeTitle.value).toBe('安装出错')
      expect(toast).toHaveBeenCalledWith('插件升级失败: 安装出错')

      await state.handleUpgradePlugin()
      expect(upgrade).toHaveBeenCalledTimes(2)
      expect(state.hasPluginUpdate.value).toBe(false)
    } finally {
      unmount()
    }
  })

  it('升级失败触发同插件自动恢复重开后仍保留失败提示，且切换至其他插件时丢弃旧失败', async () => {
    const recoveryCheck = Promise.withResolvers<UpdateResult>()
    const otherPluginCheck = Promise.withResolvers<UpdateResult>()
    const check = vi
      .fn()
      .mockResolvedValueOnce(update)
      .mockReturnValueOnce(recoveryCheck.promise)
      .mockReturnValueOnce(otherPluginCheck.promise)
    const installFirst = Promise.withResolvers<{ success: boolean; error?: string }>()
    const installSecond = Promise.withResolvers<{ success: boolean; error?: string }>()
    const upgrade = vi
      .fn()
      .mockReturnValueOnce(installFirst.promise)
      .mockReturnValueOnce(installSecond.promise)
    const toast = vi.fn()
    vi.stubGlobal('window', {
      ztools: { pluginUpdates: { check, upgrade, onProgress: () => vi.fn() } }
    })
    const store = reactive({ currentPlugin: { ...plugin } })
    const { state, unmount } = mountComposable(() => useSearchBoxPluginUpgrade(store, toast))
    try {
      await nextTick()
      await nextTick()
      expect(state.pluginUpdateStatus.value).toBe('available')

      // 升级过程中宿主回滚并重开同名同路径插件，产生新的 store 对象并触发新一轮版本检查。
      const firstUpgrade = state.handleUpgradePlugin()
      store.currentPlugin = { ...plugin }
      await nextTick()
      expect(check).toHaveBeenCalledTimes(2)

      installFirst.resolve({ success: false, error: '发布失败，已恢复旧版本' })
      await firstUpgrade
      expect(state.hasPluginUpdate.value).toBe(true)
      expect(state.pluginUpdateStatus.value).toBe('error')
      expect(state.pluginUpgradeActionText.value).toBe('重试升级')
      expect(state.pluginUpgradeTitle.value).toBe('发布失败，已恢复旧版本')
      expect(toast).toHaveBeenCalledExactlyOnceWith('插件升级失败: 发布失败，已恢复旧版本')

      // 挂起的恢复检查随后返回，不得覆盖当前已展示的失败态。
      recoveryCheck.resolve(update)
      await nextTick()
      expect(state.pluginUpdateStatus.value).toBe('error')
      expect(state.pluginUpgradeTitle.value).toBe('发布失败，已恢复旧版本')

      // 发起重试后切到其他插件，旧插件的失败结果不得污染新插件或重复弹窗。
      const secondUpgrade = state.handleUpgradePlugin()
      store.currentPlugin = { name: 'other', path: '/plugins/other', logo: '' }
      await nextTick()
      otherPluginCheck.resolve({
        success: true,
        updateAvailable: true,
        currentVersion: '3.0.0',
        latestVersion: '3.1.0'
      })
      await nextTick()
      installSecond.resolve({ success: false, error: '旧插件失败' })
      await secondUpgrade
      expect(state.pluginUpdateStatus.value).toBe('available')
      expect(state.pluginUpgradeTitle.value).toBe('发现新版本 3.1.0，当前版本 3.0.0')
      expect(toast).toHaveBeenCalledTimes(1)
    } finally {
      unmount()
    }
  })
})

describe('搜索框顶部栏生命周期', () => {
  it.each([
    { reason: 'unmount', locked: true },
    { reason: 'unmount', locked: false },
    { reason: 'blur', locked: true },
    { reason: 'blur', locked: false },
    { reason: 'visibilitychange', locked: true },
    { reason: 'pointercancel', locked: true }
  ])('$reason 释放窗口拖动监听（已锁定尺寸 $locked）', async ({ reason, locked }) => {
    const documentTarget = Object.assign(new EventTarget(), { hidden: false })
    const removeListener = vi.spyOn(documentTarget, 'removeEventListener')
    vi.stubGlobal('document', documentTarget)
    const position = Promise.withResolvers<{ x: number; y: number }>()
    const setWindowSizeLock = vi.fn()
    const setWindowPosition = vi.fn()
    const unsubscribeMenu = vi.fn()
    const unsubscribeAi = vi.fn()
    const onAiStatus = vi.fn<Window['electron']['ipcRenderer']['on']>(() => unsubscribeAi)
    const onContextMenuCommand = vi.fn(() => unsubscribeMenu)
    const windowTarget = Object.assign(new EventTarget(), {
      electron: { ipcRenderer: { on: onAiStatus } },
      ztools: {
        getWindowPosition: () => position.promise,
        onContextMenuCommand,
        setWindowPosition,
        setWindowSizeLock
      }
    })
    const removeWindowListener = vi.spyOn(windowTarget, 'removeEventListener')
    vi.stubGlobal('window', windowTarget)
    const store = {
      currentPlugin: null,
      setAiRequestStatus: vi.fn(),
      availableUpdateInfo: { hasUpdate: false },
      dismissUpdateNotification: vi.fn()
    }
    const { state, unmount } = mountComposable(() =>
      useSearchBoxMenusAndWindow({}, store, shallowRef<HTMLInputElement>(), 'win32', vi.fn())
    )
    const start = state.handleMouseDown({
      target: { closest: () => null },
      screenX: 20,
      screenY: 30
    } as unknown as MouseEvent)
    const move = Object.assign(new Event('mousemove'), { screenX: 40, screenY: 60, buttons: 1 })

    try {
      expect(onContextMenuCommand).toHaveBeenCalledOnce()
      expect(onAiStatus).toHaveBeenCalledWith('ai-status-changed', expect.any(Function))
      const status = { pluginName: 'demo', pluginPath: '/plugins/demo', status: 'receiving' }
      onAiStatus.mock.calls[0][1](status)
      expect(store.setAiRequestStatus).toHaveBeenCalledWith(status)

      if (locked) {
        position.resolve({ x: 10, y: 10 })
        await start
        expect(setWindowSizeLock).toHaveBeenCalledWith(true)
        documentTarget.dispatchEvent(move)
        expect(setWindowPosition).toHaveBeenCalledWith(30, 40)
      }

      // 仍可见的 visibilitychange 保留拖动，隐藏和失焦则立即停止。
      if (reason === 'visibilitychange') {
        documentTarget.dispatchEvent(new Event(reason))
        expect(setWindowSizeLock.mock.calls).toEqual([[true]])
        documentTarget.hidden = true
      }
      if (reason !== 'unmount') {
        const target = reason === 'blur' ? windowTarget : documentTarget
        target.dispatchEvent(new Event(reason))
        expect(setWindowSizeLock.mock.calls).toEqual(locked ? [[true], [false]] : [])
        expect(removeWindowListener).toHaveBeenCalledExactlyOnceWith('blur', expect.any(Function))
      }
    } finally {
      unmount()
    }

    // 已取消的坐标查询不得重新锁定窗口。
    position.resolve({ x: 10, y: 10 })
    await start
    expect(removeListener.mock.calls.map(([event]) => event)).toEqual([
      'mousemove',
      'mouseup',
      'pointercancel',
      'visibilitychange'
    ])
    expect(removeWindowListener).toHaveBeenCalledExactlyOnceWith('blur', expect.any(Function))
    expect(setWindowSizeLock.mock.calls).toEqual(locked ? [[true], [false]] : [])
    documentTarget.dispatchEvent(move)
    expect(setWindowPosition).toHaveBeenCalledTimes(locked ? 1 : 0)
    expect(unsubscribeMenu).toHaveBeenCalledOnce()
    expect(unsubscribeAi).toHaveBeenCalledOnce()
  })
})

it.each(['mouseup', 'pointercancel'])(
  '同帧内多次移动后，仅正常松手提交最终坐标（%s）',
  async (reason) => {
    const doc = Object.assign(new EventTarget(), { hidden: false, closest: () => null })
    vi.stubGlobal('document', doc)
    const setWindowPosition = vi.fn()
    const setWindowSizeLock = vi.fn()
    // 在下一帧执行前松手，验证最后一个待发坐标能否送到主进程。
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1)
    )
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal(
      'window',
      Object.assign(new EventTarget(), {
        electron: { ipcRenderer: { on: () => vi.fn() } },
        ztools: {
          getWindowPosition: async () => ({ x: 10, y: 10 }),
          onContextMenuCommand: () => vi.fn(),
          setWindowSizeLock,
          setWindowPosition
        }
      })
    )
    const { state, unmount } = mountComposable(() =>
      useSearchBoxMenusAndWindow(
        {},
        {
          currentPlugin: null,
          setAiRequestStatus: vi.fn(),
          availableUpdateInfo: { hasUpdate: false },
          dismissUpdateNotification: vi.fn()
        },
        shallowRef<HTMLInputElement>(),
        'win32',
        vi.fn()
      )
    )
    try {
      await state.handleMouseDown({
        target: doc,
        screenX: 20,
        screenY: 30
      } as unknown as MouseEvent)
      for (const screenX of [40, 90])
        doc.dispatchEvent(
          Object.assign(new Event('mousemove'), { screenX, screenY: 60, buttons: 1 })
        )
      expect(setWindowPosition).toHaveBeenCalledExactlyOnceWith(30, 40)
      doc.dispatchEvent(Object.assign(new Event(reason), { screenX: 90, screenY: 60, buttons: 0 }))
      expect(setWindowPosition).toHaveBeenLastCalledWith(reason === 'mouseup' ? 80 : 30, 40)
      expect(setWindowSizeLock).toHaveBeenLastCalledWith(false)
      expect(setWindowPosition.mock.invocationCallOrder.at(-1)).toBeLessThan(
        setWindowSizeLock.mock.invocationCallOrder.at(-1)!
      )
    } finally {
      unmount()
    }
  }
)
