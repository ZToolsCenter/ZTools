<script setup lang="ts">
import { ZIcon } from '@ui'
import { computed } from 'vue'

interface Command {
  text?: string
  label?: string
  name?: string
  type?: 'text' | 'regex' | 'over' | 'img' | 'files' | 'window' | string
  match?: {
    match?: string | Record<string, any>
    minLength?: number
    maxLength?: number
    extensions?: string[]
    fileType?: 'file' | 'directory'
  }
}

interface Props {
  command?: Command
  type?: 'text' | 'regex' | 'over'
  disabled?: boolean
  showArrow?: boolean
}

const props = defineProps<Props>()

const tagClass = computed(() => {
  // 优先按指令对象的匹配类型染色，否则回退到显式 type 属性。
  if (props.command?.type && props.command.type !== 'text') {
    return `tag-${props.command.type}`
  }
  return props.type ? `tag-${props.type}` : ''
})

/**
 * 读取任意文本匹配指令的最小长度约束。
 *
 * @param command 指令描述对象。
 * @returns 最小长度，未设置时默认 1。
 */
function getMinLength(command?: Command): number {
  return command?.match?.minLength ?? 1
}

/**
 * 读取任意文本匹配指令的最大长度约束。
 *
 * @param command 指令描述对象。
 * @returns 最大长度，未设置时默认 10000。
 */
function getMaxLength(command?: Command): number {
  return command?.match?.maxLength ?? 10000
}

/**
 * 读取文件匹配指令支持的扩展名列表。
 *
 * @param command 指令描述对象。
 * @returns 扩展名数组，未设置时返回空数组。
 */
function getExtensions(command?: Command): string[] {
  return command?.match?.extensions ?? []
}

/**
 * 格式化文件匹配扩展名摘要，超过 3 项时追加省略号。
 *
 * @param command 指令描述对象。
 * @returns 适用于胶囊标签展示的扩展名摘要文本。
 */
function formatExtensions(command?: Command): string {
  // 最多截取前 3 个扩展名，避免长扩展名列表撑破指令卡片行高。
  const extensions = getExtensions(command)
  if (extensions.length <= 3) {
    return extensions.join(', ')
  }
  return `${extensions.slice(0, 3).join(', ')}...`
}

/**
 * 读取文件匹配指令目标类型（文件或文件夹）。
 *
 * @param command 指令描述对象。
 * @returns 文件类型标识或 undefined。
 */
function getFileType(command?: Command): string | undefined {
  return command?.match?.fileType
}
</script>
<template>
  <component
    :is="showArrow ? 'button' : 'span'"
    :type="showArrow ? 'button' : undefined"
    :class="['command-tag', tagClass, { disabled: disabled, interactive: showArrow }]"
  >
    <!-- 如果传入了 command 数据，自动渲染 -->
    <template v-if="command">
      <!-- 功能指令（文本） -->
      <template v-if="!command.type || command.type === 'text'">
        <span class="tag-label">{{ command.text || command.label || command.name }}</span>
      </template>

      <!-- 正则匹配 -->
      <template v-else-if="command.type === 'regex'">
        <ZIcon name="regex" :size="12" class="tag-icon" />
        <span class="tag-label">{{ command.name }}</span>
      </template>

      <!-- 任意文本 -->
      <template v-else-if="command.type === 'over'">
        <ZIcon name="text" :size="12" class="tag-icon" />
        <span class="tag-label">{{ command.name }}</span>
        <span class="tag-badge tabular-nums">
          {{ getMinLength(command) }}-{{ getMaxLength(command) }}
        </span>
      </template>

      <!-- 图片 -->
      <template v-else-if="command.type === 'img'">
        <ZIcon name="image" :size="12" class="tag-icon" />
        <span class="tag-label">{{ command.name }}</span>
      </template>

      <!-- 文件/文件夹 -->
      <template v-else-if="command.type === 'files'">
        <ZIcon
          :name="getFileType(command) === 'directory' ? 'folder' : 'file'"
          :size="12"
          class="tag-icon"
        />
        <span class="tag-label">{{ command.name }}</span>
        <span v-if="getExtensions(command).length > 0" class="tag-badge">
          {{ formatExtensions(command) }}
        </span>
      </template>

      <!-- 窗口 -->
      <template v-else-if="command.type === 'window'">
        <ZIcon name="window" :size="12" class="tag-icon" />
        <span class="tag-label">{{ command.name }}</span>
      </template>

      <!-- 其他类型 -->
      <template v-else>
        <span class="tag-label">{{ command.name }}</span>
        <span class="tag-badge">{{ command.type }}</span>
      </template>
    </template>

    <!-- 如果没有 command，使用插槽 -->
    <slot v-else></slot>

    <!-- 下拉箭头 -->
    <ZIcon v-if="showArrow" name="chevron-down" :size="12" class="dropdown-arrow" />
  </component>
