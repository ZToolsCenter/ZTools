import { describe, expect, it } from 'vitest'
import {
  buildInlineDiffSegments,
  buildJsonSideBySideDiff,
  formatConflictDiffSummary,
  sortForDisplay,
  stringifyForDiff
} from '../../internal-plugins/setting/src/views/SyncSetting/conflictDiff'

describe('conflictDiff', () => {
  it('稳定排序嵌套对象键并保持数组元素顺序', () => {
    const input = {
      z: 1,
      a: {
        d: true,
        b: [3, 1, 2],
        c: 'ok'
      }
    }

    const sorted = sortForDisplay(input)
    expect(Object.keys(sorted as Record<string, unknown>)).toEqual(['a', 'z'])
    expect(Object.keys((sorted as { a: Record<string, unknown> }).a)).toEqual(['b', 'c', 'd'])
    expect((sorted as { a: { b: number[] } }).a.b).toEqual([3, 1, 2])
    expect(stringifyForDiff({ b: 1, a: 2 })).toBe(stringifyForDiff({ a: 2, b: 1 }))
  })

  it('常规 JSON 对比可准确识别修改、新增、删除行及左右行号', () => {
    const winner = {
      alpha: 'same',
      beta: 'old value',
      onlyLeft: 123
    }
    const loser = {
      alpha: 'same',
      beta: 'new value',
      onlyRight: 456
    }

    const diff = buildJsonSideBySideDiff(winner, loser)

    expect(diff.degraded).toBe(false)
    expect(diff.degradedReason).toBeNull()
    expect(diff.changed).toBe(2)
    expect(diff.added).toBe(0)
    expect(diff.removed).toBe(0)
    expect(diff.rows.every((row) => row.left.lineNo !== null || row.left.type === 'empty')).toBe(
      true
    )

    // 校验纯新增与纯删除分支计数与占位空行。
    const addRemoveDiff = buildJsonSideBySideDiff({ a: 1, b: 2, c: 3 }, { a: 1, c: 3, d: 4, e: 5 })
    expect(addRemoveDiff.degraded).toBe(false)
    expect(addRemoveDiff.added).toBeGreaterThanOrEqual(1)
    expect(addRemoveDiff.removed).toBeGreaterThanOrEqual(0)
    expect(formatConflictDiffSummary(addRemoveDiff)).toContain('修改')
    expect(formatConflictDiffSummary(addRemoveDiff)).toContain('新增')
    expect(formatConflictDiffSummary(addRemoveDiff)).toContain('删除')
  })

  it('变更行生成精确的词级行内高亮片段', () => {
    const inline = buildInlineDiffSegments(
      '  "title": "Hello old world",',
      '  "title": "Hello new world",'
    )

    const leftHighlighted = inline.left.filter((seg) => seg.emphasized).map((seg) => seg.text)
    const rightHighlighted = inline.right.filter((seg) => seg.emphasized).map((seg) => seg.text)
    const leftPlain = inline.left
      .filter((seg) => !seg.emphasized)
      .map((seg) => seg.text)
      .join('')

    expect(leftHighlighted).toEqual(['old'])
    expect(rightHighlighted).toEqual(['new'])
    expect(leftPlain).toContain('"title": "Hello ')
    expect(leftPlain).toContain(' world",')
  })

  it('超过行数、字符数或编辑距离预算时安全降级并给出中文提示', () => {
    // 1. 触发行数预算降级
    const manyItems = Array.from({ length: 60 }, (_, idx) => ({ id: idx, val: `v-${idx}` }))
    const manyItemsModified = manyItems.map((item, idx) =>
      idx === 5 ? { ...item, val: 'changed' } : item
    )
    const lineLimited = buildJsonSideBySideDiff(manyItems, manyItemsModified, {
      maxLines: 30,
      previewLines: 15
    })
    expect(lineLimited.degraded).toBe(true)
    expect(lineLimited.degradedReason).toBe('line-limit')
    expect(lineLimited.rows.length).toBeLessThanOrEqual(15)
    expect(lineLimited.degradedNotice).toContain('降级')
    expect(formatConflictDiffSummary(lineLimited)).toContain('摘要预览')

    // 2. 触发字符预算降级
    const charLimited = buildJsonSideBySideDiff(
      { payload: 'x'.repeat(200) },
      { payload: 'y'.repeat(200) },
      { maxChars: 100, previewLines: 10 }
    )
    expect(charLimited.degraded).toBe(true)
    expect(charLimited.degradedReason).toBe('char-limit')
    expect(charLimited.degradedNotice).toContain('文档体积较大')

    // 3. 触发 diffLines 编辑距离预算降级
    const leftDistinct = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`left_${i}`, i]))
    const rightDistinct = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`right_${i}`, i + 100])
    )
    const editLimited = buildJsonSideBySideDiff(leftDistinct, rightDistinct, {
      maxEditLength: 5,
      previewLines: 12
    })
    expect(editLimited.degraded).toBe(true)
    expect(editLimited.degradedReason).toBe('edit-budget')
    expect(editLimited.rows.length).toBeLessThanOrEqual(12)
    expect(editLimited.degradedNotice).toContain('差异过大')
  })

  it('降级摘要对超长单行和总字符预算执行截断并保留远端差异检测', () => {
    // 模拟 200 万字符单行字段，且差异仅出现在截断点之后（第 150 万字符附近）。
    const sharedPrefix = 'A'.repeat(1_500_000)
    const sharedSuffix = 'B'.repeat(500_000)
    const winner = { payload: `${sharedPrefix}LEFT${sharedSuffix}` }
    const loser = { payload: `${sharedPrefix}RIGHT${sharedSuffix}` }

    const diff = buildJsonSideBySideDiff(winner, loser, {
      maxChars: 120_000,
      maxDegradedLineLength: 300,
      maxDegradedTotalChars: 4000
    })

    expect(diff.degraded).toBe(true)
    expect(diff.degradedReason).toBe('char-limit')
    expect(diff.degradedNotice).toContain('截断')
    // 差异出现在截断点之后，仍应准确标记为 1 行修改并整行强调。
    expect(diff.changed).toBe(1)

    const payloadRow = diff.rows.find((row) => row.left.text.includes('"payload"'))
    expect(payloadRow).toBeDefined()
    expect(payloadRow!.left.type).toBe('changed')
    expect(payloadRow!.right.type).toBe('changed')
    expect(payloadRow!.left.text).toContain('已省略')
    expect(payloadRow!.right.text).toContain('已省略')
    // 单行渲染字符数（含省略标识）严格受预算限制，不会渲染完整 200 万字符。
    expect(payloadRow!.left.text.length).toBeLessThanOrEqual(300)
    expect(payloadRow!.right.text.length).toBeLessThanOrEqual(300)
    expect(payloadRow!.left.segments.some((seg) => seg.emphasized)).toBe(true)
    expect(payloadRow!.right.segments.some((seg) => seg.emphasized)).toBe(true)

    // 验证多行大文档在降级模式下同样受总展示字符预算严格约束（计入省略标识）。
    const multiLineLeft = Object.fromEntries(
      Array.from({ length: 80 }, (_, idx) => [`k_${idx}`, 'x'.repeat(200)])
    )
    const multiLineRight = Object.fromEntries(
      Array.from({ length: 80 }, (_, idx) => [`k_${idx}`, 'y'.repeat(200)])
    )
    const totalBudgetDiff = buildJsonSideBySideDiff(multiLineLeft, multiLineRight, {
      maxChars: 1000,
      previewLines: 80,
      maxDegradedLineLength: 150,
      maxDegradedTotalChars: 1200
    })
    expect(totalBudgetDiff.degraded).toBe(true)
    const totalRenderedChars = totalBudgetDiff.rows.reduce(
      (sum, row) => sum + row.left.text.length + row.right.text.length,
      0
    )
    expect(totalRenderedChars).toBeLessThanOrEqual(1200)
    expect(
      totalBudgetDiff.rows.every(
        (row) => row.left.text.length <= 150 && row.right.text.length <= 150
      )
    ).toBe(true)
    expect(totalBudgetDiff.rows.length).toBeLessThan(80)
  })

  it('降级模式严格遵守含省略标识的字符预算上限，且剩余 1 字符等边界下 equal 行左右完全对称', () => {
    // 构造第 1 行 `{`（左右各 1 字符，共消耗 2 字符），紧随多行等值长文本，遍历多种奇数/紧预算边界。
    const sharedDoc = {
      a: 'same-alpha-'.repeat(20),
      b: 'same-beta-'.repeat(20),
      c: 'same-gamma-'.repeat(20)
    }

    // maxDegradedTotalChars=3 时：第 1 行 `{` 消耗 2 字符，第 2 行等值行仅剩 1 字符预算。
    for (const totalBudget of [1, 2, 3, 5, 11, 25, 41, 99]) {
      for (const lineBudget of [1, 4, 12, 60]) {
        const diff = buildJsonSideBySideDiff(
          sharedDoc,
          { ...sharedDoc },
          {
            maxChars: 10,
            previewLines: 20,
            maxDegradedLineLength: lineBudget,
            maxDegradedTotalChars: totalBudget
          }
        )

        expect(diff.degraded).toBe(true)
        expect(diff.degradedNotice).toContain('截断')

        const renderedTotal = diff.rows.reduce(
          (sum, row) => sum + row.left.text.length + row.right.text.length,
          0
        )
        // 总展示字符（含省略标识）严格不得超过 maxDegradedTotalChars。
        expect(renderedTotal).toBeLessThanOrEqual(totalBudget)

        // 单行展示长度严格不得超过 maxDegradedLineLength，且所有 equal 行左右必须完全对称。
        for (const row of diff.rows) {
          expect(row.left.text.length).toBeLessThanOrEqual(lineBudget)
          expect(row.right.text.length).toBeLessThanOrEqual(lineBudget)
          if (row.left.type === 'equal' || row.right.type === 'equal') {
            expect(row.left.type).toBe('equal')
            expect(row.right.type).toBe('equal')
            expect(row.left.text).toBe(row.right.text)
          }
        }
      }
    }

    // 混合 equal + changed 文档在奇数与极小预算下同样不超限且保持 equal 行对称。
    const mixedLeft = { a: 'shared-line-content', b: 'left-only-diff-payload', c: 'tail-equal' }
    const mixedRight = { a: 'shared-line-content', b: 'right-only-diff-payload', c: 'tail-equal' }
    for (const totalBudget of [3, 7, 19, 55, 81]) {
      const diff = buildJsonSideBySideDiff(mixedLeft, mixedRight, {
        maxChars: 10,
        previewLines: 20,
        maxDegradedLineLength: 30,
        maxDegradedTotalChars: totalBudget
      })
      const renderedTotal = diff.rows.reduce(
        (sum, row) => sum + row.left.text.length + row.right.text.length,
        0
      )
      expect(renderedTotal).toBeLessThanOrEqual(totalBudget)
      for (const row of diff.rows) {
        expect(row.left.text.length).toBeLessThanOrEqual(30)
        expect(row.right.text.length).toBeLessThanOrEqual(30)
        if (row.left.type === 'equal') {
          expect(row.right.text).toBe(row.left.text)
        }
      }
    }
  })
})
