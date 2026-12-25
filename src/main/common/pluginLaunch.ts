/** 主进程通过统一指令入口启动应用或插件时使用的参数。 */
export interface PluginLaunchOptions {
  path: string
  type?: 'direct' | 'plugin'
  featureCode?: string
  param?: any
  name?: string
  cmdType?: string
}
