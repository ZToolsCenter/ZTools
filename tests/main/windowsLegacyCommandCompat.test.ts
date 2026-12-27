import { describe, expect, it, vi } from 'vitest'
import { commandServiceFixture } from '../helpers/commandService'
import { buildCommandCatalog } from '../../src/main/core/commands/catalog'
import { readCommandCatalog } from '../../src/main/core/commands/catalogRead'
import { CommandService } from '../../src/main/core/commands/service'
import { filterOutCommand } from '../../src/main/api/renderer/commandMatchers'
import { WINDOWS_SETTINGS } from '../../src/main/core/systemSettings/windowsSettings'
import { LEGACY_EMPTY_RECYCLE_BIN_URI } from '../../src/main/core/trashConstants'
import {
  buildWindowsSettingsCatalog,
  type WindowsSettingsCatalog
} from '../../src/main/core/systemSettings/windowsSettingsCatalog'
import { getCommandId } from '../../src/shared/commandShared'
import type { Command } from '../../src/shared/commandService'

const legacy = [
  ['打开运行', 'rundll32 shell32.dll,#61'],
  ['编辑用户环境变量', 'rundll32 sysdm.cpl,EditEnvironmentVariables'],
  ['日期和时间', 'timedate.cpl'],
  ['记事本', 'notepad.exe'],
  ['夜间模式', 'ms-settings:display'],
  ['编辑账户的环境变量', 'ztools-windows-setting:dup-env-vars']
].map<Command>(([name, path]) => ({ name, path, type: 'direct', subType: 'system-setting' }))
const canonical = [
  { name: '打开运行', path: 'rundll32.exe shell32.dll,#61' },
  { name: '编辑用户环境变量', path: 'rundll32.exe sysdm.cpl,EditEnvironmentVariables' },
  { name: '日期和时间', path: 'ms-settings:dateandtime' },
  { name: '记事本', path: 'notepad.exe' },
  { name: '夜间模式', path: 'ms-settings:nightlight' },
  { name: '编辑用户环境变量', path: 'rundll32.exe sysdm.cpl,EditEnvironmentVariables' }
]

/**
 * 构造含合并入口和同页子任务的 Windows 系统索引。
 * @returns 已校验的本机目录和启动目标。
 */
async function windowsCatalog(): Promise<WindowsSettingsCatalog> {
  const rows = [
    ['dup-nightlight', '夜间模式', 'ms-settings:display'],
    ['display-task', '缩放比例', 'ms-settings:display'],
    ['dup-env-vars', '编辑账户的环境变量', 'rundll32.exe sysdm.cpl,EditEnvironmentVariables'],
    ['other-env', '账户变量工具', 'rundll32.exe sysdm.cpl,EditEnvironmentVariables'],
    ['vault', '测试凭据', 'Microsoft.CredentialManager'],
    ['vault-copy', '测试凭据', 'Microsoft.CredentialManager']
  ].map(([id, description, deepLink]) => ({
    id,
    description,
    deepLink,
    keywords: [],
    page: '',
    policyIds: '',
    icon: '',
    condition: '',
    host: ''
  }))
  return buildWindowsSettingsCatalog(
    rows,
    new Map(),
    new Map(),
    new Set(),
    process.env.SystemRoot || 'C:\\Windows'
  )
}

