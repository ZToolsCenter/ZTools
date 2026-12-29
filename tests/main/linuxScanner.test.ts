import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import asyncFs from 'fs/promises'
import os from 'os'
import path from 'path'

// 扫描器只用到 common 中的缩写提取与 systemPaths 的目录枚举，mock 掉以避免引入 Electron 依赖。
vi.mock('../../src/main/utils/common', () => ({
  extractAcronym: (name: string) =>
    name
      .replace(/[^A-Za-z ]/g, '')
      .slice(0, 3)
      .toUpperCase()
}))
vi.mock('../../src/main/utils/systemPaths', async () => {
  const path = await import('path')
  const os = await import('os')
  /**
   * 复刻真实实现的 XDG 目录解析，测试只关心目录布局，不关心 Electron。
   * @returns XDG 应用目录列表。
   */
  const getLinuxApplicationPaths = (): string[] => {
    const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share')
    const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share')
      .split(':')
      .filter(Boolean)
    return [
      path.join(dataHome, 'applications'),
      ...dataDirs.map((dir) => path.join(dir, 'applications')),
      '/var/lib/flatpak/exports/share/applications',
      path.join(dataHome, 'flatpak/exports/share/applications')
    ]
  }
  return { getLinuxApplicationPaths }
})

import { scanApplications } from '../../src/main/core/commandScanner/linuxScanner'

/**
 * Linux 应用扫描：验证 Flatpak 通过符号链接导出的 .desktop 能被识别。
 */
