import { diffLines, diffWordsWithSpace } from 'diff'

export type DiffLineType = 'equal' | 'changed' | 'added' | 'removed' | 'empty'

export interface DiffInlineSegment {
  text: string
  emphasized: boolean
}

export interface DiffSideLine {
  lineNo: number | null
  text: string
  type: DiffLineType
  segments: DiffInlineSegment[]
}

export interface DiffRow {
  left: DiffSideLine
  right: DiffSideLine
}

export type ConflictDiffDegradedReason = 'line-limit' | 'char-limit' | 'edit-budget' | null

export interface ConflictDiffResult {
  rows: DiffRow[]
  changed: number
  added: number
  removed: number
  degraded: boolean
  degradedReason: ConflictDiffDegradedReason
  degradedNotice: string
  leftTotalLines: number
  rightTotalLines: number
}

export interface ConflictDiffOptions {
  /** 单侧允许参与精确行对比的最大行数，超出后降级为摘要对比。 */
  maxLines?: number
  /** 单侧允许参与精确行对比的最大字符数，超出后降级为摘要对比。 */
  maxChars?: number
  /** 传递给 jsdiff diffLines 的最大编辑预算，防止超大差异阻塞渲染线程。 */
  maxEditLength?: number
  /** 单行允许执行词级行内 Diff 的最大字符长度，超长行回退为整行高亮。 */
  maxInlineLineLength?: number
  /** 降级模式下最多保留的对比预览行数。 */
  previewLines?: number
  /** 降级模式下单行允许保留的最大内容字符数，超出后截断并附带省略标记。 */
  maxDegradedLineLength?: number
  /** 降级模式下左右两侧预览文本允许保留的最大总字符预算。 */
  maxDegradedTotalChars?: number
}

const DEFAULT_MAX_LINES = 2000
const DEFAULT_MAX_CHARS = 120_000
const DEFAULT_MAX_EDIT_LENGTH = 1500
const DEFAULT_MAX_INLINE_LINE_LENGTH = 800
const DEFAULT_PREVIEW_LINES = 200
const DEFAULT_MAX_DEGRADED_LINE_LENGTH = 500
const DEFAULT_MAX_DEGRADED_TOTAL_CHARS = 40_000

/**
 * 判断未知值是否为普通对象字面量（排除数组、日期、正则等）。
 *
 * @param value 待检测的任意值。
 * @returns 是普通对象时返回 true，否则返回 false。
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]'
}

/**
 * 递归按字典序稳定排序对象键，确保语义相同的 JSON 生成确定性的文本输出。
 *
 * @param value 任意待排序的 JSON 兼容数据。
 * @param seen 用于防止循环引用无限递归的访问集合。
 * @returns 键序稳定后的新结构（数组保持原顺序，基础值原样返回）。
 */
export function sortForDisplay(value: unknown, seen = new WeakSet<object>()): unknown {
  // 对数组递归整理元素并防循环引用。
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    const result = value.map((item) => sortForDisplay(item, seen))
    seen.delete(value)
    return result
  }

  // 对普通对象按字典序重排键名，保证对比时不受属性插入顺序干扰。
  if (isPlainObject(value)) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    const sorted = Object.keys(value)
      .sort()
      .reduce<Record<string, unknown>>((out, key) => {
        out[key] = sortForDisplay(value[key], seen)
        return out
      }, {})
    seen.delete(value)
    return sorted
  }

  return value
}

/**
 * 将冲突文档稳定序列化为带缩进的多行 JSON 字符串。
 *
 * @param value 待序列化的文档值。
 * @returns 稳定键序、2 空格缩进的文本表示。
 */
export function stringifyForDiff(value: unknown): string {
  // undefined 在 JSON.stringify 中会返回 undefined，显式兜底为字符串避免后续切行异常。
  if (value === undefined) return 'undefined'
  try {
    const serialized = JSON.stringify(sortForDisplay(value), null, 2)
    return serialized ?? String(value)
  } catch {
    return String(value)
  }
}

/**
 * 合并相邻且高亮状态一致的行内片段，减少渲染节点数量。
 *
 * @param segments 原始行内片段数组。
 * @returns 合并后的紧凑片段数组。
 */
