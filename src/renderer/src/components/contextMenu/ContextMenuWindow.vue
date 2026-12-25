<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue'
import { Check, ChevronRight } from 'lucide-vue-next'
import ZIcon from '@ui/components/ZIcon.vue'
import { createPaintWaiter } from '@renderer/utils/waitForPaint'
import type {
  ContextMenuOpen,
  ContextMenuPositioned,
  ContextMenuRequest,
  ContextMenuSubmenuState,
  GlassContextMenuBridge,
  GlassContextMenuItem,
  MenuSize
} from '@shared/contextMenu'

const bridge = window.ztools as Window['ztools'] & GlassContextMenuBridge
const props = defineProps<{ data: ContextMenuOpen }>()
const entries = ref<GlassContextMenuItem[]>([])
const menuRole = ref<'menu' | 'listbox'>('menu')
const hasLeadingSlot = ref(false)
const active = ref(-1)
const childIndex = ref<number | null>(null)
const surface = ref<HTMLElement | null>(null)
const limits = ref<MenuSize>({ width: 0, height: 0 })
const widthLimits = ref<{ minWidth?: number; maxWidth?: number }>({})
const positioned = ref(false)
const transitionsReady = ref(false)
const menuKey = ref('')
let request: ContextMenuRequest | null = null
const paintWaiter = createPaintWaiter()
let unsubscribe: Array<() => void> = []

/**
 * 校验收到的层级事件是否与当前活动菜单请求完全匹配。
 * @param data 主进程发来的请求及层级标识。
 * @returns 请求、深度与层级 ID 全部匹配时返回 true。
 */
function isCurrentRequest(data: ContextMenuRequest): boolean {
  return Boolean(
    request &&
    data.requestId === request.requestId &&
    data.depth === request.depth &&
    data.levelId === request.levelId
  )
}

const menuStyle = computed(() => {
  // 根菜单接收触发器传入的宽度区间，子菜单回退默认宽度并统一夹紧到工作区尺寸。
  const maxWorkWidth = Math.max(0, limits.value.width)
  const rawMin = widthLimits.value.minWidth ?? 176
  const rawMax = Math.max(rawMin, widthLimits.value.maxWidth ?? 280)
  return {
    minWidth: `${Math.min(rawMin, maxWorkWidth)}px`,
    maxWidth: `${Math.min(rawMax, maxWorkWidth)}px`,
    maxHeight: `${limits.value.height}px`
  }
})

/**
 * 整理当前菜单层的分割线。
 * @param items 当前层级的原始条目。
 * @returns 可以渲染的条目。
 */
function normalizeEntries(items: GlassContextMenuItem[]): GlassContextMenuItem[] {
  const result: GlassContextMenuItem[] = []
  // 每组菜单只保留有效条目之间的一条分割线。
  for (const item of items) {
    if (
      (item.type === 'separator' || item.separatorBefore) &&
      result.length &&
      result.at(-1)?.type !== 'separator'
    ) {
      result.push({ type: 'separator' })
    }
    if (item.type !== 'separator') result.push(item)
  }
  if (result.at(-1)?.type === 'separator') result.pop()
  return result
}

/**
 * 在窗口隐藏后清空菜单状态并卸载旧节点，避免下次复用窗口时残留旧画面与交互态。
 *
 * @returns 无返回值。
 */
function resetMenuState(): void {
  // 复位当前请求与全部响应式交互态，释放未完成的绘制等待与旧 DOM 按钮。
  request = null
  paintWaiter.cancel()
  positioned.value = false
  transitionsReady.value = false
  menuRole.value = 'menu'
  entries.value = []
  hasLeadingSlot.value = false
  active.value = -1
  childIndex.value = null
  menuKey.value = ''
  widthLimits.value = {}
}

/**
 * 判断条目是否可以通过键盘或鼠标操作。
 * @param item 待检查的菜单项。
 * @returns 条目存在且可以操作时为 true。
 */
function isEnabled(item: GlassContextMenuItem | undefined): item is GlassContextMenuItem {
  return Boolean(item && item.type !== 'separator' && !item.disabled && item.enabled !== false)
}

