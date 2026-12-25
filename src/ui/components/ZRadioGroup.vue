<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import { RadioGroupIndicator, RadioGroupItem, RadioGroupRoot } from 'reka-ui'
import { cn } from '../utils/cn'
import ZIcon from './ZIcon.vue'
import ZTooltip from './ZTooltip.vue'

export type ZRadioValue = string | number
export type ZRadioVariant = 'default' | 'card' | 'cards' | 'pills' | 'swatches'

export interface ZRadioOption {
  value: ZRadioValue
  label: string
  description?: string
  badge?: string
  trailing?: string
  disabled?: boolean
  /** 选项悬浮提示文案（常用于 swatches 变体）。 */
  tooltip?: string
  /** 色块背景色值（用于 swatches 变体）。 */
  swatch?: string
  /** 显式无障碍标签，未设置时由变体回退到 label。 */
  ariaLabel?: string
  /** 单项附加样式类。 */
  class?: HTMLAttributes['class']
}

const props = withDefaults(
  defineProps<{
    modelValue?: ZRadioValue
    options: ZRadioOption[]
    variant?: ZRadioVariant
    orientation?: 'vertical' | 'horizontal'
    /** 网格列数（适用于 cards 与 pills 变体）。 */
    columns?: number
    disabled?: boolean
    name?: string
    ariaLabel?: string
    class?: HTMLAttributes['class']
    itemClass?: HTMLAttributes['class']
  }>(),
  {
    variant: 'default',
    orientation: 'vertical',
    disabled: false
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: ZRadioValue]
  change: [value: ZRadioValue]
  itemClick: [option: ZRadioOption, alreadyChecked: boolean]
}>()

// 记录本轮同步更新刚切入的选项值，避免点击未选中项时误判为“重复点击已选中项”。
let lastChangedValue: ZRadioValue | null = null

// 使用选项索引作为 Reka UI 内部键，确保 string 与 number 类型值无损区分，无匹配时返回空串清空选中态。
const selectedKey = computed<string>(() => {
  const index = props.options.findIndex((option) => option.value === props.modelValue)
  return index < 0 ? '' : String(index)
})

// 显式指定列数时输出等宽网格轨道，否则由容器样式类自行排版。
const gridStyle = computed(() =>
  props.columns && props.columns > 0
    ? { gridTemplateColumns: `repeat(${props.columns}, minmax(0, 1fr))` }
    : undefined
)

const rootClass = computed(() => {
  if (props.variant === 'cards') {
    return cn(
      props.columns
        ? 'grid gap-2.5'
        : props.orientation === 'horizontal'
          ? 'flex flex-wrap gap-2.5'
          : 'grid gap-2',
      props.class
    )
  }
  if (props.variant === 'pills') {
    return cn(props.columns ? 'grid gap-1.5' : 'flex flex-wrap gap-1.5', props.class)
  }
  if (props.variant === 'swatches') {
    return cn('flex flex-wrap items-center gap-2.5', props.class)
  }
  if (props.variant === 'card') {
    return cn(
      props.columns
        ? 'grid gap-2'
        : props.orientation === 'horizontal'
          ? 'flex flex-wrap gap-2'
          : 'grid gap-1.5',
      props.class
    )
  }
  return cn(
    props.orientation === 'horizontal' ? 'flex flex-wrap items-center gap-4' : 'grid gap-2',
    props.class
  )
})

/**
 * 将 Reka UI 选中的索引键还原为原始选项值并通知父级。
 *
 * @param key Reka UI 返回的索引字符串。
 * @returns 无返回值。
 */
function handleUpdate(key: unknown): void {
  // 校验索引仍在当前选项集合内，防止异步更新产生越界值。
  const index = typeof key === 'string' ? Number(key) : -1
  const option = Number.isInteger(index) ? props.options[index] : undefined
  if (!option || option.disabled || props.disabled) return
  // 标记本轮刚刚选中的值并在微任务后清空，供 itemClick 区分首次选中与重复点击。
  lastChangedValue = option.value
  queueMicrotask(() => {
    if (lastChangedValue === option.value) {
      lastChangedValue = null
    }
  })
  emit('update:modelValue', option.value)
  emit('change', option.value)
}

/**
 * 响应单选项点击并通知父级当前是否重复点击了已选中项。
 *
 * @param option 被点击的选项元数据。
 * @returns 无返回值。
 */
function handleItemClick(option: ZRadioOption): void {
  // 禁用态下忽略点击回调，与原生单选行为保持一致。
  if (props.disabled || option.disabled) return
  // 兼容事件派发顺序差异，仅当点击前已处于选中态时才标记 alreadyChecked。
  const alreadyChecked = option.value === props.modelValue && lastChangedValue !== option.value
  emit('itemClick', option, alreadyChecked)
}
</script>

