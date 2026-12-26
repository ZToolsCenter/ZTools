<script setup lang="ts">
import {
  ZAdaptiveIcon,
  ZButton,
  ZCard,
  ZDropdown,
  ZEmpty,
  ZIcon,
  ZIconBox,
  ZInput,
  ZTooltip,
  type ZDropdownItem
} from '@ui'
import { Terminal } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { VueDraggable, type DraggableEvent } from 'vue-draggable-plus'
import { useToast } from '@/components'
import type { PanelMutation, PanelMutationResult } from '@shared/commandService'
import { getPanelItemKey } from '@shared/commandService'

const { success, error, warning, confirm } = useToast()

interface PinnedCommand {
  name: string
  path: string
  icon?: string
  type?: string
  subType?: string
  featureCode?: string
  pluginName?: string
  pluginExplain?: string
  cmdType?: string
}

interface PinnedFolder {
  isFolder: true
  id: string
  name: string
  items: PinnedCommand[]
}

type PinnedItem = PinnedCommand | PinnedFolder

// 过滤交互控件，防止点击按钮、重命名输入框或可编辑文件夹标题时误触排序拖拽。
const DRAG_INTERACTIVE_FILTER = 'button, input, a, .folder-name-editable, .folder-rename-input'

const topLevelGroup = {
  name: 'super-panel-top',
  pull: true,
  put: false
}

const folderChildrenGroup = {
  name: 'super-panel-folder-items',
  pull: true,
  /**
   * 仅允许普通指令拖入文件夹内部，禁止文件夹嵌套合并。
   *
   * @param _to 目标 Sortable 实例。
   * @param _from 来源 Sortable 实例。
   * @param dragEl 当前被拖拽的 DOM 节点。
   * @returns 可放进文件夹时返回 true，否则返回 false。
   */
  put: (_to: unknown, _from: unknown, dragEl: HTMLElement): boolean =>
    !dragEl.classList.contains('folder-card')
}

const emit = defineEmits<{
  /** 请求打开添加内容详情层，参数为可选的目标文件夹键。 */
  (e: 'add', containerKey?: string): void
}>()

const loading = ref(true)
const mutating = ref(false)
const pinnedItems = ref<PinnedItem[]>([])
const renamingKey = ref<string | null>(null)
const renameDraft = ref('')
// 标记本次编辑已结束，阻止退出编辑态后触发的 blur 再次提交。
let renameSettled = false
// 记录加载失败的指令图标地址，失败时统一回退到默认图标占位盒。
const failedIcons = ref<Set<string>>(new Set())

/**
 * 判断指定指令图标是否已加载失败。
 *
 * @param src 指令图标地址。
 * @returns 已记录为失败时返回 true，否则返回 false。
 */
function isIconFailed(src?: string): boolean {
  return Boolean(src && failedIcons.value.has(src))
}

/**
 * 记录加载失败的指令图标地址以切换至兜底占位图标。
 *
 * @param src 加载失败的指令图标地址。
 * @returns 无返回值。
 */
function markIconFailed(src?: string): void {
  if (!src || failedIcons.value.has(src)) return
  // 替换 Set 引用以触发响应式刷新。
  const next = new Set(failedIcons.value)
  next.add(src)
  failedIcons.value = next
}

/**
 * 判断面板项目是否为文件夹。
 *
 * @param item 面板项目。
 * @returns 是否为文件夹。
 */
function isFolder(item: PinnedItem): item is PinnedFolder {
  return Boolean((item as PinnedFolder)?.isFolder)
}

/**
 * 读取面板固定内容结构。
 *
 * @returns 列表加载完成后结束的 Promise。
 */
async function loadPanelItems(): Promise<void> {
  try {
    pinnedItems.value = (await window.ztools.internal.getSuperPanelState()) || []
  } catch (err) {
    console.error('加载超级面板内容失败:', err)
  }
}

/**
 * 在挂载重命名输入框时聚焦并选中默认文本（避免 v-for 内字符串 ref 收集为数组）。
 *
 * @param el 模板函数 ref 传入的组件实例或 DOM 元素。
 * @returns 无返回值。
 */
function focusRenameInputOnMount(el: unknown): void {
  if (!el || typeof el !== 'object') return
  // 兼容 ZInput 实例与原生输入框，挂载后立即聚焦并全选原文件夹名称。
  if ('focus' in el && typeof el.focus === 'function') {
    el.focus()
    if ('select' in el && typeof el.select === 'function') {
      el.select()
    }
  }
}

/**
 * 进入文件夹名称的内联编辑状态并聚焦选中原文本。
 *
 * @param folder 要重命名的文件夹。
 * @returns 无返回值。
 */
function startRenameFolder(folder: PinnedFolder): void {
  renamingKey.value = getPanelItemKey(folder)
  renameDraft.value = folder.name
  renameSettled = false
}

/**
 * 取消文件夹重命名并丢弃未提交的草稿。
 *
 * @returns 无返回值。
 */
function cancelRenameFolder(): void {
  // 先标记结束再清空状态，确保随后触发的 blur 不再提交。
  renameSettled = true
  renamingKey.value = null
  renameDraft.value = ''
}

/**
 * 校验并提交文件夹新名称，由主进程统一持久化后刷新列表。
 *
 * @param folder 要重命名的文件夹。
 * @returns 无返回值。
 */
function confirmRenameFolder(folder: PinnedFolder): void {
  const folderKey = getPanelItemKey(folder)
  if (renamingKey.value !== folderKey || renameSettled) return
  // 同步结束本次编辑，避免后续 blur 或重复回车重复提交。
  renameSettled = true
  renamingKey.value = null
  const nextName = renameDraft.value.trim()
  renameDraft.value = ''
  if (!nextName) {
    warning('文件夹名称不能为空')
    return
  }
  if (nextName === folder.name) return
  void submitMutation({ action: 'rename', key: folderKey, name: nextName }).then((ok) => {
    if (ok) success('文件夹名称已更新')
  })
}

