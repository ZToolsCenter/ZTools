import { onBeforeUnmount, readonly, ref, type Ref } from 'vue'
import type {
  FloatingPopoverAlign,
  FloatingPopoverAnchor,
  FloatingPopoverCallerBridge,
  FloatingPopoverCallerEvent,
  FloatingPopoverCloseReason,
  FloatingPopoverPayload,
  FloatingPopoverValue
} from '@shared/floatingPopover'
import { useOverlayTriggerGuard } from './useOverlayTriggerGuard'
import { useDialogWindowContext } from './useDialogWindowContext'
import { resolveZToolsBridge } from '../utils/bridge'

type PayloadForValue<Value extends FloatingPopoverValue> = Value extends string
  ? FloatingPopoverPayload
  : Extract<FloatingPopoverPayload, { kind: 'multi-select' }>

export type UseFloatingPopoverOptions<Value extends FloatingPopoverValue = string> = {
  /** 独立浮层窗回传最新值时的回调。 */
  onUpdate: (value: Value) => void
  /** 独立浮层窗关闭后的可选回调。 */
  onClose?: (reason: FloatingPopoverCloseReason) => void
} & (Value extends string ? { kind?: never } : { kind: 'multi-select' })

export interface OpenFloatingPopoverOptions {
  /** 浮层与触发器的水平对齐方式。 */
  align?: FloatingPopoverAlign
  /** 浮层与触发器之间的垂直间距（CSS 像素）。 */
  sideOffset?: number
}

export interface UseFloatingPopoverReturn<Value extends FloatingPopoverValue = string> {
  /** 当前跨窗浮层是否处于打开状态。 */
  open: Readonly<Ref<boolean>>
  /** 记录触发器指针按下瞬间状态，防止点击已展开触发器时关闭后立刻重开。 */
  handleTriggerPointerDown: () => void
  /** 在指针取消或键盘激活时重置点击抑制标记。 */
  handleTriggerPointerCancel: () => void
  /** 消费并返回本次点击是否应被防重开逻辑拦截。 */
  consumeSuppressedClick: () => boolean
  /** 以锚点元素为基准打开独立跨窗浮层。 */
  openPopover: (
    anchorEl: HTMLElement,
    payload: PayloadForValue<Value>,
    options?: OpenFloatingPopoverOptions
  ) => Promise<boolean>
  /** 在浮层展开期间同步最新载荷及可选的视口锚点。 */
  sync: (payload: PayloadForValue<Value>, anchor?: FloatingPopoverAnchor) => void
  /** 主动关闭当前活动的跨窗浮层会话。 */
  close: () => void
}

let nextSessionCounter = 0

/**
 * 校验目标对象是否完整实现调用方跨窗浮层桥接接口。
 *
 * @param candidate 待校验的桥接候选对象。
 * @returns 具备全部必需桥接方法时返回 true。
 */
function isFloatingPopoverCallerBridge(
  candidate: unknown
): candidate is FloatingPopoverCallerBridge {
  if (!candidate || typeof candidate !== 'object') return false
  const bridge = candidate as Partial<FloatingPopoverCallerBridge>
  return (
    typeof bridge.openFloatingPopover === 'function' &&
    typeof bridge.syncFloatingPopover === 'function' &&
    typeof bridge.closeFloatingPopover === 'function' &&
    typeof bridge.onFloatingPopoverEvent === 'function'
  )
}

/**
 * 复制跨窗载荷中的数组和选项，避免将响应式代理传入桥接或让调用方修改历史快照。
 * @param payload 调用方当前的浮层载荷。
 * @returns 独立的纯数据载荷。
 */
function snapshotPayload(payload: FloatingPopoverPayload): FloatingPopoverPayload {
  if (payload.kind === 'multi-select') {
    return {
      ...payload,
      values: [...payload.values],
      options: payload.options.map((item) => ({ ...item }))
    }
  }
  if (payload.kind === 'color-picker' && payload.presets) {
    return { ...payload, presets: [...payload.presets] }
  }
  return { ...payload }
}

/**
 * 比较可选列表中的元素及顺序。
 * @param prev 上次记录的列表。
 * @param next 本次同步的列表。
 * @param equals 单个元素的比较方式。
 * @returns 两个列表都未提供或各项一致时为 true。
 */
function isSameList<T>(
  prev: T[] | undefined,
  next: T[] | undefined,
  equals: (a: T, b: T) => boolean = Object.is
): boolean {
  if (!prev || !next) return prev === next
  return prev.length === next.length && prev.every((item, index) => equals(item, next[index]))
}

