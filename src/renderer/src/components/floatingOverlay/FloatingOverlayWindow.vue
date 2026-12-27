<script setup lang="ts">
import { useEventListener, usePreferredDark, useResizeObserver } from '@vueuse/core'
import { nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import type {
  FloatingPopoverValue,
  FloatingPopoverWindowOpen,
  FloatingPopoverWindowSync
} from '@shared/floatingPopover'
import { getDefaultWindowBackground, type WindowBackground } from '@shared/windowBackground'
import type { ContextMenuOpen, GlassContextMenuBridge } from '@shared/contextMenu'
import ContextMenuWindow from '../contextMenu/ContextMenuWindow.vue'
import ZColorPickerPanel from '@ui/components/panels/ZColorPickerPanel.vue'
import ZDateTimePickerPanel from '@ui/components/panels/ZDateTimePickerPanel.vue'
import ZMultiSelectPanel from '@ui/components/panels/ZMultiSelectPanel.vue'
import ZTimePickerPanel from '@ui/components/panels/ZTimePickerPanel.vue'
import {
  applyPrimaryColor,
  applyWindowMaterial,
  normalizePrimaryColor,
  resolveContrastForeground,
  resolvePrimaryColorHex,
  resolvePrimarySolidColorHex,
  resolvePrimarySolidForeground
} from '@ui/utils/theme'
import { createPaintWaiter } from '@renderer/utils/waitForPaint'

interface OverlayAppearance {
  isDark: boolean
  primaryColor?: string
  customColor?: string
  material: 'acrylic' | 'none'
  windowBackground: Partial<WindowBackground>
}

const bridge = window.ztools as Window['ztools'] & GlassContextMenuBridge
const platform = bridge.getPlatform()
const menuData = shallowRef<ContextMenuOpen>()
const surface = useTemplateRef<HTMLElement>('surface')
const multiSelectPanel = useTemplateRef<InstanceType<typeof ZMultiSelectPanel>>('multiSelectPanel')
const measuredSurface = shallowRef<HTMLElement | null>(null)
const session = shallowRef<FloatingPopoverWindowOpen>()
const prefersDark = usePreferredDark()
let appearance: OverlayAppearance | null = null
let subscriptions: Array<() => void> = []
let activeMeasurement: { sessionId: string; lastWidth: number; lastHeight: number } | null = null
let pendingInitialFocusSessionId: string | null = null
const paintWaiter = createPaintWaiter()

/**
 * 取消组件浮层未完成的绘制等待，避免复用窗口携带旧测量回调。
 *
 * @returns 无返回值。
 */
function resetPopoverState(): void {
  // 取消上一会话挂起的绘制等待与待执行初始聚焦，防止窗口复用后触发过期回调。
  paintWaiter.cancel()
  pendingInitialFocusSessionId = null
}

/**
 * 在独立多选面板首次打开时将焦点落到已选或首个可用选项，且同一会话仅执行一次，避免后续同步和测量抢焦点。
 *
 * @param sessionId 需要执行首次聚焦的目标会话 ID。
 * @param consumePending 是否在本次调用后立即结束该会话的首次聚焦阶段。
 * @returns 无返回值。
 */
function focusInitialMultiSelectOption(sessionId: string, consumePending: boolean): void {
  if (
    pendingInitialFocusSessionId !== sessionId ||
    session.value?.sessionId !== sessionId ||
    session.value.payload.kind !== 'multi-select'
  ) {
    return
  }

  // 若面板内已有可用选项持有焦点，保留当前用户焦点并在合适时机结束首次聚焦阶段。
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null
  const hasFocusedOption =
    activeEl !== null &&
    Boolean(surface.value?.contains?.(activeEl)) &&
    activeEl.getAttribute?.('role') === 'option' &&
    activeEl.getAttribute?.('data-disabled') === null &&
    activeEl.getAttribute?.('aria-disabled') !== 'true'
  if (hasFocusedOption) {
    if (consumePending || typeof document === 'undefined' || document.hasFocus?.()) {
      pendingInitialFocusSessionId = null
    }
    return
  }

  multiSelectPanel.value?.focusInitialOption()
  // 文档已持有窗口焦点或本次来自首次 window focus 兜底时立即消费标记，防止后续同步和尺寸重测抢焦点。
  if (consumePending || typeof document === 'undefined' || document.hasFocus?.()) {
    pendingInitialFocusSessionId = null
  }
}

/**
 * 停止上报即将被卸载的面板尺寸。
 *
 * @returns 无返回值。
 */
function stopSurfaceMeasurement(): void {
  // 清空观测目标使 useResizeObserver 自动断开，并复位上次上报的尺寸快照。
  measuredSurface.value = null
  activeMeasurement = null
}

/**
 * 向主进程报告活动面板的最新边框尺寸。
 *
 * @returns 无返回值。
 */
function reportSurfaceSize(): void {
  const measurement = activeMeasurement
  const element = measuredSurface.value
  // 忽略旧会话和来自相同像素尺寸的重复通知。
  if (!measurement || !element || session.value?.sessionId !== measurement.sessionId) return
  if (surface.value !== element) return
  const rect = element.getBoundingClientRect()
  const width = Math.max(1, Math.ceil(rect.width))
  const height = Math.max(1, Math.ceil(rect.height))
  if (width === measurement.lastWidth && height === measurement.lastHeight) return
  measurement.lastWidth = width
  measurement.lastHeight = height
  bridge.sendFloatingPopoverReady({ sessionId: measurement.sessionId, width, height })
}

// 面板内容变化时继续测量，由主进程重新定位已打开的窗口，组件卸载时自动释放。
useResizeObserver(measuredSurface, reportSurfaceSize, { box: 'border-box' })

/**
 * 同步浮层窗口的明暗模式、强调色与统一对比度前景色，避免主题切换瞬间滞后于媒体查询。
 *
 * @param isDark 当前明暗主题状态。
 * @param primaryColor 当前主题色名称。
 * @param customColor 可选自定义十六进制主题色。
 * @returns 无返回值。
 */
function applyWindowTheme(isDark: boolean, primaryColor?: string, customColor?: string): void {
  const normalized = normalizePrimaryColor(primaryColor)
  const root = document.documentElement

  // 同步根节点明暗类名、原生 color-scheme 与 theme-* 类。
  root.classList.toggle('dark', isDark)
  root.classList.toggle('light', !isDark)
  root.style.colorScheme = isDark ? 'dark' : 'light'
  applyPrimaryColor(normalized, customColor, isDark)

  // 统一同步亮/暗强调色、沉稳实心强调色及随前景明暗自适应的 hover/active 混色方向。
  const resolvedAccent = resolvePrimaryColorHex(normalized, customColor, isDark)
  const resolvedAccentFg = resolveContrastForeground(resolvedAccent)
  const resolvedAccentSolid = resolvePrimarySolidColorHex(normalized, customColor, isDark)
  const resolvedAccentSolidFg = resolvePrimarySolidForeground(normalized, customColor, isDark)
  const resolvedAccentSolidMix = resolvedAccentSolidFg === '#111827' ? 'white' : 'black'
  const { style } = root
  style.setProperty('--z-accent', resolvedAccent)
  style.setProperty('--z-accent-fg', resolvedAccentFg)
  style.setProperty('--z-accent-solid', resolvedAccentSolid)
  style.setProperty('--z-accent-solid-fg', resolvedAccentSolidFg)
  style.setProperty('--z-accent-solid-mix', resolvedAccentSolidMix)
}

/**
 * 统一同步窗口级外观（材质、明暗主题、强调色与背景叠色变量），供菜单与组件浮层共享。
 *
 * @param next 本次打开携带的窗口外观状态。
 * @returns 无返回值。
 */
function applyWindowAppearance(next: OverlayAppearance): void {
  // 缓存当前窗口外观，供系统明暗切换或主色更新事件实时重算。
  appearance = {
    isDark: next.isDark,
    primaryColor: next.primaryColor,
    customColor: next.customColor,
    material: next.material,
    windowBackground: { ...next.windowBackground }
  }
  applyWindowMaterial(next.material)
  applyWindowTheme(next.isDark, next.primaryColor, next.customColor)

  // 同步宿主窗口背景变量及菜单默认回退色，未配置时移除旧覆盖值。
  const { style } = document.documentElement
  const defaults = getDefaultWindowBackground(platform, next.material)
  for (const mode of ['light', 'dark'] as const) {
    const background = next.windowBackground[mode]
    if (background) {
      style.setProperty(`--window-background-${mode}`, background)
    } else {
      style.removeProperty(`--window-background-${mode}`)
    }
    style.setProperty(`--context-menu-default-${mode}`, defaults[mode])
  }
}

/**
 * 切换到菜单模式：先同步窗口外观并清除组件浮层状态，再渲染菜单内容。
 *
 * @param data 本层菜单的内容与窗口外观。
 * @returns 无返回值。
 */
function openMenu(data: ContextMenuOpen): void {
  // 在切换视图前完成窗口外观同步，确保菜单首帧测量直接命中目标主题与材质。
  stopSurfaceMeasurement()
  resetPopoverState()
  session.value = undefined
  document.documentElement.dataset.overlayMode = 'menu'
  applyWindowAppearance(data)
  menuData.value = data
}

/**
 * 清空已隐藏的菜单并复位窗口外观缓存。
 *
 * @returns 无返回值。
 */
function resetMenu(): void {
  const root = document.documentElement
  if (root.dataset.overlayMode !== 'menu') return
  // 组件浮层可能已接管同一窗口，只有菜单模式可以处理菜单重置。
  menuData.value = undefined
  appearance = null
  root.dataset.overlayMode = ''
}

/**
 * 应用窗口外观并上报当前组件浮层会话的初始与后续布局尺寸。
 *
 * @param data 主进程发来的打开载荷。
 * @returns 首次布局测量完成后结束的 Promise。
 */
async function openPopover(data: FloatingPopoverWindowOpen): Promise<void> {
  // 同一次渲染中先卸载菜单并同步窗口外观，确保隐藏窗口以完整不透明度绘制后再上报尺寸。
  stopSurfaceMeasurement()
  resetPopoverState()
  menuData.value = undefined
  pendingInitialFocusSessionId = data.payload.kind === 'multi-select' ? data.sessionId : null
  document.documentElement.dataset.overlayMode = 'popover'
  applyWindowAppearance(data)
  session.value = data

  // 等待面板挂载、字体度量就绪并完成单帧绘制后上报尺寸，向上取整防止亚像素舍入裁切 1px 边框。
  await nextTick()
  if (session.value?.sessionId !== data.sessionId) return
  // 字体已全部加载时跳过多余微任务等待，加速已预热浮层的首次测量。
  if (document.fonts.status !== 'loaded') {
    await document.fonts.ready
    if (session.value?.sessionId !== data.sessionId) return
  }
  // 独立多选面板在首帧绘制前先对齐并聚焦初始选项；若此时隐藏窗口尚未获焦，则在首次窗口 focus 时兜底一次。
  if (data.payload.kind === 'multi-select') {
    focusInitialMultiSelectOption(data.sessionId, false)
  }
  await paintWaiter.wait()
  const element = surface.value
  if (session.value?.sessionId !== data.sessionId || !element) return
  // 记录当前会话测量上下文，触发 ResizeObserver 持续观测并立刻上报首帧尺寸。
  activeMeasurement = { sessionId: data.sessionId, lastWidth: 0, lastHeight: 0 }
  measuredSurface.value = element
  reportSurfaceSize()
}

/**
 * 更新当前窗口会话的组件数据。
 *
 * @param data 本次会话更新。
 * @returns 无返回值。
 */
function syncPopover(data: FloatingPopoverWindowSync): void {
  // 仅更新仍处于活动状态的同一会话。
  const current = session.value
  if (current?.sessionId === data.sessionId) {
    session.value = {
      ...current,
      payload: data.payload,
      workArea: data.workArea ?? current.workArea
    }
  }
}

/**
 * 在窗口隐藏后卸载旧会话并清空未完成的测量与绘制等待。
 *
 * @param sessionId 可卸载的会话 ID。
 * @returns 无返回值。
 */
function resetPopover(sessionId: string): void {
  // 复用根窗口后，延迟重置只能清空匹配的组件会话。
  if (session.value?.sessionId !== sessionId) return
  stopSurfaceMeasurement()
  resetPopoverState()
  session.value = undefined
  appearance = null
  document.documentElement.dataset.overlayMode = ''
}

/**
 * 响应面板即时值变更：先按载荷类型本地回写以支撑连续快速交互，再同步给主进程。
 *
 * @param value 面板最新输出的字符串或多选数组值。
 * @returns 无返回值。
 */
function handleValueUpdate(value: FloatingPopoverValue): void {
  // 无活动会话时忽略面板回传。
  const current = session.value
  if (!current) return
  const { payload } = current

  // 多选载荷按数组逐项比对并立即本地回写，避免同帧连续勾选等待 IPC 往返。
  if (payload.kind === 'multi-select') {
    if (!Array.isArray(value)) return
    if (
      payload.values.length === value.length &&
      payload.values.every((item, index) => Object.is(item, value[index]))
    ) {
      return
    }
    const nextValues = [...value]
    session.value = {
      ...current,
      payload: {
        ...payload,
        values: nextValues
      }
    }
    bridge.sendFloatingPopoverUpdate({
      sessionId: current.sessionId,
      value: nextValues
    })
    return
  }

  // 其余单值面板仅接受字符串载荷，并在值未变化时跳过重复回传。
  if (typeof value !== 'string' || payload.value === value) return

  // 立即更新本地会话状态，避免连续点击日期/时/分或拖拽取色时等待 IPC 往返。
  session.value = {
    ...current,
    payload: {
      ...payload,
      value
    }
  }
  bridge.sendFloatingPopoverUpdate({
    sessionId: current.sessionId,
    value
  })
}

/**
 * 响应面板确认动作并请求主进程关闭浮层窗口。
 *
 * @returns 无返回值。
 */
function handleConfirm(): void {
  // 无活动会话时忽略确认关闭请求。
  const current = session.value
  if (!current) return
  bridge.sendFloatingPopoverClose({
    sessionId: current.sessionId,
    reason: 'confirm'
  })
}

/**
 * 在系统主题切换后统一刷新当前活动浮层（菜单或组件面板）的颜色。
 *
 * @param isDark 最新的系统暗色模式状态。
 * @returns 无返回值。
 */
function onColorSchemeChange(isDark: boolean): void {
  if (!appearance || (!menuData.value && !session.value)) return
  appearance.isDark = isDark
  applyWindowTheme(appearance.isDark, appearance.primaryColor, appearance.customColor)
}

/**
 * 在宿主调整主题色时统一刷新当前活动浮层（菜单或组件面板）的强调色。
 *
 * @param colors 主题色和可选自定义色。
 * @returns 无返回值。
 */
function onPrimaryColorChange(colors: { primaryColor: string; customColor?: string }): void {
  if (!appearance || (!menuData.value && !session.value)) return
  appearance.primaryColor = colors.primaryColor
  if (colors.customColor !== undefined) {
    appearance.customColor = colors.customColor
  }
  applyWindowTheme(appearance.isDark, appearance.primaryColor, appearance.customColor)
}

/**
 * 在独立多选面板首次获得窗口系统焦点时补做一次初始聚焦，确保键盘可直接上下导航。
 *
 * @returns 无返回值。
 */
function handleWindowFocus(): void {
  const current = session.value
  if (!current || current.payload.kind !== 'multi-select') return
  focusInitialMultiSelectOption(current.sessionId, true)
}

/**
 * 在 Escape 上报关闭意图，由主进程恢复调用方焦点。
 *
 * @param event 当前键盘事件。
 * @returns 无返回值。
 */
function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !session.value) return
  event.preventDefault()
  bridge.sendFloatingPopoverClose({ sessionId: session.value.sessionId, reason: 'escape' })
}

