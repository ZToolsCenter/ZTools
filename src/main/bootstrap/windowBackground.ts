import { platform } from '@electron-toolkit/utils'
import { app, BrowserWindow, ipcMain, session, type WebContents } from 'electron'
import path from 'path'
import { normalizeWindowBackground, type WindowBackground } from '@shared/windowBackground'
import databaseAPI from '../api/shared/database'
import detachedWindowManager from '../core/detachedWindowManager'
import { BUNDLED_INTERNAL_PLUGIN_NAMES, getInternalPluginPath } from '../core/internalPlugins'
import pluginManager from '../managers/pluginManager'
import { getTrustedHostWebContents } from '../utils/windowMaterial'

// Linux 使用透明窗口承载明暗叠色，因此与 macOS/Windows 一样支持窗口背景设置。
const supportsWindowBackground = platform.isMacOS || platform.isWindows || platform.isLinux
let activeWindowBackground: Partial<WindowBackground> | null = null
let windowBackgroundPreviewOwner: WebContents | undefined

/**
 * 读取宿主窗口使用的设备背景色覆盖值。
 * @returns 当前设备已设置的明暗背景色
 */
function readWindowBackground(): Partial<WindowBackground> {
  return clampLinuxBackgroundAlpha(
    normalizeWindowBackground(databaseAPI.dbGet('settings-general')?.macWindowBackground)
  )
}

/**
 * 获取宿主窗口当前显示的背景覆盖值，优先使用仍在进行的预览。
 * @returns 当前显示的明暗背景色覆盖值。
 */
export function getCurrentWindowBackground(): Partial<WindowBackground> {
  return activeWindowBackground ?? readWindowBackground()
}

/**
 * 将背景叠加色发送给宿主窗口和随包内置插件视图。
 * @param background 当前需要显示的明暗背景色覆盖值
 * @returns 无返回值
 */
function broadcastWindowBackground(background: Partial<WindowBackground>): void {
  // 先收集默认会话的宿主页面，再合并有资格接收背景的插件视图。
  const recipients = new Set(getTrustedHostWebContents())

  // 按加载器使用的随包路径识别内置插件，避免同名插件接收宿主背景。
  const bundledPaths = new Set<string>()
  for (const name of BUNDLED_INTERNAL_PLUGIN_NAMES) {
    const pluginPath = getInternalPluginPath(name)
    bundledPaths.add(app.isPackaged ? pluginPath : path.join(pluginPath, 'public'))
  }
  for (const plugin of pluginManager.getAllPluginViews()) {
    if (bundledPaths.has(plugin.path)) recipients.add(plugin.view.webContents)
  }
  for (const detached of detachedWindowManager.getAllWindows()) {
    if (bundledPaths.has(detached.pluginPath)) recipients.add(detached.view.webContents)
  }

  // 分离期间同一视图可能出现在两处，只向仍然存活的接收方发送一次。
  for (const contents of recipients) {
    if (contents && !contents.isDestroyed()) contents.send('update-window-background', background)
  }
}

/**
 * 将 Linux 叠色的 Alpha 下限裁剪到 30%，与设置页 30–100% 的可调范围保持一致。
 * @param background 已规范化的明暗叠色
 * @returns 裁剪后的明暗叠色；非 Linux 平台原样返回
 */
function clampLinuxBackgroundAlpha(
  background: Partial<WindowBackground>
): Partial<WindowBackground> {
  // 仅 Linux 的透明窗口用叠色 Alpha 表达不透明度，其它平台由原生材质或整窗透明度负责。
  if (!platform.isLinux) return background

  /**
   * 将单个色值的 Alpha 抬到 30% 下限。
   * @param value 八位十六进制 RGBA 色值
   * @returns 不低于 30% Alpha 的色值
   */
  const clamp = (value: string): string =>
    Number.parseInt(value.slice(7), 16) >= 0x4d ? value : value.slice(0, 7) + '4d'

  return {
    ...(background.light && { light: clamp(background.light) }),
    ...(background.dark && { dark: clamp(background.dark) })
  }
}

