<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import CommandEditorLayout from '@/views/ShortcutsSetting/components/CommandEditorLayout.vue'
import CommandTargetSelector from '@/views/ShortcutsSetting/components/CommandTargetSelector.vue'
import type { ShortcutsSettingShortcutTargetOption } from '@/views/ShortcutsSetting/ShortcutsSetting'
import {
  isPowerCommand,
  type ScheduledTaskDraft,
  type ScheduledTaskSchedule,
  type ScheduledTaskView
} from '@shared/scheduledTasks'
import { WEEKDAY_OPTIONS, toDateTimeLocal } from '../ScheduledTasksSetting'

type ScheduleKind = ScheduledTaskSchedule['kind']

const KIND_OPTIONS: Array<{ value: ScheduleKind; label: string }> = [
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'interval', label: '按间隔' },
  { value: 'once', label: '仅一次' },
  { value: 'cron', label: 'Cron' }
]

const props = defineProps<{
  task?: ScheduledTaskView | null
  /** 编辑任务当前目标对应的选项，目标指令已不存在时为空。 */
  taskTarget?: ShortcutsSettingShortcutTargetOption | null
  targetOptions: ShortcutsSettingShortcutTargetOption[]
  saving?: boolean
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'save', draft: ScheduledTaskDraft): void
}>()

const schedule = props.task?.schedule
const name = ref(props.task?.name ?? '')
const kind = ref<ScheduleKind>(schedule?.kind ?? 'daily')
const time = ref(
  schedule?.kind === 'daily' || schedule?.kind === 'weekly' ? schedule.time : '09:00'
)
const days = ref<number[]>(schedule?.kind === 'weekly' ? [...schedule.days] : [1, 2, 3, 4, 5])
const minutes = ref(schedule?.kind === 'interval' ? schedule.minutes : 60)
const onceAt = ref(
  toDateTimeLocal(schedule?.kind === 'once' ? schedule.at : Date.now() + 60 * 60 * 1000)
)
const catchUp = ref(props.task?.catchUp ?? false)
const target = ref<ShortcutsSettingShortcutTargetOption | null>(props.taskTarget ?? null)
const expression = ref(schedule?.kind === 'cron' ? schedule.expression : '')
const timezone = ref(schedule?.kind === 'cron' ? (schedule.timezone ?? '') : '')
const originalStart = schedule?.kind === 'cron' ? schedule.startAt : undefined
const originalEnd = schedule?.kind === 'cron' ? schedule.endAt : undefined
const initialStartText = originalStart === undefined ? '' : toDateTimeLocal(originalStart)
const initialEndText = originalEnd === undefined ? '' : toDateTimeLocal(originalEnd)
const startAt = ref(initialStartText)
const endAt = ref(initialEndText)
const preview = ref<{ times: number[]; error?: string }>()
const cronDraft = computed(() => (kind.value === 'cron' ? buildSchedule() : undefined))

const isPower = computed(
  () => !props.task?.plugin && !!target.value && isPowerCommand(target.value)
)
const powerRepeatBlocked = computed(
  () => isPower.value && (kind.value === 'interval' || kind.value === 'cron')
)
const canSave = computed(
  () =>
    (!!props.task?.plugin || !!target.value) &&
    !props.saving &&
    !powerRepeatBlocked.value &&
    (kind.value !== 'weekly' || days.value.length > 0) &&
    (kind.value !== 'interval' || (Number.isInteger(minutes.value) && minutes.value >= 1)) &&
    (kind.value !== 'once' || !!onceAt.value) &&
    ((kind.value !== 'daily' && kind.value !== 'weekly') || !!time.value) &&
    (kind.value !== 'cron' || (!!preview.value && !preview.value.error))
)

watch(
  cronDraft,
  (draft, _previous, onCleanup) => {
    preview.value = undefined
    if (!draft || !expression.value.trim()) return
    let active = true
    // 主进程使用相同的规则计算，快速修改时忽略旧预览。
    const timer = setTimeout(async () => {
      try {
        const result = await window.ztools.internal.previewScheduledTask(draft)
        if (active) preview.value = result
      } catch {
        if (active) preview.value = { times: [], error: '无法预览 Cron 运行时间' }
      }
    }, 200)
    onCleanup(() => {
      active = false
      clearTimeout(timer)
    })
  },
  { immediate: true }
)

