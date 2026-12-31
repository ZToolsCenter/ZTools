import { shell, type WebContents } from 'electron'
import type { SettingDialogWindow } from './settingDialogWindow'

/**
 * 判断地址是否使用 HTTP 或 HTTPS。
 * @param url 待检查的导航地址。
 * @returns 地址使用 HTTP 或 HTTPS 时返回 true。
 */
function isHttpUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://')
}

/**
 * 判断两个 HTTP 页面是否同源。
 * @param currentUrl 插件页面当前地址。
 * @param targetUrl 插件试图导航到的地址。
 * @returns 两个有效 HTTP 地址同源时返回 true。
 */
function isSameHttpOrigin(currentUrl: string, targetUrl: string): boolean {
  if (!isHttpUrl(currentUrl) || !isHttpUrl(targetUrl)) return false

  // 无法解析的地址不应被视为插件内部导航。
  try {
    return new URL(currentUrl).origin === new URL(targetUrl).origin
  } catch {
    return false
  }
}

/**
 * 为插件视图注册外部链接拦截器，并保留插件内的同源导航。
 * @param webContents 主窗口或分离窗口中的插件页面。
 * @param dialogs 仅为真实内置设置主视图注册的模态窗口管理器。
 * @returns 无返回值。
 */
export function registerExternalLinkInterceptor(
  webContents: WebContents,
  dialogs?: SettingDialogWindow
): void {
  // 保留开发服务器热更新等同源导航，跨源 HTTP 链接交给默认浏览器。
  webContents.on('will-navigate', (event, url) => {
    const currentUrl = webContents.getURL()
    if (isHttpUrl(url) && !isSameHttpOrigin(currentUrl, url)) {
      event.preventDefault()
      console.log('[Plugin] 拦截跨源页面跳转，使用默认浏览器打开:', {
        from: currentUrl,
        to: url
      })
      shell.openExternal(url)
    }
  })

  // 拦截 target="_blank" 或 window.open 打开的链接，避免创建额外的插件窗口。
  webContents.setWindowOpenHandler((details) => {
    // 保留名称的非法请求直接拒绝，不能退化为在系统浏览器打开任意地址。
    if (dialogs && details.frameName.startsWith('ztools-setting-dialog-')) {
      return dialogs.open(details)
    }
    const { url } = details
    if (isHttpUrl(url)) {
      console.log('[Plugin] 拦截新窗口打开，使用默认浏览器打开:', url)
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })
}
