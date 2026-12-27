import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PRIMARY_SOLID_PALETTE,
  SHARED_SURFACE_TOKENS,
  adjustColorForTheme,
  resolvePrimaryColorHex,
  resolvePrimarySolidColorHex,
  resolvePrimarySolidForeground,
  type PrimaryColorName
} from '../../src/shared/theme'
import { applyCustomColor, clearCustomColorOverride } from '../../src/ui/utils/theme'

type PresetColorName = Exclude<PrimaryColorName, 'custom'>

/**
 * 将 6 位十六进制颜色转换为 RGB 通道数组。
 *
 * @param hex 6 位十六进制颜色字符串（如 `#027bb9`）。
 * @returns 长度为 3 的 `[r, g, b]` 数组。
 */
function hexToRgb(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16)
  ]
}

/**
 * 按 CSS `color-mix(in srgb, base, target ratio)` 线性插值计算混合后的 RGB 通道值。
 *
 * @param base 基础色 RGB 通道。
 * @param target 混入目标色 RGB 通道。
 * @param targetRatio 混入比例（0 到 1）。
 * @returns 混合后的 RGB 通道数组。
 */
function mixSrgb(
  base: [number, number, number],
  target: [number, number, number],
  targetRatio: number
): [number, number, number] {
  const baseRatio = 1 - targetRatio
  return [
    base[0] * baseRatio + target[0] * targetRatio,
    base[1] * baseRatio + target[1] * targetRatio,
    base[2] * baseRatio + target[2] * targetRatio
  ]
}

/**
 * 计算任意前景色与背景色之间的 WCAG 2.x 对比度比值。
 *
 * @param foreground 前景色 RGB 通道数组。
 * @param background 背景色 RGB 通道数组。
 * @returns 位于 [1, 21] 的对比度比值。
 */
function contrastBetween(
  foreground: [number, number, number],
  background: [number, number, number]
): number {
  // 按 WCAG 2.1 sRGB 线性化规则计算相对亮度并求比值。
  const toLinear = (channel: number): number => {
    const s = channel / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const lum = (rgb: [number, number, number]): number =>
    0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2])
  const l1 = lum(foreground)
  const l2 = lum(background)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/**
 * 计算 RGB 颜色与纯白前景 `#ffffff` 之间的 WCAG 2.x 对比度比值。
 *
 * @param rgb 背景色 RGB 通道数组。
 * @returns 位于 [1, 21] 的对比度比值。
 */
function contrastWithWhite(rgb: [number, number, number]): number {
  return contrastBetween([255, 255, 255], rgb)
}

