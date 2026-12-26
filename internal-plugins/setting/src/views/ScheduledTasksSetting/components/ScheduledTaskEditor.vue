<script setup lang="ts">
import { useTimeoutFn } from '@vueuse/core'
import {
  ZAlert,
  ZButton,
  ZCard,
  ZDateTimePicker,
  ZInput,
  ZNumberInput,
  ZSwitch,
  ZTabs,
  ZTimePicker,
  ZToggleGroup,
  type ZTabItem,
  type ZToggleGroupValue
} from '@ui'
import { computed, ref, watch } from 'vue'
import { useToast } from '@/components'
import CommandEditorLayout from '@/views/ShortcutsSetting/components/CommandEditorLayout.vue'
import CommandTargetSelector from '@/views/ShortcutsSetting/components/CommandTargetSelector.vue'
import type { ShortcutsSettingShortcutTargetOption } from '@/views/ShortcutsSetting/ShortcutsSetting'
import {
  isPowerCommand,
  type ScheduledTaskDraft,
  type ScheduledTaskSchedule,
  type ScheduledTaskView
} from '@shared/scheduledTasks'
import { scheduledTaskDraftSchema } from '@shared/schemas/scheduledTask'
import { WEEKDAY_OPTIONS, toDateTimeLocal } from '../ScheduledTasksSetting'

type ScheduleKind = ScheduledTaskSchedule['kind']

const KIND_OPTIONS: Array<{ value: ScheduleKind; label: string }> = [
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'interval', label: '按间隔' },
  { value: 'once', label: '仅一次' },
  { value: 'cron', label: 'Cron' }
]
const kindTabItems: ZTabItem[] = KIND_OPTIONS.map((option) => ({
  value: option.value,
  label: option.label
}))

const props = defineProps<{
  task?: ScheduledTaskView | null
  /** 编辑任务当前目标对应的选项，目标指令已不存在时为空。 */
  taskTarget?: ShortcutsSettingShortcutTargetOption | null
  targetOptions: ShortcutsSettingShortcutTargetOption[]
  saving?: boolean
}>()

const { warning } = useToast()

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
const submission = computed(() =>
  scheduledTaskDraftSchema.safeParse({
    id: props.task?.id,
    name: name.value,
    target: props.task?.plugin ? props.task.target : target.value?.value,
    // 编辑时保留停用状态；已结束的单次任务改期后等同重新启用。
    enabled: props.task?.schedule.kind === 'once' ? true : (props.task?.enabled ?? true),
    schedule: buildSchedule(),
    catchUp: catchUp.value && !isPower.value
  })
)
const canSave = computed(
  () =>
    submission.value.success &&
    !props.saving &&
    !powerRepeatBlocked.value &&
    (kind.value !== 'cron' || (!!preview.value && !preview.value.error))
)

let previewRequestSeq = 0
let pendingCronDraft: ScheduledTaskSchedule | undefined

const { start: scheduleCronPreview, stop: stopCronPreview } = useTimeoutFn(
  async () => {
    const draft = pendingCronDraft
    const seq = previewRequestSeq
    if (!draft) return
    // 主进程使用相同的规则计算，仅在序号仍匹配最新输入时回写预览。
    try {
      const result = await window.ztools.internal.previewScheduledTask(draft)
      if (seq === previewRequestSeq) preview.value = result
    } catch {
      if (seq === previewRequestSeq) preview.value = { times: [], error: '无法预览 Cron 运行时间' }
    }
  },
  200,
  { immediate: false }
)

watch(
  cronDraft,
  (draft) => {
    // 输入变化时立刻清空旧预览并使在途请求失效，避免允许保存过期 Cron。
    previewRequestSeq += 1
    stopCronPreview()
    preview.value = undefined
    pendingCronDraft = draft
    if (!draft || !expression.value.trim()) return
    scheduleCronPreview()
  },
  { immediate: true }
)

/**
 * 响应分段标签切换并同步定时任务的触发频率类型。
 *
 * @param value ZTabs 选中的触发类型键值。
 * @returns 无返回值。
 */
function handleKindChange(value: string): void {
  // 校验键值属于合法触发类型后再更新状态。
  const matched = KIND_OPTIONS.find((option) => option.value === value)
  if (matched) {
    kind.value = matched.value
  }
}

/**
 * 按系统本地时间显示 Cron 运行时间。
 * @param at 运行时间戳
 * @returns 可读时间
 */
function formatPreview(at: number): string {
  return new Date(at).toLocaleString('zh-CN')
}

/**
 * 同步周多选按钮组返回的星期数组，仅保留合法的星期数字值。
 *
 * @param value ZToggleGroup 回传的选中值集合。
 * @returns 无返回值。
 */
function handleDaysChange(value: ZToggleGroupValue | ZToggleGroupValue[] | undefined): void {
  // 多选组件始终回传数组，过滤出数字星期值以保持既有边界行为（允许清空并由 canSave 校验）。
  days.value = Array.isArray(value)
    ? value.filter((item): item is number => typeof item === 'number')
    : []
}

/**
 * 当用户手动输入非法的间隔分钟数时提示合法范围，避免静默钳制为 1 分钟导致高频误触发。
 *
 * @returns 无返回值。
 */
