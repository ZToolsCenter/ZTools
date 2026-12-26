import { describe, expect, it } from 'vitest'
import { buildCommandCatalog } from '../../src/main/core/commands/catalog'
import { CommandSearchEngine } from '../../src/main/core/commands/engine'
import { parseWindowsSettingsIndex } from '../../src/main/core/systemSettings/windowsSettingsIndex'
import {
  buildWindowsSettingsCatalog,
  mergeWindowsIndexes
} from '../../src/main/core/systemSettings/windowsSettingsCatalog'
import { resolveWindowsSettingTarget } from '../../src/main/core/systemSettings/windowsSettingsTargets'

const root = 'C:\\Windows'

const newest = `<?xml version="1.0"?>
<SearchableContents><SearchableContent>
  <Filename>password</Filename><Description>@new,-1</Description>
  <SettingPaths>
    <Path><Node Type="Page">SettingsPageSignInOptions</Node></Path>
    <Path><Node Type="Page">SettingsPageWrong</Node></Path>
  </SettingPaths>
  <HighKeywords>@@a.dll,-1@b.dll,-2</HighKeywords><Keywords>登录</Keywords>
</SearchableContent></SearchableContents>`

const legacy = `<SearchableContents><SearchableContent>
  <Filename>password</Filename><Description>@old,-1</Description>
  <Path><PageID>SettingsPageSignInOptions</PageID><PolicyIds>signinoptions-dynamiclock;signinoptions</PolicyIds></Path>
</SearchableContent></SearchableContents>`

