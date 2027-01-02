import type { WindowBackground } from './windowBackground'

export type FloatingPopoverKind =
  | 'time-picker'
  | 'date-time-picker'
  | 'multi-select'
  | 'color-picker'

export type FloatingPopoverPrimitiveValue = string | number
export type FloatingPopoverValue = string | FloatingPopoverPrimitiveValue[]

export interface FloatingPopoverSelectOption {
  label: string
  value: FloatingPopoverPrimitiveValue
  description?: string
  disabled?: boolean
}

export interface FloatingPopoverAnchor {
  left: number
  top: number
  right: number
  bottom: number
}

export type FloatingPopoverAlign = 'start' | 'center' | 'end'

export type FloatingPopoverPayload =
  | { kind: 'time-picker'; value: string; clearable: boolean; locale: string }
  | { kind: 'date-time-picker'; value: string; clearable: boolean; locale: string }
  | {
      kind: 'multi-select'
      values: FloatingPopoverPrimitiveValue[]
      options: FloatingPopoverSelectOption[]
      emptyText?: string
      mono?: boolean
      minWidth?: number
      maxWidth?: number
      maxHeight?: number
    }
  | { kind: 'color-picker'; value: string; presets?: string[]; title?: string }

export interface FloatingPopoverOpenRequest {
  /** 调用方为每次打开生成的唯一标识。 */
  sessionId: string
  /** 内置设置主文档请求定位的栈顶子窗名称。 */
  dialogName?: string
  anchor: FloatingPopoverAnchor
  align?: FloatingPopoverAlign
  sideOffset?: number
  payload: FloatingPopoverPayload
}

export type FloatingPopoverCloseReason =
  | 'confirm'
  | 'escape'
  | 'blur'
  | 'caller'
  | 'replaced'
  | 'host-hidden'
  | 'host-moved'
  | 'host-closed'
  | 'error'

export type FloatingPopoverCallerEvent =
  | { sessionId: string; type: 'update'; value: FloatingPopoverValue }
  | { sessionId: string; type: 'closed'; reason: FloatingPopoverCloseReason }

export interface FloatingPopoverWindowOpen extends FloatingPopoverWindowSync {
  workArea: { width: number; height: number }
  isDark: boolean
  primaryColor?: string
  customColor?: string
  material: 'acrylic' | 'none'
  windowBackground: Partial<WindowBackground>
}

export interface FloatingPopoverWindowSync {
  /** 主进程为独立窗口分配的会话标识。 */
  sessionId: string
  payload: FloatingPopoverPayload
  workArea?: { width: number; height: number }
}

export interface FloatingPopoverReady {
  sessionId: string
  width: number
  height: number
}

export interface FloatingPopoverUpdate {
  sessionId: string
  value: FloatingPopoverValue
}

export interface FloatingPopoverClose {
  sessionId: string
  reason: 'confirm' | 'escape' | 'blur'
}

export interface FloatingPopoverCallerBridge {
  openFloatingPopover: (request: FloatingPopoverOpenRequest) => Promise<boolean>
  syncFloatingPopover: (
    sessionId: string,
    payload: FloatingPopoverPayload,
    anchor?: FloatingPopoverAnchor
  ) => Promise<boolean>
  closeFloatingPopover: (sessionId: string) => Promise<boolean>
  onFloatingPopoverEvent: (callback: (event: FloatingPopoverCallerEvent) => void) => () => void
}

export interface FloatingPopoverBridge extends FloatingPopoverCallerBridge {
  onFloatingPopoverOpen: (callback: (data: FloatingPopoverWindowOpen) => void) => () => void
  onFloatingPopoverSync: (callback: (data: FloatingPopoverWindowSync) => void) => () => void
  onFloatingPopoverReset: (callback: (sessionId: string) => void) => () => void
  sendFloatingPopoverReady: (data: FloatingPopoverReady) => void
  sendFloatingPopoverUpdate: (data: FloatingPopoverUpdate) => void
  sendFloatingPopoverClose: (data: FloatingPopoverClose) => void
}