describe.runIf(process.platform === 'win32')('旧版 Windows 指令兼容', () => {
  it('空应用目录中恢复历史、固定、面板及文件夹，执行时不复用过期规则', async () => {
    const { settings, targets } = await windowsCatalog()
    const { input } = commandServiceFixture({ settings, localAppSearchEnabled: false })
    // 模拟目录跨线程传输，避免依赖对象引用或全局别名状态。
    const catalog = buildCommandCatalog(structuredClone(input))
    const home = readCommandCatalog(catalog, {
      type: 'home',
      records: {
        history: legacy,
        pinned: legacy,
        superPanelPinned: [...legacy, { isFolder: true, items: legacy }]
      }
    })
    expect(home.history).toMatchObject(canonical)
    expect(home.pinned).toMatchObject(canonical)
    expect(home.superPanelPinned).toMatchObject([...canonical, { items: canonical }])
    for (const [i, selected] of legacy.entries()) {
      for (const command of [{ ...selected, ruleId: '旧规则' }, home.pinned[i]]) {
        expect(
          readCommandCatalog(catalog, {
            type: 'resolve',
            selected: command,
            allowFeatureFallback: false
          })
        ).toMatchObject(canonical[i])
      }
    }
    expect(targets.get(legacy[5].path)).toMatchObject({ kind: 'process' })
    expect(targets.get('ztools-windows-setting:vault-copy')).toBe(
      targets.get('ztools-windows-setting:vault')
    )
    expect(targets.has('ztools-windows-setting:unknown')).toBe(false)
    expect(catalog.canonical.filter((item) => item.name === '夜间模式')).toHaveLength(1)
    expect(catalog.commands.some((item) => item.name === '记事本')).toBe(false)
  })

  it.each([false, true])('首帧和完整目录均可恢复旧记录，本机索引已就绪 %s', async (ready) => {
    const { settings } = await windowsCatalog()
    const aliases: Command[] = [
      { type: 'direct', name: '账户变量工具', path: 'ztools-windows-setting:other-env' },
      { type: 'direct', name: '测试凭据', path: 'ztools-windows-setting:vault-copy' }
    ]
    const { input, storage, worker, sources, write, launch, queryMainPush, selectMainPush } =
      commandServiceFixture(
        { settings, localAppSearchEnabled: false },
        { 'pinned-commands': [...legacy, ...aliases] }
      )
    const service = new CommandService({
      worker,
      sources,
      write,
      launch,
      queryMainPush,
      selectMainPush,
      stateChanged: vi.fn(),
      read: (key) => storage.get(key),
      homeSources: async () => (ready ? input : { ...input, settings: WINDOWS_SETTINGS })
    })
    const expected = [
      ...canonical,
      canonical[1],
      { name: '测试凭据', path: 'ztools-windows-setting:vault' }
    ]
    const unique = [...canonical.slice(0, 5), expected[7]]
    expect((await service.getHome()).pinned).toMatchObject(ready ? unique : unique.slice(0, 5))
    expect(worker.publish).not.toHaveBeenCalled()
    // 历史面板可以直接提交索引 ID，启动器应收到目前仍能执行的真实路径。
    for (const command of [...legacy, ...aliases]) {
      expect(await service.execute('main', { command })).toMatchObject({ success: true })
    }
    expect(launch.mock.calls.map(([command]) => command)).toMatchObject(expected)
    expect((await service.getHome()).pinned).toMatchObject(unique)
    expect(storage.get('pinned-commands')).toMatchObject(unique)
  })

  it('本机索引合并后写回完整身份，首页可执行、取消固定与删除历史', async () => {
    const { settings } = await windowsCatalog()
    const record = {
      type: 'direct',
      name: '账户变量工具',
      path: 'ztools-windows-setting:other-env',
      ruleId: '旧规则'
    }
    const hidden = { type: 'direct', name: '隐藏项', path: '/unavailable' }
    const { service, storage, launch, write } = commandServiceFixture(
      { settings },
      { 'pinned-commands': [record, null, hidden], 'command-history': [record, hidden] }
    )
    const home = await service.getHome()
    expect(home.history).toMatchObject([canonical[1]])
    expect(home.pinned).toMatchObject([canonical[1]])
    expect(await service.execute('main', { command: home.pinned[0] })).toEqual({ success: true })
    expect(launch).toHaveBeenCalledWith(expect.objectContaining(canonical[1]))
    for (const [key, command] of [
      ['pinned-commands', home.pinned[0]],
      ['command-history', home.history[0]]
    ] as const) {
      const stored = storage.get(key)
      expect(stored[0]).not.toHaveProperty('ruleId')
      expect(filterOutCommand(stored, command.path, command.featureCode, command.name)).toEqual([
        hidden
      ])
    }
    write.mockClear()
    service.invalidate()
    await service.getHome()
    expect(write).not.toHaveBeenCalled()
  })

  it('按旧名称、旧路径和组合键恢复禁用状态与别名，已有新别名优先', async () => {
    const { settings } = await windowsCatalog()
    const old = getCommandId(legacy[2])
    const current = getCommandId({ ...legacy[2], ...canonical[2] })
    const alias = { alias: '旧日期' }
    const { input } = commandServiceFixture({
      settings,
      aliases: { [old]: [alias] },
      disabledCommands: [
        '::系统属性:text',
        'direct:system-setting:rundll32 shell32.dll,#61',
        getCommandId({
          ...legacy[5],
          name: '账户变量工具',
          path: 'ztools-windows-setting:other-env'
        })
      ]
    })
    const catalog = buildCommandCatalog(input)
    for (const name of ['编辑系统环境变量', '打开运行', '编辑用户环境变量'])
      expect(catalog.canonical.find((item) => item.name === name)?.disabled).toBe(true)
    expect(catalog.commands.filter((item) => item.name === alias.alias)).toHaveLength(1)
    input.aliases[current] = [{ alias: '新日期' }]
    const updated = buildCommandCatalog(input)
    expect(updated.commands.some((item) => item.name === alias.alias)).toBe(false)
    expect(updated.commands.filter((item) => item.name === '新日期')).toHaveLength(1)
  })

  it('纯名称直启仅在常规精确匹配为空时回退，隐藏工具不进入普通搜索', async () => {
    const { service, launch } = commandServiceFixture({ settings: WINDOWS_SETTINGS })
    for (const [target, path] of [
      ['系统属性', 'SystemPropertiesAdvanced.exe'],
      ['记事本', 'notepad.exe'],
      ['Windows Terminal', 'wt.exe']
    ]) {
      expect(await service.getTargetCandidates(target)).toMatchObject([{ path }])
      expect((await service.execute('shortcut', { target })).success).toBe(true)
      expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({ path }))
    }
    expect(await service.getTargetCandidates('system/记事本')).toEqual([])
    const result = await service.query('main', {
      sessionId: 'plain',
      requestId: 1,
      context: { searchQuery: '记事本', pastedFiles: null, pastedText: null, pastedImage: null }
    })
    expect(result.bestSearchResults.some((item) => item.path === 'notepad.exe')).toBe(false)
    const app = { name: '记事本', path: '/scanned' }
    const regular = commandServiceFixture({ apps: [app] })
    expect(await regular.service.getTargetCandidates(app.name)).toMatchObject([app])
  })

  it('禁用、歧义及未满足输入的同名指令不能借旧名称绕过校验', async () => {
    const settings = ['first', 'second'].map((uri) => ({
      uri,
      name: uri,
      category: '系统',
      legacyIdentities: [{ uri: 'old-' + uri, name: '合并任务' }]
    }))
    const { service, launch } = commandServiceFixture({
      settings,
      disabledCommands: [getCommandId(legacy[3])],
      plugins: [
        {
          name: '示例',
          path: '/example',
          features: [{ code: 'f', cmds: [{ type: 'regex', label: '画图', match: '/abc/' }] }]
        }
      ]
    })
    for (const target of ['记事本', '合并任务', '画图'])
      expect((await service.execute('shortcut', { target })).success).toBe(false)
    expect(launch).not.toHaveBeenCalled()
  })

  it('按扫描路径禁用记事本后，直启和预解析都不能转用旧工具', async () => {
    const app = { name: '记事本', path: 'shell:AppsFolder\\notepad' }
    const { service, launch } = commandServiceFixture({
      apps: [app],
      aliases: { '::记事本:text': [{ alias: '我的记事本' }] },
      disabledCommands: [getCommandId({ ...app, type: 'direct', subType: 'app' })]
    })
    for (const target of [app.name, '我的记事本']) {
      expect(await service.getTargetCandidates(target)).toEqual([])
      expect((await service.execute('shortcut', { target })).success).toBe(false)
    }
    expect(launch).not.toHaveBeenCalled()
  })

  it('完整目录只迁移归属明确的旧配置，同名任务共用的旧键保持不变', async () => {
    const settings = ['a', 'b'].map((uri) => ({
      uri,
      name: '同名任务',
      category: '系统',
      legacyIdentities: [{ uri: 'old-' + uri, name: '旧任务' }]
    }))
    const old = getCommandId({ ...legacy[0], path: 'old-a', name: '旧任务' })
    const current = getCommandId({ ...legacy[0], path: 'a', name: '同名任务' })
    const ambiguous = '::旧任务:text'
    const aliases = { [old]: [{ alias: '任务甲' }], [ambiguous]: [{ alias: '共用' }] }
    const disabledCommands = [ambiguous, old]
    const { service, storage, write } = commandServiceFixture(
      { settings, aliases, disabledCommands },
      { 'command-aliases': aliases, 'disable-commands': disabledCommands }
    )
    await service.getCatalog()
    expect(storage.get('disable-commands')).toEqual([ambiguous, current])
    expect(storage.get('command-aliases')).toEqual({
      [current]: aliases[old],
      [ambiguous]: aliases[ambiguous]
    })
    write.mockClear()
    service.invalidate()
    await service.getCatalog()
    expect(write).not.toHaveBeenCalled()
  })

  it.each(['::清空回收站:text', 'system:empty-recycle-bin:清空回收站:text'])(
    '禁用 %s 时旧入口和原生记录均不能回退到另一语言',
    async (disabled) => {
      const native: Command = {
        type: 'plugin',
        path: '/system',
        pluginName: 'system',
        featureCode: 'empty-recycle-bin',
        name: '清空回收站'
      }
      const old: Command = {
        type: 'direct',
        path: LEGACY_EMPTY_RECYCLE_BIN_URI,
        name: native.name
      }
      const english = { ...native, name: 'Empty Recycle Bin' }
      const alias = { ...native, name: '清理' }
      const { service, launch } = commandServiceFixture(
        {
          aliases: { [getCommandId(native)]: [{ alias: alias.name }] },
          plugins: [
            {
              name: 'system',
              path: native.path,
              features: [{ code: native.featureCode, cmds: [native.name, english.name] }]
            }
          ],
          disabledCommands: [disabled]
        },
        {
          'pinned-commands': [native, old, alias],
          'command-history': [old, native],
          'super-panel-pinned': [native, old]
        }
      )
      expect(await service.getHome()).toMatchObject({
        history: [],
        pinned: [],
        superPanelPinned: []
      })
      for (const command of [old, native, alias, { ...native, ruleId: '旧规则' }])
        expect((await service.execute('main', { command })).success).toBe(false)
      expect(launch).not.toHaveBeenCalled()
      expect((await service.execute('main', { command: english })).success).toBe(true)
    }
  )

  it('旧工具别名固定和历史写回原名后可以删除，未知别名不改写', async () => {
    const tool = legacy[3]
    const alias = { ...tool, name: '我的记事本' }
    const unknown = { ...tool, name: '未知工具' }
    const { service, storage, launch } = commandServiceFixture(
      { aliases: { '::记事本:text': [{ alias: alias.name }] } },
      { 'pinned-commands': [alias, unknown], 'command-history': [alias, unknown] }
    )
    const home = await service.getHome()
    expect(home.pinned).toMatchObject([tool])
    expect(home.history).toMatchObject([tool])
    for (const key of ['pinned-commands', 'command-history']) {
      const stored = storage.get(key)
      expect(stored).toMatchObject([tool, unknown])
      expect(filterOutCommand(stored, home.pinned[0].path, undefined, home.pinned[0].name)).toEqual(
        [unknown]
      )
    }
    expect((await service.execute('main', { command: home.pinned[0] })).success).toBe(true)
    expect(launch).toHaveBeenCalledWith(expect.objectContaining(canonical[3]))
  })

  it('保留同页其他任务，禁用夜间模式时不回退到屏幕', async () => {
    const { settings } = await windowsCatalog()
    const { input } = commandServiceFixture({
      settings,
      disabledCommands: [getCommandId({ ...legacy[4], ...canonical[4] })]
    })
    const catalog = buildCommandCatalog(input)
    const task = { ...legacy[4], name: '缩放比例' }
    const home = readCommandCatalog(catalog, {
      type: 'home',
      records: { history: [legacy[4], task], pinned: [], superPanelPinned: [] }
    })
    expect(home.history).toMatchObject([task])
    expect(
      readCommandCatalog(catalog, {
        type: 'resolve',
        selected: legacy[4],
        allowFeatureFallback: true
      })
    ).toBeUndefined()
  })

  it('仅路径的旧禁用键归属原页面，不影响同页子任务或更精确的新入口', async () => {
    const { settings } = await windowsCatalog()
    const { input } = commandServiceFixture({
      settings,
      disabledCommands: ['direct:system-setting:ms-settings:display']
    })
    const { canonical } = buildCommandCatalog(input)
    expect(canonical.find((item) => item.name === '屏幕')?.disabled).toBe(true)
    expect(canonical.find((item) => item.name === '缩放比例')?.disabled).toBe(false)
    expect(canonical.find((item) => item.name === '夜间模式')?.disabled).toBe(false)
  })

  it('其他平台不会恢复隐藏工具或改写同名数据', async () => {
    const platform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' })
      const { service, write, storage } = commandServiceFixture(
        {},
        { 'pinned-commands': [legacy[2], legacy[3]] }
      )
      expect(await service.getTargetCandidates('记事本')).toEqual([])
      expect((await service.getHome()).pinned).toEqual([])
      expect(storage.get('pinned-commands')).toEqual([legacy[2], legacy[3]])
      expect(write).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }
  })

  it('仅接受已移除工具的旧身份，应用扫描结果保持唯一', () => {
    const tools = [
      ['Windows Terminal', 'wt.exe'],
      ['记事本', 'notepad.exe'],
      ['计算器', 'calc.exe'],
      ['画图', 'mspaint.exe'],
      ['截图工具', 'snippingtool.exe']
    ].map<Command>(([name, path]) => ({ name, path, type: 'direct' }))
    const { input } = commandServiceFixture({
      apps: [{ name: '记事本', path: 'shell:AppsFolder\\notepad' }]
    })
    const catalog = buildCommandCatalog(input)
    expect(catalog.canonical.map((item) => item.name)).toEqual(['记事本'])
    const home = readCommandCatalog(catalog, {
      type: 'home',
      records: {
        history: [...tools, { ...tools[1], path: 'other.exe' }, { ...tools[1], name: '未知程序' }],
        pinned: [],
        superPanelPinned: []
      }
    })
    expect(home.history).toMatchObject(tools)
  })
})
