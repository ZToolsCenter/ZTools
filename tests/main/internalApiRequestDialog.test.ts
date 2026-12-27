import { EventEmitter } from 'node:events'
import path from 'node:path'
import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import internalApiRequestDialog from '../../src/main/api/plugin/internalApiRequestDialog'

const { getMainWindow, withBlurHideSuppressed, send } = vi.hoisted(() => ({
  getMainWindow: vi.fn(),
  withBlurHideSuppressed: vi.fn(),
  send: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() },
  BrowserWindow: vi.fn(function (options: BrowserWindowConstructorOptions) {
    const window = new DialogWindow(options)
    windows.push(window)
    return window
  }),
  ipcRenderer: { send },
  nativeTheme: { shouldUseDarkColors: false },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1024, height: 768 } }) }
}))
vi.mock('../../src/main/managers/windowManager.js', () => ({
  default: { getMainWindow, withBlurHideSuppressed }
}))
vi.mock('../../src/main/api/plugin/pluginHostWindow', () => ({
  getPluginHostWindow: (_source: WebContents, anchor: BrowserWindow | null) => anchor
}))

const resolveChannel = 'internal-api-request-dialog:resolve'
const windows: DialogWindow[] = []
const source = { isDestroyed: () => false } as WebContents
const pending = new Set<string>()
const onDismiss = vi.fn()
const onApprove = vi.fn((name: string) => {
  pending.delete(name)
})
const onReject = vi.fn((name: string) => {
  pending.delete(name)
})
const handlers = {
  isPending: (name: string) => pending.has(name),
  onApprove,
  onReject,
  onDismiss
}

class DialogWindow extends EventEmitter {
  readonly webContents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(),
    mainFrame: {},
    setWindowOpenHandler: vi.fn()
  })
  readonly loadURL = vi.fn(async (_url: string) => {})
  readonly destroy = vi.fn(() => this.emit('closed'))
  readonly isDestroyed = vi.fn(() => false)
  readonly show = vi.fn()

  /**
   * 创建可捕获浏览器配置、IPC 和关闭事件的弹窗测试替身。
   * @param options 主进程传递的窗口配置。
   * @returns 可由用例控制事件的窗口。
   */
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super()
  }
}

interface DialogPreloadFixture {
  document: EventTarget
  boxes: (EventTarget & { value: string; checked: boolean })[]
  approve: EventTarget & { disabled: boolean; textContent: string }
  reject: EventTarget
  later: EventTarget
}

/**
 * 构造一个等待审批的权限请求。
 * @param name 发起请求的插件名。
 * @param apis 合并后的待审通道。
 * @returns 无返回值。
 */
function enqueue(name: string, apis: string[]): void {
  pending.add(name)
  internalApiRequestDialog.enqueue(name, { apis }, source)
}

/**
 * 导入真实 preload，使用可触发 DOM 事件的输入和按钮。
 * @param apis 此页面初始勾选的通道。
 * @param readyState 页面开始载入 preload 时的就绪状态。
 * @returns 可交互的页面元素。
 */
async function loadDialogPreload(
  apis: string[],
  readyState = 'loading'
): Promise<DialogPreloadFixture> {
  const document = new EventTarget()
  const approve = Object.assign(new EventTarget(), { disabled: true, textContent: '批准所选' })
  const reject = new EventTarget()
  const later = new EventTarget()
  const boxes = apis.map((value) => Object.assign(new EventTarget(), { value, checked: true }))
  const buttons = new Map([
    ['[data-testid="popup-approve"]', approve],
    ['[data-testid="popup-reject"]', reject],
    ['[data-testid="popup-later"]', later]
  ])
  vi.stubGlobal(
    'document',
    Object.assign(document, {
      readyState,
      querySelector: (selector: string) => buttons.get(selector),
      querySelectorAll: () => boxes
    })
  )
  vi.resetModules()
  await import('../../src/preload/internal-api-request')
  return { document, boxes, approve, reject, later }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  pending.clear()
  windows.length = 0
  getMainWindow.mockReturnValue(null)
  internalApiRequestDialog.init(handlers)
})

