import { EventEmitter } from 'node:events'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

vi.mock('electron', () => ({
  app: { getFileIcon: vi.fn() },
  ipcMain: { handle: vi.fn() },
  shell: { openPath: vi.fn() }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: vi.fn(() => []), dbPut: vi.fn(() => ({ ok: true })) }
}))
vi.mock('../../src/main/utils/windowUtils', () => ({ openDialog: vi.fn() }))
vi.mock('../../src/main/core/commandLauncher', () => ({ launchApp: vi.fn() }))
vi.mock('../../src/main/common/iconUtils', () => ({
  toZToolsIconUrl: vi.fn((target: string) => `ztools-icon://${target}`)
}))

/** 模拟主窗口，只保留事件与销毁状态。 */
class FakeHostWindow extends EventEmitter {
  private destroyed = false

  /**
   * 标记窗口已被销毁。
   * @returns 无返回值。
   */
  markDestroyed(): void {
    this.destroyed = true
  }

  /**
   * 查询窗口是否已销毁。
   * @returns 已销毁时返回 true。
   */
  isDestroyed(): boolean {
    return this.destroyed
  }
}

/** 被测 API 类型，仅声明测试需要访问的成员。 */
type HostBindingApi = {
  init: (source: () => BrowserWindow | null) => void
  bindHostWindow: () => void
  scheduleScanScopeVerification: () => void
}

let api: HostBindingApi

beforeAll(async () => {
  // 延迟导入，确保 electron 等模块走上面的桩实现。
  const { LocalShortcutsAPI } = await import('../../src/main/api/renderer/localShortcuts')
  api = new LocalShortcutsAPI() as unknown as HostBindingApi
})

describe('主窗口显示事件绑定', () => {
  it('窗口销毁重建后重新绑定显示校验', () => {
    const first = new FakeHostWindow()
    const second = new FakeHostWindow()
    let current: FakeHostWindow | null = first
    const schedule = vi.spyOn(api, 'scheduleScanScopeVerification')

    api.init(() => current as unknown as BrowserWindow)
    expect(first.listenerCount('show')).toBe(1)

    // 模拟休眠回收：旧窗口销毁、新窗口接管宿主
    first.markDestroyed()
    current = second
    api.bindHostWindow()

    expect(second.listenerCount('show')).toBe(1)
    second.emit('show')
    expect(schedule).toHaveBeenCalled()
    schedule.mockRestore()
  })

  it('重复绑定同一窗口不会叠加监听', () => {
    const host = new FakeHostWindow()
    let current: FakeHostWindow | null = host
    const schedule = vi.spyOn(api, 'scheduleScanScopeVerification')
    api.init(() => current as unknown as BrowserWindow)

    api.bindHostWindow()
    api.bindHostWindow()

    expect(host.listenerCount('show')).toBe(1)
    // 销毁后不清引用会导致重建窗口拿不到钩子
    host.markDestroyed()
    current = new FakeHostWindow()
    api.bindHostWindow()
    expect(current.listenerCount('show')).toBe(1)
    schedule.mockRestore()
  })
})
