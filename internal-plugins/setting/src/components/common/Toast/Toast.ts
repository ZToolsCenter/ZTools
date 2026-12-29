import { ref, type Ref } from 'vue'
import type { ZToastItem, ZToastType } from '@ui'

interface ToastOptions {
  message: string
  type?: ZToastType
  duration?: number
}

interface ConfirmOptions {
  title?: string
  message: string
  type?: 'info' | 'warning' | 'danger'
  confirmText?: string
  cancelText?: string
}

export interface ConfirmExtraItem {
  id: string
  message: string
  defaultChecked?: boolean
}

interface ConfirmWithExtraOptions extends ConfirmOptions {
  extra: ConfirmExtraItem[]
}

export interface ConfirmWithExtraResult {
  confirmed: boolean
  extra: Record<string, boolean>
}

interface ConfirmState {
  visible: boolean
  title: string
  message: string
  type: 'info' | 'warning' | 'danger'
  confirmText: string
  cancelText: string
  extra: ConfirmExtraItem[]
  extraValues: Record<string, boolean>
  resolve: ((value: ConfirmWithExtraResult) => void) | null
}

const MAX_VISIBLE_TOASTS = 4
const TOAST_CLEANUP_DELAY_MS = 260

let nextToastId = 0
const cleanupTimers = new Map<string | number, ReturnType<typeof setTimeout>>()

export const toastItems = ref<ZToastItem[]>([])

const confirmState = ref<ConfirmState>({
  visible: false,
  title: '确认操作',
  message: '',
  type: 'info',
  confirmText: '确认',
  cancelText: '取消',
  extra: [],
  extraValues: {},
  resolve: null
})

/**
 * 延迟从队列数组中移除已关闭的通知，确保 Reka UI 完成退场动画与 DOM 卸载。
 *
 * @param id 待清理的通知唯一标识。
 * @returns 无返回值。
 */
function scheduleToastRemoval(id: string | number): void {
  // 同一通知重复触发关闭时复用最新清理定时器。
  const existing = cleanupTimers.get(id)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    cleanupTimers.delete(id)
    toastItems.value = toastItems.value.filter((item) => item.id !== id)
  }, TOAST_CLEANUP_DELAY_MS)
  cleanupTimers.set(id, timer)
}

/**
 * 关闭指定通知并安排退场后的队列回收。
 *
 * @param id 待关闭的通知唯一标识。
 * @returns 无返回值。
 */
export function dismissToast(id: string | number): void {
  // 将目标通知置为关闭态以触发 Reka UI 退场卸载，并安排后续数组回收。
  const target = toastItems.value.find((item) => item.id === id)
  if (target && target.open) {
    target.open = false
  }
  scheduleToastRemoval(id)
}

/**
 * 获取全局 Toast 通知队列与确认弹窗控制方法。
 *
 * @returns 确认弹窗状态与通知/确认操作函数集合。
 */
export function useToast(): {
  confirmState: Ref<ConfirmState>
  show: (options: ToastOptions) => void
  success: (message: string, duration?: number) => void
  error: (message: string, duration?: number) => void
  warning: (message: string, duration?: number) => void
  info: (message: string, duration?: number) => void
  confirm: (options: ConfirmOptions) => Promise<boolean>
  confirmWithExtra: (options: ConfirmWithExtraOptions) => Promise<ConfirmWithExtraResult>
  handleConfirm: () => void
  handleCancel: () => void
} {
  /**
   * 向 Reka UI 通知队列推入一条新的轻提示，并重置单条通知的独立倒计时。
   *
   * @param options 通知文案、语义类型与显示时长配置。
   * @returns 无返回值。
   */
  const show = (options: ToastOptions): void => {
    const type: ZToastType = options.type || 'info'
    const duration = options.duration ?? 3000

    // 生成递增唯一 ID，保证连续触发相同文案时也能重新挂载并重置倒计时。
    const item: ZToastItem = {
      id: ++nextToastId,
      message: options.message,
      type,
      duration,
      open: true
    }
    toastItems.value = [...toastItems.value, item]

    // 超出最大堆叠上限时优先收起最早的可见通知，防止密集提示遮挡界面。
    const openToasts = toastItems.value.filter((entry) => entry.open)
    if (openToasts.length > MAX_VISIBLE_TOASTS) {
      const overflowCount = openToasts.length - MAX_VISIBLE_TOASTS
      for (const oldest of openToasts.slice(0, overflowCount)) {
        dismissToast(oldest.id)
      }
    }
  }

  const success = (message: string, duration = 3000): void => {
    show({ message, type: 'success', duration })
  }

  const error = (message: string, duration = 3000): void => {
    show({ message, type: 'error', duration })
  }

  const warning = (message: string, duration = 3000): void => {
    show({ message, type: 'warning', duration })
  }

  const info = (message: string, duration = 3000): void => {
    show({ message, type: 'info', duration })
  }

  // 确认对话框
  const confirm = async (options: ConfirmOptions): Promise<boolean> => {
    const result = await confirmWithExtra({
      ...options,
      extra: []
    })
    return result.confirmed
  }

  /**
   * 加勾选框来额外获取一些信息
   */
  const confirmWithExtra = (options: ConfirmWithExtraOptions): Promise<ConfirmWithExtraResult> => {
    return new Promise((resolve) => {
      const extraValues = Object.fromEntries(
        options.extra.map((item) => [item.id, item.defaultChecked ?? false])
      )
      confirmState.value = {
        visible: true,
        title: options.title || '确认操作',
        message: options.message,
        type: options.type || 'info',
        confirmText: options.confirmText || '确认',
        cancelText: options.cancelText || '取消',
        extra: options.extra,
        extraValues,
        resolve
      }
    })
  }

  const handleConfirm = (): void => {
    confirmState.value.resolve?.({
      confirmed: true,
      extra: { ...confirmState.value.extraValues }
    })
    confirmState.value.visible = false
  }

  const handleCancel = (): void => {
    confirmState.value.resolve?.({
      confirmed: false,
      extra: { ...confirmState.value.extraValues }
    })
    confirmState.value.visible = false
  }

  return {
    confirmState,
    show,
    success,
    error,
    warning,
    info,
    confirm,
    confirmWithExtra,
    handleConfirm,
    handleCancel
  }
}
