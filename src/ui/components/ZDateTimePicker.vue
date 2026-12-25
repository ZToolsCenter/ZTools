<script setup lang="ts">
import { computed, nextTick, ref, watch, type HTMLAttributes } from 'vue'
import { CalendarDateTime, type DateValue } from '@internationalized/date'
import type { FloatingPopoverPayload } from '@shared/floatingPopover'
import { DateFieldInput, DateFieldRoot } from 'reka-ui'
import { Calendar, X } from 'lucide-vue-next'
import { useFloatingPopover } from '../composables/useFloatingPopover'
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

const anchorEl = ref<HTMLElement | null>(null)
const isFieldActive = ref(false)
const hasPendingIncompleteEdit = ref(false)
const fieldResetKey = ref(0)
// 标记占位按钮卸载并移交焦点至首个分段期间的过渡态，避免瞬间 focusout 误关编辑态。
let isTransitioningToField = false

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
 * 提交指定的 CalendarDateTime 对象。
 *
 * @param nextDateTime 新的日期时间对象。
 * @returns 无返回值。
 */
function commitDateTime(nextDateTime: CalendarDateTime): void {
  // 格式化后统一交由受控状态提交。
  commitStringValue(formatLocalDateTime(nextDateTime))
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

const popover = useFloatingPopover({
  onUpdate: (value) => {
    // 浮层清空时同步复位分段编辑临时态，确保触发器回退到占位提示。
    if (value === '') {
      hasPendingIncompleteEdit.value = false
      isFieldActive.value = false
    }
    commitStringValue(value)
  }
})

/**
 * 以触发器容器为锚点打开跨窗日期时间选择浮层。
 *
 * @returns 无返回值。
 */
function openFloatingPicker(): void {
  // 禁用态或锚点未挂载时拒绝打开。
  if (props.disabled || !anchorEl.value) return
  void popover.openPopover(anchorEl.value, buildPopoverPayload(), {
    align: 'start',
    sideOffset: 5
  })
}

/**
 * 响应触发按钮点击，按防重开状态切换跨窗日期时间选择浮层。
 *
 * @returns 无返回值。
 */
function handleTriggerClick(): void {
  // 点击已展开触发器导致的失焦关闭后，拦截本次同源 click 避免立刻重开。
  if (popover.consumeSuppressedClick()) return
  if (props.disabled) return
  if (popover.open.value) {
    popover.close()
    return
  }
  openFloatingPicker()
}

/**
 * 支持在触发按钮上通过方向下键快捷展开跨窗浮层，并清理残留的指针抑制标记。
 *
 * @param event 按钮键盘事件。
 * @returns 无返回值。
 */
function handleTriggerKeydown(event: KeyboardEvent): void {
  popover.handleTriggerPointerCancel()
  if (event.key === 'ArrowDown' && !popover.open.value) {
    event.preventDefault()
    openFloatingPicker()
  }
}

/**
 * 聚焦当前容器内首个可编辑的日期时间分段。
 *
 * @returns 成功定位并调用聚焦时返回 true，否则返回 false。
 */
function focusFirstEditableSegment(): boolean {
  const firstSegment = anchorEl.value?.querySelector<HTMLElement>('[role="spinbutton"]')
  if (!firstSegment) return false
  firstSegment.focus()
  return true
}

/**
 * 将空态占位触发器切换为分段键盘编辑态，并在挂载后聚焦首个可编辑分段。
 *
 * @returns 焦点迁移完成后结束的 Promise。
 */
async function activateFieldEditing(): Promise<void> {
  // 禁用态或正在迁移焦点时忽略重复激活。
  if (props.disabled || isTransitioningToField) return

  // 占位按钮卸载时可能同步触发 focusout，先置位过渡锁防止误退出编辑态。
  isTransitioningToField = true
  isFieldActive.value = true

  try {
    await nextTick()
    // 等待挂载期间若组件被销毁或切换为禁用，回收编辑态并放弃聚焦。
    if (!anchorEl.value || props.disabled) {
      isFieldActive.value = false
      return
    }
    // 未找到可聚焦分段且当前仍无合法值时回退到占位态，避免停留在无焦点的空分段。
    if (!focusFirstEditableSegment() && !hasValue.value) {
      isFieldActive.value = false
    }
  } finally {
    isTransitioningToField = false
  }
}

/**
 * 支持在组件内任意焦点位置通过 Alt+ArrowDown 切换跨窗日期时间选择浮层。
 *
 * @param event 容器捕获阶段键盘事件。
 * @returns 无返回值。
 */
function handleContainerKeydown(event: KeyboardEvent): void {
  // 禁用态忽略快捷键。
  if (props.disabled) return
  if (event.altKey && event.key === 'ArrowDown') {
    // 在捕获阶段拦截，避免 Reka UI 分段输入框将 Alt+ArrowDown 误处理为数值递减。
    event.preventDefault()
    event.stopPropagation()
    popover.handleTriggerPointerCancel()
    if (popover.open.value) {
      popover.close()
      return
    }
    openFloatingPicker()
  }
}

/**
 * 处理分段输入区空白处或分隔符上的按下事件，避免空态编辑意外失焦并引导聚焦首个分段。
 *
 * @param event 鼠标按下事件。
 * @returns 无返回值。
 */
function handleFieldAreaMouseDown(event: MouseEvent): void {
  // 禁用态、焦点过渡中或处于空态占位按钮时交由占位按钮自身处理。
  if (props.disabled || isTransitioningToField || !(hasValue.value || isFieldActive.value)) return
  const target = event.target
  // 点击具体分段时保留浏览器与 Reka UI 原生聚焦行为。
  if (target instanceof Element && target.closest('[role="spinbutton"]')) {
    return
  }

  // 阻止点击空白处或分隔符导致的失焦折叠；若焦点尚不在分段内则聚焦首个分段。
  event.preventDefault()
  const activeElement = document.activeElement
  const isSegmentFocused =
    activeElement instanceof Element &&
    Boolean(anchorEl.value?.contains(activeElement)) &&
    activeElement.matches('[role="spinbutton"]')
  if (!isSegmentFocused) {
    focusFirstEditableSegment()
  }
}

/**
 * 处理分段输入框中的键盘编辑结果。
 *
 * @param next Reka UI DateFieldRoot 派发的最新日期时间值。
 * @returns 无返回值。
 */
function handleFieldUpdate(next: DateValue | undefined): void {
  // 正在退格重输单个分段时会暂时收到 undefined，等待输入完整或失焦再决定是否恢复。
  if (!next) {
    hasPendingIncompleteEdit.value = true
    return
  }

  hasPendingIncompleteEdit.value = false
  const hour = 'hour' in next ? next.hour : (selectedHour.value ?? 0)
  const minute = 'minute' in next ? next.minute : (selectedMinute.value ?? 0)
  commitDateTime(new CalendarDateTime(next.year, next.month, next.day, hour, minute))
}

/**
 * 记录焦点进入日期时间分段编辑区。
 *
 * @returns 无返回值。
 */
function handleFieldFocusIn(): void {
  // 标记分段编辑激活，防止编辑过程中输入框意外折叠为占位态。
  isFieldActive.value = true
}

/**
 * 在焦点离开输入框容器时收尾未完成的分段编辑，并在空态时退回占位提示。
 *
 * @param event 原生失焦事件。
 * @returns 无返回值。
 */
function handleContainerFocusOut(event: FocusEvent): void {
  // 占位按钮切换至分段输入框的过渡期间忽略卸载引发的短暂失焦。
  if (isTransitioningToField) return

  // 焦点仍在当前触发器内部各分段或按钮间移动时不触发重置。
  const nextTarget = event.relatedTarget
  if (nextTarget instanceof Node && anchorEl.value?.contains(nextTarget)) {
    return
  }

  isFieldActive.value = false
  // 若用户中途删空部分数字后离开，重新挂载分段组件以恢复为最近一次合法值。
  if (hasPendingIncompleteEdit.value) {
    hasPendingIncompleteEdit.value = false
    fieldResetKey.value += 1
  }
}

/**
 * 清空已选日期时间，并重置分段编辑临时状态。
 *
 * @returns 无返回值。
 */
function handleClear(): void {
  // 仅在允许清空且未禁用时清零值，防止绕过 clearable 约束。
  if (!props.clearable || props.disabled) return
  hasPendingIncompleteEdit.value = false
  isFieldActive.value = false
  commitStringValue('')
}

watch(
  () => props.disabled,
  (isDisabled) => {
    // 外部动态切换为禁用态时收起跨窗浮层，并清理残留的分段编辑临时状态。
    if (!isDisabled) return
    isFieldActive.value = false
    if (hasPendingIncompleteEdit.value) {
      hasPendingIncompleteEdit.value = false
      fieldResetKey.value += 1
    }
    if (popover.open.value) {
      popover.close()
    }
  }
)

watch(
  () => [props.modelValue, props.clearable, props.locale] as const,
  () => {
    // 展开期间若键盘分段编辑或外部状态变化，实时同步到跨窗浮层。
    if (popover.open.value) {
      popover.sync(buildPopoverPayload())
    }
  }
)
</script>

<template>
  <div
    ref="anchorEl"
    :data-state="popover.open.value ? 'open' : 'closed'"
    :data-disabled="disabled ? '' : undefined"
    :class="
      cn(
        'group relative flex h-[32px] min-h-[32px] w-full items-center justify-between gap-1.5 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] px-2.5 text-[13px] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-[var(--z-border-strong)] hover:bg-[var(--z-control-hover)] focus-within:border-[var(--z-accent)] focus-within:bg-[var(--z-control)] focus-within:shadow-[0_0_0_2.5px_var(--z-accent-ring)]',
        popover.open.value &&
          'border-[var(--z-accent)] bg-[var(--z-control)] shadow-[0_0_0_2.5px_var(--z-accent-ring)]',
        disabled && 'pointer-events-none opacity-45',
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
        class="flex min-w-0 flex-1 items-center font-mono text-[13px] leading-none tabular-nums text-[var(--z-fg)] select-none outline-none"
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
        class="appearance-none inline-flex size-5 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-100 hover:bg-[var(--z-control-hover)] hover:text-[var(--z-fg)]"
        @click.stop="handleClear"
      >
        <X class="size-3" :stroke-width="2.2" />
      </button>

      <button
        type="button"
        :disabled="disabled"
        aria-label="打开日期时间选择器"
        aria-haspopup="dialog"
        :aria-expanded="popover.open.value"
        :data-state="popover.open.value ? 'open' : 'closed'"
        :class="
          cn(
            'appearance-none inline-flex size-5 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-150 hover:bg-[var(--z-control-hover)] hover:text-[var(--z-fg)]',
            popover.open.value && 'text-[var(--z-accent)]'
          )
        "
        @pointerdown.capture="popover.handleTriggerPointerDown"
        @pointercancel.capture="popover.handleTriggerPointerCancel"
        @click="handleTriggerClick"
        @keydown="handleTriggerKeydown"
      >
        <Calendar class="size-3.5" :stroke-width="1.9" />
      </button>
    </div>
  </div>
</template>
