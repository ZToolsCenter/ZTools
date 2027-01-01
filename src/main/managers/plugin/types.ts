import type { WebContentsView } from 'electron'
import type { PluginEnterPayload } from '../../../shared/pluginLaunch'
import type { PluginViewReadiness } from '../../core/pluginViewReadiness'

export interface PluginViewInfo {
  path: string
  name: string
  view: WebContentsView
  loading: PluginViewReadiness
  cmdName?: string
  height?: number
  subInputPlaceholder?: string
  subInputValue?: string
  subInputVisible?: boolean
  logo?: string
  isDevelopment?: boolean
  backgroundRunning?: boolean // 后台是否保持不节流
  single?: boolean // 默认单例，false 时允许多开
  idleClose?: { since: number; timer?: NodeJS.Timeout }
}

export interface PluginLaunchRequest {
  id: number
  pluginPath: string
  featureCode: string
  payload: PluginEnterPayload
}

export interface PluginLastEnterState {
  featureCode: string
  cmdType: string
  payload: string | undefined
}
