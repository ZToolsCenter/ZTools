import { describe, expect, it, vi } from 'vitest'
import { commandServiceFixture } from '../helpers/commandService'
import { buildCommandCatalog } from '../../src/main/core/commands/catalog'
import { readCommandCatalog } from '../../src/main/core/commands/catalogRead'
import { CommandService } from '../../src/main/core/commands/service'
import { WINDOWS_SETTINGS } from '../../src/main/core/systemSettings/windowsSettings'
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
    expect((await service.getHome()).pinned).toMatchObject(ready ? expected : canonical)
    expect(worker.publish).not.toHaveBeenCalled()
    // 历史面板可以直接提交索引 ID，启动器应收到目前仍能执行的真实路径。
    for (const command of [...legacy, ...aliases]) {
      expect(await service.execute('main', { command })).toMatchObject({ success: true })
    }
    expect(launch.mock.calls.map(([command]) => command)).toMatchObject(expected)
    expect((await service.getHome()).pinned).toMatchObject(expected)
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
