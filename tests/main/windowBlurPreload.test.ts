import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

const ipcRenderer = Object.assign(new EventEmitter(), {
  send: vi.fn(),
  invoke: vi.fn().mockResolvedValue({})
})

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer,
  webUtils: {}
}))

afterEach(() => {
  vi.unstubAllGlobals()
  ipcRenderer.removeAllListeners()
})

it('共用预加载的浮层不轮询或申请截图，宿主仅在持有快照时跟随', async () => {
  // 使用独立事件目标模拟浮层和宿主共用的预加载环境，不创建真实窗口。
  const theme = Object.assign(new EventTarget(), { matches: true })
  const page = Object.assign(new EventTarget(), {
    matchMedia: () => theme,
    screenX: 0,
    screenY: 0,
    innerWidth: 800,
    innerHeight: 61
  })
  const style = { setProperty: vi.fn(), removeProperty: vi.fn() }
  const root = { style, setAttribute: vi.fn(), removeAttribute: vi.fn() }
  const frame = vi.fn(() => 1)
  const cancel = vi.fn()
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'linux' }, isMainFrame: { value: true } })
  )
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', { documentElement: root })
  vi.stubGlobal('requestAnimationFrame', frame)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  vi.stubGlobal(
    'Image',
    class {
      decode = vi.fn().mockResolvedValue(undefined)
    }
  )
  await import('../../src/preload/index')
  page.dispatchEvent(new Event('DOMContentLoaded'))
  page.dispatchEvent(new Event('resize'))
  theme.dispatchEvent(new Event('change'))
  expect(frame).not.toHaveBeenCalled()
  expect(ipcRenderer.send).not.toHaveBeenCalled()

  // 解码完成前更新半径，首次铺放也必须使用新值。
  const payload = {
    image: 'mock',
    backgroundWidth: 1920,
    backgroundHeight: 1080,
    originX: 0,
    originY: 0,
    bleed: 0,
    radius: 18
  }
  ipcRenderer.emit('update-window-blur', {}, payload, 1)
  ipcRenderer.emit('update-window-blur-radius', {}, 24)
  await Promise.resolve()
  expect(style.setProperty).toHaveBeenCalledWith('--window-blur-radius', '24px')
  expect(frame).toHaveBeenCalledOnce()
  page.dispatchEvent(new Event('resize'))
  expect(ipcRenderer.send).toHaveBeenCalledWith('window-blur:refresh', {
    width: 800,
    height: 61,
    dark: true
  })

  // 清除后未完成的旧解码不能重启循环或恢复图层。
  ipcRenderer.emit('update-window-blur', {}, payload, 2)
  ipcRenderer.emit('update-window-blur', {}, null, 3)
  await Promise.resolve()
  expect(cancel).toHaveBeenCalledWith(1)
  expect(frame).toHaveBeenCalledOnce()
  ipcRenderer.send.mockClear()
  page.dispatchEvent(new Event('resize'))
  theme.dispatchEvent(new Event('change'))
  expect(ipcRenderer.send).not.toHaveBeenCalled()
})
