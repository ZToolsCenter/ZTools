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
        {{ command.text || command.label || command.name }}
      </template>

      <!-- 正则匹配 -->
      <template v-else-if="command.type === 'regex'">
        <span class="tag-badge">{{ command.name }}</span>
        <ZIcon name="regex" :size="12" class="tag-icon" />
      </template>

      <!-- 任意文本 -->
      <template v-else-if="command.type === 'over'">
        <span class="tag-badge">{{ command.name }}</span>
        <span class="tag-badge font-mono tabular-nums">
          {{ getMinLength(command) }}-{{ getMaxLength(command) }}
        </span>
        <ZIcon name="text" :size="12" class="tag-icon" />
      </template>

      <!-- 图片 -->
      <template v-else-if="command.type === 'img'">
        <span class="tag-badge">{{ command.name }}</span>
        <ZIcon name="image" :size="12" class="tag-icon" />
      </template>

      <!-- 文件/文件夹 -->
      <template v-else-if="command.type === 'files'">
        <span class="tag-badge">{{ command.name }}</span>
        <span v-if="getExtensions(command).length > 0" class="tag-badge font-mono">
          {{ getExtensions(command).slice(0, 3).join(', ') }}
          {{ getExtensions(command).length > 3 ? '...' : '' }}
        </span>
        <ZIcon
          :name="getFileType(command) === 'directory' ? 'folder' : 'file'"
          :size="12"
          class="tag-icon"
        />
      </template>

      <!-- 窗口 -->
      <template v-else-if="command.type === 'window'">
        <span class="tag-badge">{{ command.name }}</span>
        <ZIcon name="window" :size="12" class="tag-icon" />
      </template>

      <!-- 其他类型 -->
      <template v-else>
        <span class="tag-badge">{{ command.name }}</span>
        <span class="tag-badge">{{ command.type }}</span>
      </template>
    </template>

    <!-- 如果没有 command，使用插槽 -->
    <slot v-else></slot>

    <!-- 下拉箭头 -->
    <ZIcon v-if="showArrow" name="chevron-down" :size="11" class="dropdown-arrow" />
  </component>
</template>

<style scoped>
.command-tag {
  appearance: none;
  font: inherit;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  background: var(--z-accent-soft);
  border: 1px solid var(--z-accent-border);
  border-radius: 5px;
  font-size: 12px;
  line-height: 1.35;
  color: var(--z-accent);
  font-weight: 500;
  outline: none;
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    color 150ms ease,
    box-shadow 150ms ease;
  cursor: default;
  user-select: none;
}

.command-tag.interactive {
  cursor: pointer;
}

.command-tag.interactive:focus-visible,
.command-tag[data-state='open'] {
  border-color: var(--z-accent);
  box-shadow: 0 0 0 2.5px var(--z-accent-ring);
}

.command-tag:hover {
  background: color-mix(in srgb, var(--z-accent) 18%, var(--z-control));
  border-color: var(--z-accent);
}

:deep(.tag-badge) {
  padding: 1px 5px;
  background: color-mix(in srgb, currentColor 12%, transparent);
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.3;
}

.tag-icon {
  flex-shrink: 0;
  opacity: 0.88;
}

/* 匹配指令语义色 - regex（紫色） */
.tag-regex {
  background: var(--z-purple-soft);
  border-color: var(--z-purple-border);
  color: var(--z-purple);
}

.tag-regex:hover {
  background: color-mix(in srgb, var(--z-purple) 20%, var(--z-control));
  border-color: var(--z-purple);
}

/* 匹配指令语义色 - over（绿色） */
.tag-over {
  background: var(--z-success-soft);
  border-color: var(--z-success-border);
  color: var(--z-success);
}

.tag-over:hover {
  background: color-mix(in srgb, var(--z-success) 20%, var(--z-control));
  border-color: var(--z-success);
}

/* 禁用态 */
.command-tag.disabled {
  background: var(--z-control);
  border-color: var(--z-control-border);
  color: var(--z-fg-muted);
  opacity: 0.65;
}

.command-tag.disabled:hover {
  background: var(--z-control-hover);
  border-color: var(--z-border-strong);
  color: var(--z-fg-secondary);
}

.dropdown-arrow {
  flex-shrink: 0;
  margin-left: 1px;
  opacity: 0.6;
  transition:
    opacity 150ms ease,
    transform 150ms ease-out;
}

.command-tag:hover .dropdown-arrow,
.command-tag[data-state='open'] .dropdown-arrow {
  opacity: 0.95;
}

.command-tag[data-state='open'] .dropdown-arrow {
  transform: rotate(180deg);
}
</style>
