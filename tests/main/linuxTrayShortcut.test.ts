import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MainWindowShortcut } from '../../src/main/managers/window/mainWindowShortcut'
import { TrayController } from '../../src/main/managers/window/trayController'

const mocks = vi.hoisted(() => ({
  register: vi.fn(),
  registerDoubleTap: vi.fn(),
  install: vi.fn(() => ({ success: true, message: 'ok' })),
  menu: vi.fn(),
  settings: vi.fn()
}))

vi.mock('@electron-toolkit/utils', () => ({ platform: { isLinux: true } }))
vi.mock('electron', () => ({
  globalShortcut: { register: mocks.register, unregister: vi.fn(), unregisterAll: vi.fn() },
  nativeImage: { createFromPath: () => ({ setTemplateImage: vi.fn() }) },
  Menu: { buildFromTemplate: mocks.menu },
  Tray: class {
    setToolTip = vi.fn()
    on = vi.fn()
    setContextMenu = vi.fn()
  }
}))
vi.mock('../../src/main/core/applicationMessageBox', () => ({
  showApplicationMessageBox: vi.fn(async () => ({ response: 0 }))
}))
vi.mock('../../src/main/core/dndManager.js', () => ({ default: { manualEnabled: false } }))
vi.mock('../../src/main/core/doubleTapManager.js', () => ({
  default: { register: mocks.registerDoubleTap, unregister: vi.fn(), unregisterAll: vi.fn() }
}))
vi.mock('../../src/main/core/floatingOverlayWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/linuxShortcutIntegration', () => ({
  installGnomeShortcut: mocks.install
}))
vi.mock('../../src/main/api/shared/database', () => ({ default: { dbGet: mocks.settings } }))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

/**
 * 将真实快捷键控制器接到托盘，检查发布给 Linux 桌面的菜单。
 * @returns 快捷键控制器和当前托盘菜单的读取入口
 */
function setupTray(): {
  shortcut: MainWindowShortcut
  menu: () => Electron.MenuItemConstructorOptions[]
} {
  // 沿用窗口管理器的双向回调，测试注册后的菜单刷新。
  const shortcut = new MainWindowShortcut({
    toggleWindow: vi.fn(),
    toggleWindowFromDoubleTap: vi.fn(),
    refreshTrayMenu: () => tray.refreshTrayMenu(),
    releaseMouseTracking: vi.fn()
  })
  const tray = new TrayController({
    getShortcut: () => shortcut.getCurrentShortcut(),
    toggleFromClick: vi.fn(),
    toggleFromMenu: vi.fn(),
    showSettings: vi.fn(),
    markQuitting: vi.fn(),
    getHost: () => ({
      openSuperPanelAtCursor: vi.fn(),
      isFloatingBallEnabled: () => false,
      toggleFloatingBall: vi.fn(),
      checkUpdate: vi.fn()
    })
  })
  tray.createTray()
  return { shortcut, menu: () => mocks.menu.mock.lastCall![0] }
}

describe('Linux 托盘唤出快捷键', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'linux' })
    mocks.register.mockReturnValue(false)
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.clearAllMocks()
  })

  it('初始和首次注册失败都不显示候选值，仍可安装已保存的系统快捷键', async () => {
    const { shortcut, menu } = setupTray()
    expect(menu()[0].label).toBe('显示 / 隐藏')
    expect(shortcut.registerShortcut()).toBe(false)
    expect(menu()[0].label).toBe('显示 / 隐藏')
    mocks.settings.mockReturnValue({ hotkey: 'Ctrl+Space' })
    const install = menu().find((item) => item.label === '安装系统唤出快捷键…')!
    install.click!({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)
    await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledWith('Ctrl+Space'))
  })

  it('改绑失败仅在回滚成功时保留旧键，回滚失败后清除菜单提示', () => {
    const { shortcut, menu } = setupTray()
    mocks.register.mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true)
    expect(shortcut.registerShortcut()).toBe(true)
    expect(menu()[0].label).toBe('显示 / 隐藏 (Alt+Z)')
    expect(shortcut.registerShortcut('Ctrl+K')).toBe(false)
    expect(mocks.register).toHaveBeenLastCalledWith('Option+Z', expect.any(Function))
    expect(menu()[0].label).toBe('显示 / 隐藏 (Alt+Z)')
    expect(shortcut.registerShortcut('Ctrl+P')).toBe(false)
    expect(menu()[0].label).toBe('显示 / 隐藏')
  })

  it('双击绑定回滚成功后仍可见，注销后清除提示', () => {
    const { shortcut, menu } = setupTray()
    expect(shortcut.registerShortcut('Ctrl+Ctrl')).toBe(true)
    expect(shortcut.registerShortcut('Ctrl+P')).toBe(false)
    expect(mocks.registerDoubleTap).toHaveBeenCalledTimes(2)
    expect(menu()[0].label).toBe('显示 / 隐藏 (Ctrl+Ctrl)')
    shortcut.unregisterAllShortcuts()
    expect(menu()[0].label).toBe('显示 / 隐藏')
  })
})
