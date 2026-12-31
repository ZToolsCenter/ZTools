import type { WindowBackground } from './windowBackground'

export interface GlassContextMenuItem {
  id?: string
  label?: string
  description?: string
  type?: 'normal' | 'checkbox' | 'separator'
  checked?: boolean
  icon?: string
  shortcut?: string
  mono?: boolean
  danger?: boolean
  disabled?: boolean
  enabled?: boolean
  separatorBefore?: boolean
  submenu?: GlassContextMenuItem[]
}

export interface ScreenPoint {
  x: number
  y: number
}

export interface GlassContextMenuAnchor {
  left: number
  top: number
  right: number
  bottom: number
}

export interface GlassContextMenuShowOptions {
  /** 调用页面用于定向取消异步打开请求的序号。 */
  callerRequestId?: number
  /** 内置设置主文档请求定位的栈顶子窗名称。 */
  dialogName?: string
  x?: number
  y?: number
  anchor?: GlassContextMenuAnchor
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
  minWidth?: number
  maxWidth?: number
  role?: 'menu' | 'listbox'
}

export interface MenuSize {
  width: number
  height: number
}

export type MenuBounds = ScreenPoint & MenuSize

export interface ContextMenuRequest {
  requestId: number
  depth: number
  levelId: number
}

export interface ContextMenuOpen extends ContextMenuRequest {
  items: GlassContextMenuItem[]
  workArea: MenuSize
  minWidth?: number
  maxWidth?: number
  role?: 'menu' | 'listbox'
  isDark: boolean
  primaryColor?: string
  customColor?: string
  material: 'acrylic' | 'none'
  windowBackground: Partial<WindowBackground>
  focusFirst: boolean
}

/** 子菜单打开请求使用目标深度和父菜单的层级 ID。 */
export interface ContextMenuOpenSubmenu extends ContextMenuRequest {
  parentIndex: number
  parentRowRect: Pick<DOMRect, 'top' | 'bottom' | 'height'>
  items: GlassContextMenuItem[]
  focusFirst: boolean
}

export interface ContextMenuPositioned extends ContextMenuRequest {
  focusFirst: boolean
}

export type ContextMenuSubmenuState = ContextMenuRequest & { parentIndex: number | null }
export type ContextMenuCloseSubmenus = ContextMenuRequest & { grace?: boolean }
export type ContextMenuReady = ContextMenuRequest & MenuSize
export type ContextMenuSelect = ContextMenuRequest & { id: string }
export type ContextMenuClose = ContextMenuRequest & { refocusCaller?: boolean; all?: boolean }

export interface GlassContextMenuBridge {
  showGlassContextMenu: (
    items: GlassContextMenuItem[],
    options?: GlassContextMenuShowOptions
  ) => Promise<string | null>
  closeGlassContextMenu?: (callerRequestId?: number) => Promise<boolean>
  onContextMenuOpen: (callback: (data: ContextMenuOpen) => void) => () => void
  onContextMenuReset: (callback: () => void) => () => void
  onContextMenuPositioned: (callback: (data: ContextMenuPositioned) => void) => () => void
  onContextMenuSubmenuState: (callback: (data: ContextMenuSubmenuState) => void) => () => void
  sendContextMenuReady: (data: ContextMenuReady) => void
  sendContextMenuOpenSubmenu: (data: ContextMenuOpenSubmenu) => void
  sendContextMenuCloseSubmenus: (data: ContextMenuCloseSubmenus) => void
  sendContextMenuSubmenuEnter: (data: ContextMenuRequest) => void
  sendContextMenuSelect: (data: ContextMenuSelect) => void
  sendContextMenuClose: (data: ContextMenuClose) => void
}