/**
 * 处理内联重命名输入框的回车提交与 Esc 取消快捷键。
 *
 * @param event 原生键盘事件。
 * @param folder 正在重命名的文件夹。
 * @returns 无返回值。
 */
function handleRenameKeydown(event: KeyboardEvent, folder: PinnedFolder): void {
  // 拦截 Enter 提交与 Escape 取消，避免 Escape 冒泡触发插件级退出逻辑。
  if (event.key === 'Enter') {
    event.preventDefault()
    confirmRenameFolder(folder)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelRenameFolder()
  }
}

/**
 * 深拷贝面板项目列表（含文件夹子项数组），用于拖拽前快照留存与异常回滚。
 *
 * @param items 待拷贝的面板项目列表。
 * @returns 与原引用隔离的面板项目快照。
 */
function clonePinnedItems(items: PinnedItem[]): PinnedItem[] {
  return items.map((item) =>
    isFolder(item) ? { ...item, items: item.items.map((child) => ({ ...child })) } : { ...item }
  )
}

/**
 * 提交面板内容变更，并用主进程返回的最新快照刷新本地列表；若保存失败或 IPC 抛错则回滚至变更前快照。
 *
 * @param operation 面板内容操作。
 * @param fallbackSnapshot 可选的变更前本地快照（拖拽乐观更新场景传入）。
 * @returns 操作是否成功。
 */
async function submitMutation(
  operation: PanelMutation,
  fallbackSnapshot?: PinnedItem[]
): Promise<boolean> {
  const rollbackSnapshot = fallbackSnapshot ?? clonePinnedItems(pinnedItems.value)
  if (mutating.value) {
    // 并发拖拽被拦截时立即恢复变更前快照，避免界面残留未持久化的顺序。
    if (fallbackSnapshot) {
      pinnedItems.value = clonePinnedItems(fallbackSnapshot)
    }
    return false
  }
  mutating.value = true
  try {
    const result: PanelMutationResult =
      await window.ztools.internal.mutateSuperPanelPinned(operation)
    if (!result.success) {
      // 优先采用主进程返回的权威列表，未提供有效数组时回滚至本地快照。
      pinnedItems.value = Array.isArray(result.items)
        ? result.items
        : clonePinnedItems(rollbackSnapshot)
      error(result.error || '操作失败')
      return false
    }
    pinnedItems.value = Array.isArray(result.items) ? result.items : []
    return true
  } catch (err: any) {
    console.error('更新超级面板内容失败:', err)
    // IPC 抛错时先立即回滚本地列表，再向主进程重新拉取以保证与数据库一致。
    pinnedItems.value = clonePinnedItems(rollbackSnapshot)
    error(err?.message || '操作失败')
    await loadPanelItems()
    return false
  } finally {
    mutating.value = false
  }
}

/**
 * 删除面板项目或文件夹内单个指令。
 *
 * @param key 项目身份键。
 * @param name 项目显示名称。
 * @param parentKey 若目标位于文件夹内，则为所属文件夹键。
 * @returns 操作完成后结束的 Promise。
 */
async function removePinnedItem(key: string, name: string, parentKey?: string): Promise<void> {
  const confirmed = await confirm({
    title: '删除面板内容',
    message: parentKey ? `确定从「${name}」中移除该指令吗？` : `确定从超级面板删除「${name}」吗？`,
    type: 'danger',
    confirmText: '删除',
    cancelText: '取消'
  })
  if (!confirmed) return

  const ok = await submitMutation({ action: 'remove', key })
  if (ok) success(`已删除「${name}」`)
}

/**
 * 解散文件夹并把内部指令放回顶层。
 *
 * @param folder 目标文件夹。
 * @returns 操作完成后结束的 Promise。
 */
async function ungroupFolder(folder: PinnedFolder): Promise<void> {
  const key = getPanelItemKey(folder)
  const ok = await submitMutation({ action: 'ungroup', key })
  if (ok) success(`已解散文件夹「${folder.name}」`)
}

/**
 * 把文件夹内的指令移出到顶层。
 *
 * @param folder 所属文件夹。
 * @param command 内部指令。
 * @returns 操作完成后结束的 Promise。
 */
async function moveOutOfFolder(folder: PinnedFolder, command: PinnedCommand): Promise<void> {
  const folderIndex = pinnedItems.value.indexOf(folder)
  const nextTopLevel = pinnedItems.value[folderIndex + 1]
  // 留在原文件夹之后，避免移出后位置跳回列表末尾。
  const beforeKey = nextTopLevel ? getPanelItemKey(nextTopLevel) : undefined
  const ok = await submitMutation({
    action: 'move',
    sourceKey: getPanelItemKey(command),
    beforeKey
  })
  if (ok) success(`已将「${command.name}」移出文件夹`)
}

const draggingKey = ref<string | null>(null)
const dragOverKey = ref<string | null>(null)
// 拖拽开始前留存的列表快照，供取消拖拽或 IPC 保存失败时回滚乐观更新。
let dragSnapshot: PinnedItem[] | null = null
// 标记当前是否存在进行中的拖拽会话，避免 dragstart 与 Sortable 异步 start 互相覆盖状态。
let dragSessionActive = false
// 标记本次拖拽已被 Esc 或浏览器取消结束，阻止 Sortable 持久化临时 DOM 顺序。
let dragCancelled = false
// 标记本轮拖拽期间是否发生过有效原生 drop，用以区分真实落点与取消后的 dragend。
let receivedValidDrop = false
// 标记本次拖拽已由标题合并区或移出放置区接管，阻止 Sortable 后续 update/add 双触发。
let dropHandledByCustomZone = false
// 标记窗口级取消拖拽监听器是否已挂载，确保解绑对称不泄露。
let activeDragListenersAttached = false

/**
 * 捕获当前面板列表快照（同一轮拖拽仅采集一次），作为取消或保存失败时的回滚基准。
 *
 * @returns 无返回值。
 */
function captureDragSnapshot(): void {
  if (!dragSnapshot) {
    dragSnapshot = clonePinnedItems(pinnedItems.value)
  }
}