/**
 * 清除当前背景预览并解除预览来源的生命周期监听。
 * @returns 无返回值。
 */
function clearWindowBackgroundPreview(): void {
  // 预览结束或更换来源后，旧页面的退出不能影响后续预览。
  windowBackgroundPreviewOwner?.removeListener('destroyed', restoreSavedWindowBackground)
  windowBackgroundPreviewOwner?.removeListener('render-process-gone', restoreSavedWindowBackground)
  windowBackgroundPreviewOwner = undefined
  activeWindowBackground = null
}

/**
 * 在预览页面关闭或进程退出时恢复当前设备已保存的背景。
 * @returns 无返回值。
 */
function restoreSavedWindowBackground(): void {
  // 先结束预览，确保后续读取与广播都使用持久化的颜色。
  clearWindowBackgroundPreview()
  broadcastWindowBackground(readWindowBackground())
}

/**
 * 预览、保存或重置指定主题的背景叠加色。
 * @param mode 要更新的主题
 * @param color 新 RGBA 色值，null 在预览时恢复保存值，在保存时移除覆盖值
 * @param preview 是否仅更新窗口预览
 * @param sender 发起预览的页面，关闭或进程退出时自动清理预览
 * @returns 无返回值
 * @throws 保存设备设置失败时抛出错误
 */
export function updateWindowBackground(
  mode: keyof WindowBackground,
  color: string | null,
  preview: boolean,
  sender?: WebContents
): void {
  if (!supportsWindowBackground || (mode !== 'light' && mode !== 'dark')) return

  // 继续读写已有的设备字段，只覆盖正在编辑的主题。
  const settings = databaseAPI.dbGet('settings-general') ?? {}
  const saved = clampLinuxBackgroundAlpha(normalizeWindowBackground(settings.macWindowBackground))
  const background = clampLinuxBackgroundAlpha(
    normalizeWindowBackground({ ...saved, [mode]: color })
  )

  // 记录当前预览，期间新打开的宿主也能使用同一组颜色。
  if (preview) {
    clearWindowBackgroundPreview()
    if (color !== null) {
      activeWindowBackground = background
      windowBackgroundPreviewOwner = sender
      sender?.once('destroyed', restoreSavedWindowBackground)
      sender?.once('render-process-gone', restoreSavedWindowBackground)
    }
    broadcastWindowBackground(activeWindowBackground ?? saved)
    return
  }

  // 保存成功时由设备变更监听发布持久化值，失败时恢复保存前的颜色。
  let saveFailed = false
  try {
    const result = databaseAPI.dbPut('settings-general', {
      ...settings,
      macWindowBackground: background
    })
    if (!result?.ok) {
      throw new Error(result?.message || result?.error || '窗口背景色保存失败')
    }
  } catch (error) {
    saveFailed = true
    throw error
  } finally {
    // 无论写入如何结束，都先解除预览，再按需通知窗口回滚。
    clearWindowBackgroundPreview()
    if (saveFailed) broadcastWindowBackground(saved)
  }
}

/**
 * 在设备设置变更时向现有宿主和内置插件同步当前背景。
 * @returns 无返回值。
 */
export function publishCurrentWindowBackground(): void {
  if (supportsWindowBackground) broadcastWindowBackground(getCurrentWindowBackground())
}

/**
 * 注册宿主页面读取背景的 IPC 通道。
 * @returns 无返回值。
 */
export function registerWindowBackgroundIpc(): void {
  // 只有支持宿主背景的平台需要提供读取入口。
  if (!supportsWindowBackground) return

  ipcMain.handle(
    'get-window-background',
    /**
     * 返回宿主渲染窗口当前使用的背景覆盖值。
     * @param event 请求背景值的 IPC 事件。
     * @returns 宿主的当前背景值，非宿主调用时返回空对象。
     */
    ({ sender }) => {
      // 插件视图通过带权限校验的内部通道读取背景。
      if (
        BrowserWindow.fromWebContents(sender)?.webContents !== sender ||
        sender.session !== session.defaultSession
      ) {
        return {}
      }
      return getCurrentWindowBackground()
    }
  )
}
