import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'

export type JsonPrimitive = string | number | boolean | null
export type JsonTreeValue = JsonPrimitive | JsonTreeValue[] | { [key: string]: JsonTreeValue }

export interface ResolvedJsonContent {
  mode: 'empty' | 'json' | 'fallback'
  parsed: JsonTreeValue | null
  rawText: string
}

export interface UseJsonViewerStateOptions {
  /** 读取外部传入原始数据的 getter。 */
  getData: () => unknown
  /** 读取默认展开深度的 getter。 */
  getDeep: () => number
  /** 读取显式虚拟化开关的 getter。 */
  getVirtual: () => boolean | undefined
  /** 读取自动开启虚拟化节点数阈值的 getter。 */
  getVirtualThreshold: () => number
}

export interface UseJsonViewerStateReturn {
  /** 规范化后的内容解析结果。 */
  resolved: ComputedRef<ResolvedJsonContent>
  /** 当前 JSON 根节点是否具备可折叠子节点。 */
  hasCollapsibleChildren: ComputedRef<boolean>
  /** 当前是否应启用虚拟滚动。 */
  shouldVirtualize: ComputedRef<boolean>
  /** 当前生效的树展开深度。 */
  currentDeep: Ref<number>
  /** 当前是否处于全部展开态。 */
  isFullyExpanded: ComputedRef<boolean>
  /** 随文档切换或异步非空加载递增的树重置键，用于强制重建折叠状态。 */
  treeResetKey: Ref<number>
  /** 在全部展开与收起至首层之间切换。 */
  toggleExpandAll: () => void
}

export const JSON_VIEWER_EXPANDED_DEEP = 99
export const JSON_VIEWER_COLLAPSED_DEEP = 1
export const JSON_VIEWER_VIRTUAL_ITEM_HEIGHT = 22
const DEFAULT_VIRTUAL_HEIGHT = 360

/**
 * 将虚拟滚动视口高度规整为固定行高的正整数倍，避免 vue-json-pretty 切片末尾因浮点截断永远漏渲染最后一行。
 *
 * @param height 调用方期望的虚拟滚动容器高度（像素）。
 * @param itemHeight 单行固定高度（像素），默认 22px。
 * @returns 规整后的精确整数倍视口高度（至少为 1 行高度）。
 */
export function normalizeJsonViewerVirtualHeight(
  height: number,
  itemHeight = JSON_VIEWER_VIRTUAL_ITEM_HEIGHT
): number {
  const safeItemHeight =
    Number.isFinite(itemHeight) && itemHeight > 0
      ? Math.floor(itemHeight)
      : JSON_VIEWER_VIRTUAL_ITEM_HEIGHT
  const safeHeight = Number.isFinite(height) ? height : DEFAULT_VIRTUAL_HEIGHT
  // 向下取整到行高整数倍并保底至少 1 行，确保 height / itemHeight 恒为正整数。
  return Math.max(safeItemHeight, Math.floor(safeHeight / safeItemHeight) * safeItemHeight)
}

/**
 * 为规范化后的内容生成稳定指纹，使同文档等价对象刷新保留展开态，而空态就绪或真实换文档时重置折叠深度。
 *
 * @param content resolveJsonContent 返回的规范化结果。
 * @returns 包含渲染模式、字符长度与序列化内容的稳定指纹字符串。
 */
export function getJsonContentFingerprint(content: ResolvedJsonContent): string {
  return `${content.mode}:${content.rawText.length}:${content.rawText}`
}

/**
 * 将输入数据规范化为 JSON 树数据或纯文本降级结果。
 *
 * @param raw 外部传入的原始数据。
 * @returns 解析模式、JSON 树数据及用于复制/降级展示的格式化文本。
 */
