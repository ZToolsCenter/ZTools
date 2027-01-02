import { spawn } from 'child_process'
import { app, dialog, shell } from 'electron'
import { configureAppDataRoot } from './core/appData/configureAppDataRoot'
import { isWindows11 } from './utils/windowUtils'
import {
  checkRuntimeCompatibility,
  EXPECTED_ELECTRON_VERSION,
  FULL_INSTALL_RELEASE_URL
} from './runtimeCompatibility'

if (process.platform === 'win32') {
  app.setAppUserModelId('top.z-tools')
  // 避免 Chromium 内容在原生窗口出现之后单独缩放淡入，不改变系统动画设置。
  app.commandLine.appendSwitch('wm-window-animations-disabled')
}

if (process.platform === 'win32' && !isWindows11()) {
  // 保留旧系统的窗口高度修正；Win11 亚克力使用 Chromium 默认窗口行为。
  const disabledFeatures = app.commandLine.getSwitchValue('disable-features')
  app.commandLine.appendSwitch(
    'disable-features',
    disabledFeatures
      ? `${disabledFeatures},EnableTransparentHwndEnlargement`
      : 'EnableTransparentHwndEnlargement'
  )
}

// Linux/Wayland：改用 XWayland 后端。
// 原生 Wayland 下 setPosition / getCursorScreenPoint / alwaysOnTop 均为空操作，
// 且 globalShortcut 无法注册，启动器的定位与全局唤起键都会失效。
// Electron 38 起默认选择原生 Wayland，需要在实际启动参数上指定 X11。
// 设置 ZTOOLS_NATIVE_WAYLAND=1 可跳过（功能降级）。
const OZONE_X11_FLAG = '--ozone-platform=x11'
const REEXEC_MARKER_ENV = 'ZTOOLS_X11_REEXEC'

/**
 * 判断 Linux 的 Wayland 会话是否需要重新启动为 XWayland。
 * @returns 需要切换后端时返回 true。
 */
function needsX11Reexec(): boolean {
  if (process.platform !== 'linux') return false
  if (process.env.ZTOOLS_NATIVE_WAYLAND === '1') return false
  if (!process.env.WAYLAND_DISPLAY && process.env.XDG_SESSION_TYPE !== 'wayland') return false

  // Electron 38 以前默认走 X11，保留 Electron 原进程及 dev server 的连接。
  const ozoneHint = process.env.ELECTRON_OZONE_PLATFORM_HINT
  if (parseInt(process.versions.electron, 10) < 38 && (!ozoneHint || ozoneHint === 'x11')) {
    return false
  }

  // 尊重用户显式传入的后端参数。
  if (app.commandLine.hasSwitch('ozone-platform')) return false
  // --toggle 只做单实例转发，不创建窗口，无需 XWayland
  if (process.argv.includes('--toggle')) return false
  // 防止 re-exec 循环
  if (process.env[REEXEC_MARKER_ENV] === '1') return false

  return true
}

if (needsX11Reexec()) {
  console.log('[Bootstrap] 检测到 Wayland 会话，以 XWayland (--ozone-platform=x11) 重新启动')

  // 必须早于 requestSingleInstanceLock()，否则本进程先抢到锁会让新进程直接退出
  const child = spawn(process.execPath, [...process.argv.slice(1), OZONE_X11_FLAG], {
    detached: true,
    stdio: 'inherit',
    env: { ...process.env, [REEXEC_MARKER_ENV]: '1' }
  })
  child.unref()
  app.exit(0)
}

async function showBlockingRuntimePrompt(): Promise<void> {
  try {
    await app.whenReady()
    const result = await dialog.showMessageBox({
      type: 'warning',
      title: '需要更新',
      message: '当前版本需要升级后才能继续使用',
      detail:
        '基础组件已升级，当前版本无法直接完成更新。请安装最新完整版本，您的数据、设置和插件都会保留。',
      buttons: ['下载最新版本', '退出应用'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    })

    if (result.response === 0) await shell.openExternal(FULL_INSTALL_RELEASE_URL)
  } catch (error) {
    console.error('[Bootstrap] 显示 Electron 兼容性提示失败:', error)
  } finally {
    app.exit(0)
  }
}

/**
 * 配置数据目录、按该目录申请单实例锁，然后启动主程序。
 * @returns 无返回值。
 */
function startApplication(): void {
  let portableRoot: string | undefined
  try {
    // Electron 用 userData 标识单实例，必须先发布有效路径再申请锁。
    portableRoot = configureAppDataRoot()
  } catch (error) {
    console.error('[Bootstrap] 配置数据目录失败:', error)
    dialog.showErrorBox('无法启动 ZTools', error instanceof Error ? error.message : String(error))
    app.exit(1)
    return
  }

  if (!app.requestSingleInstanceLock()) {
    app.exit(0)
    return
  }

  // 保留发行包运行时检查，兼容性校验通过后才能打开数据库并加载主程序。
  const runtimeCompatibility = checkRuntimeCompatibility({
    platform: process.platform,
    isPackaged: app.isPackaged,
    runtimeElectronVersion: process.versions.electron
  })
  if (runtimeCompatibility.blocked) {
    console.error(
      `[Bootstrap] 阻止启动: ${runtimeCompatibility.reason}; target=${EXPECTED_ELECTRON_VERSION}`
    )
    void showBlockingRuntimePrompt()
    return
  }

  void import('./appMain')
    .then(async () => {
      const { default: floatingOverlayWindowManager } =
        await import('./core/floatingOverlayWindowManager')
      // Electron 确认退出时统一销毁浮层窗口池。
      app.once('will-quit', () => floatingOverlayWindowManager.cleanup())
    })
    .catch((error) => {
      console.error('[Bootstrap] 加载主程序失败:', error)
      // 目录可写后仍可能因数据库文件权限等问题启动失败，显示便携目录供排查。
      if (portableRoot) {
        const detail = error instanceof Error ? error.message : String(error)
        dialog.showErrorBox('无法启动 ZTools', `便携数据目录 ${portableRoot}\n${detail}`)
      }
      app.exit(1)
    })
}

startApplication()
