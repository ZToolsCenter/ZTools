import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  latestDueRun,
  nextRunAfter,
  validateSchedule,
  type CreatePluginScheduledTask,
  type CreatePluginScheduledTaskResult,
  type PluginScheduledTaskView,
  type ScheduledTask,
  type ScheduledTaskDraft,
  type ScheduledTaskLastRun,
  type ScheduledTaskPluginTarget,
  type ScheduledTaskSchedule,
  type ScheduledTaskView
} from '../../../shared/scheduledTasks'
import type { CommandExecutionResult } from '../../../shared/commandService'

/** 启动后延迟首次检查，等待主窗口和插件管理器就绪。 */
export const SCHEDULER_STARTUP_DELAY_MS = 5 * 1000
/** 定时器最长等待时间，系统时钟或时区变化后最多这么久就会重新计算。 */
export const SCHEDULER_MAX_WAIT_MS = 60 * 1000
/** 晚于触发点多久仍算准点，覆盖休眠唤醒和定时器延迟。 */
export const SCHEDULER_RUN_GRACE_MS = 2 * 60 * 1000
/** 电源指令的准点窗口更短，刚开机或刚唤醒时不应因旧触发点再次关闭设备。 */
export const SCHEDULER_POWER_RUN_GRACE_MS = 30 * 1000

export interface ScheduledTaskServiceDependencies {
  read: () => unknown
  write: (tasks: ScheduledTask[]) => void
  execute: (target: string) => Promise<CommandExecutionResult>
  executePlugin: (
    task: ScheduledTask,
    scheduledAt: number
  ) => Promise<CommandExecutionResult | 'busy'>
  pluginUnavailable: (target: ScheduledTaskPluginTarget) => string | undefined
  /** 判断目标是否解析到电源指令；无法确定时应抛错，调用方按电源指令保守处理。 */
  isPowerTarget: (target: string) => Promise<boolean>
  /** 任务运行失败时提示用户。 */
  notifyFailure: (task: ScheduledTask, error: string) => void
  /** 任务列表或运行状态变化时通知设置页刷新。 */
  changed: () => void
}

/**
 * 判断存储中的记录是否为可调度的任务，损坏记录不应影响其他任务。
 * @param value 存储中的单条记录
 * @returns 结构完整时为 true
 */
function isStoredTask(value: any): value is ScheduledTask {
  return (
    typeof value?.id === 'string' &&
    typeof value.target === 'string' &&
    (value.plugin === undefined ||
      ['pluginName', 'pluginTitle', 'key'].every(
        (key) => typeof value.plugin?.[key] === 'string'
      )) &&
    Number.isFinite(value.anchorAt) &&
    validateSchedule(value.schedule) === null
  )
}

/**
 * 应用级定时任务调度器：在主进程按规则触发指令，不依赖任何插件或页面存活。
 */
