<script setup lang="ts" generic="T = unknown">
import { computed, type HTMLAttributes } from 'vue'
import {
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionRoot,
  AccordionTrigger
} from 'reka-ui'
import { cn } from '../utils/cn'

export interface ZAccordionItem<TData = unknown> {
  /** 条目唯一标识，对应 Reka UI AccordionItem 的 value。 */
  value: string
  /** 是否禁用当前条目的展开与收起交互。 */
  disabled?: boolean
  /** 单条卡片容器附加样式类。 */
  class?: HTMLAttributes['class']
  /** 单条触发按钮附加样式类。 */
  triggerClass?: HTMLAttributes['class']
  /** 可选无障碍角色（如 article）。 */
  role?: string
  /** 可选测试标识（透传到 data-testid）。 */
  testId?: string
  /** 业务侧透传的原始条目数据，供插槽直接消费。 */
  data: TData
}

const props = withDefaults(
  defineProps<{
    /** 手风琴条目数据列表。 */
    items: ZAccordionItem<T>[]
    /** 展开模式：single 单开互斥（默认），multiple 允许同时展开多项。 */
    type?: 'single' | 'multiple'
    /** 单开模式下是否允许再次点击当前展开项以全部收起。 */
    collapsible?: boolean
    /** 受控展开值；省略时交由 Reka UI 内部非受控管理。 */
    modelValue?: string | string[]
    /** 非受控模式下的默认展开值。 */
    defaultValue?: string | string[]
    /** 整体禁用手风琴交互。 */
    disabled?: boolean
    /** 收起时是否卸载内容 DOM。 */
    unmountOnHide?: boolean
    /** 根容器附加样式类。 */
    class?: HTMLAttributes['class']
    /** 单条卡片容器公共附加样式类。 */
    itemClass?: HTMLAttributes['class']
    /** 触发按钮公共附加样式类。 */
    triggerClass?: HTMLAttributes['class']
    /** 折叠内容容器公共附加样式类。 */
    contentClass?: HTMLAttributes['class']
  }>(),
  {
    type: 'single',
    collapsible: true,
    modelValue: undefined,
    defaultValue: undefined,
    disabled: false,
    unmountOnHide: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string | string[]]
}>()

// 仅在外部传入受控 modelValue 时绑定，确保省略时 Reka UI 以纯非受控模式工作。
const controlledValue = computed(() => {
  if (props.modelValue === undefined) return undefined
  if (props.type === 'single') {
    return typeof props.modelValue === 'string' ? props.modelValue : ''
  }
  return Array.isArray(props.modelValue) ? props.modelValue : []
})

/**
 * 将 Reka UI 回传的最新展开状态标准化后通知父组件。
 *
 * @param nextValue Reka UI 派发的展开键或键数组，全部收起时可能为 undefined。
 * @returns 无返回值。
 */
function handleValueChange(nextValue: string | string[] | undefined): void {
  // 单开模式全部收起时归一化为空字符串，多选模式归一化为空数组。
  if (props.type === 'multiple') {
    emit('update:modelValue', Array.isArray(nextValue) ? nextValue : [])
    return
  }
  emit('update:modelValue', typeof nextValue === 'string' ? nextValue : '')
}
</script>

<template>
  <AccordionRoot
    :type="type"
    :collapsible="type === 'single' ? collapsible : undefined"
    :model-value="controlledValue"
    :default-value="defaultValue"
    :disabled="disabled"
    :unmount-on-hide="unmountOnHide"
    :class="cn('flex flex-col gap-2', props.class)"
    @update:model-value="handleValueChange"
  >
    <AccordionItem
      v-for="item in items"
      :key="item.value"
      v-slot="{ open }"
      :value="item.value"
      :disabled="disabled || item.disabled"
      :role="item.role"
      :data-testid="item.testId"
      :class="
        cn(
          'z-accordion-surface overflow-hidden rounded-[10px] border border-solid border-[var(--z-accordion-border)] bg-[var(--z-accordion-bg)] shadow-[var(--z-card-shadow)] transition-[background-color,border-color,box-shadow,opacity] duration-150 ease-out select-none data-[state=open]:border-[var(--z-control-border)] data-[state=open]:bg-[var(--z-accordion-open-bg)]',
          itemClass,
          item.class
        )
      "
    >
      <AccordionHeader class="relative m-0 flex items-center text-[length:inherit] font-normal">
        <AccordionTrigger
          :class="
            cn(
              'appearance-none font-[inherit] flex w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-4 py-3 text-left text-[13.5px] font-normal text-[var(--z-fg)] select-none outline-none transition-[background-color,box-shadow,color] duration-150 ease-out hover:enabled:bg-[var(--z-surface-hover)] active:enabled:bg-[var(--z-active)] focus-ring:shadow-[inset_0_0_0_2px_var(--z-accent)] disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none',
              $slots['trigger-aside'] && 'pr-[68px]',
              triggerClass,
              item.triggerClass
            )
          "
        >
          <slot name="trigger" :item="item" :data="item.data" :open="open" />
        </AccordionTrigger>
        <div
          v-if="$slots['trigger-aside']"
          class="absolute top-1/2 right-3.5 flex -translate-y-1/2 items-center"
        >
          <slot name="trigger-aside" :item="item" :data="item.data" :open="open" />
        </div>
      </AccordionHeader>

      <AccordionContent
        :class="
          cn(
            'overflow-hidden data-[state=open]:animate-[z-accordion-down_200ms_cubic-bezier(0.22,1,0.36,1)] data-[state=closed]:animate-[z-accordion-up_160ms_ease-in] motion-reduce:animate-none',
            contentClass
          )
        "
      >
        <slot name="content" :item="item" :data="item.data" :open="open" />
      </AccordionContent>
    </AccordionItem>
  </AccordionRoot>
</template>
