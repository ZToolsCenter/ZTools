import type { BrowserWindow, WebContentsView } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { activateWindowsPluginView } from '../../src/main/core/pluginViewVisibility'

/**
 * 创建可手动投递动画帧的视图，记录切换可见性时的节流状态。
 * @returns 含当前宿主、视图和帧信号的测试夹具。
 */
function createFixture(): {
  host: BrowserWindow
  view: WebContentsView
  contents: {
    isDestroyed: Mock<() => boolean>
    backgroundThrottling: boolean
    executeJavaScriptInIsolatedWorld: Mock<() => Promise<boolean>>
  }
  frame: PromiseWithResolvers<boolean>
  visibility: boolean[]
} {
  const frame = Promise.withResolvers<boolean>()
  const contents = {
    isDestroyed: vi.fn(() => false),
    backgroundThrottling: false,
    executeJavaScriptInIsolatedWorld: vi.fn(() => frame.promise)
  }
  const visibility: boolean[] = []
  const view = {
    webContents: contents,
    getBounds: () => ({ height: 500 }),
    setVisible: (visible: boolean) => {
      expect(contents.backgroundThrottling).toBe(true)
      visibility.push(visible)
    }
  } as unknown as WebContentsView
  const host = {
    isDestroyed: () => false,
    contentView: { children: [view] }
  } as unknown as BrowserWindow
  return { host, view, contents, frame, visibility }
}

describe('Windows 插件视图挂载', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', platform)
  })

  it('布局后同步可见性，收到渲染帧才恢复前台策略', async () => {
    const { host, view, contents, frame, visibility } = createFixture()
    activateWindowsPluginView(host, view)
    expect(visibility).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(50)
    expect(contents.backgroundThrottling).toBe(true)
    frame.resolve(true)
    await frame.promise
    expect(contents.backgroundThrottling).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('旧帧不能提前结束下一次挂载，也不能覆盖已经退出到缓存的策略', async () => {
    const { host, view, contents, frame } = createFixture()
    const next = Promise.withResolvers<boolean>()
    activateWindowsPluginView(host, view)
    contents.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(next.promise)
    activateWindowsPluginView(host, view)
    frame.resolve(true)
    await frame.promise
    expect(contents.backgroundThrottling).toBe(true)
    host.contentView.children.pop()
    next.resolve(true)
    await next.promise
    expect(contents.backgroundThrottling).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('零高度的后台功能不触发可见性切换', () => {
    const { host, view, contents, visibility } = createFixture()
    vi.spyOn(view, 'getBounds').mockReturnValue({ x: 0, y: 0, width: 800, height: 0 })
    activateWindowsPluginView(host, view)
    expect(visibility).toEqual([])
    expect(contents.backgroundThrottling).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('关闭插件后不再访问已销毁的渲染器', async () => {
    const { host, view, contents, frame } = createFixture()
    activateWindowsPluginView(host, view)
    contents.isDestroyed.mockReturnValue(true)
    frame.resolve(true)
    await frame.promise
    expect(contents.backgroundThrottling).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('未投递动画帧时解除临时节流，迟到的回调不再修改视图', async () => {
    const { host, view, contents, frame } = createFixture()
    activateWindowsPluginView(host, view)
    vi.runAllTimers()
    expect(contents.backgroundThrottling).toBe(false)
    contents.backgroundThrottling = true
    frame.resolve(true)
    await frame.promise
    expect(contents.backgroundThrottling).toBe(true)
  })

  it('页面导航中断帧等待时仍恢复原有前台策略', async () => {
    const { host, view, contents, frame } = createFixture()
    activateWindowsPluginView(host, view)
    frame.reject(new Error('navigation'))
    await Promise.resolve()
    expect(contents.backgroundThrottling).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('非 Windows 平台不改变原来的挂载行为', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
    const { host, view, contents, visibility } = createFixture()
    activateWindowsPluginView(host, view)
    expect(visibility).toEqual([])
    expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    expect(contents.backgroundThrottling).toBe(false)
  })
})
