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
 * 提交面板内容变更，并用主进程返回的最新快照刷新本地列表。
 *
 * @param operation 面板内容操作。
 * @returns 操作是否成功。
 */
async function submitMutation(operation: PanelMutation): Promise<boolean> {
  if (mutating.value) return false
  mutating.value = true
  try {
    const result: PanelMutationResult =
      await window.ztools.internal.mutateSuperPanelPinned(operation)
    pinnedItems.value = result.items || []
    if (!result.success) {
      error(result.error || '操作失败')
      return false
    }
    return true
  } catch (err: any) {
    console.error('更新超级面板内容失败:', err)
    error(err?.message || '操作失败')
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
  draggingKey.value = key
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', key)
  }
}

/**
 * 在文件夹子项通过 Sortable 开始拖拽时同步记录拖拽源键，以展示底部移出放置区。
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
  if (typeof index !== 'number') return
  const child = folder.items[index]
  if (child) {
    draggingKey.value = getPanelItemKey(child)
  }
}

/**
 * 清除跨容器拖拽高亮与活动拖拽键状态。
 *
 * @returns 无返回值。
 */
function clearDragState(): void {
  draggingKey.value = null
  dragOverKey.value = null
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
  const newIndex = event.newIndex
  if (typeof newIndex !== 'number') return
  const movedItem = pinnedItems.value[newIndex]
  if (!movedItem) return
  // VueDraggable 已先将列表更新到新顺序，直接读取后继元素作为精确的 beforeKey。
  const nextItem = pinnedItems.value[newIndex + 1]
  void submitMutation({
    action: 'move',
    sourceKey: getPanelItemKey(movedItem),
    beforeKey: nextItem ? getPanelItemKey(nextItem) : undefined
  }).then((ok) => {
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
  const newIndex = event.newIndex
  if (typeof newIndex !== 'number') return
  const movedCommand = folder.items[newIndex]
  if (!movedCommand) return
  // 同文件夹重排携带 containerKey 与新位置的后继锚点，确保与后端排序语义一致。
  const nextCommand = folder.items[newIndex + 1]
  void submitMutation({
    action: 'move',
    sourceKey: getPanelItemKey(movedCommand),
    beforeKey: nextCommand ? getPanelItemKey(nextCommand) : undefined,
    containerKey: getPanelItemKey(folder)
  }).then((ok) => {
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
  const newIndex = event.newIndex
  if (typeof newIndex !== 'number') return
  const movedItem = folder.items[newIndex] as PinnedItem | undefined
  if (!movedItem || isFolder(movedItem)) return
  // 跨容器移入统一使用 targetKey 交由主进程完成合并并刷新最新快照。
  void submitMutation({
    action: 'move',
    sourceKey: getPanelItemKey(movedItem),
    targetKey: getPanelItemKey(folder)
  }).then((ok) => {
    if (ok) success(`已移入「${folder.name}」`)
  })
}

/**
 * 在文件夹内子项拖经顶层条目时高亮目标，不干扰顶层同级 Sortable 排序。
 *
 * @param key 目标顶层项目键。
 * @param event 原生拖动经过事件。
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
  // 顶层同级拖拽交由 SortableJS 处理，此处只处理文件夹子项跨容器拖出到顶层。
  if (!draggingKey.value || !isDraggingFolderChild.value) return
  const sourceKey = draggingKey.value
  event.preventDefault()
  event.stopPropagation()
  clearDragState()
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
  void submitMutation({ action: 'move', sourceKey, beforeKey }).then((ok) => {
    if (ok) success('已移出文件夹')
  })
}

/**
 * 在拖拽非本文件夹项目经过文件夹头部时高亮合并目标。
 *
 * @param folder 目标文件夹。
 * @param event 原生拖动经过事件。
 * @returns 无返回值。
 */
function handleFolderHeaderDragOver(folder: PinnedFolder, event: DragEvent): void {
  const sourceKey = draggingKey.value
  const folderKey = getPanelItemKey(folder)
  if (!sourceKey || sourceKey === folderKey || findCommandFolderKey(sourceKey) === folderKey) {
    return
  }
  const isFolderSource = pinnedItems.value.some(
    (item) => isFolder(item) && getPanelItemKey(item) === sourceKey
  )
  if (isFolderSource) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverKey.value = folderKey
}

/**
 * 将拖拽的普通指令放置到文件夹头部以合并进入该文件夹。
 *
 * @param folder 目标文件夹。
 * @param event 原生拖放事件。
 * @returns 操作完成后结束的 Promise。
 */
async function handleFolderHeaderDrop(folder: PinnedFolder, event: DragEvent): Promise<void> {
  const sourceKey = draggingKey.value
  const folderKey = getPanelItemKey(folder)
  if (!sourceKey || sourceKey === folderKey || findCommandFolderKey(sourceKey) === folderKey) {
    return
  }
  // 文件夹之间不允许嵌套合并，直接交还给顶层 SortableJS 进行顺序重排。
  const isFolderSource = pinnedItems.value.some(
    (item) => isFolder(item) && getPanelItemKey(item) === sourceKey
  )
  if (isFolderSource) return

  event.preventDefault()
  event.stopPropagation()
  clearDragState()
  const ok = await submitMutation({
    action: 'move',
    sourceKey,
    targetKey: folderKey
  })
  if (ok) success(`已合并到「${folder.name}」`)
}

/**
 * 把拖拽的文件夹内子项移出并追加到顶层列表末尾（底部放置区使用）。
 *
 * @returns 无返回值。
 */
function handleDropMoveOutToTop(): void {
  const sourceKey = draggingKey.value
  clearDragState()
  if (!sourceKey || !findCommandFolderKey(sourceKey)) return
  void submitMutation({ action: 'move', sourceKey, beforeKey: undefined }).then((ok) => {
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
  offPinnedChanged?.()
})

defineExpose({ loadPanelItems })
</script>

<template>
  <div class="flex flex-1 flex-col gap-3">
    <ZEmpty
      v-if="!loading && pinnedItems.length === 0"
      :icon="Terminal"
      title="超级面板暂无内容"
      description="点击右上角“添加内容”，把常用指令固定到面板中"
      class="panel-empty-state min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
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
        @end="clearDragState"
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
              : 'pinned-row flex items-center gap-2.5 px-3.5 py-2.5 transition-[background-color,border-color,box-shadow] duration-150 hover:bg-[var(--z-surface-hover)]',
            dragOverKey === getPanelItemKey(item) &&
              'drag-over !border-[var(--z-accent)] !bg-[var(--z-accent-soft)]'
          ]"
          @dragover="
            isFolder(item)
              ? handleFolderHeaderDragOver(item, $event)
              : handleTopRowDragOver(getPanelItemKey(item), $event)
          "
          @drop="
            isFolder(item)
              ? handleFolderHeaderDrop(item, $event)
              : handleTopRowDrop(getPanelItemKey(item), $event)
          "
        >
          <template v-if="isFolder(item)">
            <div class="flex items-center gap-2.5 px-3.5 py-2.5">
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
                    variant="icon"
                    class="delete-btn hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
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
              @end="clearDragState"
              @update="handleFolderSortUpdate(item, $event)"
              @add="handleFolderSortableAdd(item, $event)"
            >
              <div
                v-for="child in item.items"
                :key="getPanelItemKey(child)"
                class="folder-item flex items-center gap-2.5 rounded-[8px] border border-solid border-transparent px-2.5 py-2 transition-[background-color,border-color] duration-150 hover:bg-[var(--z-control-hover)]"
                @dragstart.stop="handleNativeDragStart(getPanelItemKey(child), $event)"
                @dragend="clearDragState"
              >
                <div
                  class="drag-handle inline-flex size-5 shrink-0 cursor-grab items-center justify-center text-[var(--z-fg-muted)] active:cursor-grabbing"
                  title="拖动排序"
                >
                  <ZIcon name="grip-vertical" :size="14" />
                </div>

                <ZIconBox size="sm" flush>
                  <ZAdaptiveIcon
                    v-if="child.icon"
                    :src="child.icon"
                    class="size-full object-contain"
                    alt="指令图标"
                    draggable="false"
                  />
                  <ZIcon v-else name="command" :size="14" />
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
                      variant="icon"
                      class="delete-btn hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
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

            <ZIconBox size="md" flush>
              <ZAdaptiveIcon
                v-if="item.icon"
                :src="item.icon"
                class="size-full object-contain"
                alt="指令图标"
                draggable="false"
              />
              <ZIcon v-else name="command" :size="15" />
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
                  variant="icon"
                  class="delete-btn hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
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
