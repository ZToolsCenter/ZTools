import databaseAPI from '../../shared/database'

/**
 * 读取启动编排和历史记录共同使用的已安装插件列表。
 * @returns 已登记的插件，存储不可用时返回空列表。
 */
export function getPluginsFromDB(): any[] {
  try {
    const plugins = databaseAPI.dbGet('plugins')
    return plugins || []
  } catch (error) {
    console.error('[Commands] 从数据库获取插件列表失败:', error)
    return []
  }
}
