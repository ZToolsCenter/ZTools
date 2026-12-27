<script setup lang="ts">
import {
  computed,
  nextTick,
  ref,
  useAttrs,
  type ComponentPublicInstance,
  type HTMLAttributes,
  type StyleValue
} from 'vue'
import {
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldRoot
} from 'reka-ui'
import { ChevronDown, ChevronUp } from 'lucide-vue-next'
import { zControlSurfaceVariants, type ZControlSize } from '../styles/variants'
import { cn } from '../utils/cn'
import {
  validateNumberInputValue,
  validateRawNumberInputText,
  type ZNumberInputInvalidReason
} from '../utils/numberInput'

defineOptions({ inheritAttrs: false })

export type ZNumberInputSize = ZControlSize

const props = withDefaults(
  defineProps<{
    /** 受控数值。 */
    modelValue?: number
    /** 允许的最小值。 */
    min?: number
    /** 允许的最大值。 */
    max?: number
    /** 步进器与方向键调整的步长。 */
    step?: number
    /** 是否要求手动输入为安全整数；开启后小数输入会触发 invalid 而非静默四舍五入。 */
    integer?: boolean
    /** 是否强制吸附至步长网格；默认关闭以便自由键入范围内任意合法数字。 */
    stepSnapping?: boolean
    /** 是否禁用滚轮微调，默认禁用以防滚动设置页时误改数值。 */
    disableWheelChange?: boolean
    /** 数值格式化选项，默认关闭千分位分隔符以贴合端口与时长输入习惯。 */
    formatOptions?: Intl.NumberFormatOptions
    /** 区域设置。 */
    locale?: string
    /** 占位提示文案。 */
    placeholder?: string
    /** 是否展示右侧上下步进按钮。 */
    showControls?: boolean
    /** 是否禁用交互。 */
    disabled?: boolean
    /** 是否只读。 */
    readonly?: boolean
    /** 关联外部 label 的输入元素 ID。 */
    id?: string
    /** 表单字段名。 */
    name?: string
    /** 无障碍名称。 */
    ariaLabel?: string
    /** 控件高度尺寸档位。 */
    size?: ZNumberInputSize
    /** 根容器附加样式类。 */
    class?: HTMLAttributes['class']
    /** 内部输入框附加样式类。 */
    inputClass?: HTMLAttributes['class']
  }>(),
  {
    step: 1,
    integer: false,
    stepSnapping: false,
    disableWheelChange: true,
    showControls: true,
    disabled: false,
    readonly: false,
    locale: 'zh-CN',
    size: 'md'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: number]
  change: [value: number]
  invalid: [rawValue: number | undefined, reason: ZNumberInputInvalidReason]
}>()

const attrs = useAttrs()
// 当用户清空输入导致内部输入框停留在空串时，仅在 DOM 文本与期望值失配时递增重置键恢复显示。
const resetKey = ref(0)
const inputRef = ref<ComponentPublicInstance | HTMLInputElement | null>(null)
// 记录手动提交（回车或失焦）瞬间尚未被 Reka UI 格式化舍入的原始输入文本。
let pendingCommitRawText: string | null = null

const wrapperStyle = computed(() => attrs.style as StyleValue)
const inputAttrs = computed(() => {
  // 剔除容器级 class / style，将其余无障碍及原生属性转发给内部 NumberFieldInput。
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})

const resolvedFormatOptions = computed<Intl.NumberFormatOptions>(() => {
  // 默认放宽最大小数位至 20 位，防止 Reka UI 按默认 3 位小数提前将 0.9999 / 1.0001 四舍五入为 1。
  const hasExplicitPrecision =
    props.formatOptions?.maximumFractionDigits !== undefined ||
    props.formatOptions?.maximumSignificantDigits !== undefined
  return {
    useGrouping: false,
    ...(hasExplicitPrecision ? {} : { maximumFractionDigits: 20 }),
    ...props.formatOptions
  }
})

