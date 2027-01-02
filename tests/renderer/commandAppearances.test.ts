import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope } from 'vue'
import {
  commandIcon,
  commandTitle,
  getCommandAppearance,
  highlightedCommandTitle,
  saveCommandAppearance,
  useCommandAppearances
} from '../../src/renderer/src/stores/commandAppearances'

const plugin = {
  type: 'plugin',
  pluginName: 'fixture',
  featureCode: 'translate',
  name: '翻译',
  cmdType: 'regex',
  icon: 'original.png',
  path: '/plugin',
  resultId: 'result',
  matchCmd: { type: 'regex', match: '.*' },
  highlightRanges: [[0, 0]] as Array<[number, number]>
}

describe('指令外观', () => {
  let data: unknown
  const dbGet = vi.fn(async () => data)
  const dbPut = vi.fn(async (_key: string, next: unknown) => {
    data = structuredClone(next)
    return { ok: true }
  })

  beforeEach(() => {
    data = {}
    vi.stubGlobal('window', { ztools: { dbGet, dbPut } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('即时刷新展示且不改动插件执行参数、原始标题或搜索身份', async () => {
    const original = structuredClone(plugin)
    const display = computed(() => [commandTitle(plugin), commandIcon(plugin)])
    await saveCommandAppearance(plugin, null)
    expect(display.value).toEqual(['翻译', 'original.png'])
    await saveCommandAppearance(plugin, { title: '  Translate  ', icon: ' 🌐 ' })
    expect(display.value).toEqual(['Translate', '🌐'])
    expect(dbPut).toHaveBeenLastCalledWith('command-appearances', {
      'fixture:translate:翻译:regex': { title: 'Translate', icon: '🌐' }
    })
    expect(plugin).toEqual(original)
    expect(getCommandAppearance({ ...plugin, cmdType: 'text' })).toBeUndefined()
    expect(getCommandAppearance({ ...plugin, pluginName: 'other' })).toBeUndefined()
    expect(getCommandAppearance({ ...plugin, name: '译文' })).toBeUndefined()
  })

  it('按路径兼容旧面板记录，恢复默认时保留其他指令', async () => {
    const app = { type: 'direct', subType: 'app', path: 'C:\\Tool.exe', name: '工具' }
    const legacy = { type: 'direct', path: 'C:/Tool.exe', name: 'Tool' }
    const shortcut = { ...app, subType: 'local-shortcut' }
    await saveCommandAppearance(app, { icon: '🔧' })
    expect(commandIcon(legacy)).toBe('🔧')
    expect(commandTitle(legacy)).toBe('Tool')
    expect(commandIcon(shortcut)).toBeUndefined()
    await saveCommandAppearance(shortcut, { title: '本地工具', icon: '  ' })
    await saveCommandAppearance(app, null)
    expect(commandTitle(legacy)).toBe('本地工具')
    expect(commandIcon(app)).toBeUndefined()
    expect(data).toEqual({ 'direct:local-shortcut:C:/Tool.exe': { title: '本地工具' } })
  })

  it('同页系统任务和同名文件互不覆盖', async () => {
    const task = { type: 'direct', subType: 'system-setting', path: 'ms-settings:', name: '设置' }
    await saveCommandAppearance(task, { title: '设置主页' })
    expect(commandTitle({ ...task, subType: undefined })).toBe('设置主页')
    expect(commandTitle({ ...task, name: '其他' })).toBe('其他')
    const file = { name: 'file.txt', path: '/a/file.txt', type: 'file' }
    await saveCommandAppearance(file, { title: '文档' })
    expect(commandTitle({ ...file, path: '/b/file.txt' })).toBe('file.txt')
  })

  it('不把原始名称的高亮范围套用到新标题', async () => {
    vi.stubGlobal('document', {
      createElement: () => ({
        textContent: '',
        get innerHTML() {
          return this.textContent.replaceAll('<', '&lt;')
        }
      })
    })
    await saveCommandAppearance(plugin, { title: '<中文翻译' })
    expect(highlightedCommandTitle(plugin, '翻')).toBe(
      '&lt;中文<mark class="highlight">翻</mark>译'
    )
    await saveCommandAppearance(plugin, { icon: '🌐' })
    expect(highlightedCommandTitle(plugin)).toBe('<mark class="highlight">翻</mark>译')
  })

  it('写入失败保留旧配置，不提前发布新外观', async () => {
    await saveCommandAppearance(plugin, { title: '已保存' })
    dbPut.mockResolvedValueOnce({ ok: false })
    await expect(saveCommandAppearance(plugin, null)).rejects.toThrow('保存指令外观失败')
    expect(commandTitle(plugin)).toBe('已保存')
  })

  it('从数据库初始化并响应其他窗口保存和重置的通知', async () => {
    const scope = effectScope()
    const peer = new BroadcastChannel('command-appearances')
    try {
      data = { 'fixture:translate:翻译:regex': { title: '首次读取', icon: 42 } }
      scope.run(useCommandAppearances)
      await vi.waitFor(() => expect(commandTitle(plugin)).toBe('首次读取'))
      expect(commandIcon(plugin)).toBe('original.png')
      data = {}
      peer.postMessage('changed')
      await vi.waitFor(() => expect(commandTitle(plugin)).toBe('翻译'))
      const notification = vi.fn()
      peer.onmessage = notification
      await saveCommandAppearance(plugin, { icon: '🌐' })
      await vi.waitFor(() => expect(notification).toHaveBeenCalledOnce())
    } finally {
      peer.close()
      scope.stop()
    }
  })
})