export class ScheduledTaskService {
  private tasks: ScheduledTask[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private started = false
  private running = new Set<string>()
  private pendingPluginApproval = new Set<string>()

  /**
   * 注入存储和指令执行适配器，调度逻辑不直接依赖 Electron。
   * @param dependencies 平台适配器
   * @returns 调度器实例
   */
  constructor(private dependencies: ScheduledTaskServiceDependencies) {}

  /**
   * 载入任务并开始调度。
   * @returns 无返回值
   */
  start(): void {
    if (this.started) return
    this.started = true
    const stored = this.dependencies.read()
    this.tasks = Array.isArray(stored) ? stored.filter(isStoredTask) : []
    this.rewindAnchors(Date.now())
    this.arm(SCHEDULER_STARTUP_DELAY_MS)
  }

  /**
   * 停止调度，已进入指令队列的任务不受影响。
   * @returns 无返回值
   */
  stop(): void {
    this.started = false
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /**
   * 列出任务及其下次运行时间。
   * @returns 任务展示快照
   */
  list(): ScheduledTaskView[] {
    const now = Date.now()
    return this.tasks.map((task) => ({
      ...structuredClone(task),
      nextRunAt: task.enabled
        ? nextRunAfter(task.schedule, this.triggerFloor(task, now), now)
        : null
    }))
  }

  /**
   * 创建或更新任务，规则变化或重新启用时从当前时刻开始计时。
   * @param draft 设置页提交的任务内容
   * @returns 保存后的任务或校验错误
   */
  async save(
    draft: ScheduledTaskDraft
  ): Promise<{ success: boolean; task?: ScheduledTask; error?: string }> {
    const existing = draft?.id ? this.tasks.find((task) => task.id === draft.id) : undefined
    if (draft?.id && !existing) return { success: false, error: '任务不存在' }
    const target = existing?.plugin
      ? existing.target
      : typeof draft?.target === 'string'
        ? draft.target.trim()
        : ''
    if (!target) return { success: false, error: '请选择目标指令' }
    const invalid = validateSchedule(draft.schedule)
    if (invalid) return { success: false, error: invalid }
    const schedule = this.normalizeSchedule(draft.schedule)
    const enabled = draft.enabled !== false
    const catchUp = draft.catchUp === true
    // Cron 也可以每分钟运行，沿用电源指令对重复频率的限制。
    if (
      !existing?.plugin &&
      (schedule.kind === 'interval' || schedule.kind === 'cron' || catchUp)
    ) {
      const power = await this.dependencies.isPowerTarget(target).catch(() => false)
      if (power && schedule.kind === 'cron')
        return { success: false, error: '关机、重启等电源指令不支持 Cron' }
      if (power && schedule.kind === 'interval')
        return { success: false, error: '关机、重启等电源指令不支持按间隔重复' }
      if (power && catchUp) return { success: false, error: '关机、重启等电源指令不支持补执行' }
    }

    const now = Date.now()
    const current = existing && this.tasks.find((task) => task.id === existing.id)
    if (existing && !current) return { success: false, error: '任务不存在' }
    if (enabled && nextRunAfter(schedule, now, now) === null) {
      return {
        success: false,
        error: schedule.kind === 'once' ? '运行时间需晚于当前时间' : '没有可用的下次运行时间'
      }
    }
    const pausedReason = current?.plugin && this.dependencies.pluginUnavailable(current.plugin)
    if (enabled && pausedReason) return { success: false, error: pausedReason }
    // 只改名称或目标时沿用原计划，否则暂停期间错过的触发点不应在启用后运行。
    const keepAnchor =
      current && (!enabled || current.enabled) && isDeepStrictEqual(current.schedule, schedule)
    const task: ScheduledTask = {
      id: current?.id ?? randomUUID(),
      name: typeof draft.name === 'string' ? draft.name.trim() : '',
      target,
      plugin: current?.plugin,
      enabled,
      schedule,
      catchUp,
      anchorAt: keepAnchor ? current.anchorAt : now,
      lastTriggeredAt: keepAnchor ? current.lastTriggeredAt : undefined,
      lastRun: current?.lastRun,
      pausedReason
    }
    this.commit(
      current
        ? this.tasks.map((item) => (item.id === task.id ? task : item))
        : [...this.tasks, task]
    )
    return { success: true, task: structuredClone(task) }
  }

  /**
   * 规范化规则以便比较重复请求，同时去掉 IPC 中额外的字段。
   * @param schedule 已校验的时间规则
   * @returns 可持久化的时间规则
   */
  private normalizeSchedule(schedule: ScheduledTaskSchedule): ScheduledTaskSchedule {
    switch (schedule.kind) {
      case 'once':
        return { kind: 'once', at: schedule.at }
      case 'daily':
        return { kind: 'daily', time: schedule.time }
      case 'weekly':
        return { kind: 'weekly', days: [...new Set(schedule.days)].sort(), time: schedule.time }
      case 'interval':
        return { kind: 'interval', minutes: schedule.minutes }
      case 'cron':
        // 只保留 Cron 表达式和生效时间。
        return {
          kind: 'cron',
          expression: schedule.expression.trim().replace(/\s+/g, ' ').toUpperCase(),
          ...(schedule.startAt !== undefined ? { startAt: schedule.startAt } : {}),
          ...(schedule.endAt !== undefined ? { endAt: schedule.endAt } : {})
        }
    }
  }

  /**
   * 创建归属于指定插件的任务，重复请求复用现有记录。
   * @param plugin 主进程解析的插件归属
   * @param options 插件请求的任务配置
   * @param approve 宿主确认流程，关闭插件后应取消请求
   * @returns 创建结果或拒绝原因
   */
  async createPluginTask(
    plugin: Pick<ScheduledTaskPluginTarget, 'pluginName' | 'pluginTitle'>,
    options: CreatePluginScheduledTask,
    approve: (task: ScheduledTask, nextRunAt: number) => Promise<boolean>
  ): Promise<CreatePluginScheduledTaskResult> {
    // 校验对外参数，保存时映射到已有的任务存储字段。
    const title = typeof options?.title === 'string' ? options.title.trim() : ''
    const code = typeof options?.code === 'string' ? options.code.trim() : ''
    if (!title || title.length > 120 || !code || code.length > 120) {
      return { success: false, reason: 'invalid', error: '请输入有效的任务标题及标识' }
    }
    const invalid = validateSchedule(options.schedule)
    if (invalid) return { success: false, reason: 'invalid', error: invalid }
    const schedule = this.normalizeSchedule(options.schedule)
    const catchUp = options.catchUp === true
    const existing = this.tasks.find(
      (task) => task.plugin?.pluginName === plugin.pluginName && task.plugin.key === code
    )
    if (existing) {
      const same =
        existing.name === title &&
        existing.catchUp === catchUp &&
        isDeepStrictEqual(existing.schedule, schedule)
      return same ? { success: true } : { success: false, reason: 'key_conflict' }
    }
    const now = Date.now()
    const next = nextRunAfter(schedule, now, now)
    if (next === null) return { success: false, reason: 'invalid', error: '没有可用的下次运行时间' }
    if (this.pendingPluginApproval.has(plugin.pluginName)) {
      return { success: false, reason: 'unavailable', error: '已有待确认的定时任务' }
    }

    const targetPlugin: ScheduledTaskPluginTarget = { ...plugin, key: code }
    const task: ScheduledTask = {
      id: randomUUID(),
      name: title,
      target: `${plugin.pluginTitle} / ${code}`,
      plugin: targetPlugin,
      schedule,
      catchUp,
      enabled: true,
      anchorAt: now
    }
    // 每个插件只等待一个确认，确认期间的触发点不自动补跑。
    this.pendingPluginApproval.add(plugin.pluginName)
    try {
      if (!(await approve(task, next))) return { success: false, reason: 'cancelled' }
      const error = this.dependencies.pluginUnavailable(targetPlugin)
      if (error) return { success: false, reason: 'unavailable', error }
      task.anchorAt = Date.now()
      if (nextRunAfter(schedule, task.anchorAt, task.anchorAt) === null) {
        return { success: false, reason: 'invalid', error: '运行时间已过，请重新选择' }
      }
      this.commit([...this.tasks, task])
      return { success: true }
    } catch (error) {
      return {
        success: false,
        reason: 'failed',
        error: error instanceof Error ? error.message : String(error)
      }
    } finally {
      this.pendingPluginApproval.delete(plugin.pluginName)
    }
  }

  /**
   * 返回插件自己的任务，不暴露宿主或其他插件的记录。
   * @param pluginName 调用插件的运行时标识
   * @returns 使用 code 标识的插件任务
   */
  listPluginTasks(pluginName: string): PluginScheduledTaskView[] {
    // 只向插件公开其任务信息，调度器内部标识和状态留在宿主。
    return this.list().flatMap(
      ({
        plugin,
        name,
        id: _id,
        target: _target,
        anchorAt: _anchor,
        lastTriggeredAt: _last,
        ...task
      }) => (plugin?.pluginName === pluginName ? [{ ...task, title: name, code: plugin.key }] : [])
    )
  }

  /**
   * 在调用插件自己的任务中按 code 查找并删除。
   * @param pluginName 调用插件的运行时标识
   * @param code 插件自定义的任务标识
   * @returns 删除结果
   */
  removePluginTask(pluginName: string, code: string): { success: boolean; error?: string } {
    // 与创建时使用同样的标识格式，其他插件即使使用同一个 code 也不受影响。
    const trimmedCode = typeof code === 'string' ? code.trim() : ''
    const task = this.tasks.find(
      (item) => item.plugin?.pluginName === pluginName && item.plugin.key === trimmedCode
    )
    return task ? this.remove(task.id) : { success: false, error: '任务不存在' }
  }

  /**
   * 插件注册信息变化时，更新已失去执行目标的任务。
   * @returns 无返回值
   */
  refreshPluginTasks(): void {
    if (!this.started) return
    let changed = false
    for (const task of this.tasks) {
      if (this.pauseUnavailablePlugin(task)) changed = true
    }
    if (changed) this.commit()
  }

  /**
   * 自动停用已失去插件目标的活跃任务。
   * @param task 定时任务
   * @returns 因插件不可用而停用时为 true
   */
  private pauseUnavailablePlugin(task: ScheduledTask): boolean {
    if (!task.enabled || !task.plugin) return false
    const reason = this.dependencies.pluginUnavailable(task.plugin)
    if (!reason) return false
    task.enabled = false
    task.pausedReason = reason
    return true
  }

  /**
   * 删除任务，已在运行的指令不会被中断。
   * @param id 任务标识
   * @returns 操作结果
   */
  remove(id: string): { success: boolean } {
    this.commit(this.tasks.filter((task) => task.id !== id))
    return { success: true }
  }

  /**
   * 立即运行一次任务，不改变后续的触发计划。
   * @param id 任务标识
   * @returns 指令执行结果
   */
  async runNow(id: string): Promise<CommandExecutionResult> {
    const task = this.tasks.find((item) => item.id === id)
    if (!task) return { success: false, error: '任务不存在' }
    return this.run(task, Date.now())
  }

  /**
   * 检查到期任务并安排下一次检查；休眠唤醒后也由此立即补查。
   * @returns 无返回值
   */
  check(): void {
    if (!this.started) return
    const now = Date.now()
    let changed = this.rewindAnchors(now)
    const due: Array<{ task: ScheduledTask; dueAt: number }> = []
    for (const task of this.tasks) {
      if (!task.enabled) continue
      if (this.pauseUnavailablePlugin(task)) {
        changed = true
        continue
      }
      const ended = task.schedule.kind === 'cron' && now >= (task.schedule.endAt ?? Infinity)
      if (ended) {
        task.enabled = false
        task.pausedReason = '任务已到期'
        changed = true
        continue
      }
      const dueAt = latestDueRun(task.schedule, this.triggerFloor(task, now), now)
      if (dueAt === null) continue
      task.anchorAt = now
      if (task.schedule.kind === 'cron') task.lastTriggeredAt = dueAt
      if (task.schedule.kind === 'once') task.enabled = false
      due.push({ task, dueAt })
    }
    // 先落盘再执行：关机类指令执行后进程可能来不及写入，下次启动不能重复触发。
    if (due.length || changed) this.commit()
    else this.arm()
    for (const { task, dueAt } of due) void this.handleDue(task, dueAt, now)
  }

  /**
   * 计算触发下限；Cron 在系统时间回拨后仍保留已处理时间。
   * @param task 定时任务
   * @param now 当前时间
   * @returns 后续触发必须晚于的时间戳
   */
  private triggerFloor(task: ScheduledTask, now: number): number {
    return Math.max(Math.min(task.anchorAt, now), task.lastTriggeredAt ?? -Infinity)
  }

  /**
   * 系统时钟回拨后锚点会落在未来，将其拉回当前时刻，否则要等时钟重新走过锚点才会触发。
   * @param now 当前时刻
   * @returns 有锚点被调整时为 true
   */
  private rewindAnchors(now: number): boolean {
    let rewound = false
    for (const task of this.tasks) {
      if (task.anchorAt <= now) continue
      task.anchorAt = now
      rewound = true
    }
    return rewound
  }

  /**
   * 处理一次到期的触发，按迟到时长决定运行还是记为错过。
   * @param task 到期任务
   * @param dueAt 触发点
   * @param now 检查时刻
   * @returns 处理完成的 Promise
   */
  private async handleDue(task: ScheduledTask, dueAt: number, now: number): Promise<void> {
    const run = await this.shouldRun(task, now - dueAt)
    // 等待目标检查期间，用户可能已经编辑或删除原任务。
    if (!this.tasks.includes(task)) return
    if (run) await this.run(task, dueAt)
    else this.record(task, { at: dueAt, status: 'missed' })
  }

  /**
   * 判断迟到的触发是否仍应运行。
   * @param task 到期任务
   * @param lateMs 迟到毫秒数
   * @returns 应运行时为 true
   */
  private async shouldRun(task: ScheduledTask, lateMs: number): Promise<boolean> {
    if (lateMs <= SCHEDULER_POWER_RUN_GRACE_MS) return true
    if (lateMs > SCHEDULER_RUN_GRACE_MS && !task.catchUp) return false
    if (task.plugin) return true
    // 目标无法解析时按电源指令处理，宁可错过也不能意外关闭设备。
    return !(await this.dependencies.isPowerTarget(task.target).catch(() => true))
  }

  /**
   * 运行任务目标并记录结果，失败时提示用户。
   * @param task 目标任务
   * @param scheduledAt 计划触发时刻，手动试运行时为请求时间
   * @returns 指令执行结果
   */
  private async run(task: ScheduledTask, scheduledAt: number): Promise<CommandExecutionResult> {
    const at = Date.now()
    if (this.running.has(task.id)) return { success: false, error: '任务仍在运行' }
    this.running.add(task.id)
    try {
      let unavailable = task.plugin && this.dependencies.pluginUnavailable(task.plugin)
      // 指令别名可能在保存后指向电源指令，执行 Cron 时按当前目标重新校验。
      if (!task.plugin && task.schedule.kind === 'cron') {
        if (await this.dependencies.isPowerTarget(task.target).catch(() => true)) {
          unavailable = '当前目标不可用于 Cron 定时执行'
        }
        if (!this.tasks.includes(task)) return { success: false, error: '任务已变更' }
      }
      if (unavailable) {
        task.enabled = false
        task.pausedReason = unavailable
      }
      const result = unavailable
        ? { success: false, error: unavailable }
        : await (
            task.plugin
              ? this.dependencies.executePlugin(task, scheduledAt)
              : this.dependencies.execute(task.target)
          ).catch(
            (error: unknown): CommandExecutionResult => ({
              success: false,
              error: error instanceof Error ? error.message : String(error)
            })
          )
      if (result === 'busy') return { success: false, error: '任务仍在运行' }
      if (result.success) {
        this.record(task, { at, status: 'success' })
      } else {
        const error = result.error || '指令启动失败'
        if (this.record(task, { at, status: 'failed', error })) {
          this.dependencies.notifyFailure(task, error)
        }
      }
      return result
    } finally {
      this.running.delete(task.id)
    }
  }

  /**
   * 记录触发结果；任务可能已在运行期间被编辑或删除，按标识写回当前记录。
   * @param task 本次执行的任务版本
   * @param lastRun 触发结果
   * @returns 原任务仍存在且已写入时为 true
   */
  private record(task: ScheduledTask, lastRun: ScheduledTaskLastRun): boolean {
    if (!this.tasks.includes(task)) return false
    task.lastRun = lastRun
    this.commit()
    return true
  }

  /**
   * 持久化当前任务、重新安排定时器并通知设置页。
   * @param tasks 待写入的任务列表，默认使用当前列表
   * @returns 无返回值
   */
  private commit(tasks = this.tasks): void {
    this.dependencies.write(structuredClone(tasks))
    this.tasks = tasks
    this.arm()
    this.dependencies.changed()
  }

  /**
   * 安排下一次检查；没有可运行任务时不保留定时器。
   * @param minDelay 最短等待毫秒数，用于启动延迟
   * @returns 无返回值
   */
  private arm(minDelay = 0): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.started || !this.tasks.some((task) => task.enabled)) return
    const now = Date.now()
    let delay = SCHEDULER_MAX_WAIT_MS
    for (const task of this.tasks) {
      if (!task.enabled) continue
      const anchorAt = this.triggerFloor(task, now)
      if (task.schedule.kind === 'cron' && task.schedule.endAt !== undefined) {
        delay = Math.min(delay, Math.max(0, task.schedule.endAt - now))
      }
      // 已到期的任务也要尽快检查，例如启动时错过的触发点。
      if (latestDueRun(task.schedule, anchorAt, now) !== null) delay = 0
      const next = nextRunAfter(task.schedule, anchorAt, now)
      if (next !== null) delay = Math.min(delay, next - now)
    }
    this.timer = setTimeout(() => this.check(), Math.max(delay, minDelay))
  }
}
