<script setup lang="ts">
import { computed, ref, type HTMLAttributes } from 'vue'
import type { Time } from '@internationalized/date'
import type { FloatingPopoverPayload } from '@shared/floatingPopover'
import { TimeFieldInput, TimeFieldRoot, type TimeValue } from 'reka-ui'
import { Clock, X } from 'lucide-vue-next'
import { useSegmentedPickerField } from '../composables/useSegmentedPickerField'
import { zControlSurfaceVariants } from '../styles/variants'
import { cn } from '../utils/cn'
import { formatTimeString, getNowTime, parseTimeString } from '../utils/dateTime'

const props = withDefaults(
  defineProps<{
    /** 24 小时制本地时间字符串，格式为 HH:mm，空字符串表示未选择。 */
    modelValue?: string
    /** 关联 label 的控件标识。 */
    id?: string
    /** 空值时的占位文案。 */
    placeholder?: string
    /** 是否允许清空已选时间。 */
    clearable?: boolean
    /** 是否禁用交互。 */
    disabled?: boolean
    /** 无障碍名称。 */
    ariaLabel?: string
    /** 时间字段的区域设置。 */
    locale?: string
    /** 触发器容器附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    modelValue: '',
    placeholder: '选择时间',
    clearable: false,
    disabled: false,
    locale: 'zh-CN'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const parsedTime = computed<Time | null>(() => parseTimeString(props.modelValue))
const hasValue = computed<boolean>(() => parsedTime.value !== null)
const fieldPlaceholder = computed<Time>(() => parsedTime.value ?? getNowTime())

/**
 * 向上派发新的时间字符串，统一同步 v-model 与 change 事件。
 *
 * @param nextValue 新的 HH:mm 字符串或空字符串。
 * @returns 无返回值。
 */
function commitStringValue(nextValue: string): void {
  // 禁用态或值未变化时跳过重复派发。
  if (props.disabled || nextValue === props.modelValue) return
  emit('update:modelValue', nextValue)
  emit('change', nextValue)
}

/**
 * 构造发送给独立跨窗浮层的时间选择器载荷。
 *
 * @returns 当前组件状态对应的时间浮层载荷。
 */
function buildPopoverPayload(): FloatingPopoverPayload {
  return {
    kind: 'time-picker',
    value: props.modelValue,
    clearable: props.clearable,
    locale: props.locale
  }
}

const anchorEl = ref<HTMLElement | null>(null)

const {
  isFieldActive,
  fieldResetKey,
  open,
  handleTriggerPointerDown,
  handleTriggerPointerCancel,
  handleTriggerClick,
  handleTriggerKeydown,
  handleContainerKeydown,
  handleFieldAreaMouseDown,
  activateFieldEditing,
  handleFieldFocusIn,
  handleContainerFocusOut,
  handleClear,
  markIncompleteEdit,
  clearIncompleteEdit
} = useSegmentedPickerField({
  anchorEl,
  getModelValue: () => props.modelValue,
  getClearable: () => props.clearable,
  getDisabled: () => props.disabled,
  getLocale: () => props.locale,
  hasValue,
  buildPayload: buildPopoverPayload,
  onCommit: commitStringValue
})

/**
 * 处理分段输入框中的键盘编辑结果。
 *
 * @param next Reka UI TimeFieldRoot 派发的最新时间值。
 * @returns 无返回值。
 */
function handleFieldUpdate(next: TimeValue | undefined): void {
  // 退格清空某个分段时会短暂发出 undefined，等待用户输完或失焦后再处理。
  if (!next) {
    markIncompleteEdit()
    return
  }

  clearIncompleteEdit()
  commitStringValue(formatTimeString(next))
}
</script>

<template>
  <div
    ref="anchorEl"
    :data-state="open ? 'open' : 'closed'"
    :data-disabled="disabled ? '' : undefined"
    :class="
      cn(
        zControlSurfaceVariants({
          size: 'md',
          surface: 'field',
          focusMode: 'within',
          open,
          disabled
        }),
        'relative flex w-full items-center justify-between gap-1.5 px-2.5',
        props.class
      )
    "
    @keydown.capture="handleContainerKeydown"
    @focusout="handleContainerFocusOut"
  >
    <div
      class="flex h-full min-w-0 flex-1 cursor-text items-center overflow-hidden"
      @mousedown="handleFieldAreaMouseDown"
    >
      <TimeFieldRoot
        v-if="hasValue || isFieldActive"
        :id="id"
        :key="fieldResetKey"
        v-slot="{ segments }"
        :model-value="parsedTime"
        :placeholder="fieldPlaceholder"
        :locale="locale"
        :hour-cycle="24"
        granularity="minute"
        :disabled="disabled"
        :aria-label="ariaLabel || placeholder"
        class="flex min-w-0 flex-1 items-center text-[13px] leading-none tabular-nums text-[var(--z-fg)] select-none outline-none"
        @update:model-value="handleFieldUpdate"
        @focusin="handleFieldFocusIn"
      >
        <template v-for="(segment, index) in segments" :key="`${segment.part}-${index}`">
          <TimeFieldInput
            v-if="segment.part === 'literal'"
            :part="segment.part"
            class="px-[0.5px] text-[var(--z-fg-muted)] select-none"
          >
            {{ segment.value }}
          </TimeFieldInput>
          <TimeFieldInput
            v-else
            :part="segment.part"
            class="rounded-[3px] px-[2px] py-[2px] caret-transparent outline-none transition-colors duration-100 focus:bg-[var(--z-accent-solid)] focus:text-[var(--z-accent-solid-fg)] data-[placeholder]:text-[var(--z-fg-placeholder)]"
          >
            {{ segment.value }}
          </TimeFieldInput>
        </template>
      </TimeFieldRoot>

      <button
        v-else
        :id="id"
        type="button"
        :disabled="disabled"
        :aria-label="ariaLabel || placeholder"
        class="appearance-none m-0 h-full min-w-0 flex-1 cursor-text truncate border-0 bg-transparent p-0 text-left font-sans text-[13px] text-[var(--z-fg-placeholder)] outline-none"
        @mousedown.stop.prevent="activateFieldEditing"
        @focus="activateFieldEditing"
        @click="activateFieldEditing"
      >
        {{ placeholder }}
      </button>
    </div>

    <div class="flex shrink-0 items-center gap-0.5">
      <button
        v-if="clearable && hasValue && !disabled"
        type="button"
        tabindex="-1"
        aria-label="清除时间"
        class="appearance-none inline-flex size-5 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-100 hover:bg-[var(--z-hover)] hover:text-[var(--z-fg)] active:bg-[var(--z-active)]"
        @click.stop="handleClear"
      >
        <X class="size-3" :stroke-width="2.2" />
      </button>

      <button
        type="button"
        :disabled="disabled"
        aria-label="打开时间选择器"
        aria-haspopup="dialog"
        :aria-expanded="open"
        :data-state="open ? 'open' : 'closed'"
        :class="
          cn(
            'appearance-none inline-flex size-5 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-150 hover:bg-[var(--z-hover)] hover:text-[var(--z-fg)] active:bg-[var(--z-active)] focus-ring:bg-[var(--z-hover)] focus-ring:text-[var(--z-accent)]',
            open && 'text-[var(--z-accent)]'
          )
        "
        @pointerdown.capture="handleTriggerPointerDown"
        @pointercancel.capture="handleTriggerPointerCancel"
        @click="handleTriggerClick"
        @keydown="handleTriggerKeydown"
      >
        <Clock class="size-3.5" :stroke-width="1.9" />
      </button>
    </div>
  </div>
</template>