/**
 * 取出并消费本轮拖拽前留存的快照；若尚未捕获则退回拷贝当前列表。
 *
 * @returns 用于失败回滚的列表快照。
 */
function consumeDragSnapshot(): PinnedItem[] {
  const snapshot = dragSnapshot ?? clonePinnedItems(pinnedItems.value)
  dragSnapshot = null
  return snapshot
}

/**
 * 捕获拖拽期间的 Esc 按键并置位取消标记，防止取消拖拽时临时 DOM 顺序被持久化。
 *
 * @param event 窗口捕获阶段键盘事件。
 * @returns 无返回值。
 */
function handleWindowKeydownCapture(event: KeyboardEvent): void {
  if (!dragSessionActive || event.key !== 'Escape') return
  // 标记本轮拖拽已取消，并阻止 Esc 冒泡误触插件退出逻辑。
  dragCancelled = true
  event.stopPropagation()
}

/**
 * 捕获拖拽期间发生的真实原生 drop 事件，标记本轮拖拽存在有效落点。
 *
 * @returns 无返回值。
 */
function handleWindowDropCapture(): void {
  if (!dragSessionActive || dragCancelled) return
  receivedValidDrop = true
}

/**
 * 捕获原生 dragend 事件，在未发生有效 drop 或 dropEffect 为 none 时判定为取消拖拽。
 *
 * @param event 窗口捕获阶段 dragend 事件。
 * @returns 无返回值。
 */
function handleWindowDragEndCapture(event: DragEvent): void {
  if (!dragSessionActive || dropHandledByCustomZone) return
  if (!receivedValidDrop || event.dataTransfer?.dropEffect === 'none') {
    dragCancelled = true
  }
}

/**
 * 在原生 dragend 冒泡阶段兜底收尾：当非 Sortable 触发的原生拖拽结束时恢复快照并清理拖拽状态。
 *
 * @returns 无返回值。
 */
function handleWindowDragEndBubble(): void {
  if (!dragSessionActive) return
  if (!dropHandledByCustomZone && dragCancelled) {
    restoreDragSnapshot()
  }
  clearDragState()
}

/**
 * 捕获触摸中断事件（touchcancel），在 Sortable fallback 触摸拖拽被系统取消时阻止持久化临时排序。
 *
 * @returns 无返回值。
 */
function handleWindowTouchCancelCapture(): void {
  if (!dragSessionActive || dropHandledByCustomZone) return
  dragCancelled = true
}

/**
 * 在拖拽会话激活期间挂载窗口捕获监听器，及时捕捉 Esc、touchcancel 与原生取消信号。
 *
 * @returns 无返回值。
 */
function attachActiveDragListeners(): void {
  if (activeDragListenersAttached || typeof window === 'undefined') return
  window.addEventListener('keydown', handleWindowKeydownCapture, true)
  window.addEventListener('touchcancel', handleWindowTouchCancelCapture, true)
  window.addEventListener('drop', handleWindowDropCapture, true)
  window.addEventListener('dragend', handleWindowDragEndCapture, true)
  window.addEventListener('dragend', handleWindowDragEndBubble, false)
  activeDragListenersAttached = true
}

/**
 * 移除拖拽期间挂载的窗口级捕获监听器，避免卸载或空闲时残留监听。
 *
 * @returns 无返回值。
 */
function detachActiveDragListeners(): void {
  if (!activeDragListenersAttached || typeof window === 'undefined') return
  window.removeEventListener('keydown', handleWindowKeydownCapture, true)
  window.removeEventListener('touchcancel', handleWindowTouchCancelCapture, true)
  window.removeEventListener('drop', handleWindowDropCapture, true)
  window.removeEventListener('dragend', handleWindowDragEndCapture, true)
  window.removeEventListener('dragend', handleWindowDragEndBubble, false)
  activeDragListenersAttached = false
}

/**
 * 开启新一轮拖拽会话，初始化快照、取消标记与全局监听。
 *
 * @param key 当前拖拽项目身份键。
 * @param forceReset 是否强制开启全新会话（原生 dragstart 传入 true）。
 * @returns 无返回值。
 */
function beginDragSession(key: string | null, forceReset: boolean): void {
  if (forceReset || !dragSessionActive) {
    dragSessionActive = true
    dragCancelled = false
    receivedValidDrop = false
    dropHandledByCustomZone = false
    dragSnapshot = null
    captureDragSnapshot()
    attachActiveDragListeners()
  }
  if (key) {
    draggingKey.value = key
  }
}

/**
 * 判断本轮 Sortable 结束/更新事件是否属于被用户取消的拖拽（按 Esc 或无有效 drop 的 dragend）。
 *
 * @param event Sortable 回调事件对象。
 * @returns 本次拖拽已取消时返回 true，否则返回 false。
 */
function isDragEventCancelled(event?: DraggableEvent<unknown>): boolean {
  if (dragCancelled) return true
  const originalEvent = (event as { originalEvent?: Event } | undefined)?.originalEvent
  if (originalEvent?.type === 'touchcancel') {
    dragCancelled = true
    return true
  }
  if (originalEvent && originalEvent.type === 'dragend') {
    const dragEvent = originalEvent as DragEvent
    if (!receivedValidDrop || dragEvent.dataTransfer?.dropEffect === 'none') {
      dragCancelled = true
      return true
    }
  }
  return false
}

/**
 * 将本地列表恢复为本轮拖拽开始前的快照，撤销取消拖拽期间 Sortable 产生的临时重排。
 *
 * @returns 无返回值。
 */
function restoreDragSnapshot(): void {
  if (!dragSnapshot) return
  pinnedItems.value = clonePinnedItems(dragSnapshot)
}

/**
 * 查找某个指令当前所属的顶层文件夹身份键。
 *
 * @param commandKey 指令的项目身份键。
 * @returns 所属文件夹身份键；不在任何文件夹内时返回 undefined。
 */
function findCommandFolderKey(commandKey: string): string | undefined {
  for (const item of pinnedItems.value) {
    if (!isFolder(item)) continue
    if (item.items.some((child) => getPanelItemKey(child) === commandKey)) {
      return getPanelItemKey(item)
    }
  }
  return undefined
}

