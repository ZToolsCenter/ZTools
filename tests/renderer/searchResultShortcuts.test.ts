import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import type { Command } from '@shared/commandService'
import { hasShortcutConflict } from '@shared/shortcut'
import {
  getVisibleQuickLaunchIndices,
  useListQuickLaunch
} from '../../src/renderer/src/composables/useListQuickLaunch'
import {
  getAdminLaunchCommand,
  isAdminLaunchShortcut,
  isLocalSearchResult
} from '../../src/renderer/src/utils/searchResultShortcuts'

it.each(['Option+Option', 'Option+1'])('Linux 新增和改绑不能覆盖旧快捷键 %s', (shortcut) => {
  const bindings = [{ id: 'existing', shortcut }]
  const recorded = shortcut.replaceAll('Option', 'Alt')
  expect(hasShortcutConflict(bindings, recorded, 'linux')).toBe(true)
  expect(hasShortcutConflict(bindings, recorded, 'linux', 'other')).toBe(true)
  expect(hasShortcutConflict(bindings, recorded, 'linux', 'existing')).toBe(false)
  expect(hasShortcutConflict(bindings, recorded, 'darwin')).toBe(false)
})

/**
 * 构造与宿主按键处理器兼容的可取消键盘事件。
 * @param key 浏览器报告的按键。
 * @param options 物理键和修饰键等原生属性。
 * @returns 可检验是否保留默认行为的键盘事件。
 */
