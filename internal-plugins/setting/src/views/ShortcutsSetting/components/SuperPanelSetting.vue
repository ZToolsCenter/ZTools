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
 * @param item 面板项目。
 * @returns 是否为文件夹。
 */
function isFolder(item: PinnedItem): item is PinnedFolder {
  return Boolean((item as PinnedFolder)?.isFolder)
}

/**
 * 读取面板固定内容结构。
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
 * 记录拖动开始的项目身份。
 * @param key 被拖动的项目键。
 * @param event 拖动事件。
 * @returns 无返回值。
 */
function handleDragStart(key: string, event: DragEvent): void {
  draggingKey.value = key
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', key)
  }
}

/**
 * 清除拖动状态。
 * @returns 无返回值。
 */
function handleDragEnd(): void {
  draggingKey.value = null
  dragOverKey.value = null
}

/**
 * 查找某个指令当前所属的顶层文件夹身份键。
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
 * 在拖动经过项目时标记可放置目标。
 * @param key 目标项目键。
 * @param event 拖动事件。
 * @returns 无返回值。
 */
function handleDragOver(key: string, event: DragEvent): void {
  if (!draggingKey.value || draggingKey.value === key) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverKey.value = key
}

/**
 * 计算放置锚点：从上往下拖动时放到目标之后，其余情况放到目标之前。
 * @param sourceKey 拖动源项目键。
 * @param targetKey 放置目标项目键。
 * @param containerKey 文件夹内排序时的容器键。
 * @returns 插入锚点项目键，放到末尾时返回 undefined。
 */
function resolveDropBeforeKey(
  sourceKey: string,
  targetKey: string,
  containerKey?: string
): string | undefined {
  const list: PinnedItem[] = containerKey
    ? pinnedItems.value.find(
        (item): item is PinnedFolder => isFolder(item) && getPanelItemKey(item) === containerKey
      )?.items || []
    : pinnedItems.value
  const sourceIndex = list.findIndex((item) => getPanelItemKey(item) === sourceKey)
  const targetIndex = list.findIndex((item) => getPanelItemKey(item) === targetKey)
  // 同列表内向下拖动时，锚点取目标后一项，避免相邻下移落回原位。
  if (sourceIndex >= 0 && targetIndex >= 0 && sourceIndex < targetIndex) {
    const next = list[targetIndex + 1]
    return next ? getPanelItemKey(next) : undefined
  }
  return targetKey
}

/**
 * 处理拖放指令：同文件夹内排序、跨容器移入目标文件夹，或从文件夹内拖出到顶层指定位置。
 * @param targetKey 目标项目键。
 * @param containerKey 若目标位于文件夹内部，则为文件夹键；顶层目标不传。
 * @param event 拖放事件，用于按行内上下半区决定顶层插入位置。
 * @returns 无返回值。
 */
function handleDrop(targetKey: string, containerKey?: string, event?: DragEvent): void {
  const sourceKey = draggingKey.value
  dragOverKey.value = null
  draggingKey.value = null
  if (!sourceKey || sourceKey === targetKey) return
  const sourceFolderKey = findCommandFolderKey(sourceKey)

  // 目标是文件夹内子项：同文件夹按原锚点排序；跨容器直接移入目标文件夹末尾，避免触发后端嵌套排序拒绝。
  if (containerKey) {
    if (sourceFolderKey !== containerKey) {
      void submitMutation({ action: 'move', sourceKey, targetKey: containerKey }).then((ok) => {
        if (ok) success('已移入目标文件夹')
      })
      return
    }
    void submitMutation({
      action: 'move',
      sourceKey,
      beforeKey: resolveDropBeforeKey(sourceKey, targetKey, containerKey),
      containerKey
    }).then((ok) => {
      if (ok) success('已调整顺序')
    })
    return
  }

  // 顶层普通指令互拖沿用原锚点规则；文件夹内子项拖到顶层按行内上下半区决定插入位置。
  let beforeKey: string | undefined
  if (!sourceFolderKey) {
    beforeKey = resolveDropBeforeKey(sourceKey, targetKey)
  } else {
    let placeAfter = false
    if (event?.currentTarget instanceof HTMLElement) {
      const rect = event.currentTarget.getBoundingClientRect()
      placeAfter = event.clientY - rect.top > rect.height / 2
    }
    const topKeysWithoutSource = pinnedItems.value
      .map((entry) => getPanelItemKey(entry))
      .filter((key) => key !== sourceKey)
    const targetIndex = topKeysWithoutSource.indexOf(targetKey)
    if (targetIndex < 0) return
    beforeKey = placeAfter ? topKeysWithoutSource[targetIndex + 1] : targetKey
  }
  void submitMutation({ action: 'move', sourceKey, beforeKey }).then((ok) => {
    if (ok) success(sourceFolderKey ? '已移出文件夹' : '已调整顺序')
  })
}

/**
 * 把拖拽的文件夹内子项移出并追加到顶层列表末尾（底部放置区使用）。
 * @returns 无返回值。
 */
function handleDropMoveOutToTop(): void {
  const sourceKey = draggingKey.value
  dragOverKey.value = null
  draggingKey.value = null
  if (!sourceKey || !findCommandFolderKey(sourceKey)) return
  void submitMutation({ action: 'move', sourceKey, beforeKey: undefined }).then((ok) => {
    if (ok) success('已移出文件夹')
  })
}

