<script setup lang="ts">
import { computed, ref, useAttrs, type HTMLAttributes, type StyleValue } from 'vue'
import {
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldRoot
} from 'reka-ui'
import { ChevronDown, ChevronUp } from 'lucide-vue-next'
import { zControlSurfaceVariants, type ZControlSize } from '../styles/variants'
import { cn } from '../utils/cn'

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
  invalid: []
}>()

const attrs = useAttrs()
// 当用户清空输入并失焦产生 NaN 时，递增重置键以立即恢复为最近一次合法显示值。
const resetKey = ref(0)

const wrapperStyle = computed(() => attrs.style as StyleValue)
const inputAttrs = computed(() => {
  // 剔除容器级 class / style，将其余无障碍及原生属性转发给内部 NumberFieldInput。
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})

const resolvedFormatOptions = computed<Intl.NumberFormatOptions>(() => ({
  useGrouping: false,
  ...props.formatOptions
}))

const INPUT_PADDING_CLASSES: Record<ZNumberInputSize, string> = {
  sm: 'pl-2.5 pr-1.5',
  md: 'pl-3 pr-1.5',
  lg: 'pl-3.5 pr-2'
}

/**
 * 接收 Reka UI NumberFieldRoot 提交的数值：合法数值同步向上派发，空值或 NaN 则回滚至既有值并触发 invalid。
 *
 * @param nextValue Reka UI 解析并按上下限钳位后的数值。
 * @returns 无返回值。
 */
function handleValueChange(nextValue: number | undefined): void {
  // 禁用或只读态忽略变更通知。
  if (props.disabled || props.readonly) return

  // 清空输入框失焦时 Reka UI 会回传 NaN，此时回滚显示并通知外部做可选反馈。
  if (nextValue === undefined || Number.isNaN(nextValue)) {
    resetKey.value += 1
    emit('invalid')
    return
  }

  // 值未变化时跳过重复派发，避免不必要的持久化请求。
  if (nextValue === props.modelValue) return
  emit('update:modelValue', nextValue)
  emit('change', nextValue)
}
</script>

<template>
  <NumberFieldRoot
    :id="id"
    :key="resetKey"
    :model-value="modelValue"
    :min="min"
    :max="max"
    :step="step"
    :step-snapping="stepSnapping"
    :disable-wheel-change="disableWheelChange"
    :format-options="resolvedFormatOptions"
    :locale="locale"
    :disabled="disabled"
    :readonly="readonly"
    :name="name"
    :keep-value-on-unparsable-input="true"
    :style="wrapperStyle"
    :class="
      cn(
        zControlSurfaceVariants({ size, focusMode: 'within', disabled }),
        'relative inline-flex w-full items-center overflow-hidden px-0',
        props.class
      )
    "
    @update:model-value="handleValueChange"
  >
    <NumberFieldInput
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
    />

    <div
      v-if="showControls && !readonly"
      class="flex h-full w-[22px] shrink-0 flex-col border-l border-solid border-[var(--z-divider)]"
    >
      <NumberFieldIncrement
        aria-label="增加数值"
        class="appearance-none flex flex-1 cursor-pointer items-center justify-center border-0 border-b border-solid border-[var(--z-divider)] bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-100 hover:enabled:bg-[var(--z-control-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-control-active)] disabled:cursor-not-allowed disabled:opacity-30"
      >
        <ChevronUp class="size-3" :stroke-width="2.2" />
      </NumberFieldIncrement>
      <NumberFieldDecrement
        aria-label="减少数值"
        class="appearance-none flex flex-1 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-colors duration-100 hover:enabled:bg-[var(--z-control-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-control-active)] disabled:cursor-not-allowed disabled:opacity-30"
      >
        <ChevronDown class="size-3" :stroke-width="2.2" />
      </NumberFieldDecrement>
    </div>
  </NumberFieldRoot>
</template>
