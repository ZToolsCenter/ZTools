import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { initZtoolsBaseEventHandler } from '../../internal-plugins/setting/src/events'
import { createSettingLifecycle } from '../../internal-plugins/setting/src/router/settingLifecycle'
import { loadVueSfc } from './helpers/loadVueSfc'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

// 使用设置插件依赖的 Vue Router，保留真实的重复导航和异步导航完成时序。
const require = createRequire(
  new URL('../../internal-plugins/setting/package.json', import.meta.url)
)
const { createRouter, createMemoryHistory } = require('vue-router')
type Router = Parameters<typeof createSettingLifecycle>[0]

/**
 * 创建使用内存路由的独立设置实例。
 * @returns 路由、导航记录和宿主生命周期回调。
 */
function setupLifecycle(): ReturnType<typeof createSettingLifecycle> & {
  router: Router
  replace: Mock<Router['replace']>
} {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: ['GeneralSetting', 'ScheduledTasks', 'LocalLaunch'].map((name) => ({
      path: '/' + name,
      name,
      component: {}
    }))
  })
  const replace = vi.fn(router.replace)
  router.replace = replace
  const lifecycle = createSettingLifecycle(router)
  return { router, replace, ...lifecycle }
}

describe('settings plugin page lifecycle', () => {
  const action = { type: 'text', payload: '', option: {} }
  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget())
    initZtoolsBaseEventHandler()
  })

  afterEach(() => vi.unstubAllGlobals())

  it('does not fetch scheduled tasks when command options arrive after unmount', async () => {
    const options = Promise.withResolvers<never[]>()
    const unsubscribe = vi.fn()
    const internal = {
      onScheduledTasksChanged: () => unsubscribe,
      getScheduledTasks: vi.fn()
    }
    vi.stubGlobal('window', { ztools: { internal } })
    const ScheduledTasks = loadVueSfc(
      'internal-plugins/setting/src/views/ScheduledTasksSetting/ScheduledTasksSetting.vue',
      {
        '@ui': { ZNavigationStack: () => null },
        '@ui/components/ZTooltip.vue': {},
        '@/components': { useToast: () => ({}) },
        '@/composables': { useZtoolsSubInput: () => ({}) },
        '@/utils': {},
        '@/views/ShortcutsSetting/ShortcutsSetting': {
          loadCommandTargetOptions: () => options.promise
        },
        '@shared/scheduledTasks': {},
        './components/ScheduledTaskEditor.vue': {},
        './ScheduledTasksSetting': {}
      }
    )

    // 让挂载期间的指令查询在页面已销毁后返回，复现退出与任务读取的竞争。
    const mounted = mountInVirtualDom(ScheduledTasks)
    mounted.unmount()
    options.resolve([])
    await options.promise
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(internal.getScheduledTasks).not.toHaveBeenCalled()
  })

  it('does not navigate on hide or kill, even when a pending navigation finishes', async () => {
    const { router, replace, enterSetting, leaveSetting, settingPageVisible } = setupLifecycle()
    enterSetting({ ...action, code: 'ui.router?router=ScheduledTasks' })
    await replace.mock.results[0].value
    expect(settingPageVisible.value).toBe(true)
    expect(router.currentRoute.value.name).toBe('ScheduledTasks')

    // 普通退出紧跟终止时，未完成的导航也不能重新挂载正文。
    const pending = router.replace({ name: 'GeneralSetting' })
    replace.mockClear()
    leaveSetting()
    expect(settingPageVisible.value).toBe(false)
    leaveSetting()
    await pending
    expect(replace).not.toHaveBeenCalled()
    expect(settingPageVisible.value).toBe(false)
  })

  it('waits for function, explicit and default routes, including same-page reuse', async () => {
    const { router, replace, enterSetting, leaveSetting, settingPageVisible } = setupLifecycle()
    window.addEventListener('function.local-launch-add', () => {
      void router.replace({ name: 'LocalLaunch' })
    })

    // 复用时只能挂载本次指定的页面，重复进入默认页也必须恢复正文。
    for (const [code, name] of [
      ['function.local-launch-add?router=LocalLaunch', 'LocalLaunch'],
      ['ui.router?router=ScheduledTasks', 'ScheduledTasks'],
      ['main', 'GeneralSetting'],
      ['main', 'GeneralSetting']
    ]) {
      replace.mockClear()
      enterSetting({ ...action, code })
      expect(replace).toHaveBeenCalledTimes(1)
      expect(settingPageVisible.value).toBe(false)
      await replace.mock.results[0].value
      expect(router.currentRoute.value.name).toBe(name)
      expect(settingPageVisible.value).toBe(true)
      leaveSetting()
    }
  })
})
