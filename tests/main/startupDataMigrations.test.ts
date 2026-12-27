import { beforeEach, describe, expect, it, vi } from 'vitest'
import path from 'path'
import { pathToFileURL } from 'url'
import { normalizePanelState } from '../../src/main/core/commands/panelState'
import { LEGACY_EMPTY_RECYCLE_BIN_URI } from '../../src/main/core/trashConstants'
import { getCommandId } from '../../src/shared/commandShared'
import { buildCommandCatalog } from '../../src/main/core/commands/catalog'
import { WINDOWS_SETTINGS } from '../../src/main/core/systemSettings/windowsSettings'

const mockDbGet = vi.hoisted(() => vi.fn())
const mockDbPut = vi.hoisted(() => vi.fn())
const mockDbRemove = vi.hoisted(() => vi.fn())

vi.mock('../../src/main/api/shared/database.js', () => ({
  default: {
    dbGet: mockDbGet,
    dbPut: mockDbPut,
    dbRemove: mockDbRemove
  }
}))

vi.mock('../../src/shared/pluginRuntimeNamespace.js', () => ({
  isDevelopmentPluginName: vi.fn((name: string) => name.endsWith('__dev')),
  toDevPluginName: vi.fn((name: string) => `${name}__dev`)
}))

vi.mock('../../src/main/core/internalPlugins.js', () => ({
  getInternalPluginPath: vi.fn(() => '/system'),
  isBundledInternalPlugin: vi.fn(() => false)
}))

import {
  cleanupLegacyWebSearchReferences,
  migrateLegacyWindowsCommands,
  migrateLegacyFileUrls,
  migrateHostStorageKeys
} from '../../src/main/core/startupDataMigrations'