/**
 * 判断指定拖拽源是否允许通过文件夹标题区合并进入目标文件夹。
 *
 * @param folder 目标文件夹。
 * @param sourceKey 当前拖拽项目键。
 * @returns 允许合并时返回 true，文件夹本身、其现有子项或其他文件夹返回 false。
 */
function canMergeIntoFolder(folder: PinnedFolder, sourceKey: string | null): boolean {
  const folderKey = getPanelItemKey(folder)
  if (!sourceKey || sourceKey === folderKey || findCommandFolderKey(sourceKey) === folderKey) {
    return false
  }
  // 禁止文件夹嵌套合并，文件夹拖拽交回顶层 SortableJS 排序。
  const isFolderSource = pinnedItems.value.some(
    (item) => isFolder(item) && getPanelItemKey(item) === sourceKey
  )
  return !isFolderSource
}

/** 当前拖拽源是否位于文件夹内部，决定底部是否展示移出文件夹放置区。 */
const isDraggingFolderChild = computed(() =>
  Boolean(draggingKey.value && findCommandFolderKey(draggingKey.value))
)

/**
 * 记录原生拖放开始的项目身份（兼容跨容器移出放置区与 E2E 合成 DragEvent）。
 *
 * @param key 被拖动的项目键。
 * @param event 原生拖动事件。
 * @returns 无返回值。
 */
function handleNativeDragStart(key: string, event: DragEvent): void {
  beginDragSession(key, true)
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', key)
  }
}

/**
 * 在顶层项目通过 Sortable 开始拖拽时记录拖拽身份与回滚快照，使拖到文件夹标题合并生效。
 *
 * @param event Sortable 拖拽开始事件。
 * @returns 无返回值。
 */
function handleTopSortableStart(event: DraggableEvent<PinnedItem>): void {
  const index = event.oldIndex
  const item = typeof index === 'number' ? pinnedItems.value[index] : undefined
  beginDragSession(item ? getPanelItemKey(item) : null, false)
}

/**
 * 在文件夹子项通过 Sortable 开始拖拽时同步记录拖拽源键与回滚快照，以展示底部移出放置区。
 *
 * @param folder 所属文件夹。
 * @param event Sortable 拖拽开始事件。
 * @returns 无返回值。
 */
function handleFolderSortableStart(
  folder: PinnedFolder,
  event: DraggableEvent<PinnedCommand>
): void {
  const index = event.oldIndex
  const child = typeof index === 'number' ? folder.items[index] : undefined
  beginDragSession(child ? getPanelItemKey(child) : null, false)
}

/**
 * 清除拖拽中的视觉高亮与活动键，保留自定义落点接管标记直至本轮 Sortable end 收尾。
 *
 * @returns 无返回值。
 */
function clearDragHighlight(): void {
  draggingKey.value = null
  dragOverKey.value = null
}

/**
 * 在整轮拖拽彻底结束后复位所有拖拽状态、快照、取消标记与全局监听。
 *
 * @returns 无返回值。
 */
function clearDragState(): void {
  detachActiveDragListeners()
  clearDragHighlight()
  dragSnapshot = null
  dragSessionActive = false
  dragCancelled = false
  receivedValidDrop = false
  dropHandledByCustomZone = false
}

/**
 * 处理 Sortable 拖拽收尾事件：若本次拖拽已取消则恢复原列表顺序，再统一清理拖拽态。
 *
 * @param event Sortable 结束事件。
 * @returns 无返回值。
 */
function handleSortableEnd(event: DraggableEvent<unknown>): void {
  // 自定义放置区已完成落点处理时直接清理状态，避免尾随 dragend 误回滚已提交的合并/移出。
  if (dropHandledByCustomZone) {
    clearDragState()
    return
  }
  // 取消拖拽时回滚 Sortable 在 dragover 阶段产生的临时顺序，严禁残留未持久化变更。
  if (isDragEventCancelled(event)) {
    restoreDragSnapshot()
  }
  clearDragState()
}

/**
 * 指针真正离开高亮目标容器时清理 dragOverKey，避免子元素间切换造成闪烁。
 *
 * @param targetKey 当前目标项目键。
 * @param event 原生 dragleave 事件。
 * @returns 无返回值。
 */
function handleDragLeave(targetKey: string, event: DragEvent): void {
  const currentTarget = event.currentTarget
  const relatedTarget = event.relatedTarget
  if (
    currentTarget instanceof HTMLElement &&
    relatedTarget instanceof Node &&
    currentTarget.contains(relatedTarget)
  ) {
    return
  }
  if (dragOverKey.value === targetKey) {
    dragOverKey.value = null
  }
}

/**
 * 在新一轮拖拽按下时立即结束列表内残留的 Sortable 补间锁与目标忽略引用，
 * 避免连续快速拖拽在 200ms 动画尚未收尾时被 SortableJS 丢弃，同时完整保留单次拖拽中的 200ms 平滑排序动画。
 *
 * @param event 捕获阶段指针或鼠标按下事件。
 * @returns 无返回值。
 */
function settlePendingSortableAnimation(event: Event): void {
  const container = event.currentTarget
  if (!(container instanceof HTMLElement)) return
  // 清理容器挂载的 Sortable 实例残留的 _ignoreWhileAnimating，避免上一次落位目标在 200ms 内拒绝新拖拽。
  const lists = container.querySelectorAll<HTMLElement>('.pinned-list, .folder-items-list')
  for (const listEl of lists) {
    const record = listEl as unknown as Record<string, unknown>
    for (const key of Object.keys(record)) {
      if (!key.startsWith('Sortable')) continue
      const instance = record[key] as { _ignoreWhileAnimating?: Element | null } | null
      if (instance && '_ignoreWhileAnimating' in instance) {
        instance._ignoreWhileAnimating = null
      }
    }
  }
  // 仅在新的按下交互开始时清理上一轮已落位元素的动画定时器和行内 transform。
  const items = container.querySelectorAll<
    HTMLElement & { animated?: number | false; animatingX?: boolean; animatingY?: boolean }
  >('.pinned-row, .folder-card, .folder-item')
  for (const el of items) {
    if (typeof el.animated === 'number') {
      clearTimeout(el.animated)
      el.animated = false
      el.animatingX = false
      el.animatingY = false
      el.style.transition = ''
      el.style.transform = ''
    }
  }
}