/**
 * 渲染当前菜单层级并在窗口显示前测量实际尺寸，确保新帧已完成绘制。
 *
 * @param data 本次请求的菜单项、工作区、宽度限制与角色信息。
 * @returns 提交当前菜单尺寸后结束的 Promise。
 */
async function openMenu(data: ContextMenuOpen): Promise<void> {
  // 准备新请求前取消旧等待、复位行过渡并更新容器键，窗口级外观已由 FloatingOverlayWindow 统一同步。
  const current = { requestId: data.requestId, depth: data.depth, levelId: data.levelId }
  request = current
  paintWaiter.cancel()
  positioned.value = false
  transitionsReady.value = false
  menuRole.value = data.role === 'listbox' ? 'listbox' : 'menu'
  active.value = -1
  childIndex.value = null
  limits.value = data.workArea
  widthLimits.value = { minWidth: data.minWidth, maxWidth: data.maxWidth }
  menuKey.value = `${data.requestId}-${data.levelId}`

  entries.value = normalizeEntries(data.items)
  hasLeadingSlot.value = entries.value.some(
    (item) => Boolean(item.icon) || item.type === 'checkbox'
  )
  if (!entries.value.length) {
    closeMenu()
    return
  }

  // listbox 模式默认高亮首个已勾选且可操作项，普通 menu 保持未选中起点。
  const initialActiveIndex =
    menuRole.value === 'listbox'
      ? entries.value.findIndex((item) => isEnabled(item) && Boolean(item.checked))
      : -1
  active.value = initialActiveIndex

  // 等待 DOM 挂载与字形就绪后完成初始滚动定位，再经单帧绘制等待后上报尺寸。
  await nextTick()
  if (request !== current) return
  // 字体已全部加载时跳过多余微任务等待，降低热启动打开延迟。
  if (document.fonts.status !== 'loaded') {
    await document.fonts.ready
    if (request !== current) return
  }
  const element = surface.value
  if (!element) return
  element.scrollTop = 0
  if (initialActiveIndex >= 0) {
    element
      .querySelector(`[data-row="${initialActiveIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
    // 隐藏窗口尚未缩放到最终尺寸，重置根节点滚动避免外层视口发生偏移。
    document.documentElement.scrollTop = 0
    document.body.scrollTop = 0
  }
  await paintWaiter.wait()
  const readyElement = surface.value
  if (request !== current || !readyElement) return
  bridge.sendContextMenuReady({
    ...current,
    width: readyElement.offsetWidth,
    height: readyElement.offsetHeight
  })
}

/**
 * 定位完成后启用交互并在下一帧放行行过渡，键盘进入时高亮第一个可操作项。
 *
 * @param data 主进程确认的层级、展开方向和键盘进入选项。
 * @returns 无返回值。
 */
function positionMenu(data: ContextMenuPositioned): void {
  if (!isCurrentRequest(data)) return
  const firstPosition = !positioned.value
  // 首次定位时切换为就绪态，允许后续指针与键盘交互生效。
  if (firstPosition) {
    positioned.value = true
  }
  // DOM 焦点用于监听按键，窗口焦点由主进程按展开方式决定。
  surface.value?.focus({ preventScroll: true })
  if (data.focusFirst && active.value < 0) moveActive(1)
  if (!firstPosition) return
  // 下一帧再放行菜单行交互过渡，避免初始键盘高亮触发多余的颜色渐变。
  window.requestAnimationFrame(() => {
    if (isCurrentRequest(data) && positioned.value) {
      transitionsReady.value = true
    }
  })
}

/**
 * 同步主进程确认的子菜单展开条目。
 * @param data 父菜单标识和展开的条目索引。
 * @returns 无返回值。
 */
function updateSubmenuState(data: ContextMenuSubmenuState): void {
  if (isCurrentRequest(data)) {
    childIndex.value = data.parentIndex
  }
}

/**
 * 收起当前层之后的子菜单。
 * @param grace 是否为指针跨越窗口间距保留时间。
 * @returns 无返回值。
 */
function closeSubmenus(grace = false): void {
  if (request && positioned.value) {
    bridge.sendContextMenuCloseSubmenus({ ...request, grace })
  }
}

/**
 * 将指针进入事件发送给主进程，取消父菜单的延迟收起。
 * @returns 无返回值。
 */
function enterMenu(): void {
  if (request && positioned.value) {
    bridge.sendContextMenuSubmenuEnter(request)
  }
}

/**
 * 请求在当前条目旁展开独立的子菜单窗口。
 * @param index 打开子菜单的条目索引。
 * @param focusFirst 是否高亮子菜单的第一个可操作项。
 * @returns 无返回值。
 */
function openSubmenu(index: number, focusFirst: boolean): void {
  const item = entries.value[index]
  if (!request || !positioned.value || !isEnabled(item) || !item.submenu?.length) {
    return
  }
  const row = surface.value?.querySelector(`[data-row="${index}"]`)
  if (!row) return

  // 行的位置以当前窗口为原点，主进程负责转换屏幕坐标并处理翻转。
  const { top, bottom, height } = row.getBoundingClientRect()
  bridge.sendContextMenuOpenSubmenu({
    ...request,
    depth: request.depth + 1,
    parentIndex: index,
    parentRowRect: { top, bottom, height },
    items: toRaw(item.submenu),
    focusFirst
  })
}

/**
 * 更新指针所在菜单项，并在进入带子菜单的条目时展开下一级。
 * @param index 指针所在的条目索引。
 * @returns 无返回值。
 */
function highlightRow(index: number): void {
  if (!positioned.value) return
  const entry = entries.value[index]
  if (!isEnabled(entry)) return
  active.value = index
  if (entry.submenu?.length) openSubmenu(index, false)
  else closeSubmenus(true)
}

/**
 * 展开父级条目或向主进程提交选中的命令。
 * @param index 被激活的条目索引。
 * @returns 无返回值。
 */
function activateRow(index: number): void {
  const entry = entries.value[index]
  if (!request || !positioned.value || !isEnabled(entry)) return
  if (entry.submenu?.length) openSubmenu(index, true)
  else if (entry.id) bridge.sendContextMenuSelect({ ...request, id: entry.id })
}

/**
 * 在当前菜单层循环遍历可操作条目。
 * @param step 导航方向，向下为 1，向上为 -1。
 * @returns 无返回值。
 */
function moveActive(step: 1 | -1): void {
  const count = entries.value.length
  let index = active.value < 0 && step < 0 ? 0 : active.value
  // 跳过禁用项和分割线，在菜单受限滚动时将高亮项带回可见区域。
  for (let i = 0; i < count; i++) {
    index = (index + step + count) % count
    if (!isEnabled(entries.value[index])) continue
    if (childIndex.value !== index) closeSubmenus()
    active.value = index
    surface.value?.querySelector(`[data-row="${index}"]`)?.scrollIntoView({ block: 'nearest' })
    return
  }
}

/**
 * 关闭菜单并将焦点交还给父菜单或调用方。
 * @param all 是否关闭整个菜单栈。
 * @returns 无返回值。
 */
function closeMenu(all = false): void {
  if (request) bridge.sendContextMenuClose({ ...request, refocusCaller: true, all })
}

/**
 * 处理弹窗内的方向导航、选择和逐级退出。
 * @param event 浏览器按键事件。
 * @returns 无返回值。
 */
function handleKeydown(event: KeyboardEvent): void {
  if (!request) return
  // 打开过渡期内按下 Escape 也应立即取消菜单，防止快速按键被吞。
  if (!positioned.value) {
    if (event.key === 'Escape') {
      closeMenu(true)
      event.preventDefault()
    }
    return
  }

  // 菜单自己消费导航按键，避免按钮默认行为造成重复选择。
  switch (event.key) {
    case 'ArrowDown':
    case 'ArrowUp':
      moveActive(event.key === 'ArrowDown' ? 1 : -1)
      break
    case 'ArrowRight':
      openSubmenu(active.value, true)
      break
    case 'ArrowLeft':
    case 'Escape': {
      if (request.depth > 0) closeMenu()
      else if (childIndex.value !== null) closeSubmenus()
      else if (event.key === 'Escape') closeMenu()
      break
    }
    case 'Enter':
    case ' ':
      activateRow(active.value)
      break
    case 'Tab':
      closeMenu(true)
      break
    default:
      return
  }
  event.preventDefault()
}

watch(() => props.data, openMenu, { immediate: true })

onMounted(() => {
  // 窗口级打开、重置与外观同步由 FloatingOverlayWindow 负责；此处仅订阅层级交互通知。
  unsubscribe = [
    bridge.onContextMenuPositioned(positionMenu),
    bridge.onContextMenuSubmenuState(updateSubmenuState)
  ]
  window.addEventListener('keydown', handleKeydown)
})
onBeforeUnmount(() => {
  // 切换模式时取消未完成的测量和绘制等待，并清理层级监听。
  resetMenuState()
  for (const removeListener of unsubscribe) removeListener()
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div
    v-if="entries.length"
    :key="menuKey"
    ref="surface"
    :role="menuRole"
    class="glass-context-menu absolute top-0 left-0 box-border w-max select-none overflow-x-hidden overflow-y-auto rounded-[8px] border border-solid border-[var(--z-card-border)] font-sans text-[var(--z-fg)] outline-none"
    :class="{
      'is-preparing': !positioned || !transitionsReady
    }"
    :style="menuStyle"
    tabindex="-1"
    @pointerenter="enterMenu"
    @pointerover.self="closeSubmenus(true)"
    @scroll="closeSubmenus()"
    @contextmenu.prevent
  >
    <div role="none" class="glass-context-menu-content p-1" @pointerover.self="closeSubmenus(true)">
      <template v-for="(item, index) in entries" :key="`${menuKey}-${index}`">
        <div
          v-if="item.type === 'separator'"
          role="separator"
          class="mx-1.5 my-1 h-px bg-[var(--z-divider)]"
          @pointerenter="closeSubmenus(true)"
        />
        <button
          v-else
          type="button"
          tabindex="-1"
          :data-row="index"
          :role="
            menuRole === 'listbox'
              ? 'option'
              : item.type === 'checkbox'
                ? 'menuitemcheckbox'
                : 'menuitem'
          "
          :aria-selected="menuRole === 'listbox' ? Boolean(item.checked) : undefined"
          :aria-checked="
            menuRole === 'menu' && item.type === 'checkbox' ? Boolean(item.checked) : undefined
          "
          :aria-haspopup="item.submenu?.length ? 'menu' : undefined"
          :aria-expanded="item.submenu?.length ? childIndex === index : undefined"
          :disabled="!isEnabled(item)"
          class="glass-context-menu-row flex w-full cursor-pointer appearance-none items-center justify-between gap-2.5 rounded-[6px] border-0 bg-transparent px-2.5 py-[6px] text-left text-[13px] leading-[1.35] text-inherit outline-none transition-colors duration-100 motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-40"
          :class="{
            'is-active': active === index || childIndex === index,
            'is-checked': item.type === 'checkbox' && item.checked,
            'is-danger': item.danger
          }"
          @pointerenter="highlightRow(index)"
          @mousedown.prevent
          @click="activateRow(index)"
        >
          <span class="inline-flex min-w-0 flex-1 items-center gap-2">
            <span
              v-if="hasLeadingSlot"
              class="inline-flex size-4 shrink-0 items-center justify-center"
            >
              <Check
                v-if="item.type === 'checkbox' && item.checked"
                class="size-3.5 text-[var(--z-accent)]"
                :stroke-width="2.4"
              />
              <ZIcon v-else-if="item.icon" :name="item.icon" :size="14" class="opacity-85" />
            </span>
            <span class="min-w-0 flex-1">
              <span
                class="block truncate"
                :class="[
                  item.type === 'checkbox' && item.checked && 'font-medium',
                  item.mono && 'font-mono text-[12.5px] font-medium tracking-[0.01em]'
                ]"
              >
                {{ item.label }}
              </span>
              <span
                v-if="item.description"
                class="mt-0.5 block truncate text-[11px] font-normal leading-[1.35] text-[var(--z-fg-secondary)]"
              >
                {{ item.description }}
              </span>
            </span>
          </span>
          <ChevronRight
            v-if="item.submenu?.length"
            class="size-3.5 shrink-0 text-[var(--z-fg-secondary)]"
          />
          <span
            v-else-if="item.shortcut"
            class="shrink-0 font-mono text-[11px] tabular-nums text-[var(--z-fg-secondary)]"
            >{{ item.shortcut }}</span
          >
        </button>
      </template>
    </div>
  </div>
</template>

<style>
/* 明暗主题变量与滚动条显式限定在 .glass-context-menu，避免 scoped :global 编译成裸 html.dark/html.light 规则。 */
html.light .glass-context-menu {
  color-scheme: light;
  --z-fg: #333333;
  --z-fg-secondary: #616161;
  --z-fg-muted: #6e6e73;
  --z-card-border: rgba(0, 0, 0, 0.09);
  --z-divider: rgba(0, 0, 0, 0.075);
  --z-danger: #ef4444;
  --z-danger-soft: rgba(239, 68, 68, 0.12);
  --z-selection-base: rgba(0, 0, 0, 0.045);
  --z-selection-bg: color-mix(in srgb, var(--z-accent) 13%, var(--z-selection-base));
  --z-selection-border: color-mix(in srgb, var(--z-accent) 26%, rgba(0, 0, 0, 0.08));
  --z-checked-bg: color-mix(in srgb, var(--z-accent) 7%, rgba(0, 0, 0, 0.02));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65);
}

html.dark .glass-context-menu {
  color-scheme: dark;
  --z-fg: #f3f4f6;
  --z-fg-secondary: #bfc0c3;
  --z-fg-muted: #9ca3af;
  --z-card-border: rgba(255, 255, 255, 0.11);
  --z-divider: rgba(255, 255, 255, 0.08);
  --z-danger: #f87171;
  --z-danger-soft: rgba(248, 113, 113, 0.18);
  --z-selection-base: rgba(255, 255, 255, 0.085);
  --z-selection-bg: color-mix(in srgb, var(--z-accent) 18%, var(--z-selection-base));
  --z-selection-border: color-mix(in srgb, var(--z-accent) 30%, rgba(255, 255, 255, 0.12));
  --z-checked-bg: color-mix(in srgb, var(--z-accent) 10%, rgba(255, 255, 255, 0.035));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

html.light .glass-context-menu::-webkit-scrollbar-thumb {
  background-color: rgba(0, 0, 0, 0.16) !important;
}

html.light .glass-context-menu::-webkit-scrollbar-thumb:hover {
  background-color: rgba(0, 0, 0, 0.28) !important;
}

html.light .glass-context-menu::-webkit-scrollbar-thumb:active {
  background-color: rgba(0, 0, 0, 0.4) !important;
}

html.dark .glass-context-menu::-webkit-scrollbar-thumb {
  background-color: rgba(255, 255, 255, 0.18) !important;
}

html.dark .glass-context-menu::-webkit-scrollbar-thumb:hover {
  background-color: rgba(255, 255, 255, 0.32) !important;
}

html.dark .glass-context-menu::-webkit-scrollbar-thumb:active {
  background-color: rgba(255, 255, 255, 0.46) !important;
}
</style>

<style scoped>
/* 仅屏蔽准备期与首帧高亮时的行过渡，避免初始键盘高亮触发多余颜色渐变。 */
.glass-context-menu.is-preparing .glass-context-menu-row,
.glass-context-menu.is-preparing .glass-context-menu-row * {
  transition: none !important;
  animation: none !important;
}

.glass-context-menu-row {
  font-family: inherit;
}

.glass-context-menu-row.is-checked:not(.is-active) {
  background: var(--z-checked-bg);
}

.glass-context-menu-row.is-active {
  background: var(--z-selection-bg);
}

.glass-context-menu-row.is-danger {
  color: var(--z-danger);
}

.glass-context-menu-row.is-danger.is-active {
  background: var(--z-danger-soft);
}
</style>