describe('startupDataMigrations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.runIf(process.platform === 'win32')('迁移旧版 Windows 设置并保留面板内冲突的身份', () => {
    const commands = [
      ['打开运行', 'rundll32 shell32.dll,#61'],
      ['编辑用户环境变量', 'rundll32 sysdm.cpl,EditEnvironmentVariables'],
      ['日期和时间', 'timedate.cpl'],
      ['记事本', 'notepad.exe'],
      ['夜间模式', 'ms-settings:display'],
      ['编辑账户的环境变量', 'ztools-windows-setting:dup-env-vars'],
      ['系统属性', 'SystemPropertiesAdvanced.exe'],
      ['屏幕', 'ms-settings:display']
    ].map(([name, path]) => ({ name, path, type: 'direct', ruleId: '旧规则' }))
    const stores: Record<string, any[]> = {
      'command-history': structuredClone(commands),
      'pinned-commands': structuredClone(commands),
      'super-panel-pinned': [
        structuredClone(commands[1]),
        { isFolder: true, items: structuredClone(commands.filter((_, i) => i !== 1)) }
      ]
    }
    mockDbGet.mockImplementation((key: string) => structuredClone(stores[key]))
    mockDbPut.mockImplementation((key: string, value: any[]) => {
      stores[key] = value
    })

    migrateLegacyWindowsCommands()

    const expected = [
      { path: 'rundll32.exe shell32.dll,#61' },
      { path: 'rundll32.exe sysdm.cpl,EditEnvironmentVariables' },
      { path: 'ms-settings:dateandtime' },
      commands[3],
      { path: 'ms-settings:nightlight' },
      { name: '编辑用户环境变量', path: 'rundll32.exe sysdm.cpl,EditEnvironmentVariables' },
      { name: '编辑系统环境变量', path: 'SystemPropertiesAdvanced.exe' },
      commands[7]
    ]
    const unique = expected.filter((_, i) => i !== 5)
    expect(stores['command-history']).toMatchObject(unique)
    expect(stores['pinned-commands']).toMatchObject(unique)
    expect(stores['pinned-commands'][4]).not.toHaveProperty('ruleId')
    expect(stores['pinned-commands'][4].settingUri).toBe('ms-settings:nightlight')
    // 两个环境变量入口指向同一指令，保留后者原始键，避免面板重复校验失败。
    expect(stores['super-panel-pinned']).toMatchObject([
      expected[1],
      { items: [expected[0], ...expected.slice(2, 5), commands[5], ...expected.slice(6)] }
    ])
    mockDbPut.mockClear()
    migrateLegacyWindowsCommands()
    expect(mockDbPut).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'win32')('旧迁移已写回时仍修复重复日期、空槽和历史时间', () => {
    const date = { type: 'direct', path: 'ms-settings:dateandtime', name: '日期和时间' }
    const old = { ...date, path: 'timedate.cpl' }
    const hidden = { type: 'direct', path: '/hidden', name: '暂不可用' }
    const stores: Record<string, any> = {
      'pinned-commands': [date, null, hidden, date],
      'command-history': [
        { ...old, lastUsed: 1 },
        null,
        { ...hidden, lastUsed: 3 },
        { ...date, lastUsed: 2, useCount: 4 }
      ]
    }
    mockDbGet.mockImplementation((key: string) => structuredClone(stores[key]))
    mockDbPut.mockImplementation((key: string, value: any) => {
      stores[key] = value
    })

    migrateLegacyWindowsCommands()
    expect(stores['pinned-commands']).toEqual([date, hidden])
    expect(stores['command-history']).toEqual([
      { ...hidden, lastUsed: 3 },
      { ...date, lastUsed: 2, useCount: 4 }
    ])
    mockDbPut.mockClear()
    migrateLegacyWindowsCommands()
    expect(mockDbPut).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'win32')('旧禁用键与别名可在设置页移除，重建目录后不会恢复', () => {
    const system = {
      type: 'direct',
      subType: 'system-setting',
      path: 'SystemPropertiesAdvanced.exe',
      name: '编辑系统环境变量'
    }
    const current = getCommandId(system)
    const other = getCommandId({ ...system, path: 'other' })
    const trash = 'system:empty-recycle-bin:清空回收站:text'
    const stores: Record<string, any> = {
      'disable-commands': ['::系统属性:text', '::清空回收站:text', trash, other],
      'command-aliases': {
        '::系统属性:text': ['旧属性'],
        '::清空回收站:text': ['清理'],
        [current]: [{ alias: '新属性' }]
      }
    }
    mockDbGet.mockImplementation((key: string) => structuredClone(stores[key]))
    mockDbPut.mockImplementation((key: string, value: unknown) => {
      stores[key] = value
    })

    migrateLegacyWindowsCommands()
    expect(stores['disable-commands']).toEqual([current, trash, other])
    expect(stores['command-aliases']).toEqual({
      [current]: [{ alias: '新属性' }],
      [trash]: ['清理']
    })

    // 模拟设置页仅按当前身份启用和删除别名，同名不同路径的任务仍应禁用。
    stores['disable-commands'] = [other]
    stores['command-aliases'] = {}
    mockDbPut.mockClear()
    migrateLegacyWindowsCommands()
    expect(mockDbPut).not.toHaveBeenCalled()
    const catalog = buildCommandCatalog({
      settings: [...WINDOWS_SETTINGS, { name: system.name, uri: 'other', category: '系统' }],
      apps: [],
      localShortcuts: [],
      plugins: [
        {
          name: 'system',
          path: '/system',
          features: [{ code: 'empty-recycle-bin', cmds: ['清空回收站'] }]
        }
      ],
      aliases: stores['command-aliases'],
      disabledCommands: stores['disable-commands'],
      disabledPlugins: [],
      enabledMainPushPlugins: []
    })
    expect(catalog.canonical.find((item) => item.path === system.path)?.disabled).toBe(false)
    expect(catalog.canonical.find((item) => item.path === 'other')?.disabled).toBe(true)
    expect(catalog.canonical.find((item) => item.name === '清空回收站')?.disabled).toBe(false)
    const removed = ['旧属性', '新属性', '清理']
    expect(catalog.commands.some((item) => removed.includes(item.name))).toBe(false)
  })

  it.runIf(process.platform === 'win32').each(['顶层', '文件夹', '已迁移'])(
    '回收站原生指令位于%s时，清理冲突且面板可再次读取',
    (position) => {
      const native = {
        name: '清空回收站',
        path: '/system',
        type: 'plugin',
        pluginName: 'system',
        featureCode: 'empty-recycle-bin'
      }
      const old = { name: native.name, path: LEGACY_EMPTY_RECYCLE_BIN_URI, type: 'direct' }
      const other = { name: '其他项', path: '/other', type: 'direct' }
      const folder = {
        id: 'folder',
        name: '工具',
        isFolder: true,
        items: [position === '顶层' ? old : native, other]
      }
      let panel: any[] = [position === '文件夹' ? old : native, folder]
      mockDbGet.mockImplementation((key: string) =>
        key === 'super-panel-pinned' ? structuredClone(panel) : undefined
      )
      mockDbPut.mockImplementation((_key: string, value: any[]) => {
        panel = value
      })
      migrateLegacyWindowsCommands()
      const restored = normalizePanelState(panel)
      expect(restored.flatMap((item) => (item.isFolder ? item.items : [item]))).toEqual([
        native,
        other
      ])
      expect(restored.at(-1).items).toEqual(position === '文件夹' ? [native, other] : [other])
      mockDbPut.mockClear()
      migrateLegacyWindowsCommands()
      expect(mockDbPut).not.toHaveBeenCalled()
    }
  )

  it('非 Windows 不读取或回写 Windows 迁移数据', () => {
    const platform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' })
      migrateLegacyWindowsCommands()
      expect(mockDbGet).not.toHaveBeenCalled()
      expect(mockDbPut).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }
  })

  it('removes legacy web search command references from flat command lists', () => {
    const stores: Record<string, any[]> = {
      'command-history': [
        { path: '/system', type: 'plugin', featureCode: 'web-search-history' },
        { path: '/system', type: 'plugin', featureCode: 'clear' }
      ],
      'pinned-commands': [
        { path: '/system', type: 'plugin', featureCode: 'web-search-pinned' },
        { path: '/apps/foo', type: 'direct' }
      ],
      'command-usage-stats': [
        { path: '/system', type: 'plugin', featureCode: 'web-search-stats', useCount: 3 },
        { path: '/system', type: 'plugin', featureCode: 'clear', useCount: 1 }
      ],
      'cached-commands': [
        { path: '/system', type: 'plugin', featureCode: 'web-search-cached' },
        { path: '/system', type: 'plugin', featureCode: 'reboot' }
      ],
      'super-panel-pinned': []
    }
    mockDbGet.mockImplementation((key: string) => stores[key] || [])

    cleanupLegacyWebSearchReferences()

    expect(mockDbPut).toHaveBeenCalledWith('command-history', [
      { path: '/system', type: 'plugin', featureCode: 'clear' }
    ])
    expect(mockDbPut).toHaveBeenCalledWith('pinned-commands', [
      { path: '/apps/foo', type: 'direct' }
    ])
    expect(mockDbPut).toHaveBeenCalledWith('command-usage-stats', [
      { path: '/system', type: 'plugin', featureCode: 'clear', useCount: 1 }
    ])
    expect(mockDbPut).toHaveBeenCalledWith('cached-commands', [
      { path: '/system', type: 'plugin', featureCode: 'reboot' }
    ])
  })

  it('removes legacy web search commands from super panel folders', () => {
    const stores: Record<string, any[]> = {
      'command-history': [],
      'pinned-commands': [],
      'command-usage-stats': [],
      'cached-commands': [],
      'super-panel-pinned': [
        {
          id: 'folder-1',
          name: 'Folder',
          isFolder: true,
          items: [
            { path: '/system', type: 'plugin', featureCode: 'web-search-nested' },
            { path: '/system', type: 'plugin', featureCode: 'clear' }
          ]
        },
        {
          id: 'folder-2',
          name: 'Empty Folder',
          isFolder: true,
          items: [{ path: '/system', type: 'plugin', featureCode: 'web-search-only' }]
        },
        { path: '/system', type: 'plugin', featureCode: 'web-search-top' }
      ]
    }
    mockDbGet.mockImplementation((key: string) => stores[key] || [])

    cleanupLegacyWebSearchReferences()

    expect(mockDbPut).toHaveBeenCalledTimes(1)
    expect(mockDbPut).toHaveBeenCalledWith('super-panel-pinned', [
      { path: '/system', type: 'plugin', featureCode: 'clear' }
    ])
  })

  it('renames camel-case host keys and preserves canonical values', () => {
    const stores: Record<string, any> = {
      autoStartPlugin: ['legacy', 'shared'],
      'auto-start-plugin': ['current', 'shared'],
      detachedWindowSizes: { legacy: { width: 400 } },
      'detached-window-sizes': { current: { width: 500 } }
    }
    mockDbGet.mockImplementation((key: string) => stores[key] ?? null)

    migrateHostStorageKeys()

    expect(mockDbPut).toHaveBeenCalledWith('auto-start-plugin', ['current', 'shared', 'legacy'])
    expect(mockDbPut).toHaveBeenCalledWith('detached-window-sizes', {
      legacy: { width: 400 },
      current: { width: 500 }
    })
    expect(mockDbRemove).toHaveBeenCalledWith('autoStartPlugin')
    expect(mockDbRemove).toHaveBeenCalledWith('detachedWindowSizes')
  })

  it('converts the legacy mainPush denylist into the 3.0 allowlist', () => {
    const stores: Record<string, any> = {
      disabledMainPushPlugin: ['blocked'],
      plugins: [{ name: 'enabled' }, { name: 'blocked' }]
    }
    mockDbGet.mockImplementation((key: string) => stores[key] ?? null)

    migrateHostStorageKeys()

    expect(mockDbPut).toHaveBeenCalledWith('enabled-main-push-plugin', ['enabled'])
    expect(mockDbRemove).toHaveBeenCalledWith('disabledMainPushPlugin')
  })

  it('repairs migrated plugin, history, and avatar file URLs idempotently', () => {
    const homeDir = path.join(path.sep, 'Users', 'tester')
    const legacyUserDataPath = path.join(homeDir, 'Library', 'Application Support', 'ZTools')
    const oldPluginLogo = pathToFileURL(
      path.join(legacyUserDataPath, 'plugins', 'demo', 'logo.png')
    ).href
    const currentPluginLogo = pathToFileURL(
      path.join(homeDir, '.ztools', 'plugins', 'current', 'logo.png')
    ).href
    const stores: Record<string, any> = {
      plugins: [
        {
          name: 'demo',
          path: path.join(homeDir, '.ztools', 'plugins', 'demo'),
          logo: oldPluginLogo,
          features: [{ code: 'demo', icon: oldPluginLogo }]
        },
        { name: 'current', logo: currentPluginLogo }
      ],
      'command-history': [{ name: 'Demo', type: 'plugin', icon: oldPluginLogo }],
      'settings-general': {
        avatar: pathToFileURL(path.join(legacyUserDataPath, 'avatar', 'avatar.png')).href,
        homepage: 'https://example.com/image.png'
      }
    }
    mockDbGet.mockImplementation((key: string) => stores[key] ?? null)
    mockDbPut.mockImplementation((key: string, value: any) => {
      stores[key] = value
    })

    migrateLegacyFileUrls({ homeDir, legacyUserDataPath })

    const migratedPluginLogo = pathToFileURL(
      path.join(homeDir, '.ztools', 'plugins', 'demo', 'logo.png')
    ).href
    expect(mockDbPut).toHaveBeenCalledWith('plugins', [
      {
        name: 'demo',
        path: path.join(homeDir, '.ztools', 'plugins', 'demo'),
        logo: migratedPluginLogo,
        features: [{ code: 'demo', icon: migratedPluginLogo }]
      },
      { name: 'current', logo: currentPluginLogo }
    ])
    expect(mockDbPut).toHaveBeenCalledWith('command-history', [
      { name: 'Demo', type: 'plugin', icon: migratedPluginLogo }
    ])
    expect(mockDbPut).toHaveBeenCalledWith('settings-general', {
      avatar: pathToFileURL(path.join(homeDir, '.ztools', 'avatar', 'avatar.png')).href,
      homepage: 'https://example.com/image.png'
    })

    mockDbPut.mockClear()
    migrateLegacyFileUrls({ homeDir, legacyUserDataPath })
    expect(mockDbPut).not.toHaveBeenCalled()
  })
})