</template>

<style scoped>
.command-tag {
  appearance: none;
  font: inherit;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 26px;
  max-width: 100%;
  padding: 3px 9px;
  background: color-mix(in srgb, var(--z-control) 75%, transparent);
  border: 1px solid var(--z-divider);
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.3;
  color: var(--z-fg);
  font-weight: 500;
  outline: none;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out,
    color 150ms ease-out,
    box-shadow 150ms ease-out,
    transform 150ms ease-out,
    opacity 150ms ease-out;
  cursor: default;
  user-select: none;
}

.command-tag.interactive {
  padding-right: 7px;
  background: var(--z-control);
  border-color: var(--z-control-border);
  box-shadow: var(--z-control-shadow);
  cursor: pointer;
}

.command-tag.interactive:hover {
  background: var(--z-control-hover);
  border-color: var(--z-border-strong);
}

.command-tag.interactive:active {
  background: var(--z-control-active);
  transform: scale(0.985);
}

.command-tag.interactive:focus-visible,
.command-tag[data-state='open'] {
  border-color: var(--z-accent);
  box-shadow: 0 0 0 2.5px var(--z-accent-ring);
}

.command-tag[data-state='open'] {
  background: color-mix(in srgb, var(--z-accent-soft) 55%, var(--z-control));
}

.tag-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tag-icon {
  flex-shrink: 0;
  color: var(--tag-accent, var(--z-fg-secondary));
}

:deep(.tag-badge) {
  display: inline-flex;
  align-items: center;
  height: 17px;
  padding: 0 6px;
  background: color-mix(in srgb, var(--tag-accent, var(--z-fg)) 12%, transparent);
  border-radius: 9999px;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  color: var(--tag-accent, var(--z-fg-secondary));
  white-space: nowrap;
}

/* 匹配指令语义色 - regex（紫色） */
.tag-regex {
  --tag-accent: var(--z-purple);
  --tag-tint: var(--z-purple-soft);
  --tag-border: var(--z-purple-border);
}

/* 匹配指令语义色 - over（绿色） */
.tag-over {
  --tag-accent: var(--z-success);
  --tag-tint: var(--z-success-soft);
  --tag-border: var(--z-success-border);
}

/* 匹配指令语义色 - img / files / window（主题色） */
.tag-img,
.tag-files,
.tag-window {
  --tag-accent: var(--z-accent);
  --tag-tint: var(--z-accent-soft);
  --tag-border: var(--z-accent-border);
}

.tag-regex,
.tag-over,
.tag-img,
.tag-files,
.tag-window {
  background: color-mix(in srgb, var(--tag-tint) 72%, var(--z-control));
  border-color: var(--tag-border);
}

.command-tag.interactive.tag-regex:hover,
.command-tag.interactive.tag-over:hover,
.command-tag.interactive.tag-img:hover,
.command-tag.interactive.tag-files:hover,
.command-tag.interactive.tag-window:hover {
  background: color-mix(in srgb, var(--tag-tint) 92%, var(--z-control-hover));
  border-color: var(--tag-accent);
}

/* 禁用态 */
.command-tag.disabled {
  background: color-mix(in srgb, var(--z-fg) 4%, transparent);
  border-color: var(--z-divider);
  border-style: dashed;
  box-shadow: none;
  color: var(--z-fg-muted);
  opacity: 0.68;
}

.command-tag.disabled .tag-label {
  text-decoration: line-through;
  text-decoration-color: color-mix(in srgb, var(--z-fg-muted) 65%, transparent);
}

.command-tag.disabled .tag-icon,
.command-tag.disabled :deep(.tag-badge) {
  color: var(--z-fg-muted);
}

.command-tag.disabled :deep(.tag-badge) {
  background: color-mix(in srgb, var(--z-fg) 7%, transparent);
}

.command-tag.disabled.interactive:hover {
  opacity: 0.9;
  background: var(--z-control-hover);
  border-color: var(--z-border-strong);
  color: var(--z-fg-secondary);
}

.dropdown-arrow {
  flex-shrink: 0;
  color: var(--z-fg-muted);
  transition:
    color 150ms ease-out,
    transform 150ms ease-out;
}

.command-tag.interactive:hover .dropdown-arrow {
  color: var(--z-fg-secondary);
}

.command-tag[data-state='open'] .dropdown-arrow {
  color: var(--z-accent);
  transform: rotate(180deg);
}

@media (prefers-reduced-motion: reduce) {
  .command-tag,
  .dropdown-arrow {
    transition: none;
  }

  .command-tag.interactive:active {
    transform: none;
  }
}
</style>
