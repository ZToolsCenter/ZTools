import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import {
  useGeneralSettings,
  type GeneralSettingsContext
} from '../../internal-plugins/setting/src/views/GeneralSetting/useGeneralSettings'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

vi.mock('@/constants', () => ({ DEFAULT_AVATAR: '', DEFAULT_PLACEHOLDER: '搜索' }))
vi.mock('@ui/utils/theme', () => ({ applyPrimaryColor: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  { subscription: '缺失', platform: 'linux' },
  { subscription: '抛错', platform: 'win32' }
])('悬浮球订阅$subscription时并行读取设置，并完成加载', async ({ subscription, platform }) => {
  const settings = Promise.withResolvers<{ opacity: number; hotkey: string }>()
  const getPlatform = vi.fn(() => platform)
  const dbGet = vi.fn(() => settings.promise)
  const getCurrentShortcut = vi.fn().mockResolvedValue('')
  const getLaunchAtLogin = vi.fn().mockResolvedValue(true)
  const getWindowMaterial = vi.fn().mockResolvedValue('acrylic')
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.stubGlobal('window', {
    ztools: {
      internal: {
        getPlatform,
        dbGet,
        getCurrentShortcut,
        getLaunchAtLogin,
        getWindowMaterial,
        onFloatingBallEnabledChanged:
          subscription === '抛错'
            ? vi.fn(() => {
                throw new Error('订阅失败')
              })
            : undefined
      }
    }
  })

  let state!: GeneralSettingsContext
  const { unmount } = mountInVirtualDom(
    defineComponent({
      /**
       * 在 Vue 生命周期内启动通用设置并保存其公开状态。
       * @returns 测试组件的渲染函数。
       */
      setup() {
        state = useGeneralSettings()
        return () => h('div')
      }
    })
  )

  try {
    // 数据库响应仍在等待时，其他独立读取已经发出，Windows 材质也无需等数据库。
    await vi.waitFor(() => {
      expect(getPlatform).toHaveBeenCalledOnce()
      expect(dbGet).toHaveBeenCalledExactlyOnceWith('settings-general')
      expect(getCurrentShortcut).toHaveBeenCalledOnce()
      expect(getLaunchAtLogin).toHaveBeenCalledOnce()
      expect(getWindowMaterial).toHaveBeenCalledTimes(platform === 'win32' ? 1 : 0)
    })
    expect(state.settingsLoaded.value).toBe(false)
    settings.resolve({ opacity: 0.9, hotkey: 'Alt+Space' })
    await vi.waitFor(() => expect(state.settingsLoaded.value).toBe(true))
    expect(state.platform.value).toBe(platform)
    expect(state.opacity.value).toBe(0.9)
    expect(state.hotkey.value).toBe('Alt+Space')
    expect(state.launchAtLogin.value).toBe(true)
    expect(warning).toHaveBeenCalledTimes(subscription === '抛错' ? 1 : 0)
  } finally {
    unmount()
  }
})
