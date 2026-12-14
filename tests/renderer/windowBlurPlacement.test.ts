import { describe, expect, it } from 'vitest'
import { isWindowInsideBlurCoverage } from '@shared/windowBlur'

// 与 preload 中铺放模糊层的换算保持一致：快照覆盖「显示器 + 四周出血」。
const BLEED = 72

/**
 * 复现渲染层的铺放计算。
 * @param origin 快照覆盖区域左上角（屏幕坐标）
 * @param windowPos 窗口左上角（屏幕坐标）
 * @returns 背景图层的 CSS 偏移与覆盖判定
 */
function placement(
  origin: { x: number; y: number; width: number; height: number },
  windowPos: { x: number; y: number; width: number; height: number }
): { left: number; top: number; inside: boolean } {
  return {
    left: origin.x - windowPos.x,
    top: origin.y - windowPos.y,
    inside: isWindowInsideBlurCoverage(windowPos, {
      left: origin.x,
      top: origin.y,
      right: origin.x + origin.width + BLEED * 2,
      bottom: origin.y + origin.height + BLEED * 2
    })
  }
}

describe('模糊背景铺放', () => {
  const display = { width: 1536, height: 864 }
  const origin = { x: 0 - BLEED, y: 0 - BLEED, ...display }

  it('窗口停在截屏位置时，背景贴在屏幕原点', () => {
    expect(placement(origin, { x: 400, y: 300, width: 800, height: 61 }).left).toBe(-472)
  })

  it('窗口移动后，背景随之整体平移（不再停在原位置）', () => {
    const a = placement(origin, { x: 400, y: 300, width: 800, height: 61 })
    const b = placement(origin, { x: 640, y: 300, width: 800, height: 61 })
    expect(b.left - a.left).toBe(-240)
    expect(a.inside && b.inside).toBe(true)
  })

  it('拖到第二块显示器后不再覆盖', () => {
    const second = placement(origin, { x: 1700, y: 300, width: 800, height: 61 })
    expect(second.inside).toBe(false)
  })
})
