import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  useSettingDialogWindow,
  type UseSettingDialogWindowReturn
} from '@ui/composables/useSettingDialogWindow'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

const unmounts: Array<() => void> = []
const open = vi.fn()
const ready = vi.fn()
const close = vi.fn()

/**
 * 模拟独立文档、窗口事件与 Teleport 容器，允许指定正文挂载失败。
 * @param mounted 子窗是否包含弹窗节点。
 * @returns 可观察材质和关闭状态的窗口替身。
 */
function makeWindow(mounted = true): EventTarget & {
  closed: boolean
  devicePixelRatio: number
  document: EventTarget & {
    documentElement: { setAttribute: ReturnType<typeof vi.fn>; hasAttribute(name: string): boolean }
  }
} {
  // 各文档有独立的事件目标和触摸属性，不能复用宿主的事件监听。
  const flags = new Set<string>()
  const documentElement = {
    hasAttribute: (name: string) => flags.has(name),
    toggleAttribute: (name: string, enabled: boolean) =>
      enabled ? flags.add(name) : flags.delete(name),
    className: 'os-windows',
    classList: { contains: (name: string) => name === 'os-windows' },
    style: { length: 0, removeProperty: vi.fn() },
    getAttribute: (name: string) => (name === 'data-material' ? 'acrylic' : null),
    setAttribute: vi.fn()
  }
  return Object.assign(new EventTarget(), {
    closed: false,
    devicePixelRatio: 1,
    document: Object.assign(new EventTarget(), {
      documentElement,
      head: { childNodes: [], appendChild: vi.fn() },
      body: { style: { length: 0 }, appendChild: vi.fn() },
      createElement: () =>
        Object.assign(new EventTarget(), {
          setAttribute: vi.fn(),
          contains: () => mounted
        })
    })
  })
}

/**
 * 使用真实 Vue 生命周期创建一层弹窗，并等待异步测量和失败清理。
 * @returns 当前弹窗状态和强制关闭回调。
 */
async function mountDialog(): Promise<{
  dialog: UseSettingDialogWindowReturn
  onNativeClose: ReturnType<typeof vi.fn>
}> {
  const onNativeClose = vi.fn()
  let dialog!: UseSettingDialogWindowReturn
  const element = { getBoundingClientRect: () => ({ height: 120 }) } as HTMLElement
  const component = mountInVirtualDom({
    /**
     * 绑定测试弹窗的测量节点和取消回调。
     * @returns 空渲染函数，正文由子窗替身提供。
     */
    setup() {
      dialog = useSettingDialogWindow({
        isOpen: () => true,
        isEligible: () => true,
        getTargetWidth: () => 420,
        getTitle: () => '确认操作',
        getMeasureTargets: () => ({ dialogEl: element, headerEl: element }),
        onEscape: vi.fn(),
        onNativeClose
      })
      return () => null
    }
  })
  // 让首帧兜底计时器和 Vue 的卸载微任务都完成。
  unmounts.push(component.unmount)
  await vi.advanceTimersByTimeAsync(50)
  return { dialog, onNativeClose }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const host = Object.assign(makeWindow(), {
    open,
    setTimeout,
    ztools: {
      __settingDialogMaterial: vi.fn().mockResolvedValue('none'),
      __settingDialogReady: ready,
      __settingDialogClose: close
    }
  })
  vi.stubGlobal('window', host)
  vi.stubGlobal('document', host.document)
})

afterEach(() => {
  for (const unmount of unmounts.splice(0).reverse()) unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.useRealTimers()
})

it('首层开窗失败仍可使用页内弹窗', async () => {
  open.mockReturnValueOnce(null)
  const { dialog, onNativeClose } = await mountDialog()
  expect(dialog.fallbackToModal.value).toBe(true)
  expect(onNativeClose).not.toHaveBeenCalled()
})

it('嵌套子窗各自跟踪触摸和鼠标切换，不改写父窗的悬停状态', async () => {
  const parent = makeWindow()
  const child = makeWindow()
  open.mockReturnValueOnce(parent).mockReturnValueOnce(child)
  await mountDialog()
  await mountDialog()

  // 触摸期间即使收到另一文档的鼠标移动，也不解除子窗的触摸保护。
  child.document.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch' }))
  parent.document.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType: 'mouse' }))
  expect(document.documentElement.hasAttribute('data-z-touch')).toBe(false)
  expect(parent.document.documentElement.hasAttribute('data-z-touch')).toBe(false)
  expect(child.document.documentElement.hasAttribute('data-z-touch')).toBe(true)
  child.document.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType: '' }))
  expect(child.document.documentElement.hasAttribute('data-z-touch')).toBe(false)
})

it('仅缩放发生变化时重新上报 CSS 尺寸，普通 resize 不重复上报', async () => {
  const child = makeWindow()
  open.mockReturnValueOnce(child)
  await mountDialog()
  child.dispatchEvent(new Event('resize'))
  await vi.advanceTimersByTimeAsync(20)
  expect(ready).toHaveBeenCalledOnce()
  child.devicePixelRatio = 1.25
  child.dispatchEvent(new Event('resize'))
  await vi.advanceTimersByTimeAsync(20)
  expect(ready).toHaveBeenCalledTimes(2)
  expect(ready).toHaveBeenLastCalledWith(open.mock.calls[0][1], 420, 120)
})

it.each(['open', 'document', 'mount', 'ready'])(
  '嵌套 %s 失败仅取消本次操作并保留父窗',
  async (stage) => {
    const form = makeWindow()
    open.mockReturnValueOnce(form)
    const parent = await mountDialog()
    expect(form.document.documentElement.setAttribute).toHaveBeenCalledWith('data-material', 'none')
    expect(parent.dialog.canConfirm()).toBe(true)
    if (stage === 'open') open.mockReturnValueOnce(null)
    else if (stage === 'document') open.mockReturnValueOnce({ document: null })
    else open.mockReturnValueOnce(makeWindow(stage !== 'mount'))
    if (stage === 'ready')
      ready.mockImplementationOnce(() => {
        throw new Error('IPC failed')
      })
    const child = await mountDialog()
    expect(child.dialog.fallbackToModal.value).toBe(false)
    expect(child.dialog.canConfirm()).toBe(false)
    expect(child.onNativeClose).toHaveBeenCalledExactlyOnceWith(true)
    expect(close).toHaveBeenCalledExactlyOnceWith(open.mock.calls[1][1])
    expect(parent.dialog.canConfirm()).toBe(true)
    expect(parent.onNativeClose).not.toHaveBeenCalled()
  }
)

it('确认操作只允许存活的栈顶执行，重复销毁通知不会重复取消', async () => {
  const child = makeWindow()
  open.mockReturnValueOnce(makeWindow()).mockReturnValueOnce(child)
  const parent = await mountDialog()
  const top = await mountDialog()
  expect(parent.dialog.canConfirm()).toBe(false)
  expect(top.dialog.canConfirm()).toBe(true)
  child.closed = true
  expect(top.dialog.canConfirm()).toBe(false)
  const event = new CustomEvent('ztools-setting-dialog-closed', { detail: open.mock.calls[1][1] })
  window.dispatchEvent(event)
  window.dispatchEvent(event)
  expect(top.onNativeClose).toHaveBeenCalledExactlyOnceWith(true)
  expect(parent.dialog.canConfirm()).toBe(true)
  expect(close).not.toHaveBeenCalled()
})