describe('Windows 设置索引', () => {
  it('保留首条路径并使用旧索引补充新版页面的 URI', async () => {
    const { rows, pages } = mergeWindowsIndexes([
      parseWindowsSettingsIndex('\ufeff' + newest),
      parseWindowsSettingsIndex(legacy)
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      description: '@new,-1',
      keywords: ['@a.dll,-1', '@b.dll,-2', '登录'],
      page: 'SettingsPageSignInOptions'
    })
    const localized = new Map([
      ['@new,-1', '更改密码'],
      ['@a.dll,-1', '口令; 凭据'],
      ['@b.dll,-2', '身份验证；口令']
    ])
    const { settings } = await buildWindowsSettingsCatalog(rows, pages, localized, new Set(), root)
    expect(settings.find((setting) => setting.name === '更改密码')).toMatchObject({
      uri: 'ms-settings:signinoptions',
      keywords: ['口令', '凭据', '身份验证', '登录']
    })
    expect(settings.find((setting) => setting.name === '清空回收站')?.confirmDialog).toBeDefined()
  })

  it('拒绝文档类型声明和残缺 XML', () => {
    expect(() => parseWindowsSettingsIndex('<!DOCTYPE r><r/>')).toThrow()
    expect(() => parseWindowsSettingsIndex('<r><SearchableContent>')).toThrow()
  })

  it('保留经典控制面板页签和系统模块的独立参数', () => {
    expect(
      resolveWindowsSettingTarget('Microsoft.CredentialManager\\?SelectedVault=CredmanVault', root)
    ).toMatchObject({
      file: 'C:\\Windows\\System32\\control.exe',
      args: ['/name', 'Microsoft.CredentialManager', '/page', '?SelectedVault=CredmanVault']
    })
    expect(
      resolveWindowsSettingTarget(
        '%windir%\\system32\\rundll32.exe keymgr.dll,PRShowSaveWizardExW',
        root
      )
    ).toMatchObject({
      file: 'C:\\Windows\\System32\\rundll32.exe',
      args: ['C:\\Windows\\System32\\keymgr.dll,PRShowSaveWizardExW']
    })
    expect(
      resolveWindowsSettingTarget('rundll32.exe ..\\keymgr.dll,PRShowSaveWizardExW', root)
    ).toBeUndefined()
    expect(
      resolveWindowsSettingTarget('control.exe /name Microsoft.Sound & echo x', root)
    ).toBeUndefined()
    expect(resolveWindowsSettingTarget('https://elsewhere.invalid', root)).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('相同控制面板入口共享目标，不合并不同页签', async () => {
    const [row] = parseWindowsSettingsIndex(newest)
    const panel = 'Microsoft.CredentialManager'
    const rows = [panel, panel, panel + String.raw`\?SelectedVault=CredmanVault`].map(
      (deepLink, index) => ({
        ...row,
        id: 'test-' + index,
        description: '测试凭据' + index,
        deepLink
      })
    )
    const { settings, targets } = await buildWindowsSettingsCatalog(
      rows,
      new Map(),
      new Map(),
      new Set(),
      process.env.SystemRoot || root
    )
    const tasks = settings.filter((item) => item.name.startsWith('测试凭据'))
    expect(tasks).toHaveLength(3)
    expect(new Set(tasks.map((item) => item.uri)).size).toBe(3)
    const [first, second, tab] = tasks.map((item) => item.featureUri ?? item.uri)
    expect(first).toBe(second)
    expect(first).not.toBe(tab)
    expect(targets.get(tasks[0].uri)).toBeDefined()
    expect(targets.get(tasks[0].uri)).toBe(targets.get(tasks[1].uri))
    expect(targets.get(tasks[2].uri)).toMatchObject({
      args: ['/name', panel, '/page', '?SelectedVault=CredmanVault']
    })
  })

  it('关键词低于标题匹配且不会作为别名重复显示或高亮', () => {
    const catalog = buildCommandCatalog({
      apps: [],
      plugins: [],
      localShortcuts: [],
      disabledCommands: [],
      disabledPlugins: [],
      enabledMainPushPlugins: [],
      aliases: { '管理 Web 凭据': [{ alias: '另一个标题' }] },
      settings: [
        { name: '管理 Web 凭据', uri: 'vault', category: '控制面板', keywords: ['密码'] },
        { name: '更改密码', uri: 'ms-settings:signinoptions', category: '系统设置' }
      ]
    })
    const result = new CommandSearchEngine(catalog).query(
      {
        context: {
          searchQuery: '密码',
          pastedText: null,
          pastedFiles: null,
          pastedImage: false
        }
      },
      { preference: {}, usage: [], recommendationPins: [] }
    )
    expect(result.bestSearchResults.map((item) => [item.name, item.highlightRanges])).toEqual([
      ['更改密码', [[2, 3]]],
      ['管理 Web 凭据', []]
    ])
  })

  it.runIf(process.platform === 'win32')(
    '去重静态与动态重合项并吸收别名与关键词，同时保留细粒度子任务',
    async () => {
      const systemRoot = process.env.SystemRoot || root
      const rows = [
        // 1. 同名不同 URI：静态「夜间模式」有精确子页 ms-settings:nightlight，动态落到父页 display。
        {
          id: 'dup-nightlight',
          description: '夜间模式',
          keywords: ['护眼'],
          page: 'SettingsPageDisplay',
          policyIds: '',
          deepLink: 'ms-settings:display',
          icon: '',
          condition: '',
          host: ''
        },
        // 2. 同 URI「X设置」后缀变体：应并入静态「声音」，而同页细粒度子任务应保留。
        {
          id: 'dup-sound-settings',
          description: '声音设置',
          keywords: ['音频总入口'],
          page: 'SettingsPageSound',
          policyIds: '',
          deepLink: 'ms-settings:sound',
          icon: '',
          condition: '',
          host: ''
        },
        {
          id: 'subtask-sound-input',
          description: '选择声音输入设备',
          keywords: ['麦克风输入'],
          page: 'SettingsPageSound',
          policyIds: '',
          deepLink: 'ms-settings:sound',
          icon: '',
          condition: '',
          host: ''
        },
        // 3. 同进程目标经典工具：应并入静态「编辑用户环境变量」并升级系统图标。
        {
          id: 'dup-env-vars',
          description: '编辑账户的环境变量',
          keywords: ['PATH'],
          page: '',
          policyIds: '',
          deepLink: '%windir%\\system32\\rundll32.exe sysdm.cpl,EditEnvironmentVariables',
          icon: '%windir%\\system32\\sysdm.cpl,-1',
          condition: '',
          host: ''
        }
      ]

      const { settings } = await buildWindowsSettingsCatalog(
        rows,
        new Map(),
        new Map(),
        new Set(),
        systemRoot
      )

      // 静态表内部不再包含重复的「日期和时间」、独立「系统属性」以及已归属系统应用的 Win11 UWP 应用。
      expect(settings.filter((item) => item.name === '日期和时间')).toHaveLength(1)
      expect(settings.find((item) => item.name === '系统属性')).toBeUndefined()
      expect(settings.find((item) => item.name === '编辑系统环境变量')?.keywords).toContain(
        '系统属性'
      )
      for (const appName of ['画图', '截图工具', '计算器', '记事本', 'Windows Terminal']) {
        expect(settings.find((item) => item.name === appName)).toBeUndefined()
      }
      // 非 System32 根目录的系统工具、回收站与 rundll32 序号入口均应获得真实系统图标 URL，无任何静态项缺失图标。
      expect(settings.find((item) => item.name === '注册表编辑器')?.icon).toContain('regedit.exe')
      expect(settings.find((item) => item.name === 'PowerShell')?.icon).toContain('powershell.exe')
      expect(settings.find((item) => item.name === '回收站')?.icon).toContain(
        encodeURIComponent('shell:::{645FF040-5081-101B-9F08-00AA002F954E}')
      )
      expect(settings.find((item) => item.name === '清空回收站')?.icon).toContain(
        encodeURIComponent('shell:::{645FF040-5081-101B-9F08-00AA002F954E}')
      )
      expect(settings.find((item) => item.name === '打开运行')?.icon).toBeDefined()
      expect(settings.every((item) => Boolean(item.icon))).toBe(true)

      // 1. 夜间模式仅保留一条，维持更精确的静态子页 URI 并吸收动态关键词。
      const nightlightItems = settings.filter((item) => item.name === '夜间模式')
      expect(nightlightItems).toHaveLength(1)
      expect(nightlightItems[0]).toMatchObject({
        uri: 'ms-settings:nightlight',
        keywords: expect.arrayContaining(['护眼'])
      })

      // 2. 声音设置并入静态「声音」关键词，同时保留细粒度子任务「选择声音输入设备」。
      expect(settings.find((item) => item.name === '声音设置')).toBeUndefined()
      expect(settings.find((item) => item.name === '声音')?.keywords).toEqual(
        expect.arrayContaining(['声音设置', '音频总入口'])
      )
      expect(settings.find((item) => item.name === '选择声音输入设备')).toMatchObject({
        uri: 'ms-settings:sound'
      })

      // 3. rundll32.exe 正确解析并与动态「编辑账户的环境变量」合并，且使用系统模块图标。
      expect(settings.find((item) => item.name === '编辑账户的环境变量')).toBeUndefined()
      const userEnv = settings.find((item) => item.name === '编辑用户环境变量')
      expect(userEnv).toMatchObject({
        uri: 'rundll32.exe sysdm.cpl,EditEnvironmentVariables',
        keywords: expect.arrayContaining(['编辑账户的环境变量', 'PATH'])
      })
      expect(userEnv?.icon).toContain(
        encodeURIComponent('windows-setting:%windir%\\system32\\sysdm.cpl,-1')
      )
    }
  )
})