function handleInvalidMinutes(): void {
  // 与 scheduledTaskDraftSchema 保持同一范围提示，由 ZNumberInput 自动回滚至上次合法值。
  warning('间隔需为 1 到 525600 之间的整数分钟')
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
 * 提交通过共享校验和当前预览检查的任务。
 * @returns 无返回值
 */
function handleSave(): void {
  const result = submission.value
  if (!canSave.value || !result.success) return
  emit('save', result.data)
}
</script>

<template>
  <CommandEditorLayout :title="task ? '编辑定时任务' : '添加定时任务'" @back="emit('back')">
    <div class="form-item">
      <label class="form-label" for="scheduled-task-name">名称</label>
      <ZInput
        id="scheduled-task-name"
        v-model="name"
        class="box-border"
        type="text"
        placeholder="可选，默认显示目标指令"
      />
    </div>

    <div class="form-item">
      <label class="form-label">运行时间</label>
      <ZTabs
        :model-value="kind"
        :items="kindTabItems"
        size="sm"
        aria-label="运行时间类型"
        class="kind-group grid w-full grid-cols-5 [&_.tab-btn]:h-[28px] [&_.tab-btn]:min-w-0 [&_.tab-btn]:px-1 [&_.tab-btn]:text-[12.5px]"
        @update:model-value="handleKindChange"
      />

      <ZToggleGroup
        v-if="kind === 'weekly'"
        :model-value="days"
        :options="WEEKDAY_OPTIONS"
        type="multiple"
        size="sm"
        aria-label="重复星期"
        class="weekday-group mt-2.5 flex"
        @update:model-value="handleDaysChange"
      />

      <ZTimePicker
        v-if="kind === 'daily' || kind === 'weekly'"
        v-model="time"
        aria-label="运行时间"
        class="mt-2.5 box-border max-w-[300px]"
      />
      <ZDateTimePicker
        v-else-if="kind === 'once'"
        v-model="onceAt"
        aria-label="单次运行时间"
        class="mt-2.5 box-border max-w-[300px]"
      />
      <div v-else-if="kind === 'cron'" class="mt-3 grid gap-2">
        <label
          for="scheduled-task-cron"
          class="text-[12px] font-medium text-[var(--z-fg-secondary)]"
        >
          Cron 表达式
        </label>
        <ZInput
          id="scheduled-task-cron"
          v-model="expression"
          maxlength="256"
          class="box-border font-mono text-[12.5px]"
          type="text"
          placeholder="分 时 日 月 周，例如 0 9 * * 1-5"
        />
        <label
          for="scheduled-task-start"
          class="mt-1 text-[12px] font-medium text-[var(--z-fg-secondary)]"
        >
          开始时间（本机时间，可选）
        </label>
        <ZDateTimePicker
          id="scheduled-task-start"
          v-model="startAt"
          clearable
          placeholder="可选，选择开始时间"
          class="box-border"
        />
        <label
          for="scheduled-task-end"
          class="mt-1 text-[12px] font-medium text-[var(--z-fg-secondary)]"
        >
          结束时间（本机时间，可选）
        </label>
        <ZDateTimePicker
          id="scheduled-task-end"
          v-model="endAt"
          clearable
          placeholder="可选，选择结束时间"
          class="box-border"
        />
        <ZAlert
          v-if="preview?.error"
          tone="danger"
          compact
          class="mt-1"
          :description="preview.error"
        />
        <div
          v-else-if="preview"
          class="cron-preview mt-1 rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] px-3 py-2.5 text-[12px] text-[var(--z-fg-secondary)]"
        >
          <span class="font-medium text-[var(--z-fg)]">接下来的运行时间</span>
          <ol
            v-if="preview.times.length"
            class="mt-1.5 mb-0 space-y-0.5 ps-[20px] text-[12px] tabular-nums text-[var(--z-fg-secondary)]"
          >
            <li v-for="at in preview.times" :key="at">{{ formatPreview(at) }}</li>
          </ol>
          <span v-else class="form-hint mt-1 block">没有可用的下次运行时间</span>
        </div>
      </div>
      <label v-else class="mt-2.5 flex items-center gap-2 text-[13px] text-[var(--z-fg)]">
        每
        <ZNumberInput
          v-model="minutes"
          :min="1"
          :max="525600"
          :step="1"
          integer
          aria-label="间隔分钟数"
          class="box-border w-[104px]"
          @invalid="handleInvalidMinutes"
        />
        分钟运行一次
      </label>
    </div>

    <div v-if="!isPower" class="form-item">
      <div class="form-toggle-row">
        <label class="form-label" for="scheduled-task-catch-up">错过后补执行</label>
        <ZSwitch id="scheduled-task-catch-up" v-model="catchUp" aria-label="错过后补跑" />
      </div>
      <span class="form-hint">
        到点时设备休眠或 ZTools 未运行，则在下次恢复后运行一次；关闭时超过 2 分钟即跳过
      </span>
    </div>

    <ZAlert
      v-if="powerRepeatBlocked"
      tone="danger"
      compact
      class="mt-4"
      description="关机、重启等电源指令不支持按间隔或 Cron 重复，请选择其他运行时间"
    />
    <ZAlert
      v-else-if="isPower"
      tone="danger"
      compact
      class="mt-4"
      description="到点后会直接执行，不再询问，未保存的工作可能丢失。错过时间不会补执行"
    />

    <template #target>
      <ZCard v-if="task?.plugin" padding="md" :hoverable="false" class="flex flex-col gap-1.5">
        <div class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">插件 / 任务标识</div>
        <div class="break-all text-[13px] font-medium text-[var(--z-fg)]">
          {{ task.plugin.pluginTitle }} /
          <code class="font-mono text-[12.5px]">{{ task.plugin.key }}</code>
        </div>
      </ZCard>
      <CommandTargetSelector
        v-else
        show-selected-card
        :options="targetOptions"
        :selected-command-id="target?.commandId || null"
        :selected-option="target"
        @select="target = $event as ShortcutsSettingShortcutTargetOption"
        @escape="emit('back')"
      />
    </template>

    <template #footer>
      <ZButton @click="emit('back')">取消</ZButton>
      <ZButton variant="solid" :disabled="!canSave" @click="handleSave">确定</ZButton>
    </template>
  </CommandEditorLayout>
</template>
