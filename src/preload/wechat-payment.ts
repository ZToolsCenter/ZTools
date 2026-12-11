import { ipcRenderer } from 'electron'

// 只接受付款窗的关闭按钮和 Escape。
document.addEventListener('click', (event) => {
  if (
    event.target instanceof HTMLButtonElement &&
    event.target.hasAttribute('data-payment-close')
  ) {
    ipcRenderer.send('wechat-payment:close')
  }
})

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  event.preventDefault()
  ipcRenderer.send('wechat-payment:close')
})
