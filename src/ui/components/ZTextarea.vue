<script setup lang="ts">
import { ref, type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    placeholder?: string
    rows?: number
    disabled?: boolean
    readonly?: boolean
    class?: HTMLAttributes['class']
  }>(),
  {
    modelValue: '',
    rows: 3,
    disabled: false,
    readonly: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  focus: [event: FocusEvent]
  blur: [event: FocusEvent]
  keydown: [event: KeyboardEvent]
}>()

const textareaEl = ref<HTMLTextAreaElement | null>(null)

/**
 * 同步多行文本域内容。
 *
 * @param event 原生输入事件。
 * @returns 无返回值。
 */
function handleInput(event: Event): void {
  // 读取文本域当前内容并同步给父组件。
  const target = event.target as HTMLTextAreaElement
  emit('update:modelValue', target.value)
}

/**
 * 主动聚焦内部原生 textarea 元素。
 *
 * @returns 无返回值。
 */
function focus(): void {
  // 将焦点切换至多行文本域。
  textareaEl.value?.focus()
}

/**
 * 全选多行文本域内容。
 *
 * @returns 无返回值。
 */
function select(): void {
  // 选中多行文本域中的全部文本。
  textareaEl.value?.select()
}

defineExpose({ focus, select, textareaEl })
</script>

<template>
  <textarea
    ref="textareaEl"
    :value="modelValue"
    :placeholder="placeholder"
    :rows="rows"
    :disabled="disabled"
    :readonly="readonly"
    :class="
      cn(
        'appearance-none font-[inherit] block w-full rounded-[6px] px-3 py-2 text-[13px] leading-relaxed border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] placeholder:text-[var(--z-fg-placeholder)] shadow-[var(--z-control-shadow)] outline-none transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:bg-[var(--z-control-hover)] hover:border-[var(--z-border-strong)] focus:bg-[var(--z-control)] focus:border-[var(--z-accent)] focus:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-45 disabled:cursor-not-allowed',
        props.class
      )
    "
    @input="handleInput"
    @focus="emit('focus', $event)"
    @blur="emit('blur', $event)"
    @keydown="emit('keydown', $event)"
  />
</template>
