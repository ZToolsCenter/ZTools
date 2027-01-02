import { ipcRenderer } from 'electron'

const DIALOG_RESOLVE_CHANNEL = 'internal-api-request-dialog:resolve'

/**
 * 同步待审通道的勾选状态，并将用户选择发回主进程。
 * @returns 无返回值。
 */
function bindDialogActions(): void {
  const approveButton = document.querySelector<HTMLButtonElement>('[data-testid="popup-approve"]')
  if (!approveButton) return
  const checkboxes = Array.from(
    document.querySelectorAll<HTMLInputElement>('.api-chip input[type="checkbox"]')
  )

  /**
   * 更新批准按钮上的勾选数量，并阻止空选提交。
   * @returns 无返回值。
   */
  const refreshApproveState = (): void => {
    const count = checkboxes.filter((box) => box.checked).length
    approveButton.textContent = count > 0 ? `批准所选（${count}）` : '批准所选'
    approveButton.disabled = count === 0
  }

  // 默认勾选的通道需要在首次显示及合并刷新后同步到按钮。
  checkboxes.forEach((box) => box.addEventListener('change', refreshApproveState))
  refreshApproveState()

  approveButton.addEventListener('click', () => {
    const apis = checkboxes.filter((box) => box.checked).map((box) => box.value)
    if (apis.length > 0) ipcRenderer.send(DIALOG_RESOLVE_CHANNEL, { action: 'approve', apis })
  })
  document.querySelector('[data-testid="popup-reject"]')?.addEventListener('click', () => {
    ipcRenderer.send(DIALOG_RESOLVE_CHANNEL, { action: 'reject' })
  })
  document.querySelector('[data-testid="popup-later"]')?.addEventListener('click', () => {
    ipcRenderer.send(DIALOG_RESOLVE_CHANNEL, { action: 'later' })
  })
  // 顶角关闭按钮与「稍后处理」共用同一动作，保留待审申请。
  document.querySelector('[data-dialog-close]')?.addEventListener('click', () => {
    ipcRenderer.send(DIALOG_RESOLVE_CHANNEL, { action: 'later' })
  })

  // Escape 与「稍后处理」共用动作，保留待审申请。
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    ipcRenderer.send(DIALOG_RESOLVE_CHANNEL, { action: 'later' })
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindDialogActions, { once: true })
} else {
  bindDialogActions()
}
