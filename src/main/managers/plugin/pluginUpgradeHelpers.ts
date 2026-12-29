import type { PluginLastEnterState } from './types'

/**
 * 截取升级前的进入参数，供管理器恢复主视图或分离视图。
 * @param lastEnterState 管理器记录的最近一次进入状态。
 * @param getLaunchParam 当前插件的启动参数读取入口。
 * @returns 保存的功能代码、命令类型和启动参数。
 */
export function snapshotPluginUpgradeEntry(
  lastEnterState: PluginLastEnterState | undefined,
  getLaunchParam: () => any
): { featureCode: string; cmdType: string; param: any } {
  return {
    featureCode: lastEnterState?.featureCode || '',
    cmdType: lastEnterState?.cmdType || getLaunchParam()?.type || 'text',
    param: getLaunchParam() || {}
  }
}
