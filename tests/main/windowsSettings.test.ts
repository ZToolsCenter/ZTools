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
})
