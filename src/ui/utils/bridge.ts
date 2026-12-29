/**
 * 按优先级收集当前运行环境可用的 ZTools 桥接候选对象。
 * 内置插件上下文优先返回 `window.ztools.internal`，其次回退到主渲染进程的 `window.ztools`。
 *
 * @returns 按优先级排列的非空桥接候选对象列表。
 */
export function getZToolsBridgeCandidates(): unknown[] {
  // 非浏览器环境（如 SSR 或纯 Node 单测）直接返回空列表。
  if (typeof window === 'undefined') return []
  const ztools = (window as unknown as { ztools?: { internal?: unknown } }).ztools
  if (!ztools || typeof ztools !== 'object') return []

  const candidates: unknown[] = []
  if (ztools.internal && typeof ztools.internal === 'object') {
    candidates.push(ztools.internal)
  }
  candidates.push(ztools)
  return candidates
}

/**
 * 按类型守卫从 `window.ztools.internal` 或 `window.ztools` 中解析满足协议的桥接对象。
 *
 * @param predicate 校验候选对象是否实现目标桥接协议的类型守卫函数。
 * @returns 首个通过校验的桥接对象；未注入或均不满足时返回 undefined。
 */
export function resolveZToolsBridge<T>(
  predicate: (candidate: unknown) => candidate is T
): T | undefined {
  // 按 internal -> 顶层顺序依次探测，命中即返回。
  for (const candidate of getZToolsBridgeCandidates()) {
    if (predicate(candidate)) {
      return candidate
    }
  }
  return undefined
}

/**
 * 从 `window.ztools.internal` 或 `window.ztools` 中解析指定名称的可调用桥接方法。
 *
 * @param methodName 目标桥接方法名。
 * @returns 解析到的函数引用；未找到同名函数时返回 undefined。
 */
export function resolveZToolsBridgeMethod<T extends (...args: never[]) => unknown>(
  methodName: string
): T | undefined {
  // 优先读取内置插件 internal 桥接上的同名方法，不存在时回退到顶层桥接。
  for (const candidate of getZToolsBridgeCandidates()) {
    const method = (candidate as Record<string, unknown>)[methodName]
    if (typeof method === 'function') {
      return method as T
    }
  }
  return undefined
}
