import qrcode from 'qrcode-generator'

export type WeChatPaymentKind = 'zcoin' | 'support'

export interface WeChatCashOrder {
  id: string
  amount: string
  zCoinAmount?: number
  status: 'pending' | 'credited' | 'amount_mismatch' | 'failed' | 'expired'
  paymentQrCode?: string
  paymentUrl?: string
  expiresAt: number
}

/**
 * 将支付网关返回的付款内容编码成本机生成的二维码图片。
 * @param payload 微信原生付款链接或七相的 HTTPS 付款链接。
 * @returns 可直接显示的二维码图片 data URL。
 * @throws 二维码内容缺失、无效或过长时抛出错误。
 */
export function createWeChatPaymentQR(payload: string): string {
  if (!payload || payload.length > 2048) throw new Error('微信支付二维码暂不可用')

  // 只接受已知支付格式，二维码始终使用服务端返回的原始字符串。
  const url = new URL(payload)
  const trustedHost = ['payqixiang.cn', 'qixiangpay.cn'].some(
    (domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`)
  )
  const trustedGateway = url.protocol === 'https:' && trustedHost && !url.port
  const nativeWeChat =
    url.protocol === 'weixin:' &&
    url.host === 'wxpay' &&
    url.pathname === '/bizpayurl' &&
    !!url.searchParams.get('pr')
  if ((!trustedGateway && !nativeWeChat) || url.username || url.password) {
    throw new Error('微信支付二维码无效')
  }

  const qr = qrcode(0, 'M')
  qr.addData(payload)
  qr.make()
  return qr.createDataURL(6, 24)
}
