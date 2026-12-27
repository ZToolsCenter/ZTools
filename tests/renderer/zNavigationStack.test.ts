import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { h, type Component, type VNode } from 'vue'
import { SHARED_SURFACE_TOKENS } from '../../src/shared/theme'
import { loadVueSfc } from './helpers/loadVueSfc'

const ZNavigationStack = loadVueSfc('src/ui/components/ZNavigationStack.vue') as Component & {
  setup: (
    props: Record<string, unknown>,
    ctx: {
      attrs: Record<string, unknown>
      emit: (...args: unknown[]) => void
      slots: Record<string, (...args: unknown[]) => VNode[]>
    }
  ) => () => VNode | VNode[]
}

/**
 * 计算十六进制颜色的 WCAG 2.x 相对亮度。
 *
 * @param hex 6 位十六进制颜色字符串（如 `#b91c1c`）。
 * @returns 位于 [0, 1] 区间的相对亮度值。
 */
function relativeLuminance(hex: string): number {
  const channels = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((part) => {
    const normalized = Number.parseInt(part, 16) / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

/**
 * 计算前景色与背景色之间的 WCAG 2.x 对比度比值。
 *
 * @param foreground 前景色（6 位 hex）。
 * @param background 背景色（6 位 hex）。
 * @returns 对比度比值（1 到 21）。
 */
function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground)
  const l2 = relativeLuminance(background)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/**
 * 构造可追踪 inert 状态与内部元素失焦调用的轻量模拟面板元素。
 *
 * @returns 含 blurSpy 与模拟 DOM 面板对象的测试夹具。
 */
function createMockPanelElement(): {
  panel: Element & { inert: boolean }
  button: HTMLElement
  blurSpy: ReturnType<typeof vi.fn>
} {
  const blurSpy = vi.fn()
  // 使用 class 替身不依赖完整 jsdom，直接兼容 instanceof HTMLElement 检查。
  class FakeHTMLElement {}
  vi.stubGlobal('HTMLElement', FakeHTMLElement)

  const button = Object.assign(Object.create(FakeHTMLElement.prototype), {
    blur: blurSpy
  }) as HTMLElement

  const panel = Object.assign(Object.create(FakeHTMLElement.prototype), {
    inert: false,
    contains: (node: unknown) => node === button
  }) as Element & { inert: boolean }

  vi.stubGlobal('document', { activeElement: button })

  return { panel, button, blurSpy }
}

describe('ZNavigationStack 离场焦点隔离与设计系统令牌回归', () => {
  it('detail 面板离场前立即设置 inert 并释放内部焦点，取消离场时恢复交互', () => {
    const { panel, blurSpy } = createMockPanelElement()
    try {
      const render = ZNavigationStack.setup(
        { depth: 1, hasLevel1: false, bare: true },
        {
          attrs: {},
          emit: vi.fn(),
          slots: {
            default: () => [h('div', 'main')],
            detail: () => [h('div', { class: 'detail-panel' }, 'detail')]
          }
        }
      )

      const nodes = render() as VNode[]
      const detailTransition = nodes[1]
      const onBeforeLeave = detailTransition.props?.onBeforeLeave as (el: Element) => void
      const onLeaveCancelled = detailTransition.props?.onLeaveCancelled as (el: Element) => void

      expect(typeof onBeforeLeave).toBe('function')
      expect(typeof onLeaveCancelled).toBe('function')

      // 离场开始瞬间即刻禁用子树交互并让聚焦按钮失焦，阻断 Esc 后紧接 Enter 触发旧操作。
      onBeforeLeave(panel)
      expect(panel.inert).toBe(true)
      expect(blurSpy).toHaveBeenCalledTimes(1)

      // 过渡被中断回到当前层时解除 inert。
      onLeaveCancelled(panel)
      expect(panel.inert).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('三级栈 level1 面板离场时立即 inert，取消离场时按当前 depth 精确恢复状态', () => {
    const { panel, blurSpy } = createMockPanelElement()
    try {
      const props = { depth: 1 as 0 | 1 | 2, hasLevel1: true, bare: true }
      const render = ZNavigationStack.setup(props, {
        attrs: {},
        emit: vi.fn(),
        slots: {
          default: () => [h('div', 'main')],
          level1: () => [h('div', 'level1')],
          detail: () => [h('div', 'level2')]
        }
      })

      const nodes = render() as VNode[]
      const level1Transition = nodes[1]
      const onBeforeLeave = level1Transition.props?.onBeforeLeave as (el: Element) => void
      const onLeaveCancelled = level1Transition.props?.onLeaveCancelled as (el: Element) => void

      onBeforeLeave(panel)
      expect(panel.inert).toBe(true)
      expect(blurSpy).toHaveBeenCalledTimes(1)

      // 回到第 1 层时恢复交互；若此时已被第 2 层覆盖则保持 inert。
      props.depth = 1
      onLeaveCancelled(panel)
      expect(panel.inert).toBe(false)

      props.depth = 2
      onLeaveCancelled(panel)
      expect(panel.inert).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('tokens.css 的 .z-dialog-glass 仅声明标准 backdrop-filter，避免 Lightning CSS 折叠丢失', () => {
    const tokensCss = readFileSync(resolve(process.cwd(), 'src/ui/styles/tokens.css'), 'utf8')
    const glassMatch = tokensCss.match(/\.z-dialog-glass\s*\{([^}]*)\}/)

    expect(glassMatch).not.toBeNull()
    const body = glassMatch?.[1] ?? ''
    expect(body).toContain('backdrop-filter: var(--z-dialog-backdrop-filter);')
    expect(body).not.toContain('-webkit-backdrop-filter:')
  })

  it('语义状态色在亮/暗模式的关键前背景组合均满足 WCAG AA (>= 4.5:1)', () => {
    const light = SHARED_SURFACE_TOKENS.light
    const dark = SHARED_SURFACE_TOKENS.dark
    const tokensCss = readFileSync(resolve(process.cwd(), 'src/ui/styles/tokens.css'), 'utf8')
    const lightPurple = tokensCss.match(/--z-purple:\s*(#[0-9a-fA-F]{6})/)?.[1]
    const lightPurpleSoft = tokensCss.match(/--z-purple-soft:\s*(#[0-9a-fA-F]{6})/)?.[1]

    expect(lightPurple).toBeDefined()
    expect(lightPurpleSoft).toBeDefined()

    expect(contrastRatio(light.info, light.infoSoft)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(light.success, light.successSoft)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(light.warning, light.warningSoft)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(light.danger, light.dangerSoft)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(lightPurple!, lightPurpleSoft!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', light.dangerSolid)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', light.warningSolid)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', dark.dangerSolid)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', dark.warningSolid)).toBeGreaterThanOrEqual(4.5)
  })
})