function mergeInlineSegments(segments: DiffInlineSegment[]): DiffInlineSegment[] {
  const merged: DiffInlineSegment[] = []
  for (const segment of segments) {
    if (!segment.text) continue
    const previous = merged[merged.length - 1]
    // 相邻片段高亮标记相同时直接拼接，保持 DOM 结构精简。
    if (previous && previous.emphasized === segment.emphasized) {
      previous.text += segment.text
    } else {
      merged.push({ ...segment })
    }
  }
  return merged
}

/**
 * 对一对变更行执行词级行内 Diff，返回左右两侧带高亮标记的片段列表。
 *
 * @param leftText 左侧（Winner）行文本。
 * @param rightText 右侧（Conflict）行文本。
 * @param maxInlineLineLength 单行词级 Diff 字符上限，超出后直接整行高亮。
 * @returns 包含左右两侧行内片段的对象。
 */
export function buildInlineDiffSegments(
  leftText: string,
  rightText: string,
  maxInlineLineLength = DEFAULT_MAX_INLINE_LINE_LENGTH
): { left: DiffInlineSegment[]; right: DiffInlineSegment[] } {
  // 文本完全一致或单行过长（如内联 Base64）时跳过词级 Diff，防止卡顿。
  if (leftText === rightText) {
    return {
      left: leftText ? [{ text: leftText, emphasized: false }] : [],
      right: rightText ? [{ text: rightText, emphasized: false }] : []
    }
  }

  if (leftText.length > maxInlineLineLength || rightText.length > maxInlineLineLength) {
    return {
      left: leftText ? [{ text: leftText, emphasized: true }] : [],
      right: rightText ? [{ text: rightText, emphasized: true }] : []
    }
  }

  // 使用 jsdiff diffWordsWithSpace 保留精确空白与标点，定位最小词级差异。
  const parts = diffWordsWithSpace(leftText, rightText)
  const leftSegments: DiffInlineSegment[] = []
  const rightSegments: DiffInlineSegment[] = []

  for (const part of parts) {
    if (part.removed) {
      leftSegments.push({ text: part.value, emphasized: true })
    } else if (part.added) {
      rightSegments.push({ text: part.value, emphasized: true })
    } else {
      leftSegments.push({ text: part.value, emphasized: false })
      rightSegments.push({ text: part.value, emphasized: false })
    }
  }

  return {
    left: mergeInlineSegments(leftSegments),
    right: mergeInlineSegments(rightSegments)
  }
}

/**
 * 构造单侧 Diff 行数据对象。
 *
 * @param lineNo 1 起始行号，占位空行传入 null。
 * @param text 行原始文本。
 * @param type 行变更类型。
 * @param segments 可选的行内片段列表，未传时默认整行非强调。
 * @returns 规范化的单侧行对象。
 */
function createDiffSideLine(
  lineNo: number | null,
  text: string,
  type: DiffLineType,
  segments?: DiffInlineSegment[]
): DiffSideLine {
  return {
    lineNo,
    text,
    type,
    segments: segments ?? (text ? [{ text, emphasized: false }] : [])
  }
}

/**
 * 将一组连续删除行与新增行并排对齐，配对部分转为修改行并计算词级高亮。
 *
 * @param leftBlock 左侧连续移除的行文本列表。
 * @param rightBlock 右侧连续新增的行文本列表。
 * @param rows 目标并排行集合（原地追加）。
 * @param maxInlineLineLength 单行词级 Diff 长度上限。
 * @returns 无返回值。
 */
function alignChangedBlocks(
  leftBlock: string[],
  rightBlock: string[],
  rows: DiffRow[],
  maxInlineLineLength: number
): void {
  const max = Math.max(leftBlock.length, rightBlock.length)
  for (let index = 0; index < max; index += 1) {
    const leftText = leftBlock[index]
    const rightText = rightBlock[index]
    if (leftText !== undefined && rightText !== undefined) {
      // 同位置左右均有内容时视为修改行，并补充词级行内高亮片段。
      const inline = buildInlineDiffSegments(leftText, rightText, maxInlineLineLength)
      rows.push({
        left: createDiffSideLine(null, leftText, 'changed', inline.left),
        right: createDiffSideLine(null, rightText, 'changed', inline.right)
      })
    } else if (leftText !== undefined) {
      rows.push({
        left: createDiffSideLine(null, leftText, 'removed'),
        right: createDiffSideLine(null, '', 'empty', [])
      })
    } else if (rightText !== undefined) {
      rows.push({
        left: createDiffSideLine(null, '', 'empty', []),
        right: createDiffSideLine(null, rightText, 'added')
      })
    }
  }
}