<template>
  <RadioGroupRoot
    :model-value="selectedKey"
    :disabled="disabled"
    :name="name"
    :orientation="orientation"
    :aria-label="ariaLabel"
    :style="gridStyle"
    :class="rootClass"
    @update:model-value="handleUpdate"
  >
    <template v-if="variant === 'card'">
      <RadioGroupItem
        v-for="(option, index) in options"
        :key="`${typeof option.value}-${String(option.value)}`"
        :value="String(index)"
        :disabled="disabled || option.disabled"
        :class="
          cn(
            'group appearance-none font-[inherit] text-left w-full grid grid-cols-[auto_1fr_auto] items-center gap-2.5 rounded-[8px] border border-solid px-3 py-2.5 cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow] duration-150 ease-out border-[var(--z-control-border)] bg-[var(--z-control)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-border-strong)] data-[state=checked]:border-[var(--z-selection-border)] data-[state=checked]:bg-[var(--z-selection-bg)] data-[state=checked]:shadow-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-45 disabled:cursor-not-allowed',
            itemClass
          )
        "
      >
        <span
          class="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] shadow-[var(--z-control-shadow)] transition-[background-color,border-color] duration-150 group-data-[state=checked]:border-[var(--z-accent-solid)] group-data-[state=checked]:bg-[var(--z-accent-solid)] group-data-[state=checked]:shadow-none"
        >
          <RadioGroupIndicator class="inline-flex items-center justify-center">
            <span class="size-[6px] rounded-full bg-[var(--z-accent-solid-fg)]" />
          </RadioGroupIndicator>
        </span>

        <span class="min-w-0">
          <slot name="option" :option="option" :checked="option.value === modelValue">
            <slot name="item" :option="option" :checked="option.value === modelValue">
              <span
                class="block truncate text-[13px] leading-snug text-[var(--z-fg)]"
                :class="option.value === modelValue ? 'font-semibold' : 'font-medium'"
              >
                {{ option.label }}
              </span>
              <span
                v-if="option.description"
                class="mt-0.5 block text-[11.5px] leading-snug text-[var(--z-fg-secondary)]"
              >
                {{ option.description }}
              </span>
            </slot>
          </slot>
        </span>

        <span v-if="$slots.trailing || option.trailing" class="shrink-0">
          <slot name="trailing" :option="option" :checked="option.value === modelValue">
            <span
              class="font-mono text-[13px] font-semibold tabular-nums"
              :class="option.value === modelValue ? 'text-[var(--z-accent)]' : 'text-[var(--z-fg)]'"
            >
              {{ option.trailing }}
            </span>
          </slot>
        </span>
      </RadioGroupItem>
    </template>

    <template v-else-if="variant === 'cards'">
      <RadioGroupItem
        v-for="(option, index) in options"
        :key="`${typeof option.value}-${String(option.value)}`"
        :value="String(index)"
        :disabled="disabled || option.disabled"
        :class="
          cn(
            'group appearance-none font-[inherit] flex items-start gap-2.5 rounded-[10px] border border-solid border-[var(--z-divider)] bg-[var(--z-surface)] p-3.5 text-left shadow-[var(--z-specular)] cursor-pointer select-none outline-none transition-[border-color,background-color,box-shadow] duration-150 ease-out hover:enabled:bg-[var(--z-surface-hover)] hover:enabled:border-[var(--z-control-border)] data-[state=checked]:border-[var(--z-selection-border)] data-[state=checked]:bg-[var(--z-selection-bg)] focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-65 disabled:cursor-not-allowed',
            itemClass
          )
        "
      >
        <span
          class="mt-[2px] inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] shadow-[var(--z-control-shadow)] transition-[background-color,border-color] duration-150 group-data-[state=checked]:border-[var(--z-accent-solid)] group-data-[state=checked]:bg-[var(--z-accent-solid)] group-data-[state=checked]:shadow-none"
        >
          <RadioGroupIndicator class="inline-flex items-center justify-center">
            <span class="size-[6px] rounded-full bg-[var(--z-accent-solid-fg)]" />
          </RadioGroupIndicator>
        </span>

        <span class="min-w-0 flex-1">
          <slot name="option" :option="option" :checked="option.value === modelValue">
            <slot name="item" :option="option" :checked="option.value === modelValue">
              <span
                class="flex flex-wrap items-center gap-1.5 text-[13.5px] font-semibold text-[var(--z-fg)]"
              >
                <span>{{ option.label }}</span>
                <span
                  v-if="option.badge"
                  class="inline-flex items-center rounded-full border border-solid border-[var(--z-accent-border)] bg-[var(--z-accent-soft)] px-1.5 py-[1px] text-[10.5px] leading-tight font-medium text-[var(--z-accent)]"
                >
                  {{ option.badge }}
                </span>
              </span>
              <span
                v-if="option.description"
                class="mt-1.5 block text-[12px] leading-[1.5] text-[var(--z-fg-secondary)]"
              >
                {{ option.description }}
              </span>
            </slot>
          </slot>
        </span>
      </RadioGroupItem>
    </template>

    <template v-else-if="variant === 'pills'">
      <RadioGroupItem
        v-for="(option, index) in options"
        :key="`${typeof option.value}-${String(option.value)}`"
        :value="String(index)"
        :disabled="disabled || option.disabled"
        :class="
          cn(
            'group appearance-none font-[inherit] inline-flex min-w-0 flex-col items-center justify-center rounded-[7px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] px-2 py-2 text-center text-[13px] font-medium text-[var(--z-fg)] shadow-[var(--z-control-shadow)] cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-border-strong)] active:enabled:scale-[0.985] data-[state=checked]:border-[var(--z-selection-border)] data-[state=checked]:bg-[var(--z-selection-bg)] data-[state=checked]:text-[var(--z-accent)] data-[state=checked]:font-semibold data-[state=checked]:shadow-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:opacity-45 disabled:cursor-not-allowed',
            itemClass
          )
        "
      >
        <slot name="option" :option="option" :checked="option.value === modelValue">
          <slot name="item" :option="option" :checked="option.value === modelValue">
            <span class="leading-tight">{{ option.label }}</span>
            <span
              v-if="option.description"
              class="mt-0.5 text-[11.5px] font-normal leading-tight"
              :class="
                option.value === modelValue
                  ? 'text-[var(--z-accent)]'
                  : 'text-[var(--z-fg-secondary)]'
              "
            >
              {{ option.description }}
            </span>
          </slot>
        </slot>
      </RadioGroupItem>
    </template>

    <template v-else-if="variant === 'swatches'">
      <ZTooltip
        v-for="(option, index) in options"
        :key="`${typeof option.value}-${String(option.value)}`"
        :content="option.tooltip || option.label"
        :disabled="option.tooltip === ''"
        :wrap-trigger="disabled || option.disabled"
      >
        <RadioGroupItem
          :value="String(index)"
          :disabled="disabled || option.disabled"
          :aria-label="option.ariaLabel || option.label"
          :style="option.swatch ? { backgroundColor: option.swatch } : undefined"
          :class="
            cn(
              'relative inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border-0 p-0 cursor-pointer select-none outline-2 outline-offset-2 outline-transparent transition-[transform,outline-color,box-shadow] duration-150 ease-out hover:enabled:scale-[1.08] data-[state=checked]:scale-[1.04] data-[state=checked]:outline-[var(--z-accent)] focus-visible:outline-[var(--z-accent)] disabled:opacity-45 disabled:cursor-not-allowed motion-reduce:transition-none',
              option.value === modelValue && 'active',
              itemClass,
              option.class
            )
          "
          @click="handleItemClick(option)"
        >
          <slot name="option" :option="option" :checked="option.value === modelValue">
            <slot name="item" :option="option" :checked="option.value === modelValue">
              <RadioGroupIndicator class="inline-flex items-center justify-center">
                <ZIcon
                  name="check"
                  :size="12"
                  :stroke-width="2.75"
                  class="text-[var(--z-accent-fg)]"
                />
              </RadioGroupIndicator>
            </slot>
          </slot>
        </RadioGroupItem>
      </ZTooltip>
    </template>

    <template v-else>
      <label
        v-for="(option, index) in options"
        :key="`${typeof option.value}-${String(option.value)}`"
        :class="
          cn(
            'inline-flex items-start gap-2.5 select-none',
            disabled || option.disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer',
            itemClass
          )
        "
      >
        <RadioGroupItem
          :value="String(index)"
          :disabled="disabled || option.disabled"
          class="mt-[2px] appearance-none p-0 inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] shadow-[var(--z-control-shadow)] outline-none cursor-pointer transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-border-strong)] data-[state=checked]:border-[var(--z-accent-solid)] data-[state=checked]:bg-[var(--z-accent-solid)] data-[state=checked]:shadow-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)] disabled:cursor-not-allowed"
        >
          <RadioGroupIndicator class="inline-flex items-center justify-center">
            <span class="size-[6px] rounded-full bg-[var(--z-accent-solid-fg)]" />
          </RadioGroupIndicator>
        </RadioGroupItem>
        <span class="min-w-0">
          <slot name="option" :option="option" :checked="option.value === modelValue">
            <slot name="item" :option="option" :checked="option.value === modelValue">
              <span class="block text-[13px] leading-[1.4] text-[var(--z-fg)]">
                {{ option.label }}
              </span>
              <span
                v-if="option.description"
                class="mt-0.5 block text-[11.5px] leading-snug text-[var(--z-fg-secondary)]"
              >
                {{ option.description }}
              </span>
            </slot>
          </slot>
        </span>
      </label>
    </template>
  </RadioGroupRoot>
</template>