const INPUT_PADDING_CLASSES: Record<ZNumberInputSize, string> = {
  sm: 'pl-2.5 pr-1.5',
  md: 'pl-3 pr-1.5',
  lg: 'pl-3.5 pr-2'
}

/**
 * 提取内部 NumberFieldInput 对应的原生 input 元素，用于校验回滚后的显示文本是否已同步。
 *
 * @returns 原生输入框元素；未挂载时返回 null。
 */
function getNativeInputElement(): { value: string } | null {
  const current = inputRef.value as unknown
  if (!current || typeof current !== 'object') return null
  // 兼容浏览器 HTMLInputElement 与 Node 虚拟 DOM 渲染环境，避免直接引用全局构造器报错。
  if ('value' in current && typeof (current as { value: unknown }).value === 'string') {
    return current as { value: string }
  }
  const el = '$el' in current ? (current as { $el: unknown }).$el : null
  if (
    el &&
    typeof el === 'object' &&
    'value' in el &&
    typeof (el as { value: unknown }).value === 'string'
  ) {
    return el as { value: string }
  }
  return null
}

/**
 * 从原生输入事件目标读取当前输入框文本值。
 *
 * @param event 原生键盘或失焦事件。
 * @returns 输入框原始字符串；无法读取时返回 null。
 */
function readEventTargetValue(event: Event): string | null {
  const target = event.target as { value?: unknown } | null
  if (target && typeof target.value === 'string') {
    return target.value
  }
  return getNativeInputElement()?.value ?? null
}

/**
 * 在捕获阶段记录回车提交前的未舍入原始文本，并在步进快捷键触发时清除手动文本标记。
 *
 * @param event 捕获阶段键盘事件。
 * @returns 无返回值。
 */
function handleInputKeydownCapture(event: KeyboardEvent): void {
  if (event.isComposing) return
  // 仅在 Enter 确认手动键入时锁定原始字符串，方向键/翻页键/Home/End 走步进路径。
  if (event.key === 'Enter') {
    pendingCommitRawText = readEventTargetValue(event)
  } else if (
    event.key === 'ArrowUp' ||
    event.key === 'ArrowDown' ||
    event.key === 'PageUp' ||
    event.key === 'PageDown' ||
    event.key === 'Home' ||
    event.key === 'End'
  ) {
    pendingCommitRawText = null
  }
}

/**
 * 在捕获阶段记录失焦提交前的未舍入原始文本，确保在 Reka UI 格式化舍入前拿到完整原文。
 *
 * @param event 捕获阶段失焦事件。
 * @returns 无返回值。
 */
function handleInputBlurCapture(event: FocusEvent): void {
  pendingCommitRawText = readEventTargetValue(event)
}

/**
 * 清理已消费或非手动提交产生的原始文本缓存，避免串扰后续步进操作。
 *
 * @returns 无返回值。
 */
function clearPendingCommitRawText(): void {
  pendingCommitRawText = null
}

/**
 * 计算当前受控数值按 locale 与格式化选项渲染后的期望展示文本。
 *
 * @param value 当前受控数值。
 * @returns 期望呈现在输入框内的字符串。
 */
function formatExpectedText(value: number | undefined): string {
  if (value === undefined || Number.isNaN(value)) return ''
  try {
    return new Intl.NumberFormat(props.locale, resolvedFormatOptions.value).format(value)
  } catch {
    return String(value)
  }
}

/**
 * 接收 Reka UI NumberFieldRoot 提交的数值：
 * 步进按钮与上下键已由 Reka UI 按 min/max 钳制；手动键入优先校验捕获阶段记录的未舍入原始文本，
 * 由此统一校验范围、空值与整数约束，非法时回滚显示并派发携带原始值与原因的 invalid 事件。
 *
 * @param nextValue Reka UI 解析出的数值或 null / undefined。
 * @returns 无返回值。
 */