export function resolveJsonContent(raw: unknown): ResolvedJsonContent {
  if (raw === undefined) {
    return { mode: 'empty', parsed: null, rawText: '' }
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) {
      return { mode: 'empty', parsed: null, rawText: '' }
    }
    // 尝试将 JSON 字符串解析为结构化树；非合法 JSON 时优雅回退为等宽纯文本。
    try {
      const parsed = JSON.parse(trimmed) as JsonTreeValue
      return {
        mode: 'json',
        parsed,
        rawText: JSON.stringify(parsed, null, 2) ?? trimmed
      }
    } catch {
      return { mode: 'fallback', parsed: null, rawText: raw }
    }
  }

  try {
    const serialized = JSON.stringify(raw, null, 2)
    if (serialized === undefined) {
      return { mode: 'fallback', parsed: null, rawText: String(raw) }
    }
    return {
      mode: 'json',
      parsed: raw as JsonTreeValue,
      rawText: serialized
    }
  } catch {
    return { mode: 'fallback', parsed: null, rawText: String(raw) }
  }
}

/**
 * 有界估算 JSON 数据的节点总数，用于决定是否自动开启虚拟滚动。
 *
 * @param value 已解析的 JSON 节点值。
 * @param limit 提前终止遍历的节点数上限。
 * @returns 估算节点数（超过上限时返回 limit）。
 */
export function estimateJsonNodeCount(value: unknown, limit: number): number {
  if (value === null || typeof value !== 'object') return 1

  const stack: unknown[] = [value]
  const seen = new WeakSet<object>()
  let count = 0

  while (stack.length > 0) {
    const current = stack.pop()
    count += 1
    if (count >= limit) return limit

    if (current !== null && typeof current === 'object') {
      if (seen.has(current)) continue
      seen.add(current)
      if (Array.isArray(current)) {
        for (let index = 0; index < current.length; index += 1) {
          stack.push(current[index])
        }
      } else {
        for (const child of Object.values(current as Record<string, unknown>)) {
          stack.push(child)
        }
      }
    }
  }

  return count
}

/**
 * 管理 ZJsonViewer 的数据规范化、虚拟化阈值判定、默认折叠重置键与展开收起切换。
 *
 * @param options 绑定组件响应属性的 getter 集合。
 * @returns 供视图模板渲染及交互使用的响应式状态与切换方法。
 */
export function useJsonViewerState(options: UseJsonViewerStateOptions): UseJsonViewerStateReturn {
  const resolved = computed(() => resolveJsonContent(options.getData()))

  const hasCollapsibleChildren = computed(() => {
    if (resolved.value.mode !== 'json') return false
    const value = resolved.value.parsed
    if (value === null || typeof value !== 'object') return false
    return Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0
  })

  const shouldVirtualize = computed(() => {
    if (resolved.value.mode !== 'json') return false
    const explicitVirtual = options.getVirtual()
    if (explicitVirtual !== undefined) return explicitVirtual
    return (
      estimateJsonNodeCount(resolved.value.parsed, options.getVirtualThreshold()) >=
      options.getVirtualThreshold()
    )
  })

  const currentDeep = ref(options.getDeep())
  const treeResetKey = ref(0)
  const isFullyExpanded = computed(() => currentDeep.value >= JSON_VIEWER_EXPANDED_DEEP)

  watch(options.getDeep, (nextDeep) => {
    currentDeep.value = nextDeep
  })

  // 基于稳定内容指纹监听文档切换（含 null/空态 -> 非空态）；
  // 同文档重新拉取返回等价新对象引用时保留用户当前的展开深度与手折状态，避免闪烁重置。
  watch(
    () => getJsonContentFingerprint(resolved.value),
    (nextFingerprint, prevFingerprint) => {
      if (nextFingerprint !== prevFingerprint) {
        currentDeep.value = options.getDeep()
        treeResetKey.value += 1
      }
    }
  )

  /**
   * 在全部展开与收起至首层之间切换树节点展开深度。
   *
   * @returns 无返回值。
   */
  function toggleExpandAll(): void {
    // vue-json-pretty 依赖 truthy deep 值触发重新计算，收起态使用 1 而非 0。
    currentDeep.value = isFullyExpanded.value
      ? JSON_VIEWER_COLLAPSED_DEEP
      : JSON_VIEWER_EXPANDED_DEEP
  }

  return {
    resolved,
    hasCollapsibleChildren,
    shouldVirtualize,
    currentDeep,
    isFullyExpanded,
    treeResetKey,
    toggleExpandAll
  }
}
