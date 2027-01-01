<script setup lang="ts">
import {
  ZAppIcon,
  ZBadge,
  ZButton,
  ZCard,
  ZEmpty,
  ZIcon,
  ZIconBox,
  ZInput,
  ZPageShell,
  ZSpinner,
  ZTooltip,
  type ZBadgeTone
} from '@ui'
import { FolderOpen, Pencil, Zap } from 'lucide-vue-next'
import { computed, nextTick, onMounted, ref } from 'vue'
import { useToast } from '@/components'
import { weightedSearch } from '@/utils'
import { useJumpFunction, useZtoolsSubInput } from '@/composables'
import { LocalLaunchSettingJumpFunction } from '@/views/LocalLaunchSetting/LocalLaunchSetting'

const emit = defineEmits<{
  'pending-files-consumed': []
}>()

const { success, error, confirm } = useToast()

interface LocalShortcut {
  id: string
  name: string
  alias?: string
  path: string
  type: 'file' | 'folder' | 'app' | 'scan'
  icon?: string
  pinyin?: string
  pinyinAbbr?: string
  addedAt: number
  /** 实际收录到指令目录的一级子项数量 */
  scanCount?: number
  /** 目录中可读的一级子项总数 */
  scanTotal?: number
  /** 读取状态，failed 表示暂时不可读 */
  scanStatus?: 'ok' | 'failed'
  /** 是否因上限被截断 */
  scanTruncated?: boolean
}

const shortcuts = ref<LocalShortcut[]>([])
const loading = ref(true)
const isAdding = ref(false)
const isDeleting = ref(false)
const isDragging = ref(false)
// 正在重新扫描的扫描范围条目标识
const rescanningId = ref<string | null>(null)
// 防止并发消费待添加路径
const isConsumingPending = ref(false)

const { value: searchQuery } = useZtoolsSubInput('', '搜索本地启动项...')

const filteredShortcuts = computed(() =>
  weightedSearch(shortcuts.value, searchQuery.value || '', [
    { value: (s) => s.alias || s.name || '', weight: 10 },
    { value: (s) => s.path || '', weight: 5 }
  ])
)

// 别名编辑状态
const editingId = ref<string | null>(null)
const editingAlias = ref('')

// 加载本地启动项列表
async function loadShortcuts(): Promise<void> {
  try {
    const result = await window.ztools.internal.localShortcuts.getAll()
    shortcuts.value = result
  } catch (err) {
    console.error('加载本地启动项失败:', err)
    error('加载失败')
  } finally {
    loading.value = false
  }
}

// 添加项目
async function handleAdd(type: 'file' | 'folder' | 'scan'): Promise<void> {
  if (isAdding.value) return

  isAdding.value = true
  try {
    const result = await window.ztools.internal.localShortcuts.add(type)
    if (result.success) {
      success('添加成功')
      await loadShortcuts()
    } else if (result.error !== '用户取消选择') {
      error(result.error || '添加失败')
    }
  } catch (err) {
    console.error('添加失败:', err)
    error('添加失败')
  } finally {
    isAdding.value = false
  }
}

// 添加单个路径到本地启动（拖拽与主输入框复用）
async function addDroppedFile(filePath: string): Promise<void> {
  try {
    // 调用内部 API 按路径添加文件/文件夹/应用
    const result = await window.ztools.internal.localShortcuts.addByPath(filePath)
    if (result.success) {
      success('添加成功')
      await loadShortcuts()
    } else {
      error(result.error || '添加失败')
    }
  } catch (err) {
    console.error('添加失败:', err)
    error('添加失败')
  }
}

// 规范化待添加路径，去空、去重，避免重复触发
function normalizePendingFiles(paths: string[]): string[] {
  return Array.from(new Set(paths.map((path) => path.trim()).filter((path) => Boolean(path))))
}

