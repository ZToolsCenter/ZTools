import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import type { WindowBackground } from '@shared/windowBackground'
import type { PluginManager } from '../../../managers/pluginManager'

export interface WindowBackgroundHost {
  getCurrentWindowBackground(): Partial<WindowBackground>
  updateWindowBackground(
    mode: keyof WindowBackground,
    color: string | null,
    preview: boolean,
    sender: WebContents
  ): void
}

export interface InternalRegistrarContext {
  handleProtectedInternal(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: any[]) => any,
    policy?: 'granted' | 'bundled-setting'
  ): void
  getMainWindow(): BrowserWindow | null
  getPluginManager(): PluginManager | null
  getWindowBackgroundHost(): WindowBackgroundHost
}
