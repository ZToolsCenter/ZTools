<script setup lang="ts">
import { ZBadge, ZButton, ZCollapsible, ZIcon } from '@ui'
import { computed, onBeforeUnmount, ref } from 'vue'
import { BaseDialog } from '../BaseDialog'

type MatchCommandType = 'regex' | 'over' | 'img' | 'files' | 'window' | string

interface MatchCommandDetail {
  type?: MatchCommandType
  label?: string
  name?: string
  match?: string | Record<string, any>
  regex?: string
  exclude?: string
  minLength?: number
  maxLength?: number
  fileType?: 'file' | 'directory'
  extensions?: string[]
  [key: string]: any
}

const props = withDefaults(
  defineProps<{
    visible: boolean
    command?: MatchCommandDetail | null
    disabled?: boolean
    showToggleDisabled?: boolean
  }>(),
  {
    command: null,
    disabled: false,
    showToggleDisabled: false
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'toggle-disabled'): void
}>()

const copied = ref(false)
const rawExpanded = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const typeMeta = computed(() => {
  // 使用已知类型的显示信息，未知类型回退到通用图标。
  const type = props.command?.type || 'unknown'
  const map: Record<string, { label: string; icon: string }> = {
    regex: { label: '文本匹配', icon: 'regex' },
    over: { label: '任意文本', icon: 'text' },
    img: { label: '图片匹配', icon: 'image' },
    files: { label: '文件匹配', icon: 'file' },
    window: { label: '窗口匹配', icon: 'window' }
  }

  return map[type] || { label: type, icon: 'info' }
})

const commandName = computed(() => props.command?.label || props.command?.name || '匹配指令')

const primaryRule = computed(() => {
  const command = props.command
  if (!command) return ''
  if (typeof command.match === 'string') return command.match
  if (command.regex) return command.regex
  if (command.type === 'window' && command.match) return JSON.stringify(command.match, null, 2)
  return ''
})

const ruleRows = computed(() => {
  const command = props.command
  if (!command) return []

  const rows: Array<{ label: string; value: string }> = []
  const type = command.type

  // 按匹配类型提取可读规则字段，保持不同指令类型的详情结构统一。
  if (type === 'regex') {
    if (primaryRule.value) {
      rows.push({ label: '文本匹配', value: primaryRule.value })
    }
  } else if (type === 'over') {
    rows.push({
      label: '长度范围',
      value: `${command.minLength ?? 1}-${command.maxLength ?? 10000}`
    })
    if (command.exclude) {
      rows.push({ label: '排除规则', value: command.exclude })
    }
  } else if (type === 'img') {
    rows.push({ label: '匹配内容', value: '剪贴板图片' })
  } else if (type === 'files') {
    rows.push({
      label: '文件类型',
      value:
        command.fileType === 'directory'
          ? '文件夹'
          : command.fileType === 'file'
            ? '文件'
            : '文件或文件夹'
    })
    rows.push({
      label: '数量范围',
      value: `${command.minLength ?? 1}-${command.maxLength ?? 10000}`
    })
    if (command.extensions?.length) {
      rows.push({ label: '扩展名', value: command.extensions.join(', ') })
    }
    if (typeof command.match === 'string' && command.match) {
      rows.push({ label: '文件名匹配', value: command.match })
    }
  } else if (type === 'window') {
    const match = typeof command.match === 'object' ? command.match : {}
    const app = Array.isArray(match.app) ? match.app.join(', ') : ''
    const classNames = Array.isArray(match.class) ? match.class.join(', ') : ''

    if (app) rows.push({ label: '应用', value: app })
    if (match.title) rows.push({ label: '窗口标题', value: String(match.title) })
    if (classNames) rows.push({ label: '窗口类名', value: classNames })
  } else if (primaryRule.value) {
    rows.push({ label: '匹配规则', value: primaryRule.value })
  }

  return rows
})

const rawJson = computed(() => {
  if (!props.command) return ''
  try {
    return JSON.stringify(props.command, null, 2)
  } catch {
    return String(props.command)
  }
})

const copyText = computed(() => primaryRule.value || rawJson.value)

/**
 * 收起原始配置面板并关闭匹配指令详情弹窗。
 *
 * @returns 无返回值。
 */
function close(): void {
  // 关闭时复位折叠状态，保证下次打开时界面整洁。
  rawExpanded.value = false
  emit('close')
}

/**
 * 复制当前主匹配规则或原始 JSON 到系统剪贴板。
 *
 * @returns 复制流程结束的 Promise。
 */
async function copyRule(): Promise<void> {
  // 无可复制文本时直接跳过。
  if (!copyText.value) return
  try {
    await navigator.clipboard.writeText(copyText.value)
    copied.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
      copiedTimer = null
    }, 1200)
  } catch (error) {
    console.error('复制匹配规则失败:', error)
  }
}

onBeforeUnmount(() => {
  if (copiedTimer) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
})
</script>

<template>
  <BaseDialog
    :visible="Boolean(visible && command)"
    :title="commandName"
    :subtitle="typeMeta.label"
    max-width="560px"
    @close="close"
  >
    <template #icon>
      <div
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)]"
      >
        <ZIcon :name="typeMeta.icon" :size="16" />
      </div>
    </template>

    <div class="flex flex-col gap-3">
      <div class="flex items-center gap-2">
        <ZBadge tone="neutral">{{ typeMeta.label }}</ZBadge>
        <ZBadge v-if="disabled" tone="danger">已禁用</ZBadge>
      </div>

      <div
        v-if="ruleRows.length > 0"
        class="overflow-hidden rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)] divide-y divide-[var(--z-divider)]"
      >
        <div
          v-for="row in ruleRows"
          :key="row.label"
          class="grid grid-cols-1 items-baseline gap-1.5 px-3.5 py-2.5 sm:grid-cols-[96px_minmax(0,1fr)] sm:gap-3"
        >
          <span class="text-[12px] font-medium text-[var(--z-fg-secondary)]">
            {{ row.label }}
          </span>
          <code
            class="overflow-x-auto font-mono text-[12.5px] leading-[1.55] whitespace-pre text-[var(--z-fg)] select-text"
            >{{ row.value }}</code
          >
        </div>
      </div>

      <ZCollapsible v-model:open="rawExpanded" class="flex flex-col gap-1.5">
        <template #trigger="{ open }">
          <ZButton variant="ghost" size="sm" class="self-start px-1.5 text-[var(--z-fg-secondary)]">
            <ZIcon
              name="chevron-right"
              :size="14"
              class="transition-transform duration-150 ease-out"
              :class="open && 'rotate-90'"
            />
            <span>原始配置</span>
          </ZButton>
        </template>
        <pre
          class="m-0 max-h-[180px] overflow-auto rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-control)] p-3 font-mono text-[12px] leading-[1.6] text-[var(--z-fg)] select-text"
          >{{ rawJson }}</pre
        >
      </ZCollapsible>
    </div>

    <template #footer>
      <ZButton variant="default" @click="copyRule">
        <ZIcon :name="copied ? 'check' : 'copy'" :size="14" />
        <span>{{ copied ? '已复制' : '复制规则' }}</span>
      </ZButton>
      <ZButton
        v-if="showToggleDisabled"
        :variant="disabled ? 'solid' : 'danger'"
        @click="emit('toggle-disabled')"
      >
        {{ disabled ? '启用指令' : '禁用指令' }}
      </ZButton>
    </template>
  </BaseDialog>
</template>
