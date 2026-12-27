import { promises as fs } from 'fs'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockShowMessageBox,
  mockIsQuerySupported,
  mockIsEmptySupported,
  mockNativeQuery,
  mockNativeEmpty,
  mockExecFile
} = vi.hoisted(() => ({
  mockShowMessageBox: vi.fn(),
  mockIsQuerySupported: vi.fn(() => true),
  mockIsEmptySupported: vi.fn(() => true),
  mockNativeQuery: vi.fn(),
  mockNativeEmpty: vi.fn(),
  mockExecFile: vi.fn()
}))

vi.mock('child_process', () => ({
  execFile: mockExecFile
}))

vi.mock('electron', () => ({
  dialog: {
    showMessageBox: mockShowMessageBox
  }
}))

vi.mock('../../src/main/core/native', () => ({
  TrashManager: {
    isQuerySupported: mockIsQuerySupported,
    isEmptySupported: mockIsEmptySupported,
    query: mockNativeQuery,
    empty: mockNativeEmpty
  }
}))

import { normalizeIconPath, SYSTEM_TRASH_ICON_URL } from '../../src/main/common/iconUtils'
import { buildCommandCatalog } from '../../src/main/core/commands/catalog'
import { readCommandCatalog } from '../../src/main/core/commands/catalogRead'
import {
  buildConfirmDetail,
  confirmAndEmptyTrash,
  emptySystemTrash,
  formatByteSize,
  getTrashCopy,
  isLegacyEmptyRecycleBinUri,
  LEGACY_EMPTY_RECYCLE_BIN_URI,
  querySystemTrash
} from '../../src/main/core/trashService'

/**
 * 为下一次命令调用安排输出或错误，模拟 GIO 两次独立的进程结果。
 * @param result 命令标准输出或执行错误。
 * @returns 无返回值。
 */
function queueGioResult(result: string | Error): void {
  mockExecFile.mockImplementationOnce(
    (
      _file: string,
      _args: string[],
      callback: (err: Error | null, output?: { stdout: string }) => void
    ) => {
      if (typeof result === 'string') callback(null, { stdout: result })
      else callback(result)
    }
  )
}

