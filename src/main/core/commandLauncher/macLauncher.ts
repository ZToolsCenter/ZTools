import { exec } from 'child_process'
import { showApplicationMessageBox } from '../applicationMessageBox'
import type { ConfirmDialogOptions } from './types'

/**
 * 在 macOS 上打开应用或协议目标。
 * @param appPath 要打开的路径或协议地址。
 * @param confirmDialog 启动前可选的确认文案与操作。
 * @returns 启动或取消后结束的 Promise。
 * @throws 打开目标失败时拒绝 Promise。
 */
export async function launchApp(
  appPath: string,
  confirmDialog?: ConfirmDialogOptions
): Promise<void> {
  // 仅在用户选择了有效的非取消按钮后继续启动。
  if (confirmDialog) {
    const cancelId = confirmDialog.cancelId ?? 0
    const { response } = await showApplicationMessageBox({ ...confirmDialog, cancelId })
    if (response < 0 || response === cancelId) {
      console.log('[Launcher] 用户取消了操作')
      return
    }
  }

  // TODO: 考虑改用 shell.openPath() 以保持与 Windows 实现一致，需要 Mac 环境测试
  return new Promise((resolve, reject) => {
    exec(`open "${appPath}"`, (error) => {
      if (error) {
        console.error('[Launcher] 启动应用失败:', error)
        reject(error)
      } else {
        console.log(`[Launcher] 成功启动应用: ${appPath}`)
        resolve()
      }
    })
  })
}
