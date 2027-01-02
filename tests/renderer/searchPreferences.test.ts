import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeSearchPreferences, type SearchPreferences } from '@shared/searchPreferences'
import { useWindowStore } from '../../src/renderer/src/stores/windowStore'

vi.mock('@ui/utils/theme', () => ({
  applyPrimaryColor: vi.fn(),
  applyCustomColor: vi.fn(),
  normalizePrimaryColor: vi.fn().mockReturnValue('green')
}))

const savedPreferences: SearchPreferences = {
  listQuickLaunchModifier: 'alt',
  gridRowWrap: true,
  showSearchLogo: false,
  showSearchPlaceholder: false
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('宿主搜索偏好', () => {
  it('向没有新字段的旧设置应用默认值，且忽略无效的字段类型', () => {
    expect(
      normalizeSearchPreferences({
        listQuickLaunchModifier: 'shift',
        gridRowWrap: 'true',
        showSearchLogo: 0,
        showSearchPlaceholder: null
      })
    ).toEqual({
      listQuickLaunchModifier: 'off',
      gridRowWrap: false,
      showSearchLogo: true,
      showSearchPlaceholder: true
    })
  })

  it('启动时加载四项设置，实时更换修饰键时清除按下状态', async () => {
    const dbGet = vi.fn().mockResolvedValue(savedPreferences)
    vi.stubGlobal('window', { ztools: { dbGet } })
    const store = useWindowStore()

    await store.loadSettings()
    expect(dbGet).toHaveBeenCalledExactlyOnceWith('settings-general')
    expect(store).toMatchObject(savedPreferences)
    store.listQuickLaunchActive = true
    store.updateSearchPreferences({ ...savedPreferences, showSearchLogo: true })
    expect(store.showSearchLogo).toBe(true)
    expect(store.listQuickLaunchActive).toBe(true)
    store.updateSearchPreferences({ ...savedPreferences, listQuickLaunchModifier: 'ctrl' })
    expect(store.listQuickLaunchModifier).toBe('ctrl')
    expect(store.listQuickLaunchActive).toBe(false)
  })

  it.each(['win32', 'linux'])('%s 不启用从 macOS 同步的 Command 快捷键', (platform) => {
    vi.stubGlobal('window', { ztools: { getPlatform: () => platform } })
    const store = useWindowStore()
    store.updateSearchPreferences({ ...savedPreferences, listQuickLaunchModifier: 'meta' })
    expect(store.listQuickLaunchModifier).toBe('off')
  })

  it('实时更新到达后忽略尚未返回的初始化偏好', async () => {
    const pending = Promise.withResolvers<SearchPreferences>()
    vi.stubGlobal('window', {
      ztools: { dbGet: vi.fn().mockReturnValue(pending.promise), getPlatform: () => 'darwin' }
    })
    const store = useWindowStore()
    const loading = store.loadSettings()
    const incoming = {
      ...savedPreferences,
      listQuickLaunchModifier: 'meta' as const,
      gridRowWrap: false
    }

    store.updateSearchPreferences(incoming)
    pending.resolve(savedPreferences)
    await loading
    expect(store).toMatchObject(incoming)
  })
})
