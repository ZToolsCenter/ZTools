/**
 * 保存最近一次回调参数，供插件界面展示后台执行结果。
 * @param {object} trigger 宿主投递的触发信息。
 * @returns {void} 无返回值。
 */
function showLastScheduledTrigger(trigger) {
  // 插件冷启动执行时也能记录，之后打开页面仍可查看。
  localStorage.setItem('last-scheduled-trigger', JSON.stringify(trigger, null, 2))
  window.dispatchEvent(new Event('scheduled-task-received'))
}

window.ztools.scheduledTasks.on(showLastScheduledTrigger)