afterEach(() => {
  pending.clear()
  internalApiRequestDialog.sync()
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('internal API request dialog', () => {
  it('uses a sandboxed preload and denies navigation, new windows and subframe IPC', () => {
    const anchor = {
      isDestroyed: () => false,
      isVisible: () => true,
      getBounds: () => ({ x: 10, y: 20, width: 800, height: 600 })
    }
    getMainWindow.mockReturnValue(anchor)
    enqueue('alpha', ['internal:db-get'])
    const [window] = windows
    expect(window.options).toMatchObject({
      parent: anchor,
      modal: true,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(process.cwd(), 'out', 'preload', 'internal-api-request.js')
      }
    })
    const html = decodeURIComponent(window.loadURL.mock.calls[0][0].split(',')[1])
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'")
    expect(html).not.toMatch(/<script\b/i)
    for (const testId of [
      'permission-popup',
      'popup-api-option',
      'popup-approve',
      'popup-reject',
      'popup-later'
    ]) {
      expect(html).toContain(`data-testid="${testId}"`)
    }

    const contents = window.webContents
    const preventDefault = vi.fn()
    contents.emit('will-navigate', { preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(contents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
    window.emit('ready-to-show')
    expect(withBlurHideSuppressed).toHaveBeenCalledWith(expect.any(Function))
    expect(window.show).toHaveBeenCalledOnce()

    contents.ipc.emit(resolveChannel, { senderFrame: {} }, { action: 'reject' })
    expect(onReject).not.toHaveBeenCalled()
  })

  it('reloads merged requests and handles approve, reject and later through window IPC', async () => {
    enqueue('alpha', ['internal:db-get'])
    enqueue('beta', ['internal:db-get'])
    enqueue('gamma', ['internal:launch'])
    enqueue('alpha', ['internal:db-get', 'internal:db-put'])
    enqueue('beta', ['internal:db-get', 'internal:get-plugins'])
    const [alpha] = windows
    expect(windows).toHaveLength(1)
    expect(alpha.loadURL).toHaveBeenCalledTimes(2)
    expect(decodeURIComponent(alpha.loadURL.mock.calls[1][0])).toContain('internal:db-put')
    expect(alpha.options.modal).toBe(false)

    internalApiRequestDialog.init(handlers)
    expect(alpha.webContents.ipc.listenerCount(resolveChannel)).toBe(1)
    alpha.webContents.ipc.emit(
      resolveChannel,
      { senderFrame: alpha.webContents.mainFrame },
      { action: 'approve', apis: ['internal:db-put'] }
    )
    await vi.advanceTimersByTimeAsync(120)
    expect(onApprove).toHaveBeenCalledExactlyOnceWith('alpha', ['internal:db-put'])
    expect(onDismiss).toHaveBeenCalledWith('alpha')

    const beta = windows[1]
    expect(decodeURIComponent(beta.loadURL.mock.calls[0][0])).toContain('internal:get-plugins')
    alpha.webContents.ipc.emit(
      resolveChannel,
      { senderFrame: alpha.webContents.mainFrame },
      { action: 'reject' }
    )
    expect(onReject).not.toHaveBeenCalled()
    beta.webContents.ipc.emit(
      resolveChannel,
      { senderFrame: beta.webContents.mainFrame },
      { action: 'reject' }
    )
    await vi.advanceTimersByTimeAsync(120)
    expect(onReject).toHaveBeenCalledExactlyOnceWith('beta')
    expect(onDismiss).toHaveBeenCalledWith('beta')

    const gamma = windows[2]
    gamma.webContents.ipc.emit(
      resolveChannel,
      { senderFrame: gamma.webContents.mainFrame },
      { action: 'later' }
    )
    expect(gamma.destroy).toHaveBeenCalledOnce()
    expect(onDismiss).toHaveBeenCalledWith('gamma')
    expect(pending.has('gamma')).toBe(true)
  })

  it('dismisses requests handled elsewhere and skips resolved queue entries', async () => {
    enqueue('alpha', ['internal:db-get'])
    enqueue('beta', ['internal:db-put'])
    pending.clear()
    internalApiRequestDialog.sync()
    await vi.advanceTimersByTimeAsync(120)
    expect(windows).toHaveLength(1)
    expect(onDismiss.mock.calls).toEqual([['alpha'], ['beta']])
  })
})

describe('internal API request preload', () => {
  it('initializes and updates the count, submitting only checked APIs', async () => {
    const { document, approve, boxes } = await loadDialogPreload([
      'internal:db-get',
      'internal:db-put'
    ])
    expect(approve.disabled).toBe(true)
    document.dispatchEvent(new Event('DOMContentLoaded'))
    expect(approve.textContent).toBe('批准所选（2）')
    expect(approve.disabled).toBe(false)
    expect(send).not.toHaveBeenCalled()

    boxes[1].checked = false
    boxes[1].dispatchEvent(new Event('change'))
    expect(approve.textContent).toBe('批准所选（1）')
    approve.dispatchEvent(new Event('click'))
    expect(send).toHaveBeenCalledExactlyOnceWith(resolveChannel, {
      action: 'approve',
      apis: ['internal:db-get']
    })

    boxes[0].checked = false
    boxes[0].dispatchEvent(new Event('change'))
    expect(approve.disabled).toBe(true)
    approve.dispatchEvent(new Event('click'))
    expect(send).toHaveBeenCalledOnce()
    boxes[1].checked = true
    boxes[1].dispatchEvent(new Event('change'))
    expect(approve.disabled).toBe(false)
  })

  it('initializes immediately when ready and ignores an empty approval', async () => {
    const single = await loadDialogPreload(['internal:db-get'], 'interactive')
    expect(single.approve.textContent).toBe('批准所选（1）')
    const empty = await loadDialogPreload([], 'interactive')
    expect(empty.approve.disabled).toBe(true)
    expect(empty.approve.textContent).toBe('批准所选')
    empty.approve.dispatchEvent(new Event('click'))
    expect(send).not.toHaveBeenCalled()
  })

  it('sends rejection and later actions, including on Escape', async () => {
    const { document, reject, later } = await loadDialogPreload([], 'complete')
    reject.dispatchEvent(new Event('click'))
    later.dispatchEvent(new Event('click'))
    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
    document.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(send.mock.calls).toEqual([
      [resolveChannel, { action: 'reject' }],
      [resolveChannel, { action: 'later' }],
      [resolveChannel, { action: 'later' }]
    ])
  })
})
