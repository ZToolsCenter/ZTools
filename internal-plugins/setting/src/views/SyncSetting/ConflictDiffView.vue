<script setup lang="ts">
import { ZAlert } from '@ui'
import type { ConflictDiffResult, DiffLineType, DiffSideLine } from './conflictDiff'

withDefaults(
  defineProps<{
    diff: ConflictDiffResult
    leftTitle?: string
    rightTitle?: string
  }>(),
  {
    leftTitle: 'Winner',
    rightTitle: 'Conflict'
  }
)

/**
 * 根据单侧 Diff 行类型生成行样式类名。
 *
 * @param line 单侧 Diff 行对象。
 * @param side 所在侧别（left 表示 Winner，right 表示 Conflict）。
 * @returns 组合后的 CSS 类名字符串。
 */
function lineClass(line: DiffSideLine, side: 'left' | 'right'): string {
  return `diff-line diff-line-${line.type} diff-side-${side}`
}

/**
 * 将行变更类型映射为左侧行标符号。
 *
 * @param type 行变更类型。
 * @returns 对应的状态符号（+ / - / ~ / 空字符串）。
 */
function sideLabel(type: DiffLineType): string {
  switch (type) {
    case 'added':
      return '+'
    case 'removed':
      return '-'
    case 'changed':
      return '~'
    default:
      return ''
  }
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <ZAlert v-if="diff.degraded && diff.degradedNotice" tone="warning" compact>
      {{ diff.degradedNotice }}
    </ZAlert>

    <div class="side-by-side-diff">
      <div class="diff-pane-header">
        <div>{{ leftTitle }}</div>
        <div>{{ rightTitle }}</div>
      </div>

      <div class="diff-body select-text">
        <div v-for="(row, rowIndex) in diff.rows" :key="rowIndex" class="diff-row">
          <div :class="lineClass(row.left, 'left')">
            <span class="diff-marker">{{ sideLabel(row.left.type) }}</span>
            <span class="diff-line-no">{{ row.left.lineNo || '' }}</span>
            <code>
              <template v-for="(segment, segIndex) in row.left.segments" :key="segIndex">
                <mark v-if="segment.emphasized" class="diff-inline-mark diff-inline-mark-left">{{
                  segment.text
                }}</mark>
                <template v-else>{{ segment.text }}</template>
              </template>
            </code>
          </div>

          <div :class="lineClass(row.right, 'right')">
            <span class="diff-marker">{{ sideLabel(row.right.type) }}</span>
            <span class="diff-line-no">{{ row.right.lineNo || '' }}</span>
            <code>
              <template v-for="(segment, segIndex) in row.right.segments" :key="segIndex">
                <mark v-if="segment.emphasized" class="diff-inline-mark diff-inline-mark-right">{{
                  segment.text
                }}</mark>
                <template v-else>{{ segment.text }}</template>
              </template>
            </code>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.side-by-side-diff {
  --diff-pane-min-width: 440px;
  max-height: 520px;
  overflow: auto;
  border: 1px solid var(--z-card-border);
  border-radius: 8px;
  background: var(--z-control);
}

.diff-pane-header {
  position: sticky;
  top: 0;
  z-index: 1;
  display: grid;
  grid-template-columns:
    minmax(var(--diff-pane-min-width), 1fr)
    minmax(var(--diff-pane-min-width), 1fr);
  min-width: calc(var(--diff-pane-min-width) * 2);
  border-bottom: 1px solid var(--z-divider);
  background: var(--z-dialog-bg);
  color: var(--z-fg-secondary);
  font-size: 12px;
  font-weight: 600;
}

.diff-pane-header > div {
  padding: 7px 12px;
}

.diff-pane-header > div:first-child {
  border-right: 1px solid var(--z-divider);
}

.diff-body {
  font-family: var(--z-font-mono);
  font-size: 12px;
  line-height: 1.55;
}

.diff-row {
  display: grid;
  grid-template-columns:
    minmax(var(--diff-pane-min-width), 1fr)
    minmax(var(--diff-pane-min-width), 1fr);
  min-width: calc(var(--diff-pane-min-width) * 2);
}

.diff-line {
  display: grid;
  grid-template-columns: 18px 42px minmax(0, 1fr);
  min-height: 22px;
  padding-right: 10px;
  white-space: pre;
}

.diff-line:first-child {
  border-right: 1px solid var(--z-divider);
}

.diff-marker,
.diff-line-no {
  user-select: none;
  -webkit-user-select: none;
  color: var(--z-fg-secondary);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.diff-marker {
  padding-right: 4px;
  font-weight: 700;
}

.diff-line-no {
  padding-right: 8px;
  opacity: 0.72;
}

.diff-line code {
  overflow: visible;
  color: var(--z-fg);
  font-family: inherit;
}

.diff-inline-mark {
  border-radius: 3px;
  padding: 0 1px;
  color: inherit;
}

.diff-inline-mark-left {
  background: color-mix(in srgb, var(--z-danger), transparent 72%);
}

.diff-inline-mark-right {
  background: color-mix(in srgb, var(--z-success), transparent 72%);
}

.diff-line-changed {
  background: color-mix(in srgb, var(--z-warning), transparent 88%);
}

.diff-line-changed .diff-marker {
  color: var(--z-warning);
}

.diff-line-added {
  background: color-mix(in srgb, var(--z-success), transparent 84%);
}

.diff-line-added .diff-marker {
  color: var(--z-success);
}

.diff-line-removed {
  background: color-mix(in srgb, var(--z-danger), transparent 86%);
}

.diff-line-removed .diff-marker {
  color: var(--z-danger);
}

.diff-line-empty {
  background: color-mix(in srgb, var(--z-fg-secondary), transparent 94%);
}
</style>
