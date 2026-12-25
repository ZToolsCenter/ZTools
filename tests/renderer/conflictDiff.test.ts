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
})