/**
 * 更新本地文件夹子项数组，供 VueDraggable v-model 在动画重排期间保持响应。
 *
 * @param folder 目标文件夹。
 * @param nextItems 重排后的指令列表。
 * @returns 无返回值。
 */
function updateFolderItems(folder: PinnedFolder, nextItems: PinnedCommand[]): void {
  // 仅更新本地响应式副本，真正持久化由 Sortable 的 update/add 事件提交主进程。
  folder.items = nextItems
}

/**
 * 处理顶层列表内的 Sortable 重排完成事件并持久化到主进程。
 *
 * @param event Sortable 更新事件。
 * @returns 无返回值。
 */
function handleTopSortUpdate(event: DraggableEvent<PinnedItem>): void {
  // 若已由标题合并区或移出区处理落点，或拖拽已被 Esc/dragend 取消，则禁止持久化。
  if (dropHandledByCustomZone || isDragEventCancelled(event)) return
  const newIndex = event.newIndex
  if (typeof newIndex !== 'number') return
  const movedItem = pinnedItems.value[newIndex]
  if (!movedItem) return
  const snapshot = consumeDragSnapshot()
  // VueDraggable 已先将列表更新到新顺序，直接读取后继元素作为精确的 beforeKey。
  const nextItem = pinnedItems.value[newIndex + 1]
  void submitMutation(
    {
      action: 'move',
      sourceKey: getPanelItemKey(movedItem),
      beforeKey: nextItem ? getPanelItemKey(nextItem) : undefined
    },
    snapshot
  ).then((ok) => {
    if (ok) success('已调整顺序')
  })
}

/**
 * 处理文件夹内部的 Sortable 重排完成事件并持久化到主进程。
 *
 * @param folder 目标文件夹。
 * @param event Sortable 更新事件。
 * @returns 无返回值。
 */
function handleFolderSortUpdate(folder: PinnedFolder, event: DraggableEvent<PinnedCommand>): void {
  // 自定义放置区接管或拖拽取消时直接跳过提交，交由 handleSortableEnd 统一回滚。
  if (dropHandledByCustomZone || isDragEventCancelled(event)) return
  const newIndex = event.newIndex
  if (typeof newIndex !== 'number') return
  const movedCommand = folder.items[newIndex]
  if (!movedCommand) return
  const snapshot = consumeDragSnapshot()
  // 同文件夹重排携带 containerKey 与新位置的后继锚点，确保与后端排序语义一致。
  const nextCommand = folder.items[newIndex + 1]
  void submitMutation(
    {
      action: 'move',
      sourceKey: getPanelItemKey(movedCommand),
      beforeKey: nextCommand ? getPanelItemKey(nextCommand) : undefined,
      containerKey: getPanelItemKey(folder)
    },
    snapshot
  ).then((ok) => {
    if (ok) success('已调整顺序')
  })
}

/**
 * 处理通过 Sortable 跨列表拖入文件夹的新增事件（来自顶层或其他文件夹）。
 *
 * @param folder 目标文件夹。
 * @param event Sortable 跨容器拖入事件。
 * @returns 无返回值。
 */
function handleFolderSortableAdd(folder: PinnedFolder, event: DraggableEvent<PinnedCommand>): void {
  if (dropHandledByCustomZone || isDragEventCancelled(event)) return
  const newIndex = event.newIndex
  if (typeof newIndex !== 'number') return
  const movedItem = folder.items[newIndex] as PinnedItem | undefined
  if (!movedItem || isFolder(movedItem)) return
  const snapshot = consumeDragSnapshot()
  // 读取插入后的后继元素作为精确落点锚点，使跨容器拖入保留实际插入位置而非固定追加到末尾。
  const nextCommand = folder.items[newIndex + 1]
  void submitMutation(
    {
      action: 'move',
      sourceKey: getPanelItemKey(movedItem),
      targetKey: getPanelItemKey(folder),
      beforeKey: nextCommand ? getPanelItemKey(nextCommand) : undefined
    },
    snapshot
  ).then((ok) => {
    if (ok) success(`已移入「${folder.name}」`)
  })
}

/**
 * 在文件夹内子项拖经顶层条目时高亮目标，不干扰顶层同级 Sortable 排序。
 *
 * @param key 目标顶层项目键。
 * @param event 原生拖动进入或经过事件。
 * @returns 无返回值。
 */
function handleTopRowDragOver(key: string, event: DragEvent): void {
  // 仅在拖拽文件夹子项移出到顶层时接管 drop 反馈，避免阻断顶层同级 Sortable 排序。
  if (!isDraggingFolderChild.value || draggingKey.value === key) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverKey.value = key
}

/**
 * 将拖拽中的文件夹子项放置到目标顶层项的上半区或下半区。
 *
 * @param targetKey 目标顶层项目键。
 * @param event 原生拖放事件，用于依据 clientY 计算插在目标之前或之后。
 * @returns 无返回值。
 */
function handleTopRowDrop(targetKey: string, event: DragEvent): void {
  if (dragCancelled) {
    restoreDragSnapshot()
    clearDragState()
    return
  }
  // 顶层同级拖拽交由 SortableJS 处理，此处只处理文件夹子项跨容器拖出到顶层。
  if (!draggingKey.value || !isDraggingFolderChild.value) return
  const sourceKey = draggingKey.value
  event.preventDefault()
  event.stopPropagation()
  dropHandledByCustomZone = true
  const snapshot = consumeDragSnapshot()
  clearDragHighlight()
  if (sourceKey === targetKey) return

  let placeAfter = false
  if (event.currentTarget instanceof HTMLElement) {
    const rect = event.currentTarget.getBoundingClientRect()
    placeAfter = event.clientY - rect.top > rect.height / 2
  }
  const topKeysWithoutSource = pinnedItems.value
    .map((entry) => getPanelItemKey(entry))
    .filter((key) => key !== sourceKey)
  const targetIndex = topKeysWithoutSource.indexOf(targetKey)
  if (targetIndex < 0) return
  const beforeKey = placeAfter ? topKeysWithoutSource[targetIndex + 1] : targetKey
  void submitMutation({ action: 'move', sourceKey, beforeKey }, snapshot).then((ok) => {
    if (ok) success('已移出文件夹')
  })
}

