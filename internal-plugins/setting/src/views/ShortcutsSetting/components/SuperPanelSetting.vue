<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { AdaptiveIcon, TagDropdown, useToast } from '@/components'
import type { TagDropdownMenuItem } from '@/components'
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
 * @param el 模板函数 ref 传入的 DOM 元素。
 * @returns 无返回值。
 */
function focusRenameInputOnMount(el: unknown): void {
  if (el instanceof HTMLInputElement) {
    el.focus()
    el.select()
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
 * @returns 无返回值。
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
 * @returns 无返回值。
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
 * @returns 无返回值。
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
 * @returns 无返回值。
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
function getMergeMenuItems(command: PinnedCommand): TagDropdownMenuItem[] {
  const commandKey = getPanelItemKey(command)
  const items: TagDropdownMenuItem[] = [
    { key: 'new-folder', label: '单独新建文件夹', icon: 'i-z-plus' }
  ]

  // 后端按 targetKey 仅在顶层查找目标，因此合并目标只列顶层普通指令与顶层文件夹。
  for (const candidate of pinnedItems.value) {
    if (isFolder(candidate)) continue
    const targetKey = getPanelItemKey(candidate)
    if (targetKey === commandKey) continue
    items.push({
      key: `merge-with:${targetKey}`,
      label: `与「${formatMergeMenuLabel(candidate.name)}」合并`,
      icon: 'i-z-folder'
    })
  }
  for (const candidate of pinnedItems.value) {
    if (!isFolder(candidate)) continue
    items.push({
      key: `merge-into:${getPanelItemKey(candidate)}`,
      label: `移入「${formatMergeMenuLabel(candidate.name)}」文件夹`,
      icon: 'i-z-folder'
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
  <div class="super-panel-setting">
    <div class="content-section">
      <div class="section-header">
        <div class="category-label">面板内容</div>
        <button class="btn btn-sm" :disabled="loading || mutating" @click="emit('add')">
          <span class="i-z-plus font-size-14px" />
          <span>添加内容</span>
        </button>
      </div>

      <div v-if="!loading && pinnedItems.length === 0" class="empty-state panel-empty-state">
        <div class="i-z-command empty-icon" style="font-size: 64px" />
        <div class="empty-text">超级面板暂无内容</div>
        <div class="empty-hint">点击右上角“添加内容”，把常用指令固定到面板中</div>
      </div>

      <div v-else class="pinned-list">
        <template v-for="item in pinnedItems" :key="getPanelItemKey(item)">
          <div
            v-if="isFolder(item)"
            class="card folder-card"
            :class="{ 'drag-over': dragOverKey === getPanelItemKey(item) }"
            draggable="true"
            @dragstart="handleDragStart(getPanelItemKey(item), $event)"
            @dragend="handleDragEnd"
            @dragover="handleDragOver(getPanelItemKey(item), $event)"
            @drop.stop.prevent="handleDropOnFolder(item, 'merge')"
          >
            <div class="folder-header">
              <div class="drag-handle" title="拖动排序">
                <div class="i-z-grip font-size-14px" />
              </div>
              <div class="folder-icon-preview" aria-hidden="true">
                <div class="i-z-folder font-size-18px" />
              </div>
              <div class="item-texts">
                <input
                  v-if="renamingKey === getPanelItemKey(item)"
                  :ref="focusRenameInputOnMount"
                  v-model="renameDraft"
                  type="text"
                  class="input folder-rename-input"
                  maxlength="20"
                  placeholder="输入文件夹名称"
                  draggable="false"
                  @click.stop
                  @mousedown.stop
                  @keydown.enter.prevent="confirmRenameFolder(item)"
                  @keydown.escape.stop="cancelRenameFolder"
                  @blur="confirmRenameFolder(item)"
                />
                <div
                  v-else
                  class="item-name folder-name-editable"
                  title="点击重命名文件夹"
                  @click.stop="startRenameFolder(item)"
                >
                  {{ item.name }}
                </div>
                <div class="item-meta">{{ item.items.length }} 个指令</div>
              </div>
              <div class="item-actions">
                <button
                  class="icon-btn action-btn"
                  title="添加指令到文件夹"
                  :disabled="mutating"
                  @click="emit('add', getPanelItemKey(item))"
                >
                  <div class="i-z-plus font-size-14px" />
                </button>
                <button
                  class="icon-btn action-btn"
                  title="解散文件夹"
                  :disabled="mutating"
                  @click="ungroupFolder(item)"
                >
                  <div class="i-z-list font-size-14px" />
                </button>
                <button
                  class="icon-btn delete-btn"
                  title="删除文件夹"
                  :disabled="mutating"
                  @click="removePinnedItem(getPanelItemKey(item), item.name)"
                >
                  <div class="i-z-trash font-size-14px" />
                </button>
              </div>
            </div>

            <div class="folder-items">
              <div
                v-for="child in item.items"
                :key="getPanelItemKey(child)"
                class="folder-item"
                draggable="true"
                :class="{ 'drag-over': dragOverKey === getPanelItemKey(child) }"
                @dragstart.stop="handleDragStart(getPanelItemKey(child), $event)"
                @dragend="handleDragEnd"
                @dragover.stop="handleDragOver(getPanelItemKey(child), $event)"
                @drop.stop.prevent="
                  handleDrop(getPanelItemKey(child), getPanelItemKey(item), $event)
                "
              >
                <div class="drag-handle" title="拖动排序">
                  <div class="i-z-grip font-size-14px" />
                </div>
                <div class="item-icon">
                  <AdaptiveIcon
                    v-if="child.icon"
                    :src="child.icon"
                    class="command-icon"
                    alt="指令图标"
                    draggable="false"
                  />
                  <div v-else class="command-icon icon-placeholder">
                    <div class="i-z-command font-size-14px" />
                  </div>
                </div>
                <div class="item-texts">
                  <div class="item-name">{{ child.name }}</div>
                  <div class="item-meta">{{ child.pluginExplain || child.path }}</div>
                </div>
                <div class="item-actions">
                  <button
                    class="icon-btn action-btn"
                    title="移出文件夹"
                    :disabled="mutating"
                    @click="moveOutOfFolder(item, child)"
                  >
                    <div class="i-z-folder font-size-14px" />
                  </button>
                  <button
                    class="icon-btn delete-btn"
                    title="删除"
                    :disabled="mutating"
                    @click="
                      removePinnedItem(getPanelItemKey(child), child.name, getPanelItemKey(item))
                    "
                  >
                    <div class="i-z-trash font-size-14px" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            v-else
            class="card pinned-row"
            draggable="true"
            :class="{ 'drag-over': dragOverKey === getPanelItemKey(item) }"
            @dragstart="handleDragStart(getPanelItemKey(item), $event)"
            @dragend="handleDragEnd"
            @dragover="handleDragOver(getPanelItemKey(item), $event)"
            @drop.stop.prevent="handleDrop(getPanelItemKey(item), undefined, $event)"
          >
            <div class="drag-handle" title="拖动排序">
              <div class="i-z-grip font-size-14px" />
            </div>
            <div class="item-icon">
              <AdaptiveIcon
                v-if="item.icon"
                :src="item.icon"
                class="command-icon"
                alt="指令图标"
                draggable="false"
              />
              <div v-else class="command-icon icon-placeholder">
                <div class="i-z-command font-size-14px" />
              </div>
            </div>
            <div class="item-texts">
              <div class="item-name">{{ item.name }}</div>
              <div class="item-meta">{{ item.pluginExplain || item.path }}</div>
            </div>
            <div class="item-actions">
              <TagDropdown
                :menu-items="getMergeMenuItems(item)"
                @select="(menuKey) => handleMergeMenuSelect(menuKey, item)"
              >
                <button
                  type="button"
                  class="icon-btn action-btn merge-btn"
                  title="合并为文件夹"
                  :disabled="mutating"
                  @dragstart.stop
                >
                  <div class="i-z-folder font-size-14px" />
                </button>
              </TagDropdown>
              <button
                class="icon-btn delete-btn"
                title="删除"
                :disabled="mutating"
                @click="removePinnedItem(getPanelItemKey(item), item.name)"
              >
                <div class="i-z-trash font-size-14px" />
              </button>
            </div>
          </div>
        </template>
      </div>

      <!-- 仅拖动文件夹内子项时出现的移出放置区，拖到此处松手可放回顶层末尾。 -->
      <div
        v-if="isDraggingFolderChild"
        class="move-out-dropzone"
        @dragover.prevent
        @drop.stop.prevent="handleDropMoveOutToTop"
      >
        <div class="i-z-folder font-size-14px" />
        <span>拖到此处移出文件夹</span>
      </div>
    </div>
  </div>
</template>

<style lang="less" scoped>
.super-panel-setting {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.content-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.section-header .category-label {
  margin-bottom: 0;
}

.section-header .btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.pinned-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.move-out-dropzone {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 8px;
  padding: 12px;
  border: 1px dashed var(--primary-color);
  border-radius: 8px;
  background: var(--primary-light-bg);
  color: var(--primary-color);
  font-size: 13px;
  user-select: none;
}

.pinned-row,
.folder-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
}

.pinned-row {
  transition:
    background 0.2s,
    border-color 0.2s;
}

.pinned-row:hover,
.folder-card:hover {
  background: var(--hover-bg);
}

.drag-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  color: var(--text-secondary);
  cursor: grab;
}

.item-icon {
  flex-shrink: 0;
}

.command-icon,
.icon-placeholder {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  flex-shrink: 0;
}

.command-icon {
  object-fit: contain;
}

.icon-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--active-bg);
  color: var(--text-secondary);
}

.item-texts {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
}

.item-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-secondary);
}

.folder-name-editable {
  cursor: text;
  border-radius: 4px;
}

.folder-name-editable:hover {
  color: var(--primary-color);
}

.folder-rename-input {
  box-sizing: border-box;
  width: 100%;
  height: 28px;
  padding: 2px 8px;
  font-size: 14px;
}

.item-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.action-btn {
  color: var(--text-secondary);
}

.action-btn:hover:not(:disabled) {
  background: var(--hover-bg);
  color: var(--primary-color);
}

.delete-btn {
  color: var(--text-secondary);
}

.delete-btn:hover:not(:disabled) {
  background: var(--danger-light-bg);
  color: var(--danger-color);
}

.pinned-row.drag-over,
.folder-card.drag-over,
.folder-item.drag-over {
  border-color: var(--primary-color);
  background: var(--primary-light-bg);
}

.folder-card {
  overflow: hidden;
  padding: 0;
}

.folder-icon-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--active-bg);
  color: var(--text-secondary);
  flex-shrink: 0;
}

.folder-items {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 8px 8px 28px;
  border-top: 1px solid var(--divider-color);
}

.folder-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  transition:
    background 0.2s,
    border-color 0.2s;
}

.category-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  padding: 0 4px;
  margin-bottom: 4px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 20px;
  text-align: center;
}

.panel-empty-state {
  border: 2px dashed var(--divider-color);
  border-radius: 12px;
  background: var(--card-bg);
}

.empty-icon {
  margin-bottom: 16px;
  opacity: 0.3;
  color: var(--text-secondary);
}

.empty-text {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-color);
  margin-bottom: 8px;
}

.empty-hint {
  font-size: 14px;
  color: var(--text-secondary);
}

@media (max-width: 520px) {
  .pinned-row,
  .folder-header {
    gap: 6px;
    padding: 8px;
  }

  .folder-items {
    padding-left: 12px;
  }
}
</style>