// 消费来自 onPluginEnter 的待添加路径，循环调用 addByPath
async function consumePendingFiles(paths: string[]): Promise<void> {
  if (isConsumingPending.value) {
    console.info('[LocalLaunchAdd] 正在消费上一批路径，跳过本次触发')
    return
  }

  const normalizedPaths = normalizePendingFiles(paths)
  if (normalizedPaths.length === 0) {
    emit('pending-files-consumed')
    return
  }

  isConsumingPending.value = true

  try {
    console.info('[LocalLaunchAdd] 开始消费待添加路径:', normalizedPaths)
    for (const filePath of normalizedPaths) {
      console.info('[LocalLaunchAdd] addByPath 入参:', filePath)
      await addDroppedFile(filePath)
    }
  } finally {
    isConsumingPending.value = false
    emit('pending-files-consumed')
    console.info('[LocalLaunchAdd] 本批路径消费完成')
  }
}

// 拖拽处理
function handleDragOver(e: DragEvent): void {
  e.preventDefault()
  isDragging.value = true
}

function handleDragLeave(e: DragEvent): void {
  // 检查是否真正离开了 scrollable-content 区域
  const target = e.currentTarget as HTMLElement
  const relatedTarget = e.relatedTarget as Node | null

  // 如果 relatedTarget 不在 target 内部，说明真正离开了拖拽区域
  if (!relatedTarget || !target.contains(relatedTarget)) {
    isDragging.value = false
  }
}

async function handleDrop(e: DragEvent): Promise<void> {
  e.preventDefault()
  isDragging.value = false

  const files = e.dataTransfer?.files
  if (!files || files.length === 0) return

  // 获取文件路径（使用 Electron 的 webUtils）
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    try {
      const filePath = (window as any).ztools.getPathForFile(file)
      await addDroppedFile(filePath)
    } catch (err) {
      console.error('处理拖拽文件失败:', err)
      error('添加失败')
    }
  }
}

// 开始编辑别名
function startEdit(shortcut: LocalShortcut): void {
  editingId.value = shortcut.id
  editingAlias.value = shortcut.alias || ''
  // 下一帧聚焦输入框
  nextTick(() => {
    const inputs = document.querySelectorAll('.alias-input')
    const input = inputs[inputs.length - 1] as HTMLInputElement | null
    input?.focus()
    input?.select()
  })
}

// 取消编辑
function cancelEdit(): void {
  editingId.value = null
  editingAlias.value = ''
}

// 保存别名
async function saveAlias(shortcut: LocalShortcut): Promise<void> {
  if (editingId.value !== shortcut.id) return

  const newAlias = editingAlias.value.trim()
  const oldAlias = shortcut.alias || ''

  // 如果没有变化，直接取消编辑
  if (newAlias === oldAlias) {
    cancelEdit()
    return
  }

  try {
    const result = await window.ztools.internal.localShortcuts.updateAlias(shortcut.id, newAlias)
    if (result.success) {
      // 更新本地状态
      shortcut.alias = newAlias || undefined
      success(newAlias ? '别名已更新' : '别名已清除')
    } else {
      error(result.error || '更新别名失败')
    }
  } catch (err) {
    console.error('更新别名失败:', err)
    error('更新别名失败')
  } finally {
    cancelEdit()
  }
}

// 打开项目
async function handleOpen(shortcut: LocalShortcut): Promise<void> {
  try {
    const result = await window.ztools.internal.localShortcuts.open(shortcut.path)
    if (!result.success) {
      error(result.error || '打开失败')
    }
  } catch (err) {
    console.error('打开失败:', err)
    error('打开失败')
  }
}

// 删除项目
async function handleDelete(shortcut: LocalShortcut): Promise<void> {
  if (isDeleting.value) return

  // 确认删除
  const confirmed = await confirm({
    message: `确定要删除"${shortcut.name}"吗？`,
    type: 'warning'
  })
  if (!confirmed) {
    return
  }

  isDeleting.value = true
  try {
    const result = await window.ztools.internal.localShortcuts.delete(shortcut.id)
    if (result.success) {
      success('删除成功')
      await loadShortcuts()
    } else {
      error(result.error || '删除失败')
    }
  } catch (err) {
    console.error('删除失败:', err)
    error('删除失败')
  } finally {
    isDeleting.value = false
  }
}

