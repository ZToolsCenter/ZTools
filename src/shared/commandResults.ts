type ResultIdentity = {
  type?: string
  subType?: string
  path: string
  name: string
  featureCode?: string
  targetId?: string
}

/**
 * 使用执行目标而非展示名聚合插件、设置和应用，其余入口保留旧的名称语义。
 * @param item 指令或轻量候选的身份
 * @returns 当前搜索结果中的分组键
 */
function resultGroupKey(item: ResultIdentity): string {
  if (item.type === 'plugin') return JSON.stringify([item.path, item.featureCode])
  if (item.subType === 'system-setting') return `setting:${item.targetId ?? item.path}`
  // 仅 Windows 应用路径需要兼容斜杠方向及大小写差异。
  if (item.type === 'direct' && item.subType === 'app') {
    const path = item.path.replace(/\\/g, '/')
    const normalized = /^[a-z]:\//i.test(path) || path.startsWith('//') ? path.toLowerCase() : path
    return `app:${normalized}`
  }
  return JSON.stringify([item.path, item.name])
}

/**
 * 合并同一执行目标的完整搜索表示，保留已经排在最前的名称。
 * @param results 已排序结果
 * @returns 去重结果
 */
export function deduplicateResults<T extends ResultIdentity>(results: T[]): T[] {
  return deduplicateByTarget(results, (item) => item)
}

/**
 * 从已排序的轻量候选中选择每个功能的最佳表示。
 * @param results 已排序候选
 * @param identity 展开完整指令前读取轻量候选的身份
 * @returns 去重结果
 */
export function deduplicateByTarget<T>(results: T[], identity: (result: T) => ResultIdentity): T[] {
  const seen = new Set<string>()
  return results.filter((result) => {
    const key = resultGroupKey(identity(result))
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