// 使用 VueUse 托管明暗变化、首次窗口获焦与 Escape 键监听，卸载时自动清理。
watch(prefersDark, onColorSchemeChange)
useEventListener(window, 'focus', handleWindowFocus)
useEventListener(window, 'keydown', onKeyDown)

/**
 * 在挂载时连接两种浮层模式的 IPC，并在空闲预热期触发字体加载。
 *
 * @returns 无返回值。
 */
function subscribe(): void {
  // 隐藏窗口会被复用，所有 IPC 在组件卸载时统一清理。
  subscriptions = [
    bridge.onContextMenuOpen(openMenu),
    bridge.onContextMenuReset(resetMenu),
    bridge.onFloatingPopoverOpen(openPopover),
    bridge.onFloatingPopoverSync(syncPopover),
    bridge.onFloatingPopoverReset(resetPopover),
    bridge.onUpdatePrimaryColor(onPrimaryColorChange)
  ]
  // 后台预热阶段提前触发字体就绪检测，避免首次打开菜单或组件浮层时额外等待。
  void document.fonts.ready
}

/**
 * 在卸载时清理当前页面注册的监听器。
 *
 * @returns 无返回值。
 */
function unsubscribe(): void {
  // 卸载页面后停止跨窗上报与绘制等待，再释放通信监听。
  resetPopoverState()
  stopSurfaceMeasurement()
  for (const dispose of subscriptions) dispose()
  subscriptions = []
}

