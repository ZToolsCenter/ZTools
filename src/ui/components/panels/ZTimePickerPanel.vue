<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Time } from '@internationalized/date'
import type { TimeValue } from 'reka-ui'
import ZButton from '../ZButton.vue'
import ZTimeWheelColumns from './ZTimeWheelColumns.vue'
import { formatTimeString, getNowTime, parseTimeString } from '../../utils/dateTime'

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

const timeColumnsRef = ref<InstanceType<typeof ZTimeWheelColumns> | null>(null)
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
 * 选择小时列中的某一项；当前为空值时默认补全 00 分。
 *
 * @param hour 目标小时数（0–23）。
 * @returns 无返回值。
 */
function selectHour(hour: number): void {
  // 空值先选小时时默认整点，已有值则保留当前分钟。
  const minute = selectedMinute.value ?? 0
  emitTime(new Time(hour, minute))
  timeColumnsRef.value?.scrollHour(hour, 'smooth')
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
  timeColumnsRef.value?.scrollMinute(minute, 'smooth')
}

/**
 * 将时间快捷设置为当前本机时分并平滑滚动列表居中。
 *
 * @returns 无返回值。
 */
function selectNow(): void {
  // 写入此刻本机时分并平滑定位滚轮列。
  const now = getNowTime()
  emitTime(now)
  void nextTick(() => timeColumnsRef.value?.syncScroll('smooth', now.hour, now.minute))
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
    timeColumnsRef.value?.alignOnVisible()
  }
})

watch(
  () => props.visible,
  (isVisible) => {
    // 面板再次进入可见态时自动重新居中当前选中的时分。
    if (isVisible) {
      timeColumnsRef.value?.alignOnVisible()
    }
  }
)

watch(
  () => props.modelValue,
  () => {
    // 打开期间若外部同步了新时间（例如宿主键盘直编），平滑对齐滚轮列。
    if (props.visible) {
      void nextTick(() => timeColumnsRef.value?.syncScroll('smooth'))
    }
  }
)
</script>

<template>
  <div class="min-w-[168px] font-sans text-[var(--z-fg)] select-none">
    <ZTimeWheelColumns
      ref="timeColumnsRef"
      variant="standalone"
      :selected-hour="selectedHour"
      :selected-minute="selectedMinute"
      @select-hour="selectHour"
      @select-minute="selectMinute"
    />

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