/**
 * 按 Cron 的有效时区显示预览结果。
 * @param at 运行时间戳
 * @returns 可读时间
 */
function formatPreview(at: number): string {
  return new Date(at).toLocaleString('zh-CN', { timeZone: timezone.value.trim() || undefined })
}

/**
 * 切换周选择器中的某一天。
 * @param day 星期值，0 为周日
 * @returns 无返回值
 */
function toggleDay(day: number): void {
  days.value = days.value.includes(day)
    ? days.value.filter((item) => item !== day)
    : [...days.value, day]
}

/**
 * 按当前选择的类型生成触发规则。
 * @returns 触发规则
 */
function buildSchedule(): ScheduledTaskSchedule {
  switch (kind.value) {
    case 'cron':
      return {
        kind: 'cron',
        expression: expression.value.trim(),
        timezone: timezone.value.trim() || undefined,
        // 只改任务名称等其他字段时，保留原始毫秒及夏令时重复时刻的实际偏移。
        startAt:
          startAt.value === initialStartText
            ? originalStart
            : startAt.value
              ? new Date(startAt.value).getTime()
              : undefined,
        endAt:
          endAt.value === initialEndText
            ? originalEnd
            : endAt.value
              ? new Date(endAt.value).getTime()
              : undefined
      }
    case 'once':
      return { kind: 'once', at: new Date(onceAt.value).getTime() }
    case 'weekly':
      return { kind: 'weekly', days: [...days.value].sort(), time: time.value }
    case 'interval':
      return { kind: 'interval', minutes: minutes.value }
    default:
      return { kind: 'daily', time: time.value }
  }
}

/**
 * 提交编辑结果，保存校验由主进程完成。
 * @returns 无返回值
 */
function handleSave(): void {
  if (!canSave.value) return
  emit('save', {
    id: props.task?.id,
    name: name.value,
    target: props.task?.plugin ? props.task.target : target.value!.value,
    // 编辑时保留停用状态；已结束的单次任务改期后等同重新启用。
    enabled: props.task?.schedule.kind === 'once' ? true : (props.task?.enabled ?? true),
    schedule: buildSchedule(),
    catchUp: catchUp.value && !isPower.value
  })
}
</script>