onMounted(subscribe)
onBeforeUnmount(unsubscribe)
</script>

<template>
  <ContextMenuWindow v-if="menuData" :data="menuData" />
  <div
    v-else-if="session"
    :key="session.sessionId"
    ref="surface"
    class="floating-popover-surface absolute top-0 left-0 box-border w-max select-none overflow-hidden rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-popover)] font-sans text-[var(--z-fg)] outline-none"
    @contextmenu.prevent
  >
    <div class="floating-popover-content">
      <ZTimePickerPanel
        v-if="session.payload.kind === 'time-picker'"
        :model-value="session.payload.value"
        :clearable="session.payload.clearable"
        :locale="session.payload.locale"
        :visible="true"
        @update:model-value="handleValueUpdate"
        @confirm="handleConfirm"
      />
      <ZDateTimePickerPanel
        v-else-if="session.payload.kind === 'date-time-picker'"
        :model-value="session.payload.value"
        :clearable="session.payload.clearable"
        :locale="session.payload.locale"
        :visible="true"
        @update:model-value="handleValueUpdate"
        @confirm="handleConfirm"
      />
      <ZMultiSelectPanel
        v-else-if="session.payload.kind === 'multi-select'"
        ref="multiSelectPanel"
        :values="session.payload.values"
        :options="session.payload.options"
        :empty-text="session.payload.emptyText"
        :mono="session.payload.mono"
        :min-width="session.payload.minWidth"
        :max-width="session.payload.maxWidth"
        :max-height="session.payload.maxHeight"
        @update:values="handleValueUpdate"
      />
      <ZColorPickerPanel
        v-else-if="session.payload.kind === 'color-picker'"
        :model-value="session.payload.value"
        :presets="session.payload.presets"
        :title="session.payload.title"
        @update:model-value="handleValueUpdate"
        @confirm="handleConfirm"
      />
    </div>
  </div>
</template>

<style>
/* 基础明暗语义变量、--z-popover 与滚动条已由 tokens.css（html.light / html.dark）统一提供；此处仅保留独立组件浮层的边界高光与浅色实底面板控件微调。 */
html.light .floating-popover-surface {
  --z-card-border: rgba(0, 0, 0, 0.09);
  --z-control: #ffffff;
  --z-control-hover: rgba(0, 0, 0, 0.05);
  --z-control-active: rgba(0, 0, 0, 0.085);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.82);
}

html.dark .floating-popover-surface {
  --z-card-border: rgba(255, 255, 255, 0.11);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
</style>
