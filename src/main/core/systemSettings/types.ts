import type { ConfirmDialogOptions } from '../commandLauncher/types'

export interface SystemSetting {
  name: string
  uri: string
  /** 同一启动目标的首个目录入口，仅用于功能聚合。 */
  featureUri?: string
  category: string
  icon?: string
  keywords?: string[]
  confirmDialog?: ConfirmDialogOptions // 确认对话框配置
}