//删除失效项目
async function handleInvalidItemDelete(): Promise<void> {
  if (isDeleting.value) return
  const confirmed = await confirm({
    message: '确定要清除所有失效的本地启动项吗？',
    type: 'warning'
  })
  if (!confirmed) return
  isDeleting.value = true
  try {
    const result = await window.ztools.internal.localShortcuts.deleteWhenNotExist()
    if (result.success) {
      const removed = result.removed ?? 0
      const unreadable = result.unreadable ?? 0
      // 扫描范围暂时不可读时保留条目，只在提示中说明，不提示为删除失败。
      success(
        unreadable > 0
          ? `已删除 ${removed} 项，${unreadable} 项暂时不可读已保留`
          : `已删除 ${removed} 项`
      )
    } else {
      error(result.error || '删除失败')
    }
  } catch (err) {
    console.error('删除失败:', err)
    error('删除失败')
  } finally {
    await loadShortcuts()
    isDeleting.value = false
  }
}

/**
 * 计算扫描范围的数量文案。
 * @param shortcut 扫描范围条目。
 * @returns 可读时为“包含 N 项”或“共 X 项，已收录 N 项”，不可读时为占位符。
 */
function getScanCountLabel(shortcut: LocalShortcut): string {
  if (shortcut.scanStatus === 'failed') return '—'
  const included = shortcut.scanCount ?? 0
  const total = shortcut.scanTotal ?? included
  return total > included ? `共 ${total} 项，已收录 ${included} 项` : `包含 ${included} 项`
}

/**
 * 组装数量徽标的悬浮提示，说明读取状态与截断规则。
 * @param shortcut 扫描范围条目。
 * @returns 提示文案。
 */
function getScanCountTooltip(shortcut: LocalShortcut): string {
  if (shortcut.scanStatus === 'failed') return '目录暂时不可读，已保留上次收录结果'
  if (shortcut.scanTruncated) return '按名称排序取前 500 项，超出的条目不会收录'
  return '扫描范围：收录该文件夹下的一级文件和目录'
}

/**
 * 手动重新扫描单个扫描范围。
 * @param shortcut 扫描范围条目。
 * @returns 重新扫描并刷新列表后结束的 Promise。
 */
async function handleRescan(shortcut: LocalShortcut): Promise<void> {
  if (rescanningId.value) return
  rescanningId.value = shortcut.id
  try {
    // 主进程会重新读取目录并强制失效一次指令目录。
    const result = await window.ztools.internal.localShortcuts.rescan(shortcut.id)
    if (!result.success) {
      error(result.error || '重新扫描失败')
    } else if (result.scanStatus === 'failed') {
      error('目录暂时不可读，已保留上次收录结果')
    } else {
      success('重新扫描完成')
    }
  } catch (err) {
    console.error('重新扫描失败:', err)
    error('重新扫描失败')
  } finally {
    rescanningId.value = null
    await loadShortcuts()
  }
}

// 获取类型标签
function getTypeLabel(type: string): string {
  switch (type) {
    case 'file':
      return '文件'
    case 'folder':
      return '文件夹'
    case 'app':
      return '应用'
    case 'scan':
      return '扫描范围'
    default:
      return '未知'
  }
}

/**
 * 按本地启动项类型返回对应的语义徽章色调。
 * @param type 启动项类型（文件、文件夹或应用）。
 * @returns 对应的 ZBadge 色调名称。
 */
function getTypeTone(type: LocalShortcut['type']): ZBadgeTone {
  // 仅对应用类启动项使用轻量主题色区分，文件与文件夹静态分类保持中性色调，避免误用告警色。
  if (type === 'app') return 'accent'
  return 'neutral'
}

