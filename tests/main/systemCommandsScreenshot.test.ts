import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executeSystemCommand } from '../../src/main/api/renderer/systemCommands'
import { screenCapture } from '../../src/main/core/screenCapture'

const mocks = vi.hoisted(() => ({
  writeImage: vi.fn(),
  showNotification: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  clipboard: { writeImage: mocks.writeImage },
  nativeImage: { createFromDataURL: vi.fn(() => ({ isEmpty: () => false })) },
  Notification: class MockNotification {
    show = mocks.showNotification
  },
  shell: {}
}))
vi.mock('../../src/main/core/screenCapture', () => ({ screenCapture: vi.fn() }))
vi.mock('../../src/main/managers/windowManager', () => ({
  default: { showWindow: vi.fn(), hideWindow: vi.fn() }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: vi.fn(() => []), dbPut: vi.fn() }
}))
vi.mock('../../src/main/core/native/index.js', () => ({ ColorPicker: { start: vi.fn() } }))
vi.mock('../../src/main/core/globalStyles', () => ({ GLOBAL_SCROLLBAR_CSS: '' }))
vi.mock('../../src/main/utils/common', () => ({ getExplorerFolderPathFromWindow: vi.fn() }))
vi.mock('../../src/main/utils/terminalLauncher', () => ({}))

describe('系统截图指令的预截图与宿主窗口策略', () => {
  const mainWindow = { id: 'main' } as unknown as BrowserWindow
  const panelWindow = { id: 'panel' } as unknown as BrowserWindow

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(screenCapture).mockResolvedValue({
      image: 'data:image/png;base64,AAAA',
      bounds: { x: 0, y: 0, width: 100, height: 100 }
    })
  })

  it('超级面板启动截图固定禁用预抓帧并传入面板宿主窗口', async () => {
    const result = await executeSystemCommand('screenshot', {
      mainWindow,
      pluginManager: null,
      isSuperPanelLaunch: true,
      hostWindow: panelWindow
    })

    expect(result).toMatchObject({ success: true })
    expect(screenCapture).toHaveBeenCalledWith(mainWindow, {
      autoConfirm: false,
      usePrimedFrame: false,
      hostWindows: [panelWindow]
    })
  })

  it('超级面板启动截图且面板窗口引用为空时仍固定禁用预抓帧', async () => {
    await executeSystemCommand('screenshot', {
      mainWindow,
      pluginManager: null,
      isSuperPanelLaunch: true,
      hostWindow: null
    })

    expect(screenCapture).toHaveBeenCalledWith(mainWindow, {
      autoConfirm: false,
      usePrimedFrame: false,
      hostWindows: [null]
    })
  })

  it('非超级面板来源的系统截图不额外覆盖预抓帧选项', async () => {
    await executeSystemCommand('screenshot', {
      mainWindow,
      pluginManager: null,
      isSuperPanelLaunch: false,
      hostWindow: null
    })

    expect(screenCapture).toHaveBeenCalledWith(mainWindow, {
      autoConfirm: false,
      hostWindows: [null]
    })
  })
})
