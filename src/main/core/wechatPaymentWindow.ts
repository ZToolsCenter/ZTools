import { nativeTheme, type BrowserWindow } from 'electron'
import type { PluginPaymentInfo } from '../../shared/pluginPayment'
import { createWeChatPaymentQR } from '../../shared/wechatPayment'
import {
  createPluginRequestWindow,
  escapeDialogHTML,
  renderPluginRequestDialog
} from '../api/plugin/pluginRequestDialog'
import windowManager from '../managers/windowManager'
import { getPreloadPath } from '../utils/appBundlePath'

/**
 * 在 ZTools 自己的窗口展示插件订单的微信二维码。
 * @param payload 服务端返回的付款码内容。
 * @param order 服务端确认的商品、收款方和订单金额。
 * @param anchor 发起支付的插件宿主窗口。
 * @returns 显示付款码的窗口。
 * @throws 订单金额或二维码内容不合法时抛出错误。
 */
export function showWeChatPaymentWindow(
  payload: string,
  order: Pick<PluginPaymentInfo, 'amountCents' | 'productName' | 'merchantName'>,
  anchor: BrowserWindow | null
): BrowserWindow {
  const { amountCents } = order
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error('微信支付金额无效')
  const image = createWeChatPaymentQR(payload)
  const amount = (amountCents / 100).toFixed(2)
  const description = escapeDialogHTML(
    [order.productName, order.merchantName].filter(Boolean).join(' · ')
  )
  const html = renderPluginRequestDialog(
    {
      marker: 'ztools-wechat-payment',
      testId: 'wechat-payment-window',
      title: '微信支付',
      subtitle: description,
      badge: 'payment',
      dataImages: true,
      styles: `
        .dialog-subtitle { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .payment { min-height: 100%; display: grid; place-content: center; justify-items: center; gap: 10px; padding-block: 8px; text-align: center; }
        .amount { font-family: var(--font-mono); font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
        .qr-frame { display: inline-flex; padding: 8px; border-radius: 10px; background: #ffffff; border: 1px solid var(--border); box-shadow: var(--card-shadow); }
        .qr-frame img { display: block; width: 176px; height: 176px; border-radius: 4px; image-rendering: pixelated; }
        .status { font-size: 12px; color: var(--text-secondary); }
      `,
      body: `<div class="payment"><p class="amount">¥${amount}</p>
        <div class="qr-frame"><img src="${image}" alt="微信支付二维码"></div>
        <p class="status" role="status">请用微信扫码，正在等待支付确认</p></div>`,
      footer:
        '<button type="button" class="btn btn-secondary" data-payment-close autofocus>关闭</button>'
    },
    nativeTheme.shouldUseDarkColors
  )

  // 与插件任务确认窗使用相同的宿主定位和模态窗口层级。
  const paymentWindow = createPluginRequestWindow({
    anchor,
    height: 424,
    modal: true,
    webPreferences: { sandbox: true, preload: getPreloadPath('wechat-payment.js') }
  })

  // 支付窗接管焦点期间，主窗口保持可见。关闭时释放抑制。
  void windowManager.withBlurHideSuppressed(
    () => new Promise<void>((resolve) => paymentWindow.once('closed', resolve))
  )
  const contents = paymentWindow.webContents
  contents.ipc.on('wechat-payment:close', (event) => {
    if (event.senderFrame === contents.mainFrame && !paymentWindow.isDestroyed()) {
      paymentWindow.destroy()
    }
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.once('render-process-gone', () => {
    if (!paymentWindow.isDestroyed()) paymentWindow.destroy()
  })
  paymentWindow.once('ready-to-show', () => {
    if (!paymentWindow.isDestroyed()) paymentWindow.show()
  })
  void paymentWindow
    .loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`)
    .catch(() => {
      if (paymentWindow.isDestroyed()) return
      console.warn('[微信支付] 支付窗口加载失败')
      paymentWindow.destroy()
    })
  return paymentWindow
}