// 处理对应 ztools code 进来的功能
useJumpFunction<LocalLaunchSettingJumpFunction>((state) => {
  if (state.pendingFiles && state.pendingFiles.length > 0) {
    consumePendingFiles(state.pendingFiles)
  }
})
// 组件挂载时加载数据
onMounted(() => {
  loadShortcuts()
  // 订阅已有的本地启动项变化通道，后台重建后同步刷新数量
  window.ztools.internal.onLocalShortcutsChanged?.(() => {
    void loadShortcuts()
  })
  // 进入本地启动页时后台校验扫描范围，不阻塞页面渲染
  void window.ztools.internal.localShortcuts.verifyScanScopes?.()
})
</script>
<template>
  <div
    class="relative h-full overflow-hidden"
    @dragover.prevent="handleDragOver"
    @dragleave="handleDragLeave"
    @drop.prevent="handleDrop"
  >
    <!-- 拖拽蒙层 -->
    <div
      v-if="isDragging"
      class="pointer-events-none absolute inset-3 z-[1000] flex flex-col items-center justify-center gap-3 rounded-[12px] border border-dashed border-[var(--z-accent)] bg-[var(--z-accent-soft)] backdrop-blur-md"
    >
      <ZIcon name="upload" :size="48" class="text-[var(--z-accent)]" />
      <div class="text-[16px] font-semibold text-[var(--z-accent)]">释放以添加文件</div>
    </div>

    <ZPageShell title="本地启动" description="添加常用文件或应用，支持别名快启">
      <template #actions>
        <ZButton variant="solid" size="sm" :disabled="isAdding" @click="handleAdd('file')">
          <ZIcon name="file" :size="14" />
          <span>{{ isAdding ? '添加中...' : '添加文件' }}</span>
        </ZButton>
        <ZButton size="sm" :disabled="isAdding" @click="handleAdd('folder')">
          <ZIcon name="folder" :size="14" />
          <span>{{ isAdding ? '添加中...' : '添加文件夹' }}</span>
        </ZButton>
        <ZButton size="sm" :disabled="isAdding" @click="handleAdd('scan')">
          <ZIcon name="scan-scope" :size="14" />
          <span>{{ isAdding ? '添加中...' : '添加扫描范围' }}</span>
        </ZButton>
        <ZButton
          variant="danger"
          size="sm"
          :disabled="isDeleting"
          @click="handleInvalidItemDelete()"
        >
          <ZIcon name="trash" :size="14" />
          <span>{{ isDeleting ? '删除中...' : '删除失效项' }}</span>
        </ZButton>
      </template>

      <!-- 加载状态 -->
      <div
        v-if="loading"
        class="flex min-h-[300px] flex-1 flex-col items-center justify-center py-12"
      >
        <ZSpinner size="md" label="正在加载本地启动项..." class="flex-col gap-3" />
      </div>

      <!-- 空状态提示 -->
      <ZEmpty
        v-else-if="shortcuts.length === 0"
        framed
        :icon="FolderOpen"
        title="暂无本地启动项"
        description="拖拽文件、文件夹或应用到此处，或点击上方按钮添加"
        class="min-h-[300px] flex-1"
      />

      <!-- 搜索无结果 -->
      <ZEmpty
        v-else-if="filteredShortcuts.length === 0"
        framed
        :icon="FolderOpen"
        title="未找到匹配的本地启动项"
        description="尝试调整搜索关键词"
        class="min-h-[300px] flex-1"
      />

      <!-- 本地启动项列表 -->
      <div v-else class="flex flex-col gap-2">
        <ZTooltip v-for="shortcut in filteredShortcuts" :key="shortcut.id" :content="shortcut.path">
          <ZCard padding="none" class="flex items-center gap-3 px-4 py-3">
            <!-- 扫描范围使用统一的扫描标识，并提示收录规则 -->
            <ZTooltip
              v-if="shortcut.type === 'scan'"
              content="扫描范围：收录该文件夹下的一级文件和目录"
            >
              <ZIconBox size="md" class="scan-scope-icon">
                <ZIcon name="scan-scope" :size="18" />
              </ZIconBox>
            </ZTooltip>
            <ZAppIcon
              v-else
              :src="shortcut.icon"
              :name="shortcut.alias || shortcut.name"
              :size="36"
              alt="文件图标"
            >
              <template #fallback>
                <ZIconBox size="md">
                  <ZIcon v-if="shortcut.type === 'folder'" name="folder" :size="18" />
                  <ZIcon v-else-if="shortcut.type === 'file'" name="file" :size="18" />
                  <Zap v-else class="size-[18px]" :stroke-width="1.75" />
                </ZIconBox>
              </template>
            </ZAppIcon>

            <div class="min-w-0 flex-1">
              <!-- 编辑别名模式 -->
              <div v-if="editingId === shortcut.id" class="mb-1 flex items-center gap-2">
                <ZInput
                  v-model="editingAlias"
                  size="md"
                  class="min-w-0 flex-1 max-w-[340px]"
                  input-class="alias-input"
                  placeholder="输入别名，留空则使用原名"
                  @keyup.enter="saveAlias(shortcut)"
                  @keyup.escape="cancelEdit"
                  @blur="saveAlias(shortcut)"
                />
              </div>
              <!-- 正常显示模式 -->
              <div v-else class="flex items-center gap-2">
                <span class="truncate text-[13.5px] font-medium text-[var(--z-fg)]">
                  {{ shortcut.alias || shortcut.name }}
                </span>
                <ZBadge :tone="getTypeTone(shortcut.type)">{{
                  getTypeLabel(shortcut.type)
                }}</ZBadge>
                <!-- 扫描范围在类型标签右侧显示收录数量，不可读时显示占位符 -->
                <ZTooltip
                  v-if="shortcut.type === 'scan'"
                  :content="getScanCountTooltip(shortcut)"
                  class="shrink-0"
                >
                  <ZBadge tone="neutral" class="shrink-0 scan-scope-count">
                    {{ getScanCountLabel(shortcut) }}
                  </ZBadge>
                </ZTooltip>
              </div>
              <div class="mt-0.5 truncate font-mono text-[11.5px] text-[var(--z-fg-secondary)]">
                {{ shortcut.path }}
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1">
              <ZTooltip :content="shortcut.alias ? '修改别名' : '设置别名'">
                <ZButton
                  variant="icon"
                  :aria-label="shortcut.alias ? '修改别名' : '设置别名'"
                  @click.stop="startEdit(shortcut)"
                >
                  <Pencil class="size-3.5" :stroke-width="1.75" />
                </ZButton>
              </ZTooltip>
              <ZTooltip v-if="shortcut.type === 'scan'" content="重新扫描">
                <ZButton
                  variant="icon"
                  aria-label="重新扫描"
                  class="scan-scope-rescan"
                  :disabled="rescanningId === shortcut.id"
                  @click.stop="handleRescan(shortcut)"
                >
                  <ZIcon name="reset" :size="14" />
                </ZButton>
              </ZTooltip>
              <ZTooltip content="打开">
                <ZButton variant="icon" aria-label="打开" @click.stop="handleOpen(shortcut)">
                  <ZIcon name="external-link" :size="14" />
                </ZButton>
              </ZTooltip>
              <ZTooltip content="删除" :wrap-trigger="isDeleting">
                <ZButton
                  variant="danger-icon"
                  aria-label="删除"
                  :disabled="isDeleting"
                  @click.stop="handleDelete(shortcut)"
                >
                  <ZIcon name="trash" :size="14" />
                </ZButton>
              </ZTooltip>
            </div>
          </ZCard>
        </ZTooltip>
      </div>
    </ZPageShell>
  </div>
</template>