/**
 * 为并排 Diff 行分配左右各自独立的 1 起始行号并汇总变更统计。
 *
 * @param rows 未编号的并排行列表。
 * @returns 带行号的并排行及修改/新增/删除计数。
 */
function finalizeDiffRows(rows: DiffRow[]): {
  rows: DiffRow[]
  changed: number
  added: number
  removed: number
} {
  let leftLineNo = 1
  let rightLineNo = 1
  let changed = 0
  let added = 0
  let removed = 0

  const numberedRows = rows.map((row) => {
    const left = { ...row.left }
    const right = { ...row.right }
    if (left.type !== 'empty') {
      left.lineNo = leftLineNo
      leftLineNo += 1
    }
    if (right.type !== 'empty') {
      right.lineNo = rightLineNo
      rightLineNo += 1
    }
    if (left.type === 'changed' || right.type === 'changed') changed += 1
    if (right.type === 'added') added += 1
    if (left.type === 'removed') removed += 1
    return { left, right }
  })

  return { rows: numberedRows, changed, added, removed }
}

/**
 * 将 jsdiff diffLines 返回的块文本切分为精确的行数组。
 *
 * @param chunkValue 单个变更块的文本内容。
 * @returns 还原后的行文本数组。
 */
function splitChunkLines(chunkValue: string): string[] {
  if (!chunkValue) return []
  // 去掉统一追加的末尾换行符，避免末尾产生多余空字符串。
  const trimmed = chunkValue.endsWith('\n') ? chunkValue.slice(0, -1) : chunkValue
  return trimmed.split('\n')
}

/**
 * 按给定最大展示字符预算截断降级预览文本，确保返回字符串总长度（含省略标识）严格不超过预算。
 *
 * @param text 原始单行文本。
 * @param maxLength 该行允许展示的最大总字符数（包含省略标识）。
 * @returns 截断后的展示文本、实际消耗的最终展示字符数及是否发生截断。
 */
function truncateDegradedLine(
  text: string,
  maxLength: number
): { text: string; consumedChars: number; truncated: boolean } {
  const safeLimit = Math.max(0, Math.floor(maxLength))
  // 未超预算时直接保留完整行文本。
  if (text.length <= safeLimit) {
    return { text, consumedChars: text.length, truncated: false }
  }
  if (safeLimit === 0) {
    return { text: '', consumedChars: 0, truncated: true }
  }

  // 预算不足以容纳完整省略标识时，直接按预算截断省略标识本身以严格遵守上限。
  const baseSuffix = `…（已省略 ${text.length} 字符）`
  if (safeLimit < baseSuffix.length) {
    const clippedMarker = baseSuffix.slice(0, safeLimit)
    return {
      text: clippedMarker,
      consumedChars: clippedMarker.length,
      truncated: true
    }
  }

  // 计算在完整省略标识前提下可保留的最大原文前缀长度，处理省略数字位数缩减边界。
  let prefixLen = Math.max(0, safeLimit - baseSuffix.length)
  while (prefixLen < text.length) {
    const nextPrefixLen = prefixLen + 1
    const nextSuffix = `…（已省略 ${text.length - nextPrefixLen} 字符）`
    if (nextPrefixLen + nextSuffix.length <= safeLimit) {
      prefixLen = nextPrefixLen
    } else {
      break
    }
  }
  const omitted = text.length - prefixLen
  const truncatedText = `${text.slice(0, prefixLen)}…（已省略 ${omitted} 字符）`
  return {
    text: truncatedText,
    consumedChars: truncatedText.length,
    truncated: true
  }
}

