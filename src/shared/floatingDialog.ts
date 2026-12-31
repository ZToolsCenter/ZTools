import type { WindowBackground } from './windowBackground'

export interface FloatingDialogCommandAppearance {
  title?: string
  icon?: string
}

export interface FloatingDialogRequest {
  id: number
  payload: {
    kind: 'command-appearance'
    name: string
    icon?: string
    appearance?: FloatingDialogCommandAppearance
  }
}

export interface FloatingDialogAppearance {
  isDark: boolean
  primaryColor?: string
  customColor?: string
  material: 'acrylic' | 'none'
  windowBackground: Partial<WindowBackground>
}

export interface FloatingMessageBoxPayload {
  readonly kind: 'message-box'
  readonly title: string
  readonly message: string
  readonly tone: 'info' | 'warning' | 'danger'
  readonly buttons: readonly string[]
  readonly defaultId: number
  readonly cancelId: number
}

export interface FloatingDialogOpen {
  payload: FloatingDialogRequest['payload'] | FloatingMessageBoxPayload
  appearance: FloatingDialogAppearance
}

export interface FloatingDialogSubmit {
  id: number
  value: FloatingDialogCommandAppearance | null
}

export interface FloatingDialogSubmitResult {
  id: number
  error?: string
}

export interface FloatingDialogClosed {
  id: number
  restoreFocus: boolean
  error?: string
}

export interface FloatingDialogHostBridge {
  open: (request: FloatingDialogRequest) => void
  close: (id: number) => void
  finishSubmit: (result: FloatingDialogSubmitResult) => void
  onSubmit: (callback: (data: FloatingDialogSubmit) => void) => () => void
  onClosed: (callback: (data: FloatingDialogClosed) => void) => () => void
}

export interface FloatingDialogWindowBridge {
  ready: () => void
  cancel: () => void
  submit: (value: FloatingDialogCommandAppearance | null) => void
  messageBoxReady: (height: number) => void
  respondToMessageBox: (index: number) => void
  onOpen: (callback: (data: FloatingDialogOpen) => void) => () => void
  onError: (callback: (error: string) => void) => () => void
  onPrimaryColor: (
    callback: (colors: Pick<FloatingDialogAppearance, 'primaryColor' | 'customColor'>) => void
  ) => () => void
  onWindowBackground: (callback: (background: Partial<WindowBackground>) => void) => () => void
}
