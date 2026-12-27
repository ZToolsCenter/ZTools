import { is } from '@electron-toolkit/utils'
import { normalizePrimaryColor } from '@shared/theme'
import { execFile } from 'child_process'
import { app, BrowserWindow, ipcMain, screen, shell, systemPreferences } from 'electron'
import { getPreloadPath, getRendererPath } from '../utils/appBundlePath'
import { getHostWindowMaterial } from '../utils/windowMaterial'
import lmdbInstance from './lmdb/lmdbInstance'

const APP_BUNDLE_ID = 'top.z-tools'
let permissionWindow: BrowserWindow | null = null

export function isAccessibilityPermissionWindowActive(): boolean {
  return Boolean(permissionWindow && !permissionWindow.isDestroyed())
}

export function focusAccessibilityPermissionWindow(): boolean {
  if (!permissionWindow || permissionWindow.isDestroyed()) return false

  permissionWindow.show()
  permissionWindow.focus()
  return true
}

/**
 * 确保 macOS 辅助功能权限已授予，E2E 模式下跳过系统权限交互。
 *
 * @returns 权限满足或测试模式跳过后结束的 Promise。
 */
export async function ensureMacAccessibilityPermission(): Promise<void> {
  if (
    process.env.ZTOOLS_E2E === '1' ||
    process.platform !== 'darwin' ||
    systemPreferences.isTrustedAccessibilityClient(false)
  ) {
    return
  }

  await showAccessibilityPermissionWindow()
}

/**
 * 加载迁移前的引导页，仅传递窗口材质和校验通过的主题色。
 * @param window 已完成原生材质初始化的引导窗口。
 * @param page 随应用提供的引导页文件名。
 * @returns 无返回值。
 */
export function loadBootstrapWindow(
  window: BrowserWindow,
  page: 'accessibility-permission.html' | 'legacy-import.html'
): void {
  // 材质由当前窗口决定，首次运行没有设置时也要保留。背景色由 wireHosts 提前注册的只读通道提供。
  const query: Record<string, string> = { material: getHostWindowMaterial(window) }
  try {
    // 迁移前的设置可能损坏，避免超长颜色字符串使引导页 URL 超出 Chromium 限制。
    const settings = lmdbInstance.get('ZTOOLS/settings-general')?.data
    const primaryColor = normalizePrimaryColor(settings?.primaryColor)
    if (primaryColor === 'custom') {
      const customColor = settings.customColor
      if (typeof customColor === 'string' && /^#[\da-f]{6}$/i.test(customColor)) {
        query.primaryColor = primaryColor
        query.customColor = customColor
      }
    } else if (primaryColor === settings?.primaryColor) {
      query.primaryColor = primaryColor
    }
  } catch {
    // 迁移前存储可能不可读，页面继续使用默认主题色。
  }

  // 两种加载方式均编码自定义色中的 #，避免被解析成 URL 片段。
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    window.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/${page}?${new URLSearchParams(query)}`)
  } else {
    window.loadFile(getRendererPath(page), { query })
  }
}

/**
 * 展示辅助功能授权引导并等待权限检查结束。
 * @returns 授权流程结束后完成的 Promise。
 * @throws 创建窗口失败时抛出 Electron 错误。
 */
function showAccessibilityPermissionWindow(): Promise<void> {
  const width = 500
  const height = 360
  const { workArea } = screen.getPrimaryDisplay()
  const x = Math.round(workArea.x + (workArea.width - width) / 2)
  const y = Math.round(workArea.y + (workArea.height - height) / 2)

  const window = new BrowserWindow({
    width,
    height,
    x,
    y,
    show: false,
    frame: false,
    transparent: true,
    vibrancy: 'fullscreen-ui',
    resizable: false,
    maximizable: false,
    minimizable: false,
    closable: false,
    alwaysOnTop: true,
    hasShadow: true,
    type: 'panel',
    webPreferences: {
      preload: getPreloadPath(),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  permissionWindow = window

  loadBootstrapWindow(window, 'accessibility-permission.html')

  window.once('ready-to-show', () => {
    window.show()
    window.focus()
  })

  return new Promise((resolve) => {
    let settled = false
    let resettingPermission = false

    const cleanup = (): void => {
      clearInterval(permissionPoller)
      ipcMain.removeListener('accessibility-permission:open-settings', handleOpenSettings)
      ipcMain.removeListener('accessibility-permission:reset', handleReset)
      ipcMain.removeListener('accessibility-permission:quit', handleQuit)
    }

    const finishWhenGranted = (): void => {
      if (
        settled ||
        resettingPermission ||
        !systemPreferences.isTrustedAccessibilityClient(false)
      ) {
        return
      }
      settled = true
      cleanup()
      window.webContents.send('accessibility-permission:granted')
      setTimeout(() => {
        permissionWindow = null
        if (!window.isDestroyed()) window.destroy()
        resolve()
      }, 250)
    }

    const isPermissionWindowSender = (event: Electron.IpcMainEvent): boolean =>
      event.sender === window.webContents

    const handleOpenSettings = (event: Electron.IpcMainEvent): void => {
      if (!isPermissionWindowSender(event)) return

      // 先触发系统授权请求，确保 ZTools 出现在辅助功能应用列表中。
      systemPreferences.isTrustedAccessibilityClient(true)
      window.setAlwaysOnTop(false)
      void shell
        .openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        )
        .catch((error) => console.error('[Main] 打开辅助功能设置失败:', error))
      finishWhenGranted()
    }

    const handleReset = (event: Electron.IpcMainEvent): void => {
      if (!isPermissionWindowSender(event) || resettingPermission) return

      if (!app.isPackaged) {
        window.webContents.send('accessibility-permission:reset-result', {
          success: false,
          error: '开发模式下不执行权限重置，请使用打包版本测试'
        })
        return
      }

      resettingPermission = true
      execFile(
        '/usr/bin/tccutil',
        ['reset', 'Accessibility', APP_BUNDLE_ID],
        (error, _stdout, stderr) => {
          if (error) {
            resettingPermission = false
            console.error('[Main] 重置辅助功能权限失败:', stderr.trim() || error)
            if (!window.isDestroyed()) {
              window.webContents.send('accessibility-permission:reset-result', {
                success: false,
                error: '权限重置失败，请在系统设置中手动删除 ZTools'
              })
            }
            return
          }

          settled = true
          cleanup()
          if (!window.isDestroyed()) {
            window.webContents.send('accessibility-permission:reset-result', { success: true })
          }
          setTimeout(() => {
            app.relaunch()
            app.exit(0)
          }, 1000)
        }
      )
    }

    const handleQuit = (event: Electron.IpcMainEvent): void => {
      if (!isPermissionWindowSender(event)) return
      settled = true
      cleanup()
      app.exit(0)
    }

    const permissionPoller = setInterval(finishWhenGranted, 1000)
    ipcMain.on('accessibility-permission:open-settings', handleOpenSettings)
    ipcMain.on('accessibility-permission:reset', handleReset)
    ipcMain.on('accessibility-permission:quit', handleQuit)
  })
}
