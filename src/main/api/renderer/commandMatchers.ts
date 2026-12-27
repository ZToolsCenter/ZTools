/**
 * 指令匹配纯函数
 * 提取自 commands.ts 中的匹配逻辑，便于单元测试
 */

function isDirectApp(item: any, type: string): boolean {
  return item?.type === 'direct' || (item?.type === 'app' && type === 'app')
}

/**
 * 在列表中查找匹配项的索引
 * 插件类型优先按 pluginName（唯一，开发版含 __dev 后缀）匹配；
 * direct/app 优先匹配 path + name，name 缺失时降级为仅匹配 path；
 * 其它非插件类型沿用原有 path/name 逻辑。
 * @param list 待匹配列表。
 * @param appPath 目标路径。
 * @param type 目标类型。
 * @param featureCode 可选功能代码。
 * @param name 指令名或插件身份。
 * @param consumed 排序已占用的提交下标。
 * @returns 首个未占用的匹配位置，未找到时返回 -1。
 */
export function findCommandIndex(
  list: any[],
  appPath: string,
  type: string,
  featureCode?: string,
  name?: string,
  consumed?: ReadonlySet<number>
): number {
  return list.findIndex((item, index) => {
    // 一个提交位置只能填充一个旧槽位。
    if (!item || consumed?.has(index)) return false
    if (item.type === 'plugin' && type === 'plugin') {
      if (item.featureCode !== featureCode) {
        return false
      }
      if (name && item.pluginName) {
        return item.pluginName === name
      }
      return item.path === appPath
    }

    if (isDirectApp(item, type)) {
      if (name) {
        return item.path === appPath && item.name === name
      }
      return item.path === appPath
    }

    if (name) {
      return item.path === appPath && item.name === name
    }
    return item.path === appPath
  })
}

/**
 * 过滤掉匹配项（用于 removeFromHistory / unpinApp）
 * 插件类型优先按 pluginName 匹配；direct/app 匹配 path + name。
 * @param list 原始列表。
 * @param appPath 目标路径。
 * @param featureCode 可选功能代码。
 * @param name 指令名或插件身份。
 * @returns 排除目标和损坏空槽后的列表。
 */
export function filterOutCommand(
  list: any[],
  appPath: string,
  featureCode?: string,
  name?: string
): any[] {
  return list.filter((item) => {
    // 旧排序可能留下空槽，不能阻止有效项删除。
    if (!item) return process.platform !== 'win32'
    if (item.type === 'plugin' && featureCode !== undefined) {
      if (item.featureCode !== featureCode) {
        return true
      }
      if (name && item.pluginName) {
        return item.pluginName !== name
      }
      return item.path !== appPath
    }

    if (isDirectApp(item, item?.type)) {
      if (name) {
        return !(item.path === appPath && item.name === name)
      }
      return item.path !== appPath
    }

    if (name) {
      return !(item.path === appPath && item.name === name)
    }
    return item.path !== appPath
  })
}

/**
 * 检查列表中是否已存在匹配项（用于 pinApp）
 * 插件类型优先按 pluginName 匹配；direct/app 匹配 path + name。
 * @param list 原始列表。
 * @param appPath 目标路径。
 * @param featureCode 可选功能代码。
 * @param name 指令名或插件身份。
 * @returns 是否已经固定。
 */
export function hasCommand(
  list: any[],
  appPath: string,
  featureCode?: string,
  name?: string
): boolean {
  return list.some((item) => {
    // 损坏空槽不参与重复判断。
    if (!item) return false
    if (item.type === 'plugin' && featureCode !== undefined) {
      if (item.featureCode !== featureCode) {
        return false
      }
      if (name && item.pluginName) {
        return item.pluginName === name
      }
      return item.path === appPath
    }

    if (isDirectApp(item, item?.type)) {
      if (name) {
        return item.path === appPath && item.name === name
      }
      return item.path === appPath
    }

    if (name) {
      return item.path === appPath && item.name === name
    }
    return item.path === appPath
  })
}
