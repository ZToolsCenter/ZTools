<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Time } from '@internationalized/date'
import type { TimeValue } from 'reka-ui'
import ZButton from '../ZButton.vue'
import { cn } from '../../utils/cn'
import {
  HOURS,
  MINUTES,
  formatTimeString,
  getNowTime,
  padTwoDigits,
  parseTimeString,
  scrollTimeColumn,
  type TimeScrollBehavior
} from '../../utils/dateTime'

const props = withDefaults(
  defineProps<{
    /** 24 小时制本地时间字符串，格式为 HH:mm，空字符串表示未选择。 */
    modelValue?: string
    /** 是否允许在底部栏清空已选时间。 */
    clearable?: boolean
    /** 区域设置（保留给通用浮层载荷透传）。 */
    locale?: string
    /** 面板当前是否处于可见状态，切换为 true 时自动居中时分列。 */
    visible?: boolean
  }>(),
  {
    modelValue: '',
    clearable: false,
    locale: 'zh-CN',
    visible: true
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  confirm: []
}>()

const hourListEl = ref<HTMLElement | null>(null)
const minuteListEl = ref<HTMLElement | null>(null)
// 本地镜像当前值，避免同一帧内连续点选小时与分钟时读到尚未刷新的旧 prop。
const currentValue = ref(props.modelValue)

watch(
  () => props.modelValue,
  (nextValue) => {
    currentValue.value = nextValue
  }
)

const parsedTime = computed<Time | null>(() => parseTimeString(currentValue.value))
const hasValue = computed<boolean>(() => parsedTime.value !== null)
const selectedHour = computed<number | null>(() => parsedTime.value?.hour ?? null)
const selectedMinute = computed<number | null>(() => parsedTime.value?.minute ?? null)

/**
 * 向上派发新的时间字符串，避免相同值重复触发更新。
 *
 * @param nextValue 新的 HH:mm 字符串或空字符串。
 * @returns 无返回值。
 */
function emitValue(nextValue: string): void {
  // 值未变化时不重复派发，避免无效 IPC 往返。
  if (nextValue === currentValue.value) return
  currentValue.value = nextValue
  emit('update:modelValue', nextValue)
}

/**
 * 格式化并派发指定的时间对象。
 *
 * @param nextTime 目标时间对象。
 * @returns 无返回值。
 */
function emitTime(nextTime: TimeValue): void {
  // 统一转为 HH:mm 字符串后再向上通知。
  emitValue(formatTimeString(nextTime))
}

/**
 * 同步小时列与分钟列的滚动居中位置。
 *
 * @param behavior 滚动行为（首次定位用 instant，快捷操作用 smooth）。
 * @returns 无返回值。
 */
function syncTimeScroll(behavior: TimeScrollBehavior): void {
  // 空值时默认定位到当前本机时分，便于用户快速选取。
  const fallback = getNowTime()
  scrollTimeColumn(hourListEl.value, selectedHour.value ?? fallback.hour, behavior)
  scrollTimeColumn(minuteListEl.value, selectedMinute.value ?? fallback.minute, behavior)
}

/**
 * 在面板首次挂载或再次可见后，等待布局提交并将时分列居中定位。
 *
 * @returns 无返回值。
 */
function alignColumnsOnVisible(): void {
  // 先立即对齐一次避免窗口显示首帧闪烁，再于下一帧复核防止延迟布局偏移。
  void nextTick(() => {
    syncTimeScroll('instant')
    window.requestAnimationFrame(() => {
      syncTimeScroll('instant')
    })
  })
}

/**
 * 选择小时列中的某一项；当前为空值时默认补全 00 分。
 *
 * @param hour 目标小时数（0–23）。
 * @returns 无返回值。
 */
function selectHour(hour: number): void {
  // 空值先选小时时默认整点，已有值则保留当前分钟。
  const minute = selectedMinute.value ?? 0
  emitTime(new Time(hour, minute))
  void nextTick(() => scrollTimeColumn(hourListEl.value, hour, 'smooth'))
}

/**
 * 选择分钟列中的某一项；当前为空值时结合当前本机小时。
 *
 * @param minute 目标分钟数（0–59）。
 * @returns 无返回值。
 */
function selectMinute(minute: number): void {
  // 空值先选分钟时使用当前本机小时，已有值则保留当前小时。
  const hour = selectedHour.value ?? getNowTime().hour
  emitTime(new Time(hour, minute))
  void nextTick(() => scrollTimeColumn(minuteListEl.value, minute, 'smooth'))
}

/**
 * 将时间快捷设置为当前本机时分并平滑滚动列表居中。
 *
 * @returns 无返回值。
 */
function selectNow(): void {
  // 写入此刻本机时分并平滑定位滚轮列。
  emitTime(getNowTime())
  void nextTick(() => syncTimeScroll('smooth'))
}

/**
 * 清空当前已选时间。
 *
 * @returns 无返回值。
 */
function handleClear(): void {
  // 仅在允许清空时重置受控值。
  if (!props.clearable) return
  emitValue('')
}

/**
 * 确认当前时间并通知宿主关闭浮层。
 *
 * @returns 无返回值。
 */
function handleConfirm(): void {
  // 直接派发确认事件，由宿主保留已即时同步的值并关闭窗口。
  emit('confirm')
}

onMounted(() => {
  // 挂载时若面板已处于可见状态，立即居中定位时分列。
  if (props.visible) {
    alignColumnsOnVisible()
  }
})

watch(
  () => props.visible,
  (isVisible) => {
    // 面板再次进入可见态时自动重新居中当前选中的时分。
    if (isVisible) {
      alignColumnsOnVisible()
    }
  }
)

watch(
  () => props.modelValue,
  () => {
    // 打开期间若外部同步了新时间（例如宿主键盘直编），平滑对齐滚轮列。
    if (props.visible) {
      void nextTick(() => syncTimeScroll('smooth'))
    }
  }
)
</script>

<template>
  <div class="min-w-[168px] font-sans text-[var(--z-fg)] select-none">
    <div class="px-3 pt-2.5 pb-2.5">
      <div class="mx-auto grid w-[120px] grid-cols-2 items-center gap-2 pb-1.5">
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

      <div class="mx-auto grid h-[212px] w-[120px] grid-cols-2 gap-2">
        <div
          ref="hourListEl"
          role="listbox"
          aria-label="选择小时"
          class="relative flex h-full w-[56px] flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain"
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
                'appearance-none inline-flex h-[28px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 font-mono text-[12px] tabular-nums text-[var(--z-fg)] outline-none transition-colors duration-100 hover:bg-[var(--z-control-hover)] focus-visible:shadow-[0_0_0_2px_var(--z-accent-ring)]',
                selectedHour === hour &&
                  'bg-[var(--z-accent-solid)] font-semibold text-[var(--z-accent-solid-fg)] shadow-[var(--z-shadow-xs)] hover:bg-[var(--z-accent-solid-hover)]'
              )
            "
            @click="selectHour(hour)"
          >
            {{ padTwoDigits(hour) }}
          </button>
        </div>

        <div
          ref="minuteListEl"
          role="listbox"
          aria-label="选择分钟"
          class="relative flex h-full w-[56px] flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain"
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
                'appearance-none inline-flex h-[28px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 font-mono text-[12px] tabular-nums text-[var(--z-fg)] outline-none transition-colors duration-100 hover:bg-[var(--z-control-hover)] focus-visible:shadow-[0_0_0_2px_var(--z-accent-ring)]',
                selectedMinute === minute &&
                  'bg-[var(--z-accent-solid)] font-semibold text-[var(--z-accent-solid-fg)] shadow-[var(--z-shadow-xs)] hover:bg-[var(--z-accent-solid-hover)]'
              )
            "
            @click="selectMinute(minute)"
          >
            {{ padTwoDigits(minute) }}
          </button>
        </div>
      </div>
    </div>

    <div
      class="flex items-center justify-between gap-2 border-t border-solid border-[var(--z-divider)] px-3 py-2"
    >
      <div class="flex items-center gap-1">
        <ZButton variant="ghost" size="xs" @click="selectNow">此刻</ZButton>
        <ZButton v-if="clearable && hasValue" variant="ghost" size="xs" @click="handleClear">
          清除
        </ZButton>
      </div>
      <ZButton variant="solid" size="xs" @click="handleConfirm">确定</ZButton>
    </div>
  </div>
</template>