/**
 * 在可合并指令进入或经过文件夹标题区时高亮目标，并同步阻断 dragenter / dragover 冒泡防止 Sortable 提前移位文件夹。
 *
 * @param folder 目标文件夹。
 * @param event 原生拖动进入或经过事件。
 * @returns 无返回值。
 */
function handleFolderHeaderDragOver(folder: PinnedFolder, event: DragEvent): void {
  if (!canMergeIntoFolder(folder, draggingKey.value)) return
  // 仅当拖拽源可合并时拦截冒泡，保持文件夹卡片稳定承接标题区落点；文件夹拖过时仍允许正常排序。
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverKey.value = getPanelItemKey(folder)
}

/**
 * 将拖拽的普通指令放置到文件夹头部以合并进入该文件夹。
 *
 * @param folder 目标文件夹。
 * @param event 原生拖放事件。
 * @returns 操作完成后结束的 Promise。
 */
async function handleFolderHeaderDrop(folder: PinnedFolder, event: DragEvent): Promise<void> {
  if (dragCancelled) {
    restoreDragSnapshot()
    clearDragState()
    return
  }
  const sourceKey = draggingKey.value
  if (!sourceKey || !canMergeIntoFolder(folder, sourceKey)) return
  const folderKey = getPanelItemKey(folder)

  event.preventDefault()
  event.stopPropagation()
  // 标记已由标题区处理合并，阻止 Sortable 随后派发的 update/add 事件二次提交。
  dropHandledByCustomZone = true
  const snapshot = consumeDragSnapshot()
  clearDragHighlight()
  const ok = await submitMutation(
    {
      action: 'move',
      sourceKey,
      targetKey: folderKey
    },
    snapshot
  )
  if (ok) success(`已合并到「${folder.name}」`)
}

/**
 * 把拖拽的文件夹内子项移出并追加到顶层列表末尾（底部放置区使用）。
 *
 * @returns 无返回值。
 */
function handleDropMoveOutToTop(): void {
  if (dragCancelled) {
    restoreDragSnapshot()
    clearDragState()
    return
  }
  const sourceKey = draggingKey.value
  dropHandledByCustomZone = true
  const snapshot = consumeDragSnapshot()
  clearDragHighlight()
  if (!sourceKey || !findCommandFolderKey(sourceKey)) return
  void submitMutation({ action: 'move', sourceKey, beforeKey: undefined }, snapshot).then((ok) => {
    if (ok) success('已移出文件夹')
  })
}

/**
 * 截断菜单中的长名称，避免下拉列表过宽。
 *
 * @param name 原始指令或文件夹名称。
 * @returns 不超过 20 字的展示名称。
 */
function formatMergeMenuLabel(name: string): string {
  return name.length > 20 ? `${name.slice(0, 20)}…` : name
}

/**
 * 构造顶层指令的合并菜单：单独成组、与其他顶层指令合并，或移入已有文件夹。
 *
 * @param command 顶层待合并的普通指令。
 * @returns 可执行的合并菜单项列表。
 */
function getMergeMenuItems(command: PinnedCommand): ZDropdownItem[] {
  const commandKey = getPanelItemKey(command)
  const items: ZDropdownItem[] = [{ key: 'new-folder', label: '单独新建文件夹', icon: 'plus' }]

  // 后端按 targetKey 仅在顶层查找目标，因此合并目标只列顶层普通指令与顶层文件夹。
  for (const candidate of pinnedItems.value) {
    if (isFolder(candidate)) continue
    const targetKey = getPanelItemKey(candidate)
    if (targetKey === commandKey) continue
    items.push({
      key: `merge-with:${targetKey}`,
      label: `与「${formatMergeMenuLabel(candidate.name)}」合并`,
      icon: 'folder'
    })
  }
  for (const candidate of pinnedItems.value) {
    if (!isFolder(candidate)) continue
    items.push({
      key: `merge-into:${getPanelItemKey(candidate)}`,
      label: `移入「${formatMergeMenuLabel(candidate.name)}」文件夹`,
      icon: 'folder'
    })
  }
  return items
}

/**
 * 执行合并菜单选择，并提交统一的面板变更给主进程。
 *
 * @param menuKey 菜单项键，编码合并方式与目标身份。
 * @param command 待合并的普通指令。
 * @returns 无返回值。
 */
function handleMergeMenuSelect(menuKey: string, command: PinnedCommand): void {
  const sourceKey = getPanelItemKey(command)
  if (menuKey === 'new-folder') {
    void submitMutation({ action: 'new-folder', key: sourceKey }).then((ok) => {
      if (ok) success(`已为「${command.name}」新建文件夹`)
    })
    return
  }
  const withPrefix = 'merge-with:'
  if (menuKey.startsWith(withPrefix)) {
    const targetKey = menuKey.slice(withPrefix.length)
    void submitMutation({ action: 'move', sourceKey, targetKey }).then((ok) => {
      if (ok) success(`已将「${command.name}」合并为新文件夹`)
    })
    return
  }
  const intoPrefix = 'merge-into:'
  if (menuKey.startsWith(intoPrefix)) {
    const targetKey = menuKey.slice(intoPrefix.length)
    void submitMutation({ action: 'move', sourceKey, targetKey }).then((ok) => {
      if (ok) success(`已将「${command.name}」移入文件夹`)
    })
  }
}

let offPinnedChanged: (() => void) | undefined