/**
 * 读取内置插件或主渲染页注入的跨窗浮层调用桥接对象。
 *
 * @returns 可用的浮层调用桥接对象，未注入时返回 undefined。
 */
function resolveFloatingPopoverBridge(): FloatingPopoverCallerBridge | undefined {
  // 通过共享桥接探测器优先读取内置插件 internal 桥接，其次回退主渲染进程桥接。
  return resolveZToolsBridge(isFloatingPopoverCallerBridge)
}

/**
 * 生成当前渲染进程内唯一的浮层会话标识。
 *
 * @returns 唯一会话 ID 字符串。
 */
function createSessionId(): string {
  // 组合时间戳与自增序列，避免连续快速开关产生碰撞。
  nextSessionCounter += 1
  return `fp-${Date.now().toString(36)}-${nextSessionCounter}`
}

/**
 * 判断两份浮层载荷是否完全一致，用于跳过重复同步。
 *
 * @param prev 上一次已知的浮层载荷。
 * @param next 本次待同步的浮层载荷。
 * @returns 全部字段均相同时返回 true。
 */
function isSamePayload(prev: FloatingPopoverPayload | null, next: FloatingPopoverPayload): boolean {
  if (!prev || prev.kind !== next.kind) return false

  // 多选值和选项按内容比较，避免受控组件重建数组时产生重复 IPC。
  if (prev.kind === 'multi-select' && next.kind === 'multi-select') {
    return (
      prev.emptyText === next.emptyText &&
      prev.mono === next.mono &&
      prev.minWidth === next.minWidth &&
      prev.maxWidth === next.maxWidth &&
      prev.maxHeight === next.maxHeight &&
      isSameList(prev.values, next.values) &&
      isSameList(
        prev.options,
        next.options,
        (a, b) =>
          a.label === b.label &&
          Object.is(a.value, b.value) &&
          a.description === b.description &&
          a.disabled === b.disabled
      )
    )
  }
  if (prev.kind === 'color-picker' && next.kind === 'color-picker') {
    return (
      prev.value === next.value &&
      prev.title === next.title &&
      isSameList(prev.presets, next.presets)
    )
  }
  return (
    'locale' in prev &&
    'locale' in next &&
    prev.value === next.value &&
    prev.clearable === next.clearable &&
    prev.locale === next.locale
  )
}

/**
 * 封装独立跨窗浮层的完整会话生命周期与防重开保护。
 *
 * @param options 浮层值更新与关闭回调配置。
 * @returns 响应式展开态与跨窗控制方法集合。
 */