describe('预设实心强调色 WCAG AA 对比度与 tokens.css 对齐', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const tokensCss = readFileSync(resolve(process.cwd(), 'src/ui/styles/tokens.css'), 'utf8')
  const presetNames = Object.keys(PRIMARY_SOLID_PALETTE) as PresetColorName[]
  const black: [number, number, number] = [0, 0, 0]
  const white: [number, number, number] = [255, 255, 255]

  it.each(presetNames)(
    '预设 %s 的普通 / hover / active 在亮暗主题下对纯白文字均满足 >= 4.5:1',
    (preset) => {
      const hex = PRIMARY_SOLID_PALETTE[preset]
      const baseRgb = hexToRgb(hex)
      const hoverRgb = mixSrgb(baseRgb, black, 0.09)
      const activeRgb = mixSrgb(baseRgb, black, 0.17)

      expect(contrastWithWhite(baseRgb)).toBeGreaterThanOrEqual(4.5)
      expect(contrastWithWhite(hoverRgb)).toBeGreaterThanOrEqual(4.5)
      expect(contrastWithWhite(activeRgb)).toBeGreaterThanOrEqual(4.5)

      // 校验 tokens.css 的亮色、系统暗色与显式 html.dark 三处声明与 theme.ts 完全一致。
      const matches = [
        ...tokensCss.matchAll(
          new RegExp(`\\.theme-${preset}[\\s\\S]*?--z-accent-solid:\\s*(#[0-9a-fA-F]{6})`, 'g')
        )
      ].map((match) => match[1])
      expect(matches).toEqual([hex, hex, hex])
    }
  )

  it('tokens.css 在亮暗主题与 body 作用域中均按 --z-accent-solid-mix 派生 hover / active，且默认黑混色并与 successSolid 同步', () => {
    const mixDefaults = [...tokensCss.matchAll(/--z-accent-solid-mix:\s*([^;]+);/g)].map(
      (match) => match[1]
    )
    const hoverValues = [...tokensCss.matchAll(/--z-accent-solid-hover:\s*([^;]+);/g)].map(
      (match) => match[1].replace(/\s+/g, ' ').trim()
    )
    const activeValues = [...tokensCss.matchAll(/--z-accent-solid-active:\s*([^;]+);/g)].map(
      (match) => match[1].replace(/\s+/g, ' ').trim()
    )

    // 亮色、系统暗色与显式暗色三处根节点默认均为 black 混色，保证白字预设三态严格 >= 4.5:1。
    expect(mixDefaults).toEqual(['black', 'black', 'black'])
    // 六处派生定义（亮色/系统暗色/显式暗色 × :root 与 body）均引用 --z-accent-solid-mix 随前景明暗自适应。
    expect(hoverValues).toHaveLength(6)
    expect(activeValues).toHaveLength(6)
    for (const value of hoverValues) {
      expect(value).toBe(
        'color-mix( in srgb, var(--z-accent-solid), var(--z-accent-solid-mix, black) 9% )'
      )
    }
    for (const value of activeValues) {
      expect(value).toBe(
        'color-mix( in srgb, var(--z-accent-solid), var(--z-accent-solid-mix, black) 17% )'
      )
    }

    // 共享 successSolid 令牌同步对齐绿预设实心色并满足白字 4.5:1。
    expect(SHARED_SURFACE_TOKENS.light.successSolid).toBe(PRIMARY_SOLID_PALETTE.green)
    expect(SHARED_SURFACE_TOKENS.dark.successSolid).toBe(PRIMARY_SOLID_PALETTE.green)
    expect(
      contrastWithWhite(hexToRgb(SHARED_SURFACE_TOKENS.light.successSolid))
    ).toBeGreaterThanOrEqual(4.5)
  })

  it('不改变用户自定义主题色的解析与动态前景色策略，并按深/浅文字同步 --z-accent-solid-mix 避免 #888888 三态退化', () => {
    // 常规自定义色原样保留，仅按明暗环境做原有极端亮度兜底。
    expect(resolvePrimaryColorHex('custom', '#123456', false)).toBe('#123456')
    expect(resolvePrimarySolidColorHex('custom', '#123456', false)).toBe('#123456')
    expect(resolvePrimarySolidColorHex('custom', '#facc15', true)).toBe('#facc15')
    expect(resolvePrimarySolidColorHex('custom', '#888888', true)).toBe('#888888')
    expect(resolvePrimarySolidColorHex('custom', '#ffffff', false)).toBe(
      adjustColorForTheme('#ffffff', false)
    )
    expect(resolvePrimarySolidColorHex('custom', '#000000', true)).toBe(
      adjustColorForTheme('#000000', true)
    )

    // 亮黄与中灰 #888888 自动配深字 #111827，深蓝配纯白字。
    expect(resolvePrimarySolidForeground('custom', '#facc15', false)).toBe('#111827')
    expect(resolvePrimarySolidForeground('custom', '#888888', true)).toBe('#111827')
    expect(resolvePrimarySolidForeground('custom', '#123456', true)).toBe('#ffffff')

    // 暗色自定义 #888888 搭深字 #111827 时，applyCustomColor 写入 white 混色方向，hover/active 对比度持续提升并满足 AA。
    const styleStore = new Map<string, string>()
    vi.stubGlobal('document', {
      documentElement: {
        style: {
          setProperty: (key: string, value: string) => styleStore.set(key, value),
          removeProperty: (key: string) => styleStore.delete(key)
        }
      }
    })

    applyCustomColor('#888888', true)
    expect(styleStore.get('--z-accent-solid')).toBe('#888888')
    expect(styleStore.get('--z-accent-solid-fg')).toBe('#111827')
    expect(styleStore.get('--z-accent-solid-mix')).toBe('white')

    const grayRgb = hexToRgb('#888888')
    const darkFgRgb = hexToRgb('#111827')
    const baseContrast = contrastBetween(darkFgRgb, grayRgb)
    const hoverContrast = contrastBetween(darkFgRgb, mixSrgb(grayRgb, white, 0.09))
    const activeContrast = contrastBetween(darkFgRgb, mixSrgb(grayRgb, white, 0.17))
    expect(baseContrast).toBeGreaterThanOrEqual(4.5)
    expect(hoverContrast).toBeGreaterThan(baseContrast)
    expect(activeContrast).toBeGreaterThan(hoverContrast)

    // 白字自定义色使用 black 混色方向；切回预设时完整清除内联混色覆盖。
    applyCustomColor('#123456', true)
    expect(styleStore.get('--z-accent-solid-fg')).toBe('#ffffff')
    expect(styleStore.get('--z-accent-solid-mix')).toBe('black')

    clearCustomColorOverride()
    expect(styleStore.has('--z-accent-solid')).toBe(false)
    expect(styleStore.has('--z-accent-solid-fg')).toBe(false)
    expect(styleStore.has('--z-accent-solid-mix')).toBe(false)
  })
})
