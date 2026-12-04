const api = window.ztools?.scheduledTasks
const form = document.querySelector('#create-form')
const listButton = document.querySelector('#list-button')
const taskList = document.querySelector('#tasks')
const emptyState = document.querySelector('#empty-state')
const status = document.querySelector('#status')
const response = document.querySelector('#response')
const { kind, expression, minutes } = form.elements

/**
 * 将任务时间戳格式化为系统本地时间。
 * @param {number} at 任务时间戳。
 * @returns {string} 可读时间。
 */
function formatTime(at) {
  return new Date(at).toLocaleString('zh-CN')
}

/**
 * 渲染列表接口返回的任务和对应的删除按钮。
 * @param {Array<object>} tasks 当前插件拥有的任务。
 * @returns {void} 无返回值。
 */
function renderTasks(tasks) {
  emptyState.hidden = tasks.length > 0
  // 使用文本节点呈现任务和 API 返回的说明。
  taskList.replaceChildren(
    ...tasks.map((task) => {
      const row = document.createElement('li')
      const details = document.createElement('div')
      const title = document.createElement('strong')
      title.textContent = task.title
      const rule = document.createElement('span')
      const schedule = task.schedule
      rule.textContent =
        schedule.kind === 'cron'
          ? `Cron ${schedule.expression}`
          : `一次 · ${formatTime(schedule.at)}`
      const info = document.createElement('span')
      const next = task.nextRunAt ? `下次 ${formatTime(task.nextRunAt)}` : '暂无下次执行'
      const runStatuses = { success: '成功', failed: '失败', missed: '已错过' }
      const last = task.lastRun
      info.textContent = last
        ? `${next} · 上次 ${formatTime(last.at)} ${runStatuses[last.status]}`
        : next
      const code = document.createElement('span')
      code.textContent = task.code
      details.append(title, rule, info, code)

      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = '删除任务'
      remove.setAttribute('aria-label', `删除任务 ${task.title}`)
      remove.addEventListener('click', () => run('remove', () => api.remove(task.code)))
      row.append(details, remove)
      return row
    })
  )
}

/**
 * 执行一项 API 操作、展示实际返回值，并在写入成功后更新列表。
 * @param {string} operation 调用的方法名。
 * @param {() => Promise<unknown>} invoke 插件 API 调用。
 * @returns {Promise<void>} 操作完成后结束的 Promise。
 */
async function run(operation, invoke) {
  // 等待宿主确认期间禁用操作，避免重复发起请求。
  const buttons = [...document.querySelectorAll('button')]
  buttons.forEach((button) => (button.disabled = true))
  status.textContent =
    operation === 'create' ? '等待宿主确认创建任务…' : `scheduledTasks.${operation} 请求中…`
  response.textContent = ''
  try {
    const result = await invoke()
    response.textContent = JSON.stringify(result, null, 2)
    status.textContent = `scheduledTasks.${operation}`
    if (operation === 'list') renderTasks(result)
    else if (result.success) renderTasks(await api.list())
  } catch (error) {
    status.textContent = `scheduledTasks.${operation} 执行失败`
    response.textContent = error.message
  } finally {
    buttons.forEach((button) => (button.disabled = false))
  }
}

kind.addEventListener('change', () => {
  const useCron = kind.value === 'cron'
  document.querySelector('#cron-field').hidden = !useCron
  document.querySelector('#once-field').hidden = useCron
  expression.disabled = !useCron
  minutes.disabled = useCron
})

form.addEventListener('submit', (event) => {
  event.preventDefault()
  const fields = new FormData(form)
  const title = String(fields.get('title')).trim()
  const code = String(fields.get('code')).trim() || `test-${crypto.randomUUID()}`
  const schedule =
    kind.value === 'cron'
      ? { kind: 'cron', expression: expression.value.trim() }
      : { kind: 'once', at: Date.now() + minutes.valueAsNumber * 60_000 }
  void run('create', () => api.create({ title, code, schedule }))
})

/**
 * 展示 preload 最近收到的任务触发信息。
 * @returns {void} 无返回值。
 */
function renderLastScheduledTrigger() {
  document.querySelector('#last-trigger').textContent =
    localStorage.getItem('last-scheduled-trigger') || '暂无触发记录'
}

window.addEventListener('scheduled-task-received', renderLastScheduledTrigger)
renderLastScheduledTrigger()

listButton.addEventListener('click', () => run('list', () => api.list()))
if (api) {
  void run('list', () => api.list())
} else {
  status.textContent = '当前 ZTools 未提供插件定时任务 API。'
  document.querySelectorAll('button').forEach((button) => (button.disabled = true))
}