export function useFloatingPopover<Value extends FloatingPopoverValue = string>(
  options: UseFloatingPopoverOptions<Value>
): UseFloatingPopoverReturn<Value> {
  const open = ref(false)
  const triggerGuard = useOverlayTriggerGuard(open)
  const dialogContext = useDialogWindowContext()
  let activeSessionId: string | null = null
  let lastKnownPayload: FloatingPopoverPayload | null = null
  let unsubscribeEvent: (() => void) | null = null
  let unregisterOverlay: (() => void) | undefined

  /**
   * 清理当前会话的事件订阅与本地追踪状态。
   *
   * @returns 无返回值。
   */
  function cleanupSession(): void {
    // 统一释放 IPC 监听，避免旧会话事件串扰后续打开。
    unsubscribeEvent?.()
    unsubscribeEvent = null
    unregisterOverlay?.()
    unregisterOverlay = undefined
    activeSessionId = null
    lastKnownPayload = null
    open.value = false
  }

  /**
   * 处理主进程转发的浮层事件，严格按当前活动会话 ID 过滤。
   *
   * @param event 主进程派发的调用方事件。
   * @returns 无返回值。
   */
  function handleBridgeEvent(event: FloatingPopoverCallerEvent): void {
    // 忽略非当前活动会话的延迟或过期事件。
    if (!event || event.sessionId !== activeSessionId) return

    if (event.type === 'update') {
      // 按本次打开的载荷类型收窄值，并记录回传快照以跳过受控回流同步。
      const payload = lastKnownPayload
      const { value } = event
      if (!payload) return
      if (payload.kind === 'multi-select') {
        if (!Array.isArray(value)) return
        lastKnownPayload = { ...payload, values: [...value] }
      } else {
        if (typeof value !== 'string') return
        lastKnownPayload = { ...payload, value }
      }
      options.onUpdate(value as Value)
      return
    }

    if (event.type === 'closed') {
      const reason = event.reason
      cleanupSession()
      // 仅在失焦关闭时启用防重开窗口，确认或取消关闭后允许立即重新打开。
      triggerGuard.markClosed(reason === 'blur')
      options.onClose?.(reason)
    }
  }

  /**
   * 以触发器边界为锚点打开跨窗浮层，并确保先订阅事件再发送打开请求。
   *
   * @param anchorEl 用作定位基准的触发器容器元素。
   * @param payload 本次打开传递给浮层面板的初始载荷。
   * @param openOptions 对齐方式与垂直偏移量配置。
   * @returns 主进程接受本次打开请求时返回 true，否则返回 false。
   */
  async function openPopover(
    anchorEl: HTMLElement,
    payload: PayloadForValue<Value>,
    openOptions?: OpenFloatingPopoverOptions
  ): Promise<boolean> {
    // 保留旧调用方的联合载荷签名，同时确保会话值类型与回调声明一致。
    if ((options.kind === 'multi-select') !== (payload.kind === 'multi-select')) return false
    const bridge = resolveFloatingPopoverBridge()
    if (!bridge || (!activeSessionId && !triggerGuard.canOpen())) {
      return false
    }

    // 若当前已有活动会话，先结束旧会话再建立全新会话。
    if (activeSessionId) {
      close()
    }

    const rect = anchorEl.getBoundingClientRect()
    const sessionId = createSessionId()
    const snapshot = snapshotPayload(payload)
    activeSessionId = sessionId
    lastKnownPayload = snapshot
    open.value = true

    // 必须先订阅事件再调用 openFloatingPopover，防止错过首包事件。
    unsubscribeEvent = bridge.onFloatingPopoverEvent(handleBridgeEvent)
    const dialogName = dialogContext?.targetWindow.value?.name
    if (dialogName) unregisterOverlay = dialogContext?.registerOverlay(cancelForEscape)

    try {
      const accepted = await bridge.openFloatingPopover({
        sessionId,
        dialogName,
        anchor: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom
        },
        align: openOptions?.align ?? 'start',
        sideOffset: openOptions?.sideOffset ?? 5,
        payload: snapshot
      })

      // 等待期间若会话已被关闭或替换，保持现有状态不再回写。
      if (activeSessionId !== sessionId) return false
      if (!accepted) {
        cleanupSession()
        return false
      }
      return true
    } catch (error) {
      console.error('[useFloatingPopover] 打开跨窗浮层失败:', error)
      if (activeSessionId === sessionId) {
        cleanupSession()
      }
      return false
    }
  }

  /**
   * 将调用方外部状态与可选的定位边界同步给正在显示的跨窗浮层。
   *
   * @param payload 最新的浮层面板载荷。
   * @param anchor 更新后的调用方视口锚点边界。
   * @returns 无返回值。
   */
  function sync(payload: PayloadForValue<Value>, anchor?: FloatingPopoverAnchor): void {
    const bridge = resolveFloatingPopoverBridge()
    if (!open.value || !activeSessionId || !bridge) return

    // 即使载荷未变，传入的新锚点也需要同步给主进程。
    if (
      payload.kind !== lastKnownPayload?.kind ||
      (!anchor && isSamePayload(lastKnownPayload, payload))
    )
      return

    const snapshot = snapshotPayload(payload)
    lastKnownPayload = snapshot
    void bridge.syncFloatingPopover(activeSessionId, snapshot, anchor).catch((error) => {
      console.error('[useFloatingPopover] 同步跨窗浮层失败:', error)
    })
  }

  /**
   * 主动请求主进程关闭当前活动的跨窗浮层，并立即清理本地状态。
   *
   * @returns 无返回值。
   */
  function close(): void {
    const sessionId = activeSessionId
    const bridge = resolveFloatingPopoverBridge()
    cleanupSession()
    triggerGuard.markClosed(false)
    if (!sessionId || !bridge) return
    void bridge.closeFloatingPopover(sessionId).catch((error) => {
      console.error('[useFloatingPopover] 关闭跨窗浮层失败:', error)
    })
  }

  /**
   * 子窗仍持有焦点时先关闭待显示的浮层，避免 ESC 取消整张表单。
   * @returns 已消费活动浮层的 ESC 时为 true。
   */
  function cancelForEscape(): boolean {
    if (!activeSessionId) return false
    close()
    return true
  }

  onBeforeUnmount(() => {
    // 组件销毁时收起跨窗浮层并释放事件订阅。
    close()
  })

  return {
    open: readonly(open),
    handleTriggerPointerDown: triggerGuard.handleTriggerPointerDown,
    handleTriggerPointerCancel: triggerGuard.handleTriggerPointerCancel,
    consumeSuppressedClick: triggerGuard.consumeSuppressedClick,
    openPopover,
    sync,
    close
  }
}
