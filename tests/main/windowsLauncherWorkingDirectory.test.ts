import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 回归测试：ZToolsCenter/ZTools#603
// 通过 ZTools 本地启动的程序应以其所在目录作为工作目录（对齐资源管理器双击行为），
// 否则子进程会继承 ZTools 主进程的 CWD（开机自启/提权时通常为 system32），
// 导致程序把相对路径解析到 C:\WINDOWS\system32 下而报权限错误。

const {
  mockLaunch,
  mockUwpLaunch,
  mockOpenPath,
  mockOpenExternal,
  mockSpawn,
  mockShowMessageBox,
  mockConfirmAndEmptyTrash,
  mockInvalidateTrashIcon,
  mockShowToast
} = vi.hoisted(() => ({
  mockLaunch: vi.fn(async () => ({ success: true, hresult: 0, stage: 'launched' })),
  mockUwpLaunch: vi.fn(() => ({
    success: true,
    hresult: 0,
    foregroundHresult: 0,
    foregroundPermissionGranted: true,
    processId: 1234,
    stage: 'completed'
  })),
  mockOpenPath: vi.fn(async () => ''),
  mockOpenExternal: vi.fn(async () => undefined),
  mockSpawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })),
  mockShowMessageBox: vi.fn(async () => ({ response: 0 })),
  mockConfirmAndEmptyTrash: vi.fn(async () => ({
    success: true,
    alreadyEmpty: false,
    cancelled: false
  })),
  mockInvalidateTrashIcon: vi.fn(),
  mockShowToast: vi.fn()
}))

vi.mock('child_process', () => ({ spawn: mockSpawn }))
vi.mock('electron', () => ({
  shell: { openPath: mockOpenPath, openExternal: mockOpenExternal }
}))
vi.mock('../../src/main/core/applicationMessageBox', () => ({
  showApplicationMessageBox: mockShowMessageBox
}))
vi.mock('../../src/main/core/native', () => ({
  UwpManager: { launchUwpApp: mockUwpLaunch },
  WindowsShellLauncher: { launch: mockLaunch }
}))
vi.mock('../../src/main/core/trashService', () => ({
  confirmAndEmptyTrash: mockConfirmAndEmptyTrash
}))
vi.mock('../../src/main/core/iconProtocol', () => ({
  invalidateSystemTrashIconCache: mockInvalidateTrashIcon
}))
vi.mock('../../src/main/api/plugin/toast', () => ({
  default: { showToast: mockShowToast }
}))

import {
  launchApp,
  resolveLaunchWorkingDirectory
} from '../../src/main/core/commandLauncher/windowsLauncher'

describe('resolveLaunchWorkingDirectory', () => {
  it('返回带路径 .exe 的所在目录（Windows 语义）', () => {
    expect(resolveLaunchWorkingDirectory('C:\\Program Files\\MyApp\\app.exe')).toBe(
      'C:\\Program Files\\MyApp'
    )
  })

  it('保留含空格/中文的目录', () => {
    expect(resolveLaunchWorkingDirectory('D:\\软件 目录\\子目录\\tool.exe')).toBe(
      'D:\\软件 目录\\子目录'
    )
  })

  it('对 PATH 中的裸 exe（无分隔符）返回 undefined', () => {
    expect(resolveLaunchWorkingDirectory('notepad.exe')).toBeUndefined()
  })

  it('对 .lnk 返回 undefined（由快捷方式自身的起始目录决定）', () => {
    expect(resolveLaunchWorkingDirectory('C:\\Users\\Me\\Desktop\\App.lnk')).toBeUndefined()
  })

  it('对非 exe 目标返回 undefined', () => {
    expect(resolveLaunchWorkingDirectory('C:\\docs\\readme.txt')).toBeUndefined()
  })
})