/**
 * 在大文档或超出编辑预算时构建安全的降级摘要对比，严格按最终展示字符串长度控制单行与总字符预算。
 *
 * @param leftLines 左侧全部行文本。
 * @param rightLines 右侧全部行文本。
 * @param reason 触发降级的原因标识。
 * @param notice 展示给用户的中文降级提示文案。
 * @param previewLines 降级预览保留的最大行数。
 * @param maxInlineLineLength 词级 Diff 长度上限。
 * @param maxDegradedLineLength 降级模式下单行最大最终展示字符数（含省略标识）。
 * @param maxDegradedTotalChars 降级模式下左右合计最大最终展示字符数（含省略标识）。
 * @returns 降级后的并排 Diff 结果。
 */
function buildDegradedDiff(
  leftLines: string[],
  rightLines: string[],
  reason: Exclude<ConflictDiffDegradedReason, null>,
  notice: string,
  previewLines: number,
  maxInlineLineLength: number,
  maxDegradedLineLength: number,
  maxDegradedTotalChars: number
): ConflictDiffResult {
  // 仅截取前 previewLines 行做 O(N) 按位对比，同时对超长单行和总展示字符数施加硬上限。
  const leftSlice = leftLines.slice(0, previewLines)
  const rightSlice = rightLines.slice(0, previewLines)
  const limit = Math.max(leftSlice.length, rightSlice.length)
  const rows: DiffRow[] = []
  const safeLineLimit = Math.max(0, Math.floor(maxDegradedLineLength))
  let remainingTotalChars = Math.max(0, Math.floor(maxDegradedTotalChars))
  let anyLineTruncated = false

  for (let index = 0; index < limit; index += 1) {
    const leftRaw = leftSlice[index]
    const rightRaw = rightSlice[index]

    if (leftRaw !== undefined && rightRaw !== undefined) {
      // 先用完整原文判等，防止差异出现在单行截断点之后时被误判为无变更。
      const isEqual = leftRaw === rightRaw

      if (leftRaw.length === 0 && rightRaw.length === 0) {
        rows.push({
          left: createDiffSideLine(null, '', 'equal'),
          right: createDiffSideLine(null, '', 'equal')
        })
        continue
      }

      if (isEqual) {
        // 等值行必须左右完全对称，因此按剩余总预算的一半计算共享单侧预算；不足 2 字符时停止追加。
        const symmetricBudget = Math.min(safeLineLimit, Math.floor(remainingTotalChars / 2))
        if (symmetricBudget <= 0) {
          anyLineTruncated = true
          break
        }
        const sharedDisplay = truncateDegradedLine(leftRaw, symmetricBudget)
        remainingTotalChars -= sharedDisplay.consumedChars * 2
        if (sharedDisplay.truncated) {
          anyLineTruncated = true
        }
        rows.push({
          left: createDiffSideLine(null, sharedDisplay.text, 'equal'),
          right: createDiffSideLine(null, sharedDisplay.text, 'equal')
        })
        continue
      }

      // 变更行两侧均有内容时需至少保留 2 字符预算以供左右各展示截断标识，否则终止预览。
      const bothNonEmpty = leftRaw.length > 0 && rightRaw.length > 0
      if (safeLineLimit <= 0 || remainingTotalChars < (bothNonEmpty ? 2 : 1)) {
        anyLineTruncated = true
        break
      }

      let leftDisplay: { text: string; consumedChars: number; truncated: boolean }
      let rightDisplay: { text: string; consumedChars: number; truncated: boolean }
      if (!bothNonEmpty) {
        leftDisplay = truncateDegradedLine(leftRaw, Math.min(safeLineLimit, remainingTotalChars))
        rightDisplay = truncateDegradedLine(
          rightRaw,
          Math.min(safeLineLimit, remainingTotalChars - leftDisplay.consumedChars)
        )
      } else {
        // 较短一侧先按半数预算截断，将未用完的余量让渡给较长一侧以提升可读性。
        const halfBudget = Math.floor(remainingTotalChars / 2)
        if (leftRaw.length <= rightRaw.length) {
          leftDisplay = truncateDegradedLine(leftRaw, Math.min(safeLineLimit, halfBudget))
          rightDisplay = truncateDegradedLine(
            rightRaw,
            Math.min(safeLineLimit, remainingTotalChars - leftDisplay.consumedChars)
          )
        } else {
          rightDisplay = truncateDegradedLine(rightRaw, Math.min(safeLineLimit, halfBudget))
          leftDisplay = truncateDegradedLine(
            leftRaw,
            Math.min(safeLineLimit, remainingTotalChars - rightDisplay.consumedChars)
          )
        }
      }

      remainingTotalChars -= leftDisplay.consumedChars + rightDisplay.consumedChars
      if (leftDisplay.truncated || rightDisplay.truncated) {
        anyLineTruncated = true
      }

      if (leftDisplay.text === rightDisplay.text) {
        // 截断前缀一致但后段存在差异时整行高亮，确保用户仍能识别该行发生了变化。
        rows.push({
          left: createDiffSideLine(
            null,
            leftDisplay.text,
            'changed',
            leftDisplay.text ? [{ text: leftDisplay.text, emphasized: true }] : []
          ),
          right: createDiffSideLine(
            null,
            rightDisplay.text,
            'changed',
            rightDisplay.text ? [{ text: rightDisplay.text, emphasized: true }] : []
          )
        })
      } else {
        const inline = buildInlineDiffSegments(
          leftDisplay.text,
          rightDisplay.text,
          maxInlineLineLength
        )
        rows.push({
          left: createDiffSideLine(null, leftDisplay.text, 'changed', inline.left),
          right: createDiffSideLine(null, rightDisplay.text, 'changed', inline.right)
        })
      }
    } else if (leftRaw !== undefined) {
      if (leftRaw.length > 0 && (safeLineLimit <= 0 || remainingTotalChars <= 0)) {
        anyLineTruncated = true
        break
      }
      const leftDisplay = truncateDegradedLine(
        leftRaw,
        Math.min(safeLineLimit, remainingTotalChars)
      )
      remainingTotalChars -= leftDisplay.consumedChars
      if (leftDisplay.truncated) anyLineTruncated = true
      rows.push({
        left: createDiffSideLine(null, leftDisplay.text, 'removed'),
        right: createDiffSideLine(null, '', 'empty', [])
      })
    } else if (rightRaw !== undefined) {
      if (rightRaw.length > 0 && (safeLineLimit <= 0 || remainingTotalChars <= 0)) {
        anyLineTruncated = true
        break
      }
      const rightDisplay = truncateDegradedLine(
        rightRaw,
        Math.min(safeLineLimit, remainingTotalChars)
      )
      remainingTotalChars -= rightDisplay.consumedChars
      if (rightDisplay.truncated) anyLineTruncated = true
      rows.push({
        left: createDiffSideLine(null, '', 'empty', []),
        right: createDiffSideLine(null, rightDisplay.text, 'added')
      })
    }
  }

  const finalized = finalizeDiffRows(rows)
  const finalNotice = anyLineTruncated ? `${notice}（超长单行或超出预览预算部分已截断）` : notice
  return {
    ...finalized,
    degraded: true,
    degradedReason: reason,
    degradedNotice: finalNotice,
    leftTotalLines: leftLines.length,
    rightTotalLines: rightLines.length
  }
}