function keyEvent(key: string, options: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return Object.assign(new Event('keydown', { cancelable: true }), {
    key,
    shiftKey: false,
    ...options
  }) as KeyboardEvent
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('列表快速启动', () => {
  it('按半行阈值重新编号，排除预渲染行和不足半行的两端碎片', () => {
    const rows = Array.from({ length: 16 }, (_, index) => ({
      index,
      start: 32 + index * 54,
      end: 32 + index * 54 + 52
    }))

    // 保持同一批虚拟行，滚动一像素和调整高度仍会更新编号。
    expect(getVisibleQuickLaunchIndices(rows, { top: 274, bottom: 435 })).toEqual([4, 5, 6])
    expect(getVisibleQuickLaunchIndices(rows, { top: 275, bottom: 436 })).toEqual([5, 6, 7])
    expect(getVisibleQuickLaunchIndices(rows, { top: 275, bottom: 490 })).toEqual([5, 6, 7, 8])
    expect(getVisibleQuickLaunchIndices(rows, { top: 248, bottom: 800 })).toEqual([
      4, 5, 6, 7, 8, 9, 10, 11, 12
    ])
    expect(getVisibleQuickLaunchIndices(rows, { top: 0, bottom: 57 })).toEqual([])
  })

  it('自定义快捷键占用的角标留空，其他编号不前移，注销后原位恢复', () => {
    const rows = [
      { index: 1, start: 50, end: 100 },
      { index: 2, start: 100, end: 150 }
    ]
    const viewport = { top: 50, bottom: 150 }
    const indices = ref(getVisibleQuickLaunchIndices(rows, viewport, [1]))
    expect(indices.value).toEqual([undefined, 2])
    const items = ref<Command[]>([
      { path: 'a', name: '屏外', type: 'direct' },
      { path: 'b', name: '首行', type: 'direct' },
      { path: 'c', name: '次行', type: 'direct' }
    ])
    const scope = effectScope()
    const launch = vi.fn().mockResolvedValue(undefined)
    const shortcuts = scope.run(() =>
      useListQuickLaunch(ref<'ctrl'>('ctrl'), items, indices, ref(false), launch)
    )!
    try {
      shortcuts.handleKeydown(keyEvent('Control', { ctrlKey: true }))
      const first = keyEvent('&', { code: 'Digit1', ctrlKey: true })
      expect(shortcuts.handleKeydown(first)).toBe(false)
      expect(first.defaultPrevented).toBe(false)
      expect(shortcuts.handleKeydown(keyEvent('2', { code: 'Digit2', ctrlKey: true }))).toBe(true)
      indices.value = getVisibleQuickLaunchIndices(rows, viewport)
      expect(shortcuts.handleKeydown(first)).toBe(true)
      expect(launch.mock.calls).toEqual([[items.value[2]], [items.value[1]]])
    } finally {
      scope.stop()
    }
  })

  it('使用最新的视口编号，支持 Option 改写的数字字符，且不会重复启动', () => {
    const scope = effectScope()
    const modifier = ref<'alt' | 'ctrl' | 'off'>('alt')
    const items = ref<Command[]>(
      Array.from({ length: 14 }, (_, index) => ({
        path: `app-${14 - index}`,
        name: `结果 ${14 - index}`,
        type: index === 0 ? 'plugin' : 'direct'
      }))
    )
    const active = ref(false)
    const launch = vi.fn().mockResolvedValue(undefined)
    const indices = ref([3, 4, 5, 6, 7, 8, 9, 10, 11])
    const shortcuts = scope.run(() => useListQuickLaunch(modifier, items, indices, active, launch))!
    try {
      const first = keyEvent('¡', { code: 'Digit1', altKey: true })
      expect(shortcuts.handleKeydown(first)).toBe(false)
      expect(first.defaultPrevented).toBe(false)

      shortcuts.handleKeydown(keyEvent('Alt', { altKey: true }))
      expect(active.value).toBe(true)
      expect(shortcuts.handleKeydown(first)).toBe(true)
      expect(first.defaultPrevented).toBe(true)
      expect(shortcuts.handleKeydown(keyEvent('9', { code: 'Numpad9', altKey: true }))).toBe(true)
      const repeated = keyEvent('¡', { code: 'Digit1', altKey: true, repeat: true })
      expect(shortcuts.handleKeydown(repeated)).toBe(true)
      expect(repeated.defaultPrevented).toBe(true)
      expect(shortcuts.handleKeydown(keyEvent('0', { code: 'Digit0', altKey: true }))).toBe(false)
      expect(shortcuts.handleKeydown(keyEvent('End', { code: 'Numpad1', altKey: true }))).toBe(
        false
      )
      indices.value = [6]
      expect(shortcuts.handleKeydown(keyEvent('¡', { code: 'Digit1', altKey: true }))).toBe(true)
      indices.value = []
      const empty = keyEvent('¡', { code: 'Digit1', altKey: true })
      expect(shortcuts.handleKeydown(empty)).toBe(false)
      expect(empty.defaultPrevented).toBe(false)
      expect(launch.mock.calls).toEqual([[items.value[3]], [items.value[11]], [items.value[6]]])

      shortcuts.handleKeyup(keyEvent('9', { altKey: true }))
      expect(active.value).toBe(true)
      shortcuts.handleKeyup(keyEvent('Alt'))
      expect(active.value).toBe(false)
      shortcuts.handleKeydown(keyEvent('Alt', { altKey: true }))
      modifier.value = 'off'
      expect(active.value).toBe(false)
    } finally {
      scope.stop()
    }
  })

  it('组合键、AltGr、IME 和已消费事件清除状态，失效后需要重新按下修饰键', () => {
    const scope = effectScope()
    const active = ref(false)
    const launch = vi.fn().mockResolvedValue(undefined)
    const items = ref<Command[]>([{ path: 'app', name: '应用', type: 'direct' }])
    const shortcuts = scope.run(() =>
      useListQuickLaunch(ref<'ctrl'>('ctrl'), items, ref([0]), active, launch)
    )!
    try {
      const blocked = keyEvent('1', { ctrlKey: true })
      blocked.preventDefault()
      for (const blockedKey of [
        keyEvent('1', { ctrlKey: true, shiftKey: true }),
        keyEvent('1', { ctrlKey: true, altKey: true }),
        keyEvent('1', { ctrlKey: true, getModifierState: (key) => key === 'AltGraph' }),
        keyEvent('1', { ctrlKey: true, isComposing: true }),
        keyEvent('1', { ctrlKey: true, keyCode: 229 }),
        blocked
      ]) {
        shortcuts.handleKeydown(keyEvent('Control', { ctrlKey: true }))
        expect(active.value).toBe(true)
        expect(shortcuts.handleKeydown(blockedKey)).toBe(false)
        expect(active.value).toBe(false)
        shortcuts.handleKeydown(keyEvent('Control', { ctrlKey: true, repeat: true }))
        expect(shortcuts.handleKeydown(keyEvent('1', { ctrlKey: true }))).toBe(false)
      }
      expect(launch).not.toHaveBeenCalled()
      shortcuts.handleKeydown(keyEvent('Control', { ctrlKey: true }))
    } finally {
      scope.stop()
    }
    expect(active.value).toBe(false)
  })

  it('保留普通数字输入、文本选区和空快捷键槽位', () => {
    class Input extends EventTarget {}
    vi.stubGlobal('HTMLElement', Input)
    vi.stubGlobal('HTMLInputElement', Input)
    const input = Object.assign(new Input(), {
      classList: { contains: vi.fn().mockReturnValue(true) },
      selectionStart: 0,
      selectionEnd: 1
    })
    const scope = effectScope()
    const active = ref(false)
    const launch = vi.fn().mockResolvedValue(undefined)
    const items = ref<Command[]>([{ path: 'app', name: '应用', type: 'direct' }])
    const shortcuts = scope.run(() =>
      useListQuickLaunch(ref<'meta'>('meta'), items, ref([0]), active, launch)
    )!
    try {
      const editing = keyEvent('Meta', { metaKey: true })
      Object.defineProperty(editing, 'target', { value: input })
      shortcuts.handleKeydown(editing)
      expect(active.value).toBe(false)
      const plain = keyEvent('1', { code: 'Digit1' })
      expect(shortcuts.handleKeydown(plain)).toBe(false)
      expect(plain.defaultPrevented).toBe(false)

      shortcuts.handleKeydown(keyEvent('Meta', { metaKey: true }))
      const missing = keyEvent('2', { metaKey: true })
      expect(shortcuts.handleKeydown(missing)).toBe(false)
      expect(missing.defaultPrevented).toBe(false)
      expect(launch).not.toHaveBeenCalled()
    } finally {
      scope.stop()
    }
  })
})

describe('管理员启动快捷键', () => {
  it('右键与 Shift+Enter 排除带参数的系统设置，保留独立工具和带空格的应用路径', () => {
    const setting = { type: 'direct', subType: 'system-setting' }
    for (const path of [
      'control.exe keyboard',
      'rundll32.exe shell32.dll,#61',
      'msdt.exe -id PCWDiagnostic',
      'ms-settings:display'
    ]) {
      expect(isLocalSearchResult({ ...setting, path })).toBe(false)
      expect(getAdminLaunchCommand({ ...setting, path }, 'win32')).toBeNull()
    }
    for (const target of [
      { ...setting, path: 'cmd.exe' },
      { ...setting, path: 'services.msc' },
      { ...setting, path: 'main.cpl' },
      { type: 'direct', subType: 'app', path: 'C:\\Program Files\\App.exe' }
    ]) {
      expect(getAdminLaunchCommand(target, 'win32')).toContain('launch-as-admin:')
    }
  })

  it('使用 Windows 右键已有命令及原始路径和名称', () => {
    const target = { path: 'C:\\Apps\\工具.lnk', name: '工具', type: 'direct' }
    expect(getAdminLaunchCommand(target, 'win32')).toBe(
      `launch-as-admin:${JSON.stringify({ path: target.path, name: target.name })}`
    )
    expect(getAdminLaunchCommand(target, 'darwin')).toBeNull()
    expect(getAdminLaunchCommand({ ...target, type: 'plugin' }, 'win32')).toBeNull()
    expect(getAdminLaunchCommand({ ...target, path: 'ms-settings:display' }, 'win32')).toBeNull()
    expect(getAdminLaunchCommand({ ...target, path: '' }, 'win32')).toBeNull()
    expect(getAdminLaunchCommand({ ...target, path: 'cmd.exe' }, 'win32')).toContain(
      'launch-as-admin:'
    )
  })

  it('仅识别单独的 Shift+Enter，并为输入法和已消费事件保留原处理', () => {
    expect(isAdminLaunchShortcut(keyEvent('Enter', { shiftKey: true }))).toBe(true)
    expect(isAdminLaunchShortcut(keyEvent('Enter'))).toBe(false)
    expect(isAdminLaunchShortcut(keyEvent('Enter', { shiftKey: true, ctrlKey: true }))).toBe(false)
    expect(isAdminLaunchShortcut(keyEvent('Enter', { shiftKey: true, isComposing: true }))).toBe(
      false
    )
    const consumed = keyEvent('Enter', { shiftKey: true })
    consumed.preventDefault()
    expect(isAdminLaunchShortcut(consumed)).toBe(false)
  })
})
