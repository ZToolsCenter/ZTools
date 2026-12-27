<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import {
  CalendarDate,
  CalendarDateTime,
  getLocalTimeZone,
  today,
  type DateValue
} from '@internationalized/date'
import {
  CalendarCell,
  CalendarCellTrigger,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHead,
  CalendarGridRow,
  CalendarHeadCell,
  CalendarHeader,
  CalendarHeading,
  CalendarNext,
  CalendarPrev,
  CalendarRoot
} from 'reka-ui'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-vue-next'
import ZButton from '../ZButton.vue'
import ZTimeWheelColumns from './ZTimeWheelColumns.vue'
import { formatLocalDateTime, getNowDateTime, parseLocalDateTime } from '../../utils/dateTime'

const props = withDefaults(
  defineProps<{
    /** 本地日期时间字符串，格式为 YYYY-MM-DDTHH:mm，空字符串表示未选择。 */
    modelValue?: string
    /** 是否允许在底部栏清空已选日期时间。 */
    clearable?: boolean
    /** 日历面板区域设置。 */
    locale?: string
    /** 面板当前是否处于可见状态，切换为 true 时对齐月份与时间列。 */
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

const timeColumnsRef = ref<InstanceType<typeof ZTimeWheelColumns> | null>(null)
// 本地镜像当前值，避免同一帧内连续点选日期、小时与分钟时读到尚未刷新的旧 prop。
const currentValue = ref(props.modelValue)

watch(
  () => props.modelValue,
  (nextValue) => {
    currentValue.value = nextValue
  }
)

const parsedDateTime = computed<CalendarDateTime | null>(() =>
  parseLocalDateTime(currentValue.value)
)
const hasValue = computed<boolean>(() => parsedDateTime.value !== null)
const selectedCalendarDate = computed<CalendarDate | undefined>(() => {
  const current = parsedDateTime.value
  return current ? new CalendarDate(current.year, current.month, current.day) : undefined
})
const selectedHour = computed<number | null>(() => parsedDateTime.value?.hour ?? null)
const selectedMinute = computed<number | null>(() => parsedDateTime.value?.minute ?? null)

// 日历面板当前浏览月份占位值，使用 shallowRef 避免 Vue 代理破坏 @internationalized/date 私有字段。
const calendarPlaceholder = shallowRef<DateValue>(
  selectedCalendarDate.value ?? today(getLocalTimeZone())
)

/**
 * 向上派发新的日期时间字符串，避免相同值重复触发更新。
 *
 * @param nextValue 新的 YYYY-MM-DDTHH:mm 字符串或空字符串。
 * @returns 无返回值。
 */
function emitValue(nextValue: string): void {
  // 值未变化时不重复派发，减少冗余跨窗同步。
  if (nextValue === currentValue.value) return
  currentValue.value = nextValue
  emit('update:modelValue', nextValue)
}

/**
 * 同步日历浏览月份并向上派发格式化后的日期时间字符串。
 *
 * @param nextDateTime 目标日期时间对象。
 * @returns 无返回值。
 */
function emitDateTime(nextDateTime: CalendarDateTime): void {
  // 更新面板浏览月份并向外提交格式化字符串。
  calendarPlaceholder.value = new CalendarDate(
    nextDateTime.year,
    nextDateTime.month,
    nextDateTime.day
  )
  emitValue(formatLocalDateTime(nextDateTime))
}

/**
 * 在面板首次挂载或重新展开时对齐日历月份与时间列表滚动位置。
 *
 * @returns 无返回值。
 */
function alignViewOnVisible(): void {
  // 展开时将日历视图对齐到已选日期或今天，并居中时间滚轮。
  calendarPlaceholder.value = selectedCalendarDate.value ?? today(getLocalTimeZone())
  const fallback = getNowDateTime()
  timeColumnsRef.value?.alignOnVisible(fallback.hour, fallback.minute)
}

/**
 * 响应日历面板点选日期，保留既有时间或在空值时补全当前本机时分。
 *
 * @param nextDate 用户在日历网格中选中的日期。
 * @returns 无返回值。
 */
function handleCalendarSelect(nextDate: DateValue | undefined): void {
  // 忽略空回调，保持日期选择的确定性。
  if (!nextDate) return
  const baseTime = parsedDateTime.value ?? getNowDateTime()
  emitDateTime(
    new CalendarDateTime(
      nextDate.year,
      nextDate.month,
      nextDate.day,
      baseTime.hour,
      baseTime.minute
    )
  )
}

/**
 * 同步日历面板翻月或翻年后的占位日期。
 *
 * @param nextPlaceholder 最新的占位日期。
 * @returns 无返回值。
 */
function handleCalendarPlaceholderUpdate(nextPlaceholder: DateValue): void {
  // 仅更新面板浏览月份，不修改已选日期值。
  calendarPlaceholder.value = nextPlaceholder
}

/**
 * 计算日历向前翻一年的目标日期。
 *
 * @param currentPlaceholder 当前浏览月份占位日期。
 * @returns 减去一年后的日期。
 */
function stepPrevYear(currentPlaceholder: DateValue): DateValue {
  // 按年份步进翻页，减少跨年选择时的点击次数。
  return currentPlaceholder.subtract({ years: 1 })
}

/**
 * 计算日历向后翻一年的目标日期。
 *
 * @param currentPlaceholder 当前浏览月份占位日期。
 * @returns 加上一年后的日期。
 */
function stepNextYear(currentPlaceholder: DateValue): DateValue {
  // 按年份步进翻页，减少跨年选择时的点击次数。
  return currentPlaceholder.add({ years: 1 })
}

/**
 * 选择小时列中的某一项；当前为空值时自动补全今天日期与 00 分。
 *
 * @param hour 目标小时数（0–23）。
 * @returns 无返回值。
 */
function selectHour(hour: number): void {
  // 空值先选小时时默认落在今天整点，已有值则仅更新小时并保留日期与分钟。
  const current = parsedDateTime.value
  if (current) {
    emitDateTime(
      new CalendarDateTime(current.year, current.month, current.day, hour, current.minute)
    )
  } else {
    const todayDate = today(getLocalTimeZone())
    emitDateTime(new CalendarDateTime(todayDate.year, todayDate.month, todayDate.day, hour, 0))
  }
  timeColumnsRef.value?.scrollHour(hour, 'smooth')
}

/**
 * 选择分钟列中的某一项；当前为空值时自动补全今天日期与当前小时。
 *
 * @param minute 目标分钟数（0–59）。
 * @returns 无返回值。
 */
function selectMinute(minute: number): void {
  // 空值先选分钟时结合今天日期与本机当前小时，已有值则仅替换分钟。
  const current = parsedDateTime.value ?? getNowDateTime()
  emitDateTime(new CalendarDateTime(current.year, current.month, current.day, current.hour, minute))
  timeColumnsRef.value?.scrollMinute(minute, 'smooth')
}

/**
 * 将日期时间快捷设置为当前本机时间，并平滑滚动时间列至对应位置。
 *
 * @returns 无返回值。
 */
function selectNow(): void {
  // 写入此刻本机日期时间并让时间列平滑聚焦到当前时分。
  const now = getNowDateTime()
  emitDateTime(now)
  void nextTick(() => timeColumnsRef.value?.syncScroll('smooth', now.hour, now.minute))
}

/**
 * 清空当前已选日期时间。
 *
 * @returns 无返回值。
 */
function handleClear(): void {
  // 仅在允许清空时重置受控值。
  if (!props.clearable) return
  emitValue('')
}

/**
 * 确认当前选择并通知宿主关闭日期时间浮层。
 *
 * @returns 无返回值。
 */
function handleConfirm(): void {
  // 直接派发确认事件，保留已即时同步的选中值（空值时不强行写入）。
  emit('confirm')
}

onMounted(() => {
  // 挂载时若面板已处于可见状态，立即完成月份与时间列定位。
  if (props.visible) {
    alignViewOnVisible()
  }
})

watch(
  () => props.visible,
  (isVisible) => {
    // 面板重新进入可见态时重置浏览月份并居中时间列。
    if (isVisible) {
      alignViewOnVisible()
    }
  }
)

watch(
  () => props.modelValue,
  () => {
    // 展开期间外部同步新日期时间时，同步对齐日历月份与时间列位置。
    if (!props.visible) return
    if (selectedCalendarDate.value) {
      calendarPlaceholder.value = selectedCalendarDate.value
    }
    void nextTick(() => {
      const fallback = getNowDateTime()
      timeColumnsRef.value?.syncScroll('smooth', fallback.hour, fallback.minute)
    })
  }
)
</script>

<template>
  <div class="font-sans text-[var(--z-fg)] select-none">
    <div class="flex items-stretch">
      <CalendarRoot
        v-slot="{ grid, weekDays }"
        :model-value="selectedCalendarDate"
        :placeholder="calendarPlaceholder"
        :locale="locale"
        :week-starts-on="1"
        weekday-format="narrow"
        fixed-weeks
        prevent-deselect
        calendar-label="选择日期"
        class="p-3 select-none outline-none"
        @update:model-value="handleCalendarSelect"
        @update:placeholder="handleCalendarPlaceholderUpdate"
      >
        <CalendarHeader class="flex h-[34px] items-center justify-between gap-2 pb-2.5">
          <CalendarHeading
            class="pl-1 text-[13px] font-semibold tracking-[-0.01em] tabular-nums text-[var(--z-fg)] select-none"
          />
          <div class="flex items-center gap-0.5">
            <CalendarPrev
              :prev-page="stepPrevYear"
              aria-label="上一年"
              title="上一年"
              class="appearance-none inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-[background-color,border-color,color,box-shadow] duration-100 hover:bg-[var(--z-hover)] hover:text-[var(--z-fg)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:pointer-events-none disabled:opacity-35"
            >
              <ChevronsLeft class="size-3.5" :stroke-width="2" />
            </CalendarPrev>
            <CalendarPrev
              aria-label="上个月"
              title="上个月"
              class="appearance-none inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[var(--z-fg-secondary)] outline-none transition-[background-color,border-color,color,box-shadow] duration-100 hover:bg-[var(--z-hover)] hover:text-[var(--z-fg)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:pointer-events-none disabled:opacity-35"
            >
              <ChevronLeft class="size-3.5" :stroke-width="2.1" />
            </CalendarPrev>
            <CalendarNext
              aria-label="下个月"
              title="下个月"
              class="appearance-none inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[var(--z-fg-secondary)] outline-none transition-[background-color,border-color,color,box-shadow] duration-100 hover:bg-[var(--z-hover)] hover:text-[var(--z-fg)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:pointer-events-none disabled:opacity-35"
            >
              <ChevronRight class="size-3.5" :stroke-width="2.1" />
            </CalendarNext>
            <CalendarNext
              :next-page="stepNextYear"
              aria-label="下一年"
              title="下一年"
              class="appearance-none inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[var(--z-fg-muted)] outline-none transition-[background-color,border-color,color,box-shadow] duration-100 hover:bg-[var(--z-hover)] hover:text-[var(--z-fg)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:pointer-events-none disabled:opacity-35"
            >
              <ChevronsRight class="size-3.5" :stroke-width="2" />
            </CalendarNext>
          </div>
        </CalendarHeader>

        <CalendarGrid
          v-for="month in grid"
          :key="month.value.toString()"
          class="w-full border-collapse select-none"
        >
          <CalendarGridHead>
            <CalendarGridRow class="grid grid-cols-7 gap-0.5 pb-1">
              <CalendarHeadCell
                v-for="day in weekDays"
                :key="day"
                class="flex h-6 w-[30px] items-center justify-center text-[11px] font-medium text-[var(--z-fg-muted)]"
              >
                {{ day }}
              </CalendarHeadCell>
            </CalendarGridRow>
          </CalendarGridHead>

          <CalendarGridBody class="grid gap-0.5">
            <CalendarGridRow
              v-for="(weekDates, weekIndex) in month.rows"
              :key="`week-${weekIndex}`"
              class="grid grid-cols-7 gap-0.5"
            >
              <CalendarCell
                v-for="weekDate in weekDates"
                :key="weekDate.toString()"
                :date="weekDate"
                class="p-0 text-center"
              >
                <CalendarCellTrigger
                  :day="weekDate"
                  :month="month.value"
                  class="relative inline-flex size-[30px] cursor-pointer items-center justify-center rounded-[7px] border border-solid border-transparent text-[12px] tabular-nums text-[var(--z-fg)] select-none outline-none transition-[background-color,color,border-color,box-shadow] duration-100 hover:bg-[var(--z-hover)] [&[data-outside-view]:not([data-selected])]:text-[var(--z-fg-muted)] [&[data-outside-view]:not([data-selected])]:opacity-40 [&[data-outside-view]:not([data-selected])]:hover:opacity-75 [&[data-today]:not([data-selected]):not(:focus-visible)]:border-[var(--z-accent-border)] [&[data-today]:not([data-selected])]:font-semibold [&[data-today]:not([data-selected])]:text-[var(--z-accent)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] data-[selected]:border-transparent data-[selected]:bg-[var(--z-accent-solid)] data-[selected]:font-semibold data-[selected]:text-[var(--z-accent-solid-fg)] data-[selected]:opacity-100 data-[selected]:shadow-[var(--z-shadow-xs)] data-[selected]:hover:bg-[var(--z-accent-solid-hover)] data-[selected]:focus-ring:border-transparent data-[selected]:focus-ring:shadow-[var(--z-shadow-xs)] data-[selected]:focus-ring:[outline:1.5px_solid_var(--z-focus-outline)] data-[selected]:focus-ring:outline-offset-1 data-[disabled]:pointer-events-none data-[disabled]:opacity-30"
                />
              </CalendarCell>
            </CalendarGridRow>
          </CalendarGridBody>
        </CalendarGrid>
      </CalendarRoot>

      <ZTimeWheelColumns
        ref="timeColumnsRef"
        variant="embedded"
        :selected-hour="selectedHour"
        :selected-minute="selectedMinute"
        @select-hour="selectHour"
        @select-minute="selectMinute"
      />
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
