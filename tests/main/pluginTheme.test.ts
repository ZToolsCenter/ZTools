import { describe, expect, it, vi } from 'vitest'
import { resolvePluginPrimaryColor } from '../../src/main/core/pluginTheme'
import { PRIMARY_COLOR_PALETTE } from '../../src/shared/theme'

vi.mock('electron', () => ({ nativeTheme: {} }))
vi.mock('../../src/main/api/shared/database', () => ({ default: {} }))

describe('plugin primary color', () => {
  it.each(['light', 'dark'] as const)('uses the shared %s palette for all presets', (mode) => {
    for (const [primaryColor, hex] of Object.entries(PRIMARY_COLOR_PALETTE[mode])) {
      expect(resolvePluginPrimaryColor({ primaryColor, isDark: mode === 'dark' })).toBe(hex)
    }
  })

  it('keeps a valid custom hex exactly as provided in both modes', () => {
    expect(
      resolvePluginPrimaryColor({ primaryColor: 'custom', customColor: '#FFFFFF', isDark: false })
    ).toBe('#FFFFFF')
    expect(
      resolvePluginPrimaryColor({ primaryColor: 'custom', customColor: '#000000', isDark: true })
    ).toBe('#000000')
  })

  it('falls back to green for an invalid preset or invalid custom hex', () => {
    expect(resolvePluginPrimaryColor({ primaryColor: 'missing', isDark: false })).toBe(
      PRIMARY_COLOR_PALETTE.light.green
    )
    expect(
      resolvePluginPrimaryColor({ primaryColor: 'custom', customColor: '#abc', isDark: true })
    ).toBe(PRIMARY_COLOR_PALETTE.dark.green)
  })
})