function handleValueChange(nextValue: number | null | undefined): void {
  // 消费本次手动提交捕获的原始文本，确保不会残留到下一次变更。
  const rawText = pendingCommitRawText
  pendingCommitRawText = null

  // 禁用或只读态忽略变更通知。
  if (props.disabled || props.readonly) return

  const normalizedNextValue = nextValue ?? undefined
  const constraints = {
    min: props.min,
    max: props.max,
    integer: props.integer
  }

  // 手动提交优先校验未舍入原始文本，彻底阻断 0.9999 / 1.0001 等经 Reka 舍入成合法整数。
  const validation =
    rawText !== null
      ? validateRawNumberInputText(rawText, normalizedNextValue, constraints, props.locale)
      : validateNumberInputValue(normalizedNextValue, constraints)

  if (!validation.valid) {
    emit('invalid', validation.rawValue, validation.reason)
    // 等待业务层对 invalid 做出恢复默认或保持原值响应后，核对 DOM 展示文本并在失配时重建复位。
    void nextTick(() => {
      const inputEl = getNativeInputElement()
      const expected = formatExpectedText(props.modelValue)
      if (!inputEl || inputEl.value !== expected) {
        resetKey.value += 1
      }
    })
    return
  }

  // 值未变化时跳过重复派发，避免不必要的持久化请求。
  if (validation.value === props.modelValue) return
  emit('update:modelValue', validation.value)
  emit('change', validation.value)
}
</script>

<template>
  <NumberFieldRoot
    :id="id"
    :key="resetKey"
    :model-value="modelValue ?? null"
    :min="min"
    :max="max"
    :step="step"
    :step-snapping="stepSnapping"
    :allow-invalid="true"
    :disable-wheel-change="disableWheelChange"
    :format-options="resolvedFormatOptions"
    :locale="locale"
    :disabled="disabled"
    :readonly="readonly"
    :name="name"
    :keep-value-on-unparsable-input="false"
    :style="wrapperStyle"
    :class="
      cn(
        zControlSurfaceVariants({
          size,
          surface: 'field',
          focusMode: 'within',
          readonly,
          disabled
        }),
        'relative inline-flex w-full items-center overflow-hidden px-0',
        props.class
      )
    "
    @update:model-value="handleValueChange"
  >
    <NumberFieldInput
      ref="inputRef"
      v-bind="inputAttrs"
      :placeholder="placeholder"
      :aria-label="ariaLabel"
      :class="
        cn(
          'appearance-none m-0 h-full w-full min-w-0 flex-1 border-0 bg-transparent py-0 font-[inherit] text-[inherit] leading-normal tabular-nums text-[var(--z-fg)] placeholder:text-[var(--z-fg-placeholder)] outline-none',
          INPUT_PADDING_CLASSES[size],
          !showControls && (size === 'sm' ? 'pr-2.5' : size === 'lg' ? 'pr-3.5' : 'pr-3'),
          inputClass
        )
      "
      @keydown.capture="handleInputKeydownCapture"
      @blur.capture="handleInputBlurCapture"
      @wheel.capture="clearPendingCommitRawText"
      @keydown="clearPendingCommitRawText"
      @blur="clearPendingCommitRawText"
    />

    <div
      v-if="showControls && !readonly"
      class="flex h-full w-[22px] shrink-0 flex-col border-l border-solid border-[var(--z-divider)]"
      @pointerdown.capture="clearPendingCommitRawText"
    >
      <NumberFieldIncrement
        aria-label="增加数值"
        class="appearance-none flex flex-1 cursor-pointer items-center justify-center border-0 border-b border-solid border-[var(--z-divider)] bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-100 hover:enabled:bg-[var(--z-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-active)] disabled:cursor-not-allowed disabled:opacity-30"
      >
        <ChevronUp class="size-3" :stroke-width="2.2" />
      </NumberFieldIncrement>
      <NumberFieldDecrement
        aria-label="减少数值"
        class="appearance-none flex flex-1 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-100 hover:enabled:bg-[var(--z-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-active)] disabled:cursor-not-allowed disabled:opacity-30"
      >
        <ChevronDown class="size-3" :stroke-width="2.2" />
      </NumberFieldDecrement>
    </div>
  </NumberFieldRoot>
</template>