onMounted(async () => {
  loading.value = true
  try {
    await loadPanelItems()
  } finally {
    loading.value = false
  }

  offPinnedChanged = window.ztools.internal.onSuperPanelPinnedChanged?.(() => {
    void loadPanelItems()
  })
})

onBeforeUnmount(() => {
  detachActiveDragListeners()
  offPinnedChanged?.()
})

defineExpose({ loadPanelItems })
</script>

<template>
  <div class="flex flex-1 flex-col gap-3">
    <ZEmpty
      v-if="!loading && pinnedItems.length === 0"
      framed
      :icon="Terminal"
      title="超级面板暂无内容"
      description="点击右上角“添加内容”，把常用指令固定到面板中"
      class="panel-empty-state min-h-[300px] flex-1"
    />

    <section
      v-else-if="pinnedItems.length > 0"
      class="flex flex-col gap-2"
      @pointerdown.capture="settlePendingSortableAnimation"
      @mousedown.capture="settlePendingSortableAnimation"
    >
      <div class="flex items-end justify-between gap-3 px-1">
        <h3 class="m-0 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]">
          面板内容
        </h3>
      </div>

      <VueDraggable
        v-model="pinnedItems"
        :animation="200"
        :disabled="mutating"
        :filter="DRAG_INTERACTIVE_FILTER"
        :prevent-on-filter="false"
        :group="topLevelGroup"
        ghost-class="sortable-ghost"
        chosen-class="sortable-chosen"
        class="pinned-list flex flex-col gap-2"
        @start="handleTopSortableStart"
        @end="handleSortableEnd"
        @update="handleTopSortUpdate"
      >
        <ZCard
          v-for="item in pinnedItems"
          :key="getPanelItemKey(item)"
          padding="none"
          :hoverable="false"
          :class="[
            isFolder(item)
              ? 'folder-card overflow-hidden transition-[background-color,border-color,box-shadow] duration-150 hover:bg-[var(--z-surface-hover)]'
              : 'pinned-row flex items-center gap-2.5 px-4 py-3 transition-[background-color,border-color,box-shadow] duration-150 hover:bg-[var(--z-surface-hover)]',
            !isFolder(item) &&
              dragOverKey === getPanelItemKey(item) &&
              'drag-over !border-[var(--z-accent)] !bg-[var(--z-accent-soft)]'
          ]"
          @dragstart="
            !isFolder(item) || $event.target === $event.currentTarget
              ? handleNativeDragStart(getPanelItemKey(item), $event)
              : undefined
          "
          @dragenter="
            !isFolder(item) ? handleTopRowDragOver(getPanelItemKey(item), $event) : undefined
          "
          @dragover="
            !isFolder(item) ? handleTopRowDragOver(getPanelItemKey(item), $event) : undefined
          "
          @dragleave="!isFolder(item) ? handleDragLeave(getPanelItemKey(item), $event) : undefined"
          @drop="!isFolder(item) ? handleTopRowDrop(getPanelItemKey(item), $event) : undefined"
        >
          <template v-if="isFolder(item)">
            <div
              class="folder-header flex items-center gap-2.5 px-4 py-3 transition-colors duration-150"
              :class="
                dragOverKey === getPanelItemKey(item) &&
                'drag-over bg-[var(--z-accent-soft)] ring-1 ring-inset ring-[var(--z-accent)]'
              "
              @dragenter="handleFolderHeaderDragOver(item, $event)"
              @dragover="handleFolderHeaderDragOver(item, $event)"
              @dragleave="handleDragLeave(getPanelItemKey(item), $event)"
              @drop="handleFolderHeaderDrop(item, $event)"
            >
              <div
                class="drag-handle inline-flex size-5 shrink-0 cursor-grab items-center justify-center text-[var(--z-fg-muted)] active:cursor-grabbing"
                title="拖动排序"
              >
                <ZIcon name="grip-vertical" :size="14" />
              </div>

              <ZIconBox size="md" tone="subtle">
                <ZIcon name="folder" :size="16" />
              </ZIconBox>

              <div class="min-w-0 flex-1">
                <div
                  v-if="renamingKey === getPanelItemKey(item)"
                  draggable="false"
                  @click.stop
                  @mousedown.stop
                >
                  <ZInput
                    :ref="focusRenameInputOnMount"
                    v-model="renameDraft"
                    size="sm"
                    maxlength="20"
                    placeholder="输入文件夹名称"
                    class="!h-[28px] !min-h-[28px] max-w-[240px]"
                    input-class="folder-rename-input text-[13px] font-medium"
                    @keydown="handleRenameKeydown($event, item)"
                    @blur="confirmRenameFolder(item)"
                  />
                </div>
                <div
                  v-else
                  class="item-name folder-name-editable max-w-full cursor-text truncate rounded-[4px] text-[13.5px] font-medium text-[var(--z-fg)] transition-colors duration-150 hover:text-[var(--z-accent)]"
                  title="点击重命名文件夹"
                  @click.stop="startRenameFolder(item)"
                >
                  {{ item.name }}
                </div>
                <div class="mt-0.5 truncate text-[12px] text-[var(--z-fg-secondary)]">
                  {{ item.items.length }} 个指令
                </div>
              </div>

              <div class="flex shrink-0 items-center gap-1">
                <ZTooltip content="添加指令到文件夹" :wrap-trigger="mutating">
                  <ZButton
                    variant="icon"
                    aria-label="添加指令到文件夹"
                    :disabled="mutating"
                    @click="emit('add', getPanelItemKey(item))"
                  >
                    <ZIcon name="plus" :size="14" />
                  </ZButton>
                </ZTooltip>
                <ZTooltip content="解散文件夹" :wrap-trigger="mutating">
                  <ZButton
                    variant="icon"
                    aria-label="解散文件夹"
                    :disabled="mutating"
                    @click="ungroupFolder(item)"
                  >
                    <ZIcon name="list" :size="14" />
                  </ZButton>
                </ZTooltip>
                <ZTooltip content="删除文件夹" :wrap-trigger="mutating">
                  <ZButton
                    variant="danger-icon"
                    class="delete-btn"
                    aria-label="删除文件夹"
                    :disabled="mutating"
                    @click="removePinnedItem(getPanelItemKey(item), item.name)"
                  >
                    <ZIcon name="trash" :size="14" />
                  </ZButton>
                </ZTooltip>
              </div>
            </div>

            <VueDraggable
              :model-value="item.items"
              :animation="200"
              :disabled="mutating"
              :filter="DRAG_INTERACTIVE_FILTER"
              :prevent-on-filter="false"
              :group="folderChildrenGroup"
              ghost-class="sortable-ghost"
              chosen-class="sortable-chosen"
              class="folder-items-list flex flex-col gap-1 border-t border-solid border-[var(--z-divider)] py-2 pr-2.5 pl-8"
              @update:model-value="updateFolderItems(item, $event)"
              @start="handleFolderSortableStart(item, $event)"
              @end="handleSortableEnd"
              @update="handleFolderSortUpdate(item, $event)"
              @add="handleFolderSortableAdd(item, $event)"
            >
              <div
                v-for="child in item.items"
                :key="getPanelItemKey(child)"
                class="folder-item flex items-center gap-2.5 rounded-[8px] border border-solid border-transparent px-2.5 py-2 transition-[background-color,border-color] duration-150 hover:bg-[var(--z-control-hover)]"
                @dragstart="handleNativeDragStart(getPanelItemKey(child), $event)"
              >
                <div
                  class="drag-handle inline-flex size-5 shrink-0 cursor-grab items-center justify-center text-[var(--z-fg-muted)] active:cursor-grabbing"
                  title="拖动排序"
                >
                  <ZIcon name="grip-vertical" :size="14" />
                </div>

                <ZAdaptiveIcon
                  v-if="child.icon && !isIconFailed(child.icon)"
                  :src="child.icon"
                  class="size-8 shrink-0 rounded-[8px] object-contain"
                  alt="指令图标"
                  draggable="false"
                  @error="markIconFailed(child.icon)"
                />
                <ZIconBox v-else size="sm">
                  <ZIcon name="command" :size="14" />
                </ZIconBox>

                <div class="min-w-0 flex-1">
                  <div class="item-name truncate text-[13px] font-medium text-[var(--z-fg)]">
                    {{ child.name }}
                  </div>
                  <div class="mt-0.5 truncate text-[11.5px] text-[var(--z-fg-secondary)]">
                    {{ child.pluginExplain || child.path }}
                  </div>
                </div>

                <div class="flex shrink-0 items-center gap-1">
                  <ZTooltip content="移出文件夹" :wrap-trigger="mutating">
                    <ZButton
                      variant="icon"
                      aria-label="移出文件夹"
                      :disabled="mutating"
                      @click="moveOutOfFolder(item, child)"
                    >
                      <ZIcon name="external-link" :size="14" />
                    </ZButton>
                  </ZTooltip>
                  <ZTooltip content="删除" :wrap-trigger="mutating">
                    <ZButton
                      variant="danger-icon"
                      class="delete-btn"
                      aria-label="删除"
                      :disabled="mutating"
                      @click="
                        removePinnedItem(getPanelItemKey(child), child.name, getPanelItemKey(item))
                      "
                    >
                      <ZIcon name="trash" :size="14" />
                    </ZButton>
                  </ZTooltip>
                </div>
              </div>
            </VueDraggable>
          </template>

          <template v-else>
            <div
              class="drag-handle inline-flex size-5 shrink-0 cursor-grab items-center justify-center text-[var(--z-fg-muted)] active:cursor-grabbing"
              title="拖动排序"
            >
              <ZIcon name="grip-vertical" :size="14" />
            </div>

            <ZAdaptiveIcon
              v-if="item.icon && !isIconFailed(item.icon)"
              :src="item.icon"
              class="size-9 shrink-0 rounded-[8px] object-contain"
              alt="指令图标"
              draggable="false"
              @error="markIconFailed(item.icon)"
            />
            <ZIconBox v-else size="md">
              <ZIcon name="command" :size="15" />
            </ZIconBox>

            <div class="min-w-0 flex-1">
              <div class="item-name truncate text-[13.5px] font-medium text-[var(--z-fg)]">
                {{ item.name }}
              </div>
              <div class="mt-0.5 truncate text-[12px] text-[var(--z-fg-secondary)]">
                {{ item.pluginExplain || item.path }}
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1">
              <ZTooltip content="合并为文件夹" wrap-trigger>
                <ZDropdown
                  :items="getMergeMenuItems(item)"
                  @select="(menuKey) => handleMergeMenuSelect(menuKey, item)"
                >
                  <ZButton
                    variant="icon"
                    type="button"
                    class="merge-btn"
                    aria-label="合并为文件夹"
                    :disabled="mutating"
                    @dragstart.stop
                  >
                    <ZIcon name="folder" :size="14" />
                  </ZButton>
                </ZDropdown>
              </ZTooltip>
              <ZTooltip content="删除" :wrap-trigger="mutating">
                <ZButton
                  variant="danger-icon"
                  class="delete-btn"
                  aria-label="删除"
                  :disabled="mutating"
                  @click="removePinnedItem(getPanelItemKey(item), item.name)"
                >
                  <ZIcon name="trash" :size="14" />
                </ZButton>
              </ZTooltip>
            </div>
          </template>
        </ZCard>
      </VueDraggable>

      <!-- 仅拖动文件夹内子项时出现的移出放置区，拖到此处松手可放回顶层末尾。 -->
      <div
        v-if="isDraggingFolderChild"
        class="move-out-dropzone mt-1 flex items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-[var(--z-accent-border)] bg-[var(--z-accent-soft)] px-3.5 py-3 text-[12.5px] font-medium text-[var(--z-accent)] transition-colors duration-150 select-none"
        @dragenter.prevent
        @dragover.prevent
        @drop.stop.prevent="handleDropMoveOutToTop"
      >
        <ZIcon name="folder" :size="14" />
        <span>拖到此处移出文件夹</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sortable-ghost {
  opacity: 0.45;
}

.sortable-chosen {
  opacity: 0.92;
}
</style>