<template>
  <CommandEditorLayout :title="task ? '编辑定时任务' : '添加定时任务'" @back="emit('back')">
    <div class="form-item">
      <label class="form-label" for="scheduled-task-name">名称</label>
      <input
        id="scheduled-task-name"
        v-model="name"
        class="input"
        type="text"
        placeholder="可选，默认显示目标指令"
      />
    </div>

    <div class="form-item">
      <label class="form-label">运行时间</label>
      <div class="kind-group">
        <button
          v-for="option in KIND_OPTIONS"
          :key="option.value"
          type="button"
          :class="['kind-btn', { active: kind === option.value }]"
          @click="kind = option.value"
        >
          {{ option.label }}
        </button>
      </div>

      <div v-if="kind === 'weekly'" class="weekday-group">
        <button
          v-for="day in WEEKDAY_OPTIONS"
          :key="day.value"
          type="button"
          :class="['kind-btn', { active: days.includes(day.value) }]"
          @click="toggleDay(day.value)"
        >
          {{ day.label }}
        </button>
      </div>

      <input
        v-if="kind === 'daily' || kind === 'weekly'"
        v-model="time"
        class="input schedule-input"
        type="time"
      />
      <input
        v-else-if="kind === 'once'"
        v-model="onceAt"
        class="input schedule-input"
        type="datetime-local"
      />
      <div v-else-if="kind === 'cron'" class="cron-fields">
        <label for="scheduled-task-cron">Cron 表达式</label>
        <input
          id="scheduled-task-cron"
          v-model="expression"
          class="input"
          type="text"
          maxlength="256"
          placeholder="分 时 日 月 周，例如 0 9 * * 1-5"
        />
        <label for="scheduled-task-timezone">时区</label>
        <input
          id="scheduled-task-timezone"
          v-model="timezone"
          class="input"
          type="text"
          placeholder="跟随设备时区"
        />
        <label for="scheduled-task-start">开始时间（本机时间，可选）</label>
        <input id="scheduled-task-start" v-model="startAt" class="input" type="datetime-local" />
        <label for="scheduled-task-end">结束时间（本机时间，可选）</label>
        <input id="scheduled-task-end" v-model="endAt" class="input" type="datetime-local" />
        <span v-if="preview?.error" class="form-notice danger" role="alert">{{
          preview.error
        }}</span>
        <div v-else-if="preview" class="cron-preview">
          <span>接下来的运行时间</span>
          <ol v-if="preview.times.length">
            <li v-for="at in preview.times" :key="at">{{ formatPreview(at) }}</li>
          </ol>
          <span v-else class="form-hint">没有可用的下次运行时间</span>
        </div>
      </div>
      <label v-else class="interval-row">
        每
        <input
          v-model.number="minutes"
          class="input interval-input"
          type="number"
          min="1"
          step="1"
        />
        分钟运行一次
      </label>
    </div>

    <div v-if="!isPower" class="form-item">
      <div class="form-toggle-row">
        <label class="form-label" for="scheduled-task-catch-up">错过后补执行</label>
        <label class="toggle">
          <input id="scheduled-task-catch-up" v-model="catchUp" type="checkbox" />
          <span class="toggle-slider"></span>
        </label>
      </div>
      <span class="form-hint">
        到点时设备休眠或 ZTools 未运行，则在下次恢复后运行一次；关闭时超过 2 分钟即跳过
      </span>
    </div>

    <div v-if="powerRepeatBlocked" class="form-notice danger">
      关机、重启等电源指令不支持按间隔或 Cron 重复，请选择其他运行时间
    </div>
    <div v-else-if="isPower" class="form-notice danger">
      到点后会直接执行，不再询问，未保存的工作可能丢失。错过时间不会补执行
    </div>

    <template #target>
      <div v-if="task?.plugin" class="form-item">
        <div class="form-label">插件功能</div>
        <div>{{ task.plugin.pluginTitle }} / {{ task.plugin.featureTitle }}</div>
      </div>
      <CommandTargetSelector
        v-else
        :options="targetOptions"
        :selected-command-id="target?.commandId || null"
        :selected-option="target"
        @select="target = $event as ShortcutsSettingShortcutTargetOption"
        @escape="emit('back')"
      />
    </template>

    <template #footer>
      <button class="btn" @click="emit('back')">取消</button>
      <button class="btn" :disabled="!canSave" @click="handleSave">确定</button>
    </template>
  </CommandEditorLayout>
</template>

<style scoped>
.form-notice {
  margin-top: 16px;
  padding: 12px 16px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.5;
}

.form-notice.danger {
  color: var(--danger-color);
  background: var(--danger-light-bg);
  border: 1px solid var(--danger-color);
}

.kind-group {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(48px, 1fr));
  gap: 4px;
}

.weekday-group {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.weekday-group,
.schedule-input,
.interval-row {
  margin-top: 8px;
}

.kind-btn {
  min-width: 28px;
  padding: 5px 4px;
  font-size: 13px;
  color: var(--text-color);
  background: var(--control-bg);
  border: 1px solid var(--divider-color);
  border-radius: 8px;
  cursor: pointer;
}

.kind-btn.active {
  color: var(--primary-color);
  background: var(--primary-light-bg);
  border-color: var(--primary-color);
}

.schedule-input {
  display: block;
  box-sizing: border-box;
  width: 100%;
  max-width: 300px;
}

.interval-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--text-color);
}

.interval-input {
  width: 90px;
}

.cron-fields {
  display: grid;
  gap: 6px;
  margin-top: 12px;
}

.cron-preview ol {
  margin: 6px 0 0;
  padding-inline-start: 22px;
}
</style>
