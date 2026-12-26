import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import {
  deduplicateResults,
  useSearchResults
} from '../../src/renderer/src/composables/useSearchResults'
import { useCommandDataStore } from '../../src/renderer/src/stores/commandDataStore'
import { useWindowStore } from '../../src/renderer/src/stores/windowStore'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

describe('deduplicateResults', () => {
  describe('非插件类型', () => {
    it('应去除同名同路径的重复项', () => {
      const results = [
        { name: 'Chrome', path: 'C:\\chrome.exe', type: 'app' },
        { name: 'Chrome', path: 'C:\\chrome.exe', type: 'app' }
      ]
      const deduped = deduplicateResults(results)
      expect(deduped).toHaveLength(1)
    })

    it('应保留不同名同路径的应用（核心特性）', () => {
      const results = [
        { name: '原神', path: 'C:\\launcher.exe', type: 'app' },
        { name: '米哈游启动器', path: 'C:\\launcher.exe', type: 'app' }
      ]
      const deduped = deduplicateResults(results)
      expect(deduped).toHaveLength(2)
    })

    it('应保留同名不同路径的应用', () => {
      const results = [
        { name: 'App', path: 'C:\\v1\\app.exe', type: 'app' },
        { name: 'App', path: 'C:\\v2\\app.exe', type: 'app' }
      ]
      const deduped = deduplicateResults(results)
      expect(deduped).toHaveLength(2)
    })

    it('应合并同一路径下不同显示名的系统应用别名', () => {
      const results = [
        {
          name: 'WeChat',
          path: '/Applications/WeChat.app',
          type: 'direct',
          subType: 'app'
        },
        {
          name: '微信',
          path: '/Applications/WeChat.app',
          type: 'direct',
          subType: 'app'
        }
      ]

      const deduped = deduplicateResults(results)

      expect(deduped).toHaveLength(1)
      expect(deduped[0].name).toBe('WeChat')
    })

    it('应兼容路径大小写和分隔符差异', () => {
      const results = [
        {
          name: 'WeChat',
          path: 'C:\\Program Files\\Tencent\\WeChat.exe',
          type: 'direct',
          subType: 'app'
        },
        {
          name: '微信',
          path: 'c:/program files/tencent/wechat.exe',
          type: 'direct',
          subType: 'app'
        }
      ]

      expect(deduplicateResults(results)).toHaveLength(1)
    })
  })

  describe('插件类型', () => {
    it('应用 path+featureCode 去重', () => {
      const results = [
        { name: '翻译', path: '/plugins/translate', type: 'plugin', featureCode: 'translate' },
        { name: '翻译', path: '/plugins/translate', type: 'plugin', featureCode: 'translate' }
      ]
      const deduped = deduplicateResults(results)
      expect(deduped).toHaveLength(1)
    })

    it('应保留同路径不同 featureCode 的插件', () => {
      const results = [
        { name: '翻译', path: '/plugins/translate', type: 'plugin', featureCode: 'translate' },
        { name: '词典', path: '/plugins/translate', type: 'plugin', featureCode: 'dict' }
      ]
      const deduped = deduplicateResults(results)
      expect(deduped).toHaveLength(2)
    })
  })

  describe('混合类型', () => {
    it('应同时处理插件和非插件', () => {
      const results = [
        { name: 'Chrome', path: 'C:\\chrome.exe', type: 'app' },
        { name: 'Chrome', path: 'C:\\chrome.exe', type: 'app' },
        { name: '翻译', path: '/plugins/translate', type: 'plugin', featureCode: 'translate' },
        { name: '翻译', path: '/plugins/translate', type: 'plugin', featureCode: 'translate' },
        { name: '原神', path: 'C:\\launcher.exe', type: 'app' },
        { name: '米哈游启动器', path: 'C:\\launcher.exe', type: 'app' }
      ]
      const deduped = deduplicateResults(results)
      expect(deduped).toHaveLength(4) // Chrome + 翻译 + 原神 + 米哈游启动器
    })
  })

  it('空数组应返回空数组', () => {
    expect(deduplicateResults([])).toEqual([])
  })

  it('应保留第一个出现的重复项', () => {
    const results = [
      { name: 'App', path: 'C:\\app.exe', type: 'app', extra: 'first' },
      { name: 'App', path: 'C:\\app.exe', type: 'app', extra: 'second' }
    ]
    const deduped = deduplicateResults(results)
    expect(deduped[0].extra).toBe('first')
  })
})

describe('useSearchResults 插件退出重挂载上下文重置', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('window', {
      ztools: {
        commands: {
          query: vi.fn(async ({ sessionId, requestId, context }) => ({
            sessionId,
            requestId,
            stateVersion: 1,
            bestSearchResults: [{ name: 'Demo', path: '/demo', type: 'app', resultId: 'r1' }],
            bestMatches: [],
            recommendations: [],
            windowCommands: [],
            panelResults: [],
            allListModeResults: [{ name: 'Demo', path: '/demo', type: 'app', resultId: 'r1' }],
            mainPushGroups: [],
            mainPushCandidates: [],
            context
          })),
          cancel: vi.fn(),
          releaseSearch: vi.fn()
        }
      }
    })
  })

  it('无活动窗口信息（如 Linux）退出插件重新挂载为空输入时，同步清空旧搜索与粘贴上下文且不发空查询 IPC', async () => {
    const commandStore = useCommandDataStore()
    const windowStore = useWindowStore()
    windowStore.currentWindow = null

    const props = reactive({
      searchQuery: 'hello',
      pastedText: 'stale-paste' as string | null
    })

    const Host = defineComponent({
      setup() {
        useSearchResults(props)
        return () => h('div')
      }
    })

    // 1. 先执行一次带搜索词与粘贴文本的查询，然后模拟进入插件导致搜索组件卸载。
    const firstMount = mountInVirtualDom(Host)
    await vi.waitFor(() => expect(commandStore.displayContext.searchQuery).toBe('hello'))
    firstMount.unmount()
    // 离开搜索页时 cancelQuery() 不传新输入，此时 store 仍保留离开前的 searchQuery / pastedText。
    expect(commandStore.displayContext.searchQuery).toBe('hello')
    expect(commandStore.displayContext.pastedText).toBe('stale-paste')

    const queryCallsBeforeReturn = (window.ztools.commands.query as ReturnType<typeof vi.fn>).mock
      .calls.length
    const cancelCallsBeforeReturn = (window.ztools.commands.cancel as ReturnType<typeof vi.fn>).mock
      .calls.length

    // 2. 退出插件返回空主页重新挂载搜索组件：同步清空旧上下文，且不发送多余空查询/取消 IPC。
    props.searchQuery = ''
    props.pastedText = null
    const secondMount = mountInVirtualDom(Host)
    try {
      expect(commandStore.displayContext.searchQuery).toBe('')
      expect(commandStore.displayContext.pastedText).toBeNull()
      expect(window.ztools.commands.query).toHaveBeenCalledTimes(queryCallsBeforeReturn)
      expect(window.ztools.commands.cancel).toHaveBeenCalledTimes(cancelCallsBeforeReturn)
    } finally {
      secondMount.unmount()
    }
  })
})