describe('Linux 应用扫描', () => {
  let rootDir = ''
  let dataHome = ''
  let dataDir = ''
  let symlinksAvailable = true
  let originalDataHome: string | undefined
  let originalDataDirs: string | undefined

  /**
   * 创建一条 AppStream 结构下的 Flatpak 导出文件。
   * @param appId 应用 ID。
   * @param appName 应用显示名。
   * @returns 导出目录下 .desktop 绝对路径。
   */
  const createFlatpakExport = (appId: string, appName: string): string => {
    const exportShare = path.join(dataDir, 'exports', 'share')
    const applicationsDir = path.join(exportShare, 'applications')
    const iconDir = path.join(exportShare, 'icons', 'hicolor', '128x128', 'apps')
    const realDir = path.join(dataDir, 'app', appId, 'current', 'active', 'export', 'share')
    fs.mkdirSync(applicationsDir, { recursive: true })
    fs.mkdirSync(iconDir, { recursive: true })
    fs.mkdirSync(path.join(realDir, 'applications'), { recursive: true })
    fs.mkdirSync(path.join(realDir, 'icons', 'hicolor', '128x128', 'apps'), { recursive: true })

    fs.writeFileSync(
      path.join(realDir, 'applications', `${appId}.desktop`),
      [
        '[Desktop Entry]',
        `Name=${appName}`,
        `Exec=/usr/bin/flatpak run --branch=stable --arch=x86_64 --command=app ${appId}`,
        'Type=Application',
        `Icon=${appId}`,
        ''
      ].join('\n')
    )
    fs.writeFileSync(path.join(realDir, 'icons', 'hicolor', '128x128', 'apps', `${appId}.png`), '')

    // exports 下的 .desktop 与图标都是符号链接，这是 Flatpak 的真实布局。
    const linkPath = path.join(applicationsDir, `${appId}.desktop`)
    fs.symlinkSync(
      path.relative(applicationsDir, path.join(realDir, 'applications', `${appId}.desktop`)),
      linkPath
    )
    fs.symlinkSync(
      path.relative(
        iconDir,
        path.join(realDir, 'icons', 'hicolor', '128x128', 'apps', `${appId}.png`)
      ),
      path.join(iconDir, `${appId}.png`)
    )
    return linkPath
  }

  beforeAll(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-linux-scanner-'))
    dataHome = path.join(rootDir, 'data-home')
    dataDir = path.join(rootDir, 'data-dir')
    fs.mkdirSync(path.join(dataHome, 'applications'), { recursive: true })

    originalDataHome = process.env.XDG_DATA_HOME
    originalDataDirs = process.env.XDG_DATA_DIRS
    process.env.XDG_DATA_HOME = dataHome
    // Flatpak 会把 exports/share 追加进 XDG_DATA_DIRS，测试按同样布局设置。
    process.env.XDG_DATA_DIRS = path.join(dataDir, 'exports', 'share')

    // Windows 运行账号可能没有创建文件符号链接的权限，只跳过依赖链接的用例。
    const probe = path.join(rootDir, 'symlink-probe')
    try {
      const target = path.join(rootDir, 'symlink-target')
      fs.writeFileSync(target, '')
      fs.symlinkSync(target, probe, 'file')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTSUP') throw error
      symlinksAvailable = false
    }
  })

  afterAll(() => {
    if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = originalDataHome
    if (originalDataDirs === undefined) delete process.env.XDG_DATA_DIRS
    else process.env.XDG_DATA_DIRS = originalDataDirs
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('识别 Flatpak 符号链接导出的应用并解析图标', async ({ skip }) => {
    if (!symlinksAvailable) skip('当前运行账号无法创建文件符号链接')
    createFlatpakExport('com.example.FlatpakApp', 'Flatpak Example')

    const result = await scanApplications()
    const app = result.apps.find((item) => item.name === 'Flatpak Example')

    expect(app).toBeDefined()
    expect(app?.path).toContain('com.example.FlatpakApp')
    expect(app?.icon?.startsWith('file://')).toBe(true)
  })

  it('符号链接与目标文件同时存在时只保留一条', async ({ skip }) => {
    if (!symlinksAvailable) skip('当前运行账号无法创建文件符号链接')
    createFlatpakExport('com.example.Duplicated', 'Duplicated App')
    // 用户级目录再放一个指向同一真实文件的链接。
    fs.symlinkSync(
      path.join(
        dataDir,
        'app',
        'com.example.Duplicated',
        'current',
        'active',
        'export',
        'share',
        'applications',
        'com.example.Duplicated.desktop'
      ),
      path.join(dataHome, 'applications', 'com.example.Duplicated.desktop')
    )

    const result = await scanApplications()
    const duplicated = result.apps.filter((item) => item.name === 'Duplicated App')

    expect(duplicated).toHaveLength(1)
  })

  it('同一轮扫描共享主题枚举、图标命中和未命中，下一轮重新读取', async () => {
    const themeRoot = path.join(dataHome, 'icons')
    const iconDir = path.join(themeRoot, 'hicolor', '256x256', 'apps')
    const iconPath = path.join(iconDir, 'shared-icon.png')
    const missingIconPath = path.join(iconDir, 'missing-icon.png')
    fs.mkdirSync(iconDir, { recursive: true })
    fs.writeFileSync(iconPath, '')
    for (const [id, icon] of [
      'shared-icon',
      'shared-icon.png',
      'missing-icon',
      'missing-icon'
    ].entries()) {
      fs.writeFileSync(
        path.join(dataHome, 'applications', `shared-${id}.desktop`),
        [
          '[Desktop Entry]',
          `Name=Shared ${id}`,
          `Exec=shared-${id}`,
          'Type=Application',
          `Icon=${icon}`
        ].join('\n')
      )
    }

    const readdir = vi.spyOn(asyncFs, 'readdir')
    const access = vi.spyOn(asyncFs, 'access')
    try {
      const first = await scanApplications()
      expect(
        first.apps.filter((item) => item.name.startsWith('Shared ') && item.icon)
      ).toHaveLength(2)
      expect(readdir.mock.calls.filter(([dir]) => dir === themeRoot)).toHaveLength(1)
      expect(readdir.mock.calls.filter(([dir]) => dir === iconDir)).toHaveLength(1)
      expect(access.mock.calls.filter(([file]) => file === iconPath)).toHaveLength(1)
      expect(access.mock.calls.filter(([file]) => file === missingIconPath)).toHaveLength(0)

      fs.writeFileSync(missingIconPath, '')
      const second = await scanApplications()
      expect(
        second.apps.filter((item) => item.name.startsWith('Shared ') && item.icon)
      ).toHaveLength(4)
      expect(readdir.mock.calls.filter(([dir]) => dir === themeRoot)).toHaveLength(2)
      expect(access.mock.calls.filter(([file]) => file === missingIconPath)).toHaveLength(1)
    } finally {
      readdir.mockRestore()
      access.mockRestore()
    }
  })
})
