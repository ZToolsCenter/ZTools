import { ipcRenderer } from 'electron'

// 动作只来自弹窗中两个固定按钮，页面无需接触 Node 或 IPC 对象。
document.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof HTMLButtonElement)) return
  const action = target.dataset.dialogAction
  if (action === 'create' || action === 'cancel') {
    ipcRenderer.send('scheduled-task-request:choose', action)
  }
})

// Escape 与取消按钮共用同一个受限动作。
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  event.preventDefault()
  ipcRenderer.send('scheduled-task-request:choose', 'cancel')
})
