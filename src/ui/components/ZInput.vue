<script setup lang="ts">
import { computed, ref, useAttrs, type Component, type HTMLAttributes, type StyleValue } from 'vue'
import { X } from 'lucide-vue-next'
import ZIcon from './ZIcon.vue'
import { cn } from '../utils/cn'

defineOptions({ inheritAttrs: false })

export type ZInputSize = 'sm' | 'md' | 'lg'

const props = withDefaults(
  defineProps<{
    modelValue?: string | number
    type?: string
    placeholder?: string
    icon?: string | Component
    disabled?: boolean
    readonly?: boolean
    clearable?: boolean
    maxlength?: number | string
    size?: ZInputSize
    class?: HTMLAttributes['class']
    inputClass?: HTMLAttributes['class']
  }>(),
  {
    modelValue: '',
    type: 'text',
    disabled: false,
    readonly: false,
    clearable: false,
    size: 'md'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  clear: []
  focus: [event: FocusEvent]
  blur: [event: FocusEvent]
  keydown: [event: KeyboardEvent]
}>()

const attrs = useAttrs()
const inputEl = ref<HTMLInputElement | null>(null)

const SIZE_CLASSES: Record<ZInputSize, string> = {
  sm: 'h-[30px] min-h-[30px] px-2.5 text-[12.5px]',
  md: 'h-[32px] min-h-[32px] px-3 text-[13px]',
  lg: 'h-[36px] min-h-[36px] px-3.5 text-[13.5px]'
}

const iconSize = computed(() => (props.size === 'sm' ? 13 : 14))
const hasValue = computed(() => String(props.modelValue ?? '').length > 0)
const wrapperStyle = computed(() => attrs.style as StyleValue)
const inputAttrs = computed(() => {
  // 剔除容器级 class / style 与 Vue v-model 修饰符，将其余原生属性、无障碍属性及事件转发到内部 input。
  const { class: _class, style: _style, modelModifiers: _modelModifiers, ...rest } = attrs
  return rest
})

/**
 * 处理原生输入框值变化并向父组件同步。
 *
 * @param event 原生输入事件。
 * @returns 无返回值。
 */
function handleInput(event: Event): void {
  // 从原生输入元素读取当前字符串值并派发受控更新。
  const target = event.target as HTMLInputElement
  emit('update:modelValue', target.value)
}

/**
 * 清空输入内容并重新聚焦输入框。
 *
 * @returns 无返回值。
 */
function handleClear(): void {
  // 依次派发空值与清空事件，保持焦点留在输入框内方便继续输入。
  emit('update:modelValue', '')
  emit('clear')
  inputEl.value?.focus()
}

/**
 * 主动聚焦内部原生 input 元素。
 *
 * @returns 无返回值。
 */
function focus(): void {
  // 转发焦点到内部原生输入框。
  inputEl.value?.focus()
}

/**
 * 全选输入框内容。
 *
 * @returns 无返回值。
 */
function select(): void {
  // 选中内部原生输入框的全部文本。
  inputEl.value?.select()
}

defineExpose({ focus, select, inputEl })
</script>

<template>
  <div
    :style="wrapperStyle"
    :class="
      cn(
        'group relative flex w-full items-center gap-2 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:bg-[var(--z-control-hover)] hover:border-[var(--z-border-strong)] focus-within:bg-[var(--z-control)] focus-within:border-[var(--z-accent)] focus-within:shadow-[0_0_0_2.5px_var(--z-accent-ring)]',
        SIZE_CLASSES[size],
        disabled && 'opacity-45 pointer-events-none',
        props.class
      )
    "
  >
    <ZIcon
      v-if="typeof icon === 'string'"
      :name="icon"
      :size="iconSize"
      class="shrink-0 text-[var(--z-fg-muted)] transition-colors duration-150 group-focus-within:text-[var(--z-accent)]"
    />
    <component
      :is="icon"
      v-else-if="icon"
      :class="
        cn(
          'shrink-0 text-[var(--z-fg-muted)] transition-colors duration-150 group-focus-within:text-[var(--z-accent)]',
          size === 'sm' ? 'size-[13px]' : 'size-[14px]'
        )
      "
    />
    <slot name="prefix" />
    <input
      ref="inputEl"
      v-bind="inputAttrs"
      :type="type"
      :value="modelValue"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly"
      :maxlength="maxlength"
      :class="
        cn(
          'appearance-none border-0 bg-transparent p-0 m-0 font-[inherit] text-[inherit] leading-normal w-full min-w-0 flex-1 text-[var(--z-fg)] placeholder:text-[var(--z-fg-placeholder)] outline-none [&::-webkit-search-cancel-button]:hidden',
          inputClass
        )
      "
      @input="handleInput"
      @focus="emit('focus', $event)"
      @blur="emit('blur', $event)"
      @keydown="emit('keydown', $event)"
    />
    <button
      v-if="clearable && hasValue && !disabled && !readonly"
      type="button"
      tabindex="-1"
      class="appearance-none border-0 bg-transparent p-0 inline-flex items-center justify-center size-4 rounded-full text-[var(--z-fg-muted)] hover:text-[var(--z-fg)] hover:bg-[var(--z-control-hover)] transition-colors duration-150 cursor-pointer shrink-0 outline-none"
      aria-label="清空"
      @click="handleClear"
    >
      <X class="size-3" />
    </button>
    <slot name="suffix" />
  </div>
</template>
