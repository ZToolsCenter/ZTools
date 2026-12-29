<script setup lang="ts">
import { computed, ref, type HTMLAttributes } from 'vue'
import { CalendarDateTime, type DateValue } from '@internationalized/date'
import type { FloatingPopoverPayload } from '@shared/floatingPopover'
import { DateFieldInput, DateFieldRoot } from 'reka-ui'
import { Calendar, X } from 'lucide-vue-next'
import { useSegmentedPickerField } from '../composables/useSegmentedPickerField'
import { zControlSurfaceVariants } from '../styles/variants'
import { cn } from '../utils/cn'
import { formatLocalDateTime, getNowDateTime, parseLocalDateTime } from '../utils/dateTime'

const props = withDefaults(
  defineProps<{
    /** 本地日期时间字符串，格式为 YYYY-MM-DDTHH:mm，空字符串表示未选择。 */
    modelValue?: string
    /** 关联 label 的控件标识。 */
    id?: string
    /** 空值时的占位文案。 */
    placeholder?: string
    /** 是否允许清空已选日期时间。 */
    clearable?: boolean
    /** 是否禁用交互。 */
    disabled?: boolean
    /** 无障碍名称。 */
    ariaLabel?: string
    /** 日历与日期字段的区域设置。 */
    locale?: string
    /** 触发器容器附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    modelValue: '',
    placeholder: '选择日期和时间',
    clearable: false,
    disabled: false,
    locale: 'zh-CN'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const parsedDateTime = computed<CalendarDateTime | null>(() => parseLocalDateTime(props.modelValue))
const hasValue = computed<boolean>(() => parsedDateTime.value !== null)
const selectedHour = computed<number | null>(() => parsedDateTime.value?.hour ?? null)
const selectedMinute = computed<number | null>(() => parsedDateTime.value?.minute ?? null)

// DateFieldRoot 需要带时间维度的占位对象，才能保持 granularity="minute" 分段渲染。
const fieldPlaceholder = computed<CalendarDateTime>(() => parsedDateTime.value ?? getNowDateTime())

/**
 * 向上派发新的日期时间字符串，统一同步 v-model 与 change 事件。
 *
 * @param nextValue 新的 YYYY-MM-DDTHH:mm 字符串或空字符串。
 * @returns 无返回值。
 */
function commitStringValue(nextValue: string): void {
  // 禁用态或值未变化时跳过重复派发。
  if (props.disabled || nextValue === props.modelValue) return
  emit('update:modelValue', nextValue)
  emit('change', nextValue)
}

/**
 * 构造发送给独立跨窗浮层的日期时间选择器载荷。
 *
 * @returns 当前组件状态对应的日期时间浮层载荷。
 */
function buildPopoverPayload(): FloatingPopoverPayload {
  return {
    kind: 'date-time-picker',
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
 * @param next Reka UI DateFieldRoot 派发的最新日期时间值。
 * @returns 无返回值。
 */
function handleFieldUpdate(next: DateValue | undefined): void {
  // 正在退格重输单个分段时会暂时收到 undefined，等待输入完整或失焦再决定是否恢复。
  if (!next) {
    markIncompleteEdit()
    return
  }

  clearIncompleteEdit()
  const hour = 'hour' in next ? next.hour : (selectedHour.value ?? 0)
  const minute = 'minute' in next ? next.minute : (selectedMinute.value ?? 0)
  commitStringValue(
    formatLocalDateTime(new CalendarDateTime(next.year, next.month, next.day, hour, minute))
  )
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
      <DateFieldRoot
        v-if="hasValue || isFieldActive"
        :id="id"
        :key="fieldResetKey"
        v-slot="{ segments }"
        :model-value="parsedDateTime"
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
          <DateFieldInput
            v-if="segment.part === 'literal'"
            :part="segment.part"
            :class="
              segment.value.trim() === ''
                ? 'inline-block w-[7px] shrink-0 select-none'
                : 'px-[0.5px] text-[var(--z-fg-muted)] select-none'
            "
          >
            {{ segment.value }}
          </DateFieldInput>
          <DateFieldInput
            v-else
            :part="segment.part"
            class="rounded-[3px] px-[2px] py-[2px] caret-transparent outline-none transition-colors duration-100 focus:bg-[var(--z-accent-solid)] focus:text-[var(--z-accent-solid-fg)] data-[placeholder]:text-[var(--z-fg-placeholder)]"
          >
            {{ segment.value }}
          </DateFieldInput>
        </template>
      </DateFieldRoot>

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
        aria-label="打开日期时间选择器"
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
        <Calendar class="size-3.5" :stroke-width="1.9" />
      </button>
    </div>
  </div>
</template>
