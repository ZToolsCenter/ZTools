import { expect, type ElectronApplication, type Page } from '@playwright/test'

/**
 * 等待指定正文出现在设置插件打开的独立对话框中。
 * @param app 使用隔离目录启动的 Electron 实例。
 * @param role 对话框的无障碍角色。
 * @param content 用来区分窗口并确认正文已渲染的文本。
 * @returns 可操作的原生子窗页面。
 * @throws 未找到符合条件的子窗时抛出断言错误。
 */
export async function waitForSettingDialog(
  app: ElectronApplication,
  role: 'dialog' | 'alertdialog',
  content: string
): Promise<Page> {
  let dialog: Page | undefined
  await expect
    .poll(
      async () => {
        // 设置对话框从 about:blank 创建，使用窗口名和角色定位独立页面。
        for (const page of app.windows()) {
          if (page.isClosed()) continue
          const matches = await page
            .evaluate(() => window.name.startsWith('ztools-setting-dialog-'))
            .catch(() => false)
          if (matches && (await page.getByRole(role).filter({ hasText: content }).isVisible())) {
            dialog = page
            return true
          }
        }
        return false
      },
      { message: `等待独立设置弹窗中的「${content}」`, timeout: 15_000 }
    )
    .toBe(true)
  return dialog!
}

/**
 * 向已聚焦的原生弹窗发送 Esc，并确认只有目标窗口关闭。
 * @param app 隔离的 Electron 测试实例。
 * @param page 当前应关闭的独立弹窗。
 * @returns 窗口关闭后结束的 Promise。
 * @throws 弹窗未获取焦点或未关闭时抛出断言错误。
 */
export async function dismissSettingDialog(app: ElectronApplication, page: Page): Promise<void> {
  const dialog = await app.browserWindow(page)
  await expect.poll(() => dialog.evaluate((win) => win.isFocused())).toBe(true)
  // keydown 会立即销毁子页面，由主进程连续派发按下和释放，避免在已关闭的页面等待 keyup。
  await app.evaluate((_, win) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  }, dialog)
  await expect.poll(() => page.isClosed()).toBe(true)
}

/**
 * 点击独立确认框的指定按钮并等待其窗口关闭。
 * @param app 使用隔离目录启动的 Electron 实例。
 * @param button 按钮显示的准确名称。
 * @param content 用来区分确认框的正文文本，缺省时使用按钮名称。
 * @returns 窗口关闭后结束的 Promise。
 * @throws 子窗或按钮不可用，或点击后子窗未关闭时抛出断言错误。
 */
export async function clickSettingConfirmation(
  app: ElectronApplication,
  button: string,
  content = button
): Promise<void> {
  // 以独立页面为目标执行真实点击，并核对关闭的是同一个窗口。
  const page = await waitForSettingDialog(app, 'alertdialog', content)
  await page.getByRole('alertdialog').getByRole('button', { name: button, exact: true }).click()
  await expect.poll(() => page.isClosed()).toBe(true)
}