/**
 * 基于 jsdiff 计算两份冲突 JSON 文档的并排差异视图数据（含词级高亮与大文档保护）。
 *
 * @param winner 当前胜出版本（左侧）。
 * @param loser 冲突分支版本（右侧）。
 * @param options 可选的计算保护与预算配置。
 * @returns 包含并排行数据、统计计数与降级状态的完整结果。
 */
export function buildJsonSideBySideDiff(
  winner: unknown,
  loser: unknown,
  options: ConflictDiffOptions = {}
): ConflictDiffResult {
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS
  const maxEditLength = options.maxEditLength ?? DEFAULT_MAX_EDIT_LENGTH
  const maxInlineLineLength = options.maxInlineLineLength ?? DEFAULT_MAX_INLINE_LINE_LENGTH
  const previewLines = options.previewLines ?? DEFAULT_PREVIEW_LINES
  const maxDegradedLineLength = options.maxDegradedLineLength ?? DEFAULT_MAX_DEGRADED_LINE_LENGTH
  const maxDegradedTotalChars = options.maxDegradedTotalChars ?? DEFAULT_MAX_DEGRADED_TOTAL_CHARS

  // 先做稳定键序序列化，消除键序差异造成的伪冲突。
  const leftText = stringifyForDiff(winner)
  const rightText = stringifyForDiff(loser)
  const leftLines = leftText.split('\n')
  const rightLines = rightText.split('\n')

  // 超出字符或行数预算时提前降级为有界摘要对比，避免阻塞主渲染线程。
  if (leftText.length > maxChars || rightText.length > maxChars) {
    return buildDegradedDiff(
      leftLines,
      rightLines,
      'char-limit',
      `文档体积较大（左 ${leftText.length} 字符 / 右 ${rightText.length} 字符），已自动降级为前 ${previewLines} 行摘要对比以避免界面卡顿。`,
      previewLines,
      maxInlineLineLength,
      maxDegradedLineLength,
      maxDegradedTotalChars
    )
  }

  if (leftLines.length > maxLines || rightLines.length > maxLines) {
    return buildDegradedDiff(
      leftLines,
      rightLines,
      'line-limit',
      `文档行数较多（左 ${leftLines.length} 行 / 右 ${rightLines.length} 行），已自动降级为前 ${previewLines} 行摘要对比以避免界面卡顿。`,
      previewLines,
      maxInlineLineLength,
      maxDegradedLineLength,
      maxDegradedTotalChars
    )
  }

  // 统一补齐末尾换行后交给 Myers 行级 Diff，确保末行增删不产生换行歧义。
  const normalizedLeft = leftText ? `${leftText}\n` : ''
  const normalizedRight = rightText ? `${rightText}\n` : ''
  const changes = diffLines(normalizedLeft, normalizedRight, { maxEditLength })

  // 编辑距离超出预算时 jsdiff 返回 undefined，自动平滑降级。
  if (!changes) {
    return buildDegradedDiff(
      leftLines,
      rightLines,
      'edit-budget',
      `两个版本差异过大（超出精确对比预算），已自动降级为前 ${previewLines} 行摘要对比以避免界面卡顿。`,
      previewLines,
      maxInlineLineLength,
      maxDegradedLineLength,
      maxDegradedTotalChars
    )
  }

  const rows: DiffRow[] = []
  let pendingRemoved: string[] = []
  let pendingAdded: string[] = []

  const flushPendingBlocks = (): void => {
    if (pendingRemoved.length === 0 && pendingAdded.length === 0) return
    alignChangedBlocks(pendingRemoved, pendingAdded, rows, maxInlineLineLength)
    pendingRemoved = []
    pendingAdded = []
  }

  // 将连续的移除/新增块归并后并排对齐，相同块直接输出等值行。
  for (const change of changes) {
    const chunkLines = splitChunkLines(change.value)
    if (change.removed) {
      pendingRemoved.push(...chunkLines)
    } else if (change.added) {
      pendingAdded.push(...chunkLines)
    } else {
      flushPendingBlocks()
      for (const line of chunkLines) {
        rows.push({
          left: createDiffSideLine(null, line, 'equal'),
          right: createDiffSideLine(null, line, 'equal')
        })
      }
    }
  }
  flushPendingBlocks()

  const finalized = finalizeDiffRows(rows)
  return {
    ...finalized,
    degraded: false,
    degradedReason: null,
    degradedNotice: '',
    leftTotalLines: leftLines.length,
    rightTotalLines: rightLines.length
  }
}

/**
 * 格式化冲突对比结果的中文变更摘要文案。
 *
 * @param diff 冲突对比结果或统计字段子集。
 * @returns 可直接展示在卡片头部的中文摘要字符串。
 */
export function formatConflictDiffSummary(
  diff: Pick<ConflictDiffResult, 'changed' | 'added' | 'removed' | 'degraded'>
): string {
  const base = `修改 ${diff.changed} 行 · 新增 ${diff.added} 行 · 删除 ${diff.removed} 行`
  return diff.degraded ? `${base} · 摘要预览` : base
}
