import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  WINDOWS_APP_ID,
  WINDOWS_ELECTRON_VERSION,
  WINDOWS_INSTALL_INFO_FILE,
  WINDOWS_NSIS_INSTALL_MARKER_FILE,
  WINDOWS_UPDATER_TYPE
} from '../../src/main/api/windowsInstallCompatibility'

const mocks = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    getPath: vi.fn(),
    setPath: vi.fn(),
    setAppUserModelId: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    requestSingleInstanceLock: vi.fn(),
    exit: vi.fn()
  },
  showErrorBox: vi.fn()
}))

vi.mock('electron', () => ({ app: mocks.app, dialog: { showErrorBox: mocks.showErrorBox } }))
vi.mock('../../src/main/utils/windowUtils', () => ({ isWindows11: () => true }))
vi.mock('../../src/main/utils/physicalFs.js', async () => ({
  physicalFs: (await import('node:fs')).default
}))

describe('Windows ZIP 版便携数据目录', () => {
  let sandbox: string
  let portableRoot: string
  let legacyRoot: string
  let homeDir: string
  let resourcesPath: string

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()

    // 每项测试都使用独立的程序、用户与旧数据目录。
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-portable-test-'))
    homeDir = path.join(sandbox, 'home')
    legacyRoot = path.join(sandbox, 'legacy')
    resourcesPath = path.join(sandbox, 'resources')
    portableRoot = path.join(sandbox, '.ztools')
    fs.mkdirSync(resourcesPath)
    fs.mkdirSync(path.join(legacyRoot, 'lmdb'), { recursive: true })
    fs.writeFileSync(
      path.join(resourcesPath, WINDOWS_INSTALL_INFO_FILE),
      JSON.stringify({
        schemaVersion: 1,
        appId: WINDOWS_APP_ID,
        electronVersion: WINDOWS_ELECTRON_VERSION,
        updater: WINDOWS_UPDATER_TYPE
      })
    )
    fs.writeFileSync(
      path.join(resourcesPath, 'app-update.yml'),
      'provider: github\nowner: ZToolsCenter\nrepo: ZTools\n'
    )

    vi.stubEnv('ZTOOLS_DATA_ROOT', undefined)
    vi.stubEnv('ZTOOLS_LEGACY_USER_DATA_PATH', undefined)
    vi.stubGlobal(
      'process',
      Object.create(process, {
        platform: { value: 'win32', configurable: true },
        resourcesPath: { value: resourcesPath },
        versions: { value: { ...process.versions, electron: WINDOWS_ELECTRON_VERSION } }
      })
    )
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir)
    mocks.app.isPackaged = true
    mocks.app.getPath.mockImplementation((name: string) =>
      name === 'exe' ? path.join(sandbox, 'ZTools.exe') : legacyRoot
    )
    // 模拟锁已被主实例占用，测试无需加载实际的数据与窗口模块。
    mocks.app.requestSingleInstanceLock.mockReturnValue(false)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(sandbox, { recursive: true, force: true })
  })

  it('在申请单实例锁前使用 exe 旁的目录，并隔离本机旧数据', async () => {
    fs.mkdirSync(portableRoot)
    vi.stubEnv('ZTOOLS_LEGACY_USER_DATA_PATH', legacyRoot)

    await import('../../src/main/index')
    const { getZToolsDataLayout, hasLegacyLmdb } =
      await import('../../src/main/core/appData/appDataPaths')
    const root = fs.realpathSync.native(portableRoot)
    expect(mocks.app.setPath.mock.calls).toEqual([
      ['userData', root],
      ['sessionData', root]
    ])
    expect(mocks.app.setPath.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.app.requestSingleInstanceLock.mock.invocationCallOrder[0]
    )
    expect(getZToolsDataLayout()).toMatchObject({
      root,
      pluginsPath: path.join(root, 'plugins'),
      legacyUserDataPath: null,
      legacyLmdbPath: null
    })
    expect(hasLegacyLmdb()).toBe(false)
    expect(fs.readdirSync(portableRoot)).toEqual([])
    expect(mocks.app.exit).toHaveBeenCalledWith(0)
  })

  it.each(['无便携目录', 'NSIS 安装', '旧版安装', '开发模式', '其他平台'])(
    '%s时沿用现有数据路径',
    async (mode) => {
      if (mode !== '无便携目录') fs.mkdirSync(portableRoot)
      if (mode === 'NSIS 安装')
        fs.writeFileSync(path.join(resourcesPath, WINDOWS_NSIS_INSTALL_MARKER_FILE), '')
      if (mode === '旧版安装') fs.unlinkSync(path.join(resourcesPath, WINDOWS_INSTALL_INFO_FILE))
      if (mode === '开发模式') mocks.app.isPackaged = false
      if (mode === '其他平台') Object.defineProperty(process, 'platform', { value: 'darwin' })

      const { configureAppDataRoot } =
        await import('../../src/main/core/appData/configureAppDataRoot')
      const { getZToolsDataLayout, hasLegacyLmdb } =
        await import('../../src/main/core/appData/appDataPaths')
      expect(configureAppDataRoot()).toBeUndefined()
      expect(mocks.app.setPath.mock.calls).toEqual([['userData', path.join(homeDir, '.ztools')]])
      expect(getZToolsDataLayout().legacyUserDataPath).toBe(legacyRoot)
      expect(hasLegacyLmdb()).toBe(true)
    }
  )

  it('更新源配置损坏时仍读取已经启用的便携数据', async () => {
    fs.mkdirSync(portableRoot)
    fs.writeFileSync(path.join(resourcesPath, 'app-update.yml'), 'invalid: [')
    await import('../../src/main/index')
    expect(mocks.app.setPath).toHaveBeenCalledWith('userData', fs.realpathSync.native(portableRoot))
  })

  it('显式测试数据目录优先于便携目录，并保留隔离的旧数据位置', async () => {
    const overrideRoot = path.join(sandbox, 'override')
    const isolatedLegacyRoot = path.join(sandbox, 'legacy-override')
    vi.stubEnv('ZTOOLS_DATA_ROOT', overrideRoot)
    vi.stubEnv('ZTOOLS_LEGACY_USER_DATA_PATH', isolatedLegacyRoot)
    fs.writeFileSync(portableRoot, '')

    await import('../../src/main/index')
    const { getZToolsDataLayout } = await import('../../src/main/core/appData/appDataPaths')
    expect(mocks.app.setPath.mock.calls).toEqual([['userData', overrideRoot]])
    expect(getZToolsDataLayout()).toMatchObject({
      root: overrideRoot,
      legacyUserDataPath: isolatedLegacyRoot
    })
    expect(mocks.showErrorBox).not.toHaveBeenCalled()
  })

  it('便携数据目录不可写时显示路径并阻止启动', async () => {
    fs.mkdirSync(portableRoot)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(fs, 'mkdtempSync').mockImplementationOnce(() => {
      throw new Error('EACCES')
    })

    await import('../../src/main/index')
    expect(mocks.showErrorBox).toHaveBeenCalledWith(
      '无法启动 ZTools',
      expect.stringContaining(portableRoot)
    )
    expect(mocks.app.setPath).not.toHaveBeenCalled()
    expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled()
    expect(mocks.app.exit).toHaveBeenCalledWith(1)
  })
})