describe('launchApp 传递工作目录 (#603)', () => {
  beforeEach(() => {
    mockLaunch.mockClear()
    mockUwpLaunch.mockClear()
    mockUwpLaunch.mockReturnValue({
      success: true,
      hresult: 0,
      foregroundHresult: 0,
      foregroundPermissionGranted: true,
      processId: 1234,
      stage: 'completed'
    })
    mockOpenPath.mockClear()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('启动带完整路径的 exe 时，向原生启动器传入 exe 所在目录作为 workingDirectory', async () => {
    await launchApp('C:\\Program Files\\MyApp\\app.exe')

    expect(mockLaunch).toHaveBeenCalledTimes(1)
    const opts = mockLaunch.mock.calls[0][0]
    expect(opts.target).toBe('C:\\Program Files\\MyApp\\app.exe')
    expect(opts.workingDirectory).toBe('C:\\Program Files\\MyApp')
  })

  it('启动使用正斜杠的完整路径 exe 时，向原生启动器传入 exe 所在目录作为 workingDirectory', async () => {
    await launchApp('C:/Program Files/MyApp/app.exe')

    expect(mockLaunch).toHaveBeenCalledTimes(1)
    const opts = mockLaunch.mock.calls[0][0]
    expect(opts.target).toBe('C:/Program Files/MyApp/app.exe')
    expect(opts.workingDirectory).toBe('C:/Program Files/MyApp')
  })

  it('启动 .lnk 时不覆盖 workingDirectory（保持 undefined）', async () => {
    await launchApp('C:\\Users\\Me\\Desktop\\App.lnk')

    expect(mockLaunch).toHaveBeenCalledTimes(1)
    const opts = mockLaunch.mock.calls[0][0]
    expect(opts.workingDirectory).toBeUndefined()
  })

  it('PATH 中的裸 exe 通过 Explorer 启动且不覆盖工作目录', async () => {
    await launchApp('calc.exe')

    expect(mockLaunch).toHaveBeenCalledOnce()
    expect(mockLaunch.mock.calls[0][0].target).toBe('calc.exe')
    expect(mockLaunch.mock.calls[0][0].workingDirectory).toBeUndefined()
    expect(mockOpenPath).not.toHaveBeenCalled()
  })

  it('Explorer 启动裸 exe 失败后回退 shell.openPath', async () => {
    mockLaunch.mockResolvedValueOnce({ success: false, hresult: -1, stage: 'launch' })
    await launchApp('calc.exe')
    expect(mockLaunch).toHaveBeenCalledOnce()
    expect(mockOpenPath).toHaveBeenCalledWith('calc.exe')
  })
})

describe('launchApp 启动 UWP 应用', () => {
  beforeEach(() => {
    mockUwpLaunch.mockClear()
    mockUwpLaunch.mockReturnValue({
      success: true,
      hresult: 0,
      foregroundHresult: 0,
      foregroundPermissionGranted: true,
      processId: 1234,
      stage: 'completed'
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('原生激活成功时完成启动', async () => {
    await expect(
      launchApp('uwp:Microsoft.WindowsCalculator_8wekyb3d8bbwe!App')
    ).resolves.toBeUndefined()

    expect(mockUwpLaunch).toHaveBeenCalledWith('Microsoft.WindowsCalculator_8wekyb3d8bbwe!App')
  })

  it('原生激活失败时抛出包含阶段和 HRESULT 的错误', async () => {
    mockUwpLaunch.mockReturnValue({
      success: false,
      hresult: 0x80070002,
      foregroundHresult: 0,
      foregroundPermissionGranted: true,
      processId: 0,
      stage: 'activate-application'
    })

    await expect(launchApp('uwp:missing!App')).rejects.toThrow(
      'UWP 激活失败: stage=activate-application, hresult=0x80070002'
    )
  })

  it('前台权限转交失败时仍保留成功启动结果', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockUwpLaunch.mockReturnValue({
      success: true,
      hresult: 0,
      foregroundHresult: 0x80070005,
      foregroundPermissionGranted: false,
      processId: 1234,
      stage: 'completed'
    })

    await expect(
      launchApp('uwp:Microsoft.WindowsCalculator_8wekyb3d8bbwe!App')
    ).resolves.toBeUndefined()
    expect(warnSpy).toHaveBeenCalledWith(
      '[Launcher] UWP 已启动，但前台权限转交失败:',
      expect.objectContaining({
        foregroundHresultHex: '0x80070005',
        processId: 1234
      })
    )
  })
})

describe('launchApp 系统命令隐藏控制台与旧版清空回收站兼容', () => {
  beforeEach(() => {
    mockSpawn.mockClear()
    mockLaunch.mockClear()
    mockOpenPath.mockClear()
    mockOpenExternal.mockClear()
    mockShowMessageBox.mockReset()
    mockConfirmAndEmptyTrash.mockClear()
    mockInvalidateTrashIcon.mockClear()
    mockShowToast.mockClear()
  })

  it('带参数的 rundll32.exe 命令通过隐藏控制台方式启动，不回退到 openPath', async () => {
    await launchApp('rundll32.exe sysdm.cpl,EditEnvironmentVariables')

    expect(mockOpenPath).not.toHaveBeenCalled()
    expect(mockSpawn).toHaveBeenCalledWith(
      'cmd.exe',
      ['/c', 'rundll32.exe sysdm.cpl,EditEnvironmentVariables'],
      expect.objectContaining({ windowsHide: true })
    )
  })

  it('旧版 Clear-RecycleBin 历史记录命令直接路由到原生清空服务，不再拉起 PowerShell', async () => {
    await launchApp('PowerShell.exe -NoProfile -Command "Clear-RecycleBin -Force"', {
      type: 'warning',
      buttons: ['取消', '清空回收站'],
      title: '清空回收站',
      message: '确定？'
    })

    // 不依赖外部确认框，也不启动 PowerShell，统一由原生服务执行安全确认。
    expect(mockShowMessageBox).not.toHaveBeenCalled()
    expect(mockSpawn).not.toHaveBeenCalled()
    expect(mockConfirmAndEmptyTrash).toHaveBeenCalledTimes(1)
  })

  it('ztools-action:empty-recycle-bin 在通用协议分支之前拦截，不交给 Explorer', async () => {
    await launchApp('ztools-action:empty-recycle-bin')

    expect(mockLaunch).not.toHaveBeenCalled()
    expect(mockOpenExternal).not.toHaveBeenCalled()
    expect(mockConfirmAndEmptyTrash).toHaveBeenCalledTimes(1)
  })

  it('confirmDialog 未显式传入 cancelId 时，点击默认取消按钮（索引 0）应中止启动', async () => {
    mockShowMessageBox.mockResolvedValue({ response: 0 })

    await launchApp('C:\\Program Files\\MyApp\\app.exe', {
      type: 'warning',
      buttons: ['取消', '确认'],
      title: '确认',
      message: '继续吗？'
    })

    expect(mockShowMessageBox).toHaveBeenCalledTimes(1)
    expect(mockLaunch).not.toHaveBeenCalled()
  })
})