describe('trashService', () => {
  let tempRoot: string | null = null

  beforeEach(() => {
    vi.clearAllMocks()
    mockIsQuerySupported.mockReturnValue(true)
    mockIsEmptySupported.mockReturnValue(true)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true })
      tempRoot = null
    }
  })

  it('格式化字节大小与边界值', () => {
    expect(formatByteSize(-1)).toBe('')
    expect(formatByteSize(Number.NaN)).toBe('')
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(2048)).toBe('2 KB')
    expect(formatByteSize(1536 * 1024)).toBe('1.5 MB')
    expect(formatByteSize(150 * 1024 * 1024)).toBe('150 MB')
  })

  it('识别旧版 PowerShell 与内部回收站清理标识', () => {
    expect(isLegacyEmptyRecycleBinUri(LEGACY_EMPTY_RECYCLE_BIN_URI)).toBe(true)
    expect(isLegacyEmptyRecycleBinUri('  ztools-action:empty-recycle-bin  ')).toBe(true)
    expect(isLegacyEmptyRecycleBinUri('shell:RecycleBinFolder')).toBe(false)
  })

  it('normalizeIconPath 仅放行系统回收站图标协议，不透传任意 ztools-icon 本地路径', () => {
    expect(normalizeIconPath(SYSTEM_TRASH_ICON_URL, 'C:\\plugins\\demo')).toBe(
      SYSTEM_TRASH_ICON_URL
    )
    expect(normalizeIconPath('ztools-icon://C%3A%5Csecret.png', 'C:\\plugins\\demo')).toMatch(
      /^file:\/\//
    )
  })

  it('按平台区分回收站与废纸篓文案及确认详情', () => {
    expect(getTrashCopy('win32').actionTitle).toBe('清空回收站')
    expect(getTrashCopy('darwin').actionTitle).toBe('清倒废纸篓')

    expect(
      buildConfirmDetail({ success: true, itemCount: 8, totalSize: 12 * 1024 * 1024 }, 'win32')
    ).toBe('当前回收站包含 8 个项目（共 12 MB），清理后将永久删除，无法恢复。')

    expect(buildConfirmDetail({ success: true, itemCount: 3, totalSize: -1 }, 'darwin')).toBe(
      '当前废纸篓包含 3 个项目，清理后将永久删除，无法恢复。'
    )
  })

  it('回收站已空时直接提示并跳过确认框和清空调用', async () => {
    mockNativeQuery.mockResolvedValue({ success: true, itemCount: 0, totalSize: 0, hresult: 0 })
    const onConfirmed = vi.fn()
    const onEmptied = vi.fn()
    const onNotify = vi.fn()

    const outcome = await confirmAndEmptyTrash({
      platform: 'win32',
      onConfirmed,
      onEmptied,
      onNotify
    })

    expect(outcome).toEqual({ success: true, alreadyEmpty: true, cancelled: false })
    expect(mockShowMessageBox).not.toHaveBeenCalled()
    expect(mockNativeEmpty).not.toHaveBeenCalled()
    expect(onConfirmed).toHaveBeenCalledTimes(1)
    expect(onEmptied).toHaveBeenCalledExactlyOnceWith('empty')
    expect(onNotify).toHaveBeenCalledWith({ message: '回收站已经是空的', type: 'info' })
  })

  it('用户取消确认时不执行清空，且在 finally 中释放失焦隐藏保护', async () => {
    mockNativeQuery.mockResolvedValue({ success: true, itemCount: 5, totalSize: 4096 })
    mockShowMessageBox.mockResolvedValue({ response: 0 })
    const releaseBlur = vi.fn()
    const acquireBlurHideSuppression = vi.fn(() => releaseBlur)
    const fakeParent = {
      isDestroyed: () => false,
      isVisible: () => true
    } as unknown as Electron.BrowserWindow
    const onConfirmed = vi.fn()
    const onNotify = vi.fn()

    const outcome = await confirmAndEmptyTrash({
      platform: 'win32',
      parentWindow: fakeParent,
      acquireBlurHideSuppression,
      onConfirmed,
      onNotify
    })

    expect(outcome).toEqual({ success: true, alreadyEmpty: false, cancelled: true })
    expect(acquireBlurHideSuppression).toHaveBeenCalledTimes(1)
    expect(releaseBlur).toHaveBeenCalledTimes(1)
    expect(mockShowMessageBox).toHaveBeenCalledWith(fakeParent, expect.any(Object))
    expect(mockNativeEmpty).not.toHaveBeenCalled()
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(onNotify).not.toHaveBeenCalled()
  })

  it('用户确认后调用原生接口清空、刷新图标缓存并发送成功提示', async () => {
    mockNativeQuery.mockResolvedValue({ success: true, itemCount: 4, totalSize: 2048 })
    mockShowMessageBox.mockResolvedValue({ response: 1 })
    mockNativeEmpty.mockResolvedValue({
      success: true,
      alreadyEmpty: false,
      itemCount: 4,
      totalSize: 2048,
      hresult: 0
    })
    const onConfirmed = vi.fn()
    const onEmptied = vi.fn()
    const onNotify = vi.fn()

    const outcome = await confirmAndEmptyTrash({
      platform: 'win32',
      onConfirmed,
      onEmptied,
      onNotify
    })

    expect(outcome).toEqual({ success: true, alreadyEmpty: false, cancelled: false })
    expect(onConfirmed).toHaveBeenCalledTimes(1)
    expect(onEmptied).toHaveBeenCalledExactlyOnceWith('empty')
    expect(mockNativeEmpty).toHaveBeenCalledWith({
      noConfirmation: true,
      noProgressUi: true,
      noSound: false
    })
    expect(onNotify).toHaveBeenCalledWith({ message: '已清空回收站', type: 'success' })
  })

  it('并发调用 confirmAndEmptyTrash 时复用单飞任务，不重复弹窗或重复清空', async () => {
    const deferredDialog = Promise.withResolvers<{ response: number }>()
    mockNativeQuery.mockResolvedValue({ success: true, itemCount: 2, totalSize: 1024 })
    mockShowMessageBox.mockReturnValue(deferredDialog.promise)
    mockNativeEmpty.mockResolvedValue({
      success: true,
      alreadyEmpty: false,
      itemCount: 2,
      totalSize: 1024,
      hresult: 0
    })

    const first = confirmAndEmptyTrash({ platform: 'win32' })
    const second = confirmAndEmptyTrash({ platform: 'win32' })
    await vi.waitFor(() => expect(mockShowMessageBox).toHaveBeenCalledTimes(1))

    deferredDialog.resolve({ response: 1 })
    const [r1, r2] = await Promise.all([first, second])

    expect(r1).toEqual(r2)
    expect(mockShowMessageBox).toHaveBeenCalledTimes(1)
    expect(mockNativeEmpty).toHaveBeenCalledTimes(1)
  })

  it('macOS 遇到 -1743 自动化权限拒绝时给出友好设置引导', async () => {
    mockNativeQuery.mockResolvedValue({ success: true, itemCount: 2, totalSize: -1 })
    mockShowMessageBox.mockResolvedValue({ response: 1 })
    mockNativeEmpty.mockResolvedValue({
      success: false,
      alreadyEmpty: false,
      itemCount: 2,
      totalSize: -1,
      errorNumber: -1743,
      error: 'Not authorized to send Apple events to Finder.'
    })
    const onNotify = vi.fn()

    const outcome = await confirmAndEmptyTrash({
      platform: 'darwin',
      onNotify
    })

    expect(outcome.success).toBe(false)
    expect(outcome.error).toContain('自动化')
    expect(onNotify).toHaveBeenCalledWith({
      message: '请在「系统设置 → 隐私与安全性 → 自动化」中允许 ZTools 控制访达',
      type: 'error'
    })
  })

  it('macOS 原生模块返回 unsupported 时自动回退 osascript 且不改写 Finder 警告设置', async () => {
    mockNativeEmpty.mockResolvedValue({
      success: false,
      unsupported: true,
      alreadyEmpty: false,
      itemCount: -1,
      totalSize: -1
    })
    mockExecFile.mockImplementation(
      (
        _file: string,
        args: string[],
        callback: (err: Error | null, result?: { stdout: string; stderr: string }) => void
      ) => {
        if (args[1]?.includes('count of items')) {
          callback(null, { stdout: '3\n', stderr: '' })
          return
        }
        expect(args[1]).toBe('tell application "Finder" to empty trash')
        expect(args[1]).not.toContain('warns before emptying')
        callback(null, { stdout: '', stderr: '' })
      }
    )

    const result = await emptySystemTrash({}, 'darwin')
    expect(result).toMatchObject({ success: true, alreadyEmpty: false, itemCount: 3 })
  })

  it('Linux 优先通过 gio list trash:/// 统计多卷项目，gio 非 ENOENT 失败时不绕过强删', async () => {
    mockExecFile.mockImplementation(
      (
        file: string,
        args: string[],
        callback: (err: NodeJS.ErrnoException | null, result?: { stdout: string }) => void
      ) => {
        if (file === 'gio' && args[0] === 'list') {
          callback(null, { stdout: 'a.txt\nb.txt\n' })
          return
        }
        const permErr = Object.assign(new Error('Permission denied'), { code: 'EACCES' })
        callback(permErr)
      }
    )

    const query = await querySystemTrash('linux')
    expect(query).toMatchObject({ success: true, itemCount: 2 })

    const empty = await emptySystemTrash({}, 'linux')
    expect(empty.success).toBe(false)
    expect(empty.error).toContain('Permission denied')
  })

  it('Linux 仅在 gio 清空后复查无剩余项目时通知刷新空桶图标', async () => {
    queueGioResult('demo.txt\n')
    queueGioResult('')
    queueGioResult('')
    const onEmptied = vi.fn()
    const result = await confirmAndEmptyTrash({ platform: 'linux', skipConfirm: true, onEmptied })
    expect(result).toEqual({ success: true, alreadyEmpty: false, cancelled: false })
    expect(mockExecFile.mock.calls.map(([file, args]) => [file, args])).toEqual([
      ['gio', ['list', 'trash:///']],
      ['gio', ['trash', '--empty']],
      ['gio', ['list', 'trash:///']]
    ])
    expect(onEmptied).toHaveBeenCalledExactlyOnceWith('empty')
  })

  it.each([
    { verification: 'one\ntwo\n', message: '仍剩余 2 项' },
    {
      verification: new Error('GVfs unavailable'),
      message: '无法验证回收站是否已清空：GVfs unavailable'
    },
    {
      verification: Object.assign(new Error('gio missing'), { code: 'ENOENT' }),
      message: '无法验证回收站是否已清空：gio missing'
    }
  ])('Linux gio 复查异常不得回退或报成功（$message）', async ({ verification, message }) => {
    // 即使复查时 gio 消失，也不得读取或删除本地回收站。
    tempRoot = await mkdtemp(path.join(tmpdir(), 'ztools-trash-verify-'))
    vi.stubEnv('XDG_DATA_HOME', tempRoot)
    const lstat = vi.spyOn(fs, 'lstat')
    queueGioResult('one\ntwo\n')
    queueGioResult('')
    queueGioResult(verification)
    const onEmptied = vi.fn()
    const onNotify = vi.fn()
    const result = await confirmAndEmptyTrash({
      platform: 'linux',
      skipConfirm: true,
      onEmptied,
      onNotify
    })
    expect(result.success).toBe(false)
    expect(result.error).toContain(message)
    expect(onNotify).toHaveBeenCalledExactlyOnceWith({ type: 'error', message: result.error })
    expect(onEmptied).not.toHaveBeenCalled()
    expect(lstat).not.toHaveBeenCalled()
  })

  it.each([
    { operation: 'lstat', code: 'EACCES' },
    { operation: 'lstat', code: 'ENOENT' },
    { operation: 'rm', code: 'EIO' },
    { operation: 'rm', code: 'ENOENT' },
    { operation: 'unlink', code: 'EACCES' },
    { operation: 'unlink', code: 'ENOENT' }
  ] as const)('Linux 本地回退仅忽略 ENOENT（$operation / $code）', async ({ operation, code }) => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'ztools-trash-errors-'))
    vi.stubEnv('XDG_DATA_HOME', tempRoot)
    const trash = path.join(tempRoot, 'Trash')
    await mkdir(path.join(trash, 'files'), { recursive: true })
    await mkdir(path.join(trash, 'info'))
    await writeFile(path.join(trash, 'files', 'demo.txt'), 'trash')
    await writeFile(path.join(trash, 'info', 'demo.txt.trashinfo'), 'info')
    queueGioResult(Object.assign(new Error('gio missing'), { code: 'ENOENT' }))

    // 保留三层真实目录校验，仅在处理快照中的条目时注入异常。
    const error = Object.assign(new Error(code), { code })
    if (operation === 'lstat') {
      const originalLstat = fs.lstat
      vi.spyOn(fs, 'lstat').mockImplementation(async (file) => {
        if (path.basename(String(file)) === 'demo.txt') throw error
        return originalLstat(file)
      })
    } else {
      vi.spyOn(fs, operation).mockRejectedValueOnce(error)
    }

    const result = await emptySystemTrash({}, 'linux')
    expect(vi.mocked(fs[operation]).mock.lastCall?.[0]).toContain('demo.txt')
    expect(result.success).toBe(code === 'ENOENT')
    if (code !== 'ENOENT') expect(result.error).toContain(code)
  })

  it('Linux 缺少 gio 时若 Trash 子目录是符号链接则拒绝删除外部真实目录', async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'ztools-trash-boundary-'))
    const xdgHome = path.join(tempRoot, 'xdg')
    const outsideDir = path.join(tempRoot, 'outside')
    const outsideFile = path.join(outsideDir, 'precious.txt')
    await mkdir(path.join(xdgHome, 'Trash', 'files'), { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await writeFile(outsideFile, 'do-not-delete')
    await writeFile(path.join(xdgHome, 'Trash', 'files', 'demo.txt'), 'trash')

    // 将 Trash/info 指向外部目录（Windows 上使用 junction 模拟目录符号链接）。
    await symlink(
      outsideDir,
      path.join(xdgHome, 'Trash', 'info'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    vi.stubEnv('XDG_DATA_HOME', xdgHome)
    mockExecFile.mockImplementation(
      (_file: string, _args: string[], callback: (err: NodeJS.ErrnoException) => void) => {
        callback(Object.assign(new Error('gio not found'), { code: 'ENOENT' }))
      }
    )

    const result = await emptySystemTrash({}, 'linux')
    expect(result.success).toBe(false)
    expect(result.error).toContain('合法真实目录')

    // 外部目录中的文件必须完好无损。
    const { readFile } = await import('node:fs/promises')
    expect(await readFile(outsideFile, 'utf8')).toBe('do-not-delete')
  })

  it('目录读取层能够将旧版静态清空回收站历史、固定项、超级面板文件夹与解析无缝恢复为 system 插件', () => {
    const catalog = buildCommandCatalog({
      apps: [],
      settings: [],
      localShortcuts: [],
      plugins: [
        {
          name: 'system',
          title: '系统',
          path: 'C:\\ZTools\\internal-plugins\\system',
          logo: 'file:///system.png',
          features: [
            {
              code: 'empty-recycle-bin',
              explain: '清空回收站',
              icon: SYSTEM_TRASH_ICON_URL,
              platform: ['win32', 'linux'],
              cmds: ['清空回收站', 'Empty Recycle Bin']
            }
          ]
        }
      ],
      disabledCommands: [],
      usageStats: [],
      aliases: {}
    })

    const legacyRecord = {
      name: '清空回收站',
      path: LEGACY_EMPTY_RECYCLE_BIN_URI,
      type: 'direct' as const,
      subType: 'system-setting' as const,
      cmdType: 'text' as const
    }

    const home = readCommandCatalog(catalog, {
      type: 'home',
      records: {
        history: [legacyRecord],
        pinned: [legacyRecord],
        superPanelPinned: [
          {
            isFolder: true,
            name: '系统',
            items: [legacyRecord, legacyRecord]
          }
        ]
      }
    })

    expect(home.history).toHaveLength(1)
    expect(home.history[0]).toMatchObject({
      type: 'plugin',
      pluginName: 'system',
      featureCode: 'empty-recycle-bin',
      icon: SYSTEM_TRASH_ICON_URL
    })
    expect(home.pinned).toHaveLength(1)
    expect(home.superPanelPinned).toHaveLength(1)
    expect(home.superPanelPinned[0].items).toHaveLength(2)

    const resolved = readCommandCatalog(catalog, {
      type: 'resolve',
      selected: legacyRecord,
      allowFeatureFallback: true
    })
    expect(resolved).toMatchObject({
      type: 'plugin',
      pluginName: 'system',
      featureCode: 'empty-recycle-bin'
    })
  })
})