/**
 * 把拖动的指令合并到文件夹，或放入文件夹末尾。
 * @param folder 目标文件夹。
 * @param mode 合并时使用 targetKey；追加时使用 containerKey。
 * @returns 操作完成后结束的 Promise。
 */
async function handleDropOnFolder(folder: PinnedFolder, mode: 'merge' | 'append'): Promise<void> {
  const sourceKey = draggingKey.value
  dragOverKey.value = null
  draggingKey.value = null
  if (!sourceKey) return
  const folderKey = getPanelItemKey(folder)
  if (sourceKey === folderKey) return
  // 子项放回自身所在文件夹不视为跨容器移动，忽略即可。
  if (findCommandFolderKey(sourceKey) === folderKey) return
  // 文件夹不允许嵌套合并，避免提交后被后端降级为移动到列表末尾。
  const isFolderSource = pinnedItems.value.some(
    (item) => isFolder(item) && getPanelItemKey(item) === sourceKey
  )
  if (isFolderSource) {
    warning('文件夹之间不能嵌套合并，可先解散后再移动内部指令')
    return
  }
  const ok = await submitMutation({
    action: 'move',
    sourceKey,
    ...(mode === 'merge' ? { targetKey: folderKey } : { containerKey: folderKey })
  })
  if (ok) success(mode === 'merge' ? `已合并到「${folder.name}」` : `已移入「${folder.name}」`)
}

/**
 * 截断菜单中的长名称，避免下拉列表过宽。
 * @param name 原始指令或文件夹名称。
 * @returns 不超过 20 字的展示名称。
 */
function formatMergeMenuLabel(name: string): string {
  return name.length > 20 ? `${name.slice(0, 20)}…` : name
}

/**
 * 构造顶层指令的合并菜单：单独成组、与其他顶层指令合并，或移入已有文件夹。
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

    <section v-else-if="pinnedItems.length > 0" class="flex flex-col gap-2">
      <div class="flex items-end justify-between gap-3 px-1">
        <h3 class="m-0 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]">
          面板内容
        </h3>
      </div>

      <div class="pinned-list flex flex-col gap-2">
        <template v-for="item in pinnedItems" :key="getPanelItemKey(item)">
          <ZCard
            v-if="isFolder(item)"
            padding="none"
            :hoverable="false"
            class="folder-card overflow-hidden transition-[background-color,border-color,box-shadow] duration-150 hover:bg-[var(--z-surface-hover)]"
            :class="
              dragOverKey === getPanelItemKey(item) &&
              'drag-over !border-[var(--z-accent)] !bg-[var(--z-accent-soft)]'
            "
            draggable="true"
            @dragstart="handleDragStart(getPanelItemKey(item), $event)"
            @dragend="handleDragEnd"
            @dragover="handleDragOver(getPanelItemKey(item), $event)"
            @drop.stop.prevent="handleDropOnFolder(item, 'merge')"
          >
            <div class="flex items-center gap-2.5 px-3.5 py-2.5">
              <div
                class="inline-flex size-5 shrink-0 cursor-grab items-center justify-center text-[var(--z-fg-muted)]"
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

            <div
              class="flex flex-col gap-1 border-t border-solid border-[var(--z-divider)] py-2 pr-2.5 pl-8"
            >
              <div
                v-for="child in item.items"
                :key="getPanelItemKey(child)"
                class="folder-item flex items-center gap-2.5 rounded-[8px] border border-solid border-transparent px-2.5 py-2 transition-[background-color,border-color] duration-150 hover:bg-[var(--z-control-hover)]"
                :class="
                  dragOverKey === getPanelItemKey(child) &&
                  'drag-over !border-[var(--z-accent)] !bg-[var(--z-accent-soft)]'
                "
                draggable="true"
                @dragstart.stop="handleDragStart(getPanelItemKey(child), $event)"
                @dragend="handleDragEnd"
                @dragover.stop="handleDragOver(getPanelItemKey(child), $event)"
                @drop.stop.prevent="
                  handleDrop(getPanelItemKey(child), getPanelItemKey(item), $event)
                "
              >
                <div
                  class="inline-flex size-5 shrink-0 cursor-grab items-center justify-center text-[var(--z-fg-muted)]"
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
            </div>
          </ZCard>

          <ZCard
            v-else
            padding="none"
            :hoverable="false"
            class="pinned-row flex items-center gap-2.5 px-3.5 py-2.5 transition-[background-color,border-color,box-shadow] duration-150 hover:bg-[var(--z-surface-hover)]"
            :class="
              dragOverKey === getPanelItemKey(item) &&
              'drag-over !border-[var(--z-accent)] !bg-[var(--z-accent-soft)]'
            "
            draggable="true"
            @dragstart="handleDragStart(getPanelItemKey(item), $event)"
            @dragend="handleDragEnd"
            @dragover="handleDragOver(getPanelItemKey(item), $event)"
            @drop.stop.prevent="handleDrop(getPanelItemKey(item), undefined, $event)"
          >
            <div
              class="inline-flex size-5 shrink-0 cursor-grab items-center justify-center text-[var(--z-fg-muted)]"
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
          </ZCard>
        </template>
      </div>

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
