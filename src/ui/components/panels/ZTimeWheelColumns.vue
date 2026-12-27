<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { cn } from '../../utils/cn'
import {
  HOURS,
  MINUTES,
  getNowTime,
  padTwoDigits,
  scrollTimeColumn,
  type TimeScrollBehavior
} from '../../utils/dateTime'

const props = withDefaults(
  defineProps<{
    /** 当前选中的小时（0–23），未选择时为 null。 */
    selectedHour: number | null
    /** 当前选中的分钟（0–59），未选择时为 null。 */
    selectedMinute: number | null
    /** 布局形态：embedded 贴靠日历右侧分割线，standalone 用于独立时间面板。 */
    variant?: 'embedded' | 'standalone'
  }>(),
  {
    variant: 'embedded'
  }
)

const emit = defineEmits<{
  'select-hour': [hour: number]
  'select-minute': [minute: number]
}>()

const hourListEl = ref<HTMLElement | null>(null)
const minuteListEl = ref<HTMLElement | null>(null)

/**
 * 同步小时列与分钟列的滚动位置，使选中项或回退时间处于可视区域居中。
 *
 * @param behavior 滚动行为（首次对齐用 instant，交互跳转用 smooth）。
 * @param fallbackHour 未选择小时时的回退小时值。
 * @param fallbackMinute 未选择分钟时的回退分钟值。
 * @returns 无返回值。
 */
function syncScroll(
  behavior: TimeScrollBehavior,
  fallbackHour?: number,
  fallbackMinute?: number
): void {
  // 未提供显式回退值时采用当前本机时分，便于用户就近微调。
  const now = fallbackHour === undefined || fallbackMinute === undefined ? getNowTime() : undefined
  scrollTimeColumn(hourListEl.value, props.selectedHour ?? fallbackHour ?? now!.hour, behavior)
  scrollTimeColumn(
    minuteListEl.value,
    props.selectedMinute ?? fallbackMinute ?? now!.minute,
    behavior
  )
}

/**
 * 将小时列平滑或立即滚动至指定小时项。
 *
 * @param hour 目标小时数（0–23）。
 * @param behavior 滚动行为，默认为 smooth。
 * @returns 无返回值。
 */
function scrollHour(hour: number, behavior: TimeScrollBehavior = 'smooth'): void {
  // 等待选中态更新后再执行滚动，保证目标项高亮与居中同步。
  void nextTick(() => scrollTimeColumn(hourListEl.value, hour, behavior))
}

/**
 * 将分钟列平滑或立即滚动至指定分钟项。
 *
 * @param minute 目标分钟数（0–59）。
 * @param behavior 滚动行为，默认为 smooth。
 * @returns 无返回值。
 */
function scrollMinute(minute: number, behavior: TimeScrollBehavior = 'smooth'): void {
  // 等待选中态更新后再执行滚动，保证目标项高亮与居中同步。
  void nextTick(() => scrollTimeColumn(minuteListEl.value, minute, behavior))
}

/**
 * 在面板首次挂载或重新展开后对齐时分两列位置，避免窗口显示首帧跳动。
 *
 * @param fallbackHour 未选择小时时的回退小时值。
 * @param fallbackMinute 未选择分钟时的回退分钟值。
 * @returns 无返回值。
 */
function alignOnVisible(fallbackHour?: number, fallbackMinute?: number): void {
  // 先在 nextTick 立即对齐，再于下一帧复核以兼容延迟布局提交。
  void nextTick(() => {
    syncScroll('instant', fallbackHour, fallbackMinute)
    window.requestAnimationFrame(() => {
      syncScroll('instant', fallbackHour, fallbackMinute)
    })
  })
}

defineExpose({
  syncScroll,
  scrollHour,
  scrollMinute,
  alignOnVisible
})
</script>

<template>
  <div
    :class="
      variant === 'embedded'
        ? 'flex flex-col border-l border-solid border-[var(--z-divider)] py-3 pr-2 pl-2.5'
        : 'px-3 pt-2.5 pb-2.5'
    "
  >
    <div
      :class="
        variant === 'embedded'
          ? 'grid h-[34px] grid-cols-2 items-center gap-1 pb-2.5'
          : 'mx-auto grid w-[120px] grid-cols-2 items-center gap-2 pb-1.5'
      "
    >
      <span
        class="w-[42px] text-center text-[11px] font-medium text-[var(--z-fg-muted)] select-none"
      >
        时
      </span>
      <span
        class="w-[42px] text-center text-[11px] font-medium text-[var(--z-fg-muted)] select-none"
      >
        分
      </span>
    </div>

    <div
      :class="
        variant === 'embedded'
          ? 'grid h-[218px] grid-cols-2 gap-1'
          : 'mx-auto grid h-[212px] w-[120px] grid-cols-2 gap-2'
      "
    >
      <div
        ref="hourListEl"
        role="listbox"
        aria-label="选择小时"
        :class="
          cn(
            'relative flex h-full flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain',
            variant === 'embedded' ? 'w-[54px]' : 'w-[56px]'
          )
        "
      >
        <button
          v-for="hour in HOURS"
          :key="hour"
          type="button"
          role="option"
          :aria-selected="selectedHour === hour"
          :data-time-value="hour"
          :class="
            cn(
              'appearance-none inline-flex h-[28px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[12px] tabular-nums text-[var(--z-fg)] outline-none transition-[background-color,border-color,color,box-shadow] duration-100 hover:bg-[var(--z-hover)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)]',
              selectedHour === hour &&
                'bg-[var(--z-selection-bg)] font-bold text-[var(--z-fg)] shadow-[var(--z-selection-shadow)] hover:bg-[color-mix(in_srgb,var(--z-selection-bg)_88%,var(--z-fg)_5%)]'
            )
          "
          @click="emit('select-hour', hour)"
        >
          {{ padTwoDigits(hour) }}
        </button>
      </div>

      <div
        ref="minuteListEl"
        role="listbox"
        aria-label="选择分钟"
        :class="
          cn(
            'relative flex h-full flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain',
            variant === 'embedded' ? 'w-[54px]' : 'w-[56px]'
          )
        "
      >
        <button
          v-for="minute in MINUTES"
          :key="minute"
          type="button"
          role="option"
          :aria-selected="selectedMinute === minute"
          :data-time-value="minute"
          :class="
            cn(
              'appearance-none inline-flex h-[28px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[12px] tabular-nums text-[var(--z-fg)] outline-none transition-[background-color,border-color,color,box-shadow] duration-100 hover:bg-[var(--z-hover)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)]',
              selectedMinute === minute &&
                'bg-[var(--z-selection-bg)] font-bold text-[var(--z-fg)] shadow-[var(--z-selection-shadow)] hover:bg-[color-mix(in_srgb,var(--z-selection-bg)_88%,var(--z-fg)_5%)]'
            )
          "
          @click="emit('select-minute', minute)"
        >
          {{ padTwoDigits(minute) }}
        </button>
      </div>
    </div>
  </div>
</template>
