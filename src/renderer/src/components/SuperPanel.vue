<template>
  <ZTooltipProvider>
    <div
      class="super-panel relative isolate flex h-screen w-full flex-col overflow-hidden rounded-[8px] outline-none select-none"
      :class="{ 'is-dragging': isDragging }"
      @keydown="handleKeydown"
      @click.capture="guardDragClick"
    >
      <!-- Linux 毛玻璃：模糊层在最底、着色层其上，正文内容再其上层 -->
      <div class="window-blur-layer" aria-hidden="true"></div>
      <div class="window-tint-layer" aria-hidden="true"></div>
      <!-- 宫格模式：无剪贴板数据，显示固定指令 -->
      <template v-if="mode === 'pinned'">
        <!-- 头部：头像 + 超级面板标题 -->
        <div
          class="search-header pinned-header flex shrink-0 items-center gap-2 border-b border-solid border-(--z-divider) px-3 py-2"
        >
          <ZTooltip content="显示主搜索窗口" side="bottom">
            <img
              :src="avatar"
              class="header-avatar clickable size-6 shrink-0 rounded-[50%] object-cover"
              draggable="false"
              alt="显示主搜索窗口"
              @click="showMainWindow"
            />
          </ZTooltip>
          <span class="header-text truncate text-[13px] font-medium text-(--z-fg-secondary)"
            >超级面板</span
          >
          <div class="header-spacer flex-1" />
          <div class="header-actions flex items-center gap-0.5">
            <ZTooltip
              :content="
                currentWindowInfo ? `屏蔽 ${currentWindowInfo.app} 弹出面板` : '屏蔽面板弹出'
              "
              side="bottom"
              :wrap-trigger="!currentWindowInfo"
            >
              <ZButton
                variant="icon"
                class="header-menu-btn compact-btn size-[22px] rounded-[6px]"
                :disabled="!currentWindowInfo"
                aria-label="屏蔽面板弹出"
                @click="addBlockedApp"
              >
                <ZIcon name="ban" :size="14" :stroke-width="1.6" />
              </ZButton>
            </ZTooltip>
            <ZTooltip content="窗口匹配" side="bottom">
              <ZButton
                variant="icon"
                class="header-menu-btn compact-btn size-[22px] rounded-[6px]"
                :class="{ 'window-match-blink': windowMatchBlink }"
                aria-label="窗口匹配"
                @click="openWindowMatch"
                @animationend="windowMatchBlink = false"
              >
                <ZIcon name="window" :size="14" :stroke-width="1.6" />
              </ZButton>
            </ZTooltip>
          </div>
        </div>

        <!-- 固定槽位只预览让位，松手后一次性提交数据。 -->
        <div
          v-if="pinnedCommands.length > 0"
          :ref="(element) => (rootGrid = element as HTMLElement | null)"
          class="pinned-grid grid min-h-0 flex-1 grid-cols-[repeat(3,1fr)] content-start gap-0.5 overflow-y-auto p-2"
        >
          <div
            v-for="(cmd, index) in pinnedCommands"
            :key="getItemKey(cmd)"
            class="grid-item flex h-fit min-h-20 cursor-pointer flex-col items-center overflow-hidden rounded-[8px] px-1 pt-2.5 pb-2 [transition:background-color_0.15s]"
            :data-item-key="getItemKey(cmd)"
            :class="{
              selected: !isDragging && index === selectedIndex,
              'merge-target': mergeTargetKey === getItemKey(cmd)
            }"
            :style="dragItemStyle(cmd, index, 'root')"
            @pointerdown="beginDrag($event, cmd, 'root')"
            @dragstart.prevent
            @click="isFolder(cmd) ? openFolderPopup(cmd, index) : launch(cmd)"
            @mouseenter="!isDragging && (selectedIndex = index)"
            @contextmenu.prevent="handleContextMenu(cmd)"
          >
            <!-- 文件夹图标：2x2 宫格 -->
            <template v-if="isFolder(cmd)">
              <div class="folder-icon">
                <template v-for="i in 4" :key="i">
                  <ZAdaptiveIcon
                    v-if="cmd.items[i - 1]?.icon && !iconErrors.has(getItemKey(cmd.items[i - 1]))"
                    :src="cmd.items[i - 1].icon!"
                    :loading="index < 9 ? 'eager' : 'lazy'"
                    decoding="async"
                    class="folder-thumb"
                    draggable="false"
                    @error="iconErrors.add(getItemKey(cmd.items[i - 1]))"
                  />
                  <div v-else-if="cmd.items[i - 1]" class="folder-thumb-placeholder">
                    {{ cmd.items[i - 1].name.charAt(0).toUpperCase() }}
                  </div>
                  <div v-else class="folder-thumb-empty" />
                </template>
              </div>
              <span class="grid-name">{{ cmd.name }}</span>
            </template>
            <!-- 普通指令图标 -->
            <template v-else>
              <div class="command-icon-wrap grid-icon-wrap relative mb-1.5 size-9 shrink-0">
                <ZAdaptiveIcon
                  v-if="cmd.icon && !iconErrors.has(getItemKey(cmd))"
                  :src="cmd.icon"
                  :loading="index < 9 ? 'eager' : 'lazy'"
                  decoding="async"
                  class="grid-icon"
                  draggable="false"
                  @error="iconErrors.add(getItemKey(cmd))"
                />
                <div v-else class="grid-icon-placeholder">
                  {{ cmd.name.charAt(0).toUpperCase() }}
                </div>
                <ZBadge
                  v-if="cmd.pluginName && isDevelopmentPluginName(cmd.pluginName)"
                  size="xs"
                  shape="tag"
                  class="app-dev-badge pointer-events-none absolute -right-1 -bottom-1 h-auto min-w-[18px] border-[var(--z-canvas)] bg-[var(--z-warning-solid)] px-1 py-0.5 text-[8.5px] font-bold text-white"
                >
                  DEV
                </ZBadge>
              </div>
              <span class="grid-name">{{ cmd.name }}</span>
            </template>
          </div>
        </div>
        <!-- 空状态 -->
        <ZEmpty
          v-if="pinnedCommands.length === 0"
          title="暂无固定项目"
          compact
          class="empty-state flex-1"
          title-class="empty-text"
        />
      </template>

      <!-- 列表模式：有搜索结果 -->
      <template v-else-if="mode === 'search'">
        <!-- 头部：剪贴板内容描述 -->
        <div
          class="search-header flex shrink-0 items-center gap-2 border-b border-solid border-(--z-divider) px-3 py-2"
        >
          <ZBackButton
            size="xs"
            tooltip="返回固定列表"
            side="bottom"
            class="header-menu-btn"
            @click="showPinned"
          />
          <span class="header-text truncate text-[13px] font-medium text-(--z-fg-secondary)">{{
            clipboardDescription
          }}</span>
          <div class="header-spacer flex-1" />
          <div class="header-actions flex items-center gap-0.5">
            <ZTooltip
              :content="
                currentWindowInfo ? `屏蔽 ${currentWindowInfo.app} 弹出面板` : '屏蔽面板弹出'
              "
              side="bottom"
              :wrap-trigger="!currentWindowInfo"
            >
              <ZButton
                variant="icon"
                class="header-menu-btn compact-btn size-[22px] rounded-[6px]"
                :disabled="!currentWindowInfo"
                aria-label="屏蔽面板弹出"
                @click="addBlockedApp"
              >
                <ZIcon name="ban" :size="14" :stroke-width="1.6" />
              </ZButton>
            </ZTooltip>
            <ZTooltip content="窗口匹配" side="bottom">
              <ZButton
                variant="icon"
                class="header-menu-btn compact-btn size-[22px] rounded-[6px]"
                :class="{ 'window-match-blink': windowMatchBlink }"
                aria-label="窗口匹配"
                @click="openWindowMatch"
                @animationend="windowMatchBlink = false"
              >
                <ZIcon name="window" :size="14" :stroke-width="1.6" />
              </ZButton>
            </ZTooltip>
          </div>
        </div>

        <!-- 翻译结果 -->
        <div v-if="translationText" class="translation-bar">
          <span class="translation-label">译</span>
          <span class="translation-text">{{ translationText }}</span>
        </div>

        <!-- 搜索结果列表 -->
        <div class="search-list flex flex-1 flex-col gap-px overflow-y-auto p-1.5">
          <div
            v-for="(result, index) in searchResults"
            :key="`${result.name}|${result.path}-${result.featureCode || ''}`"
            class="list-item flex shrink-0 cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 py-2 [transition:background-color_0.15s]"
            :class="{ selected: index === selectedIndex }"
            @click="launch(result)"
            @mouseenter="selectedIndex = index"
          >
            <div class="command-icon-wrap list-icon-wrap relative size-7 shrink-0">
              <ZAdaptiveIcon
                v-if="result.icon && !iconErrors.has(getItemKey(result))"
                :src="result.icon"
                :loading="index < 10 ? 'eager' : 'lazy'"
                decoding="async"
                class="list-icon"
                draggable="false"
                @error="iconErrors.add(getItemKey(result))"
              />
              <div v-else class="list-icon-placeholder">
                {{ result.name.charAt(0).toUpperCase() }}
              </div>
              <ZBadge
                v-if="result.pluginName && isDevelopmentPluginName(result.pluginName)"
                size="xs"
                shape="tag"
                class="app-dev-badge pointer-events-none absolute -right-1 -bottom-1 h-auto min-w-[18px] border-[var(--z-canvas)] bg-[var(--z-warning-solid)] px-1 py-0.5 text-[8.5px] font-bold text-white"
              >
                DEV
              </ZBadge>
            </div>
            <div class="list-info flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="list-name truncate text-[13px] font-medium text-(--z-fg)">{{
                result.name
              }}</span>
              <span
                v-if="result.pluginExplain"
                class="list-desc truncate text-[11px] text-(--z-fg-secondary)"
                >{{ result.pluginExplain }}</span
              >
            </div>
          </div>
          <!-- 空状态 -->
          <ZEmpty
            v-if="searchResults.length === 0"
            title="无匹配结果"
            compact
            class="empty-state flex-1"
            title-class="empty-text"
          />
        </div>
      </template>

      <!-- 加载中 -->
      <div v-else class="loading-state">
        <ZSpinner size="sm" label="加载中..." class="flex-col gap-2" />
      </div>

      <!-- 文件夹弹窗：基于 ZDialog bottom 抽屉变体，保留拖拽出界隐藏与点击拦截契约 -->
      <ZDialog
        :open="showFolderPopup && !!currentFolder"
        :title="currentFolder?.name || '文件夹'"
        placement="bottom"
        :show-header="false"
        :show-close="false"
        full-bleed
        :close-on-overlay="!isDragging"
        :close-on-escape="!isDragging && !isRenamingFolder"
        :overlay-class="
          cn(
            'folder-popup-overlay z-[10] rounded-[8px] transition-opacity duration-150',
            draggedOut &&
              'dragged-out motion-safe:data-[state=open]:animate-none opacity-0 pointer-events-none'
          )
        "
        :class="
          cn(
            'folder-popup-panel z-[20] max-h-[75%] rounded-b-[8px] transition-opacity duration-150',
            draggedOut && 'motion-safe:data-[state=open]:animate-none opacity-0 pointer-events-none'
          )
        "
        body-class="flex min-h-0 flex-1 flex-col overflow-hidden"
        @update:open="handleFolderDialogOpenChange"
      >
        <div
          v-if="currentFolder"
          class="flex min-h-0 flex-1 flex-col"
          @click.capture="guardDragClick"
        >
          <div
            class="folder-popup-header flex shrink-0 items-center justify-between gap-2 border-b border-solid border-(--z-divider) px-3.5 py-2.5"
          >
            <span
              v-if="!isRenamingFolder"
              class="folder-popup-title clickable truncate"
              @click="startRenameFolder"
            >
              {{ currentFolder.name }}
            </span>
            <ZInput
              v-else
              ref="folderNameInputRef"
              v-model="folderNameInput"
              size="sm"
              maxlength="20"
              class="folder-rename-input h-[26px] min-h-[26px] max-w-[160px] flex-1 px-2"
              input-class="text-[13px] font-semibold"
              @blur="confirmRenameFolder"
              @keydown="handleRenameKeydown"
            />
            <ZTooltip content="关闭" side="bottom">
              <ZButton
                variant="icon"
                class="header-menu-btn size-6 rounded-[6px]"
                aria-label="关闭文件夹"
                @click="closeFolderPopup"
              >
                <ZIcon name="close" :size="14" :stroke-width="2.1" />
              </ZButton>
            </ZTooltip>
          </div>
          <div
            :ref="(element) => (folderGrid = element as HTMLElement | null)"
            class="folder-popup-grid grid min-h-0 flex-1 grid-cols-[repeat(3,1fr)] gap-0.5 overflow-y-auto p-2"
          >
            <div
              v-for="(cmd, idx) in currentFolder.items"
              :key="getItemKey(cmd)"
              class="grid-item flex h-fit min-h-20 cursor-pointer flex-col items-center overflow-hidden rounded-[8px] px-1 pt-2.5 pb-2 [transition:background-color_0.15s]"
              :data-item-key="getItemKey(cmd)"
              :style="dragItemStyle(cmd, idx, 'folder')"
              @pointerdown="beginDrag($event, cmd, 'folder')"
              @dragstart.prevent
              @click="launchFromFolder(cmd)"
              @contextmenu.prevent="handleFolderItemContextMenu(idx)"
            >
              <div class="command-icon-wrap grid-icon-wrap relative mb-1.5 size-9 shrink-0">
                <ZAdaptiveIcon
                  v-if="cmd.icon && !iconErrors.has(getItemKey(cmd))"
                  :src="cmd.icon"
                  :loading="idx < 9 ? 'eager' : 'lazy'"
                  decoding="async"
                  class="grid-icon"
                  draggable="false"
                  @error="iconErrors.add(getItemKey(cmd))"
                />
                <div v-else class="grid-icon-placeholder">
                  {{ cmd.name.charAt(0).toUpperCase() }}
                </div>
                <ZBadge
                  v-if="cmd.pluginName && isDevelopmentPluginName(cmd.pluginName)"
                  size="xs"
                  shape="tag"
                  class="app-dev-badge pointer-events-none absolute -right-1 -bottom-1 h-auto min-w-[18px] border-[var(--z-canvas)] bg-[var(--z-warning-solid)] px-1 py-0.5 text-[8.5px] font-bold text-white"
                >
                  DEV
                </ZBadge>
              </div>
              <span class="grid-name">{{ cmd.name }}</span>
            </div>
          </div>
        </div>
      </ZDialog>

      <!-- 窗口匹配底部滑出面板：基于 ZDialog bottom 抽屉变体统一表面与键盘导航 -->
      <ZDialog
        :open="showWindowMatch"
        title="窗口匹配"
        placement="bottom"
        :show-header="false"
        :show-close="false"
        full-bleed
        :on-open-auto-focus="handleWindowMatchOpenAutoFocus"
        overlay-class="window-match-overlay z-[10] rounded-[8px]"
        class="window-match-panel z-[20] max-h-[75%] rounded-b-[8px]"
        body-class="flex min-h-0 flex-1 flex-col overflow-hidden"
        @update:open="handleWindowMatchDialogOpenChange"
      >
        <div class="flex min-h-0 flex-1 flex-col outline-none" @keydown="handleKeydown">
          <div
            class="window-match-header flex shrink-0 items-center justify-between border-b border-solid border-(--z-divider) px-3.5 py-2.5"
          >
            <span class="window-match-title">窗口匹配</span>
            <ZTooltip content="关闭" side="bottom">
              <ZButton
                variant="icon"
                class="header-menu-btn size-6 rounded-[6px]"
                aria-label="关闭窗口匹配"
                @click="closeWindowMatch"
              >
                <ZIcon name="close" :size="14" :stroke-width="2.1" />
              </ZButton>
            </ZTooltip>
          </div>
          <div
            ref="windowMatchListRef"
            tabindex="0"
            :role="windowMatchItemCount > 0 ? 'listbox' : undefined"
            aria-label="窗口匹配结果"
            :aria-activedescendant="windowMatchActiveDescendantId"
            class="window-match-list flex min-h-0 flex-1 flex-col gap-px overflow-y-auto p-1.5 outline-none"
          >
            <div
              v-if="fileLocationJumpTargets.length > 0"
              role="group"
              aria-labelledby="window-match-section-jump"
              class="window-match-section flex flex-col gap-px"
            >
              <div
                id="window-match-section-jump"
                role="presentation"
                class="window-match-section-title"
              >
                快捷跳转
              </div>
              <div
                v-for="(item, index) in fileLocationJumpTargets"
                :id="getWindowMatchOptionId(index)"
                :key="getFileLocationJumpKey(item, index)"
                role="option"
                :aria-selected="index === activeWindowMatchIndex ? 'true' : 'false'"
                class="list-item file-location-jump-item flex shrink-0 cursor-pointer items-start gap-2.5 rounded-[6px] px-2.5 py-2 [transition:background-color_0.15s]"
                :class="{ selected: index === activeWindowMatchIndex }"
                @click="jumpToFileLocationTarget(item)"
                @mouseenter="windowMatchSelectedIndex = index"
              >
                <div class="file-location-jump-icon" aria-hidden="true">
                  <ZIcon name="folder" :size="18" :stroke-width="1.75" />
                </div>
                <div class="list-info flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="list-name truncate text-[13px] font-medium text-(--z-fg)">{{
                    formatFileLocationJumpPath(item)
                  }}</span>
                  <span
                    v-if="item.title"
                    class="list-desc truncate text-[11px] text-(--z-fg-secondary)"
                    >{{ item.title }}</span
                  >
                </div>
              </div>
            </div>
            <div
              v-if="windowMatchResults.length > 0"
              role="group"
              :aria-labelledby="
                fileLocationJumpTargets.length > 0 ? 'window-match-section-commands' : undefined
              "
              :aria-label="fileLocationJumpTargets.length === 0 ? '窗口命令' : undefined"
              class="window-match-section flex flex-col gap-px"
            >
              <div
                v-if="fileLocationJumpTargets.length > 0"
                id="window-match-section-commands"
                role="presentation"
                class="window-match-section-title"
              >
                窗口命令
              </div>
              <div
                v-for="(item, index) in windowMatchResults"
                :id="getWindowMatchOptionId(fileLocationJumpTargets.length + index)"
                :key="`wm-${item.path}-${item.featureCode || ''}`"
                role="option"
                :aria-selected="
                  fileLocationJumpTargets.length + index === activeWindowMatchIndex
                    ? 'true'
                    : 'false'
                "
                class="list-item flex shrink-0 cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 py-2 [transition:background-color_0.15s]"
                :class="{
                  selected: fileLocationJumpTargets.length + index === activeWindowMatchIndex
                }"
                @click="launchWindowMatch(item)"
                @mouseenter="windowMatchSelectedIndex = fileLocationJumpTargets.length + index"
              >
                <div class="command-icon-wrap list-icon-wrap relative size-7 shrink-0">
                  <ZAdaptiveIcon
                    v-if="item.icon && !iconErrors.has(getItemKey(item))"
                    :src="item.icon"
                    :loading="index < 10 ? 'eager' : 'lazy'"
                    decoding="async"
                    class="list-icon"
                    draggable="false"
                    @error="iconErrors.add(getItemKey(item))"
                  />
                  <div v-else class="list-icon-placeholder">
                    {{ item.name.charAt(0).toUpperCase() }}
                  </div>
                  <ZBadge
                    v-if="item.pluginName && isDevelopmentPluginName(item.pluginName)"
                    size="xs"
                    shape="tag"
                    class="app-dev-badge pointer-events-none absolute -right-1 -bottom-1 h-auto min-w-[18px] border-[var(--z-canvas)] bg-[var(--z-warning-solid)] px-1 py-0.5 text-[8.5px] font-bold text-white"
                  >
                    DEV
                  </ZBadge>
                </div>
                <div class="list-info flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="list-name truncate text-[13px] font-medium text-(--z-fg)">{{
                    item.name
                  }}</span>
                  <span
                    v-if="item.pluginExplain"
                    class="list-desc truncate text-[11px] text-(--z-fg-secondary)"
                    >{{ item.pluginExplain }}</span
                  >
                </div>
              </div>
            </div>
            <ZEmpty
              v-if="
                windowMatchResults.length === 0 &&
                fileLocationJumpTargets.length === 0 &&
                !fileLocationJumpLoading
              "
              title="无匹配结果"
              compact
              class="empty-state window-match-empty"
              title-class="empty-text"
            />
          </div>
        </div>
      </ZDialog>
    </div>
  </ZTooltipProvider>
</template>

<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import ZTooltipProvider from '@ui/components/ZTooltipProvider.vue'
import ZTooltip from '@ui/components/ZTooltip.vue'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useWindowBootstrap } from '@ui/composables/useWindowBootstrap'
import { cn } from '@ui/utils/cn'
import ZAdaptiveIcon from '@ui/components/ZAdaptiveIcon.vue'
import ZBackButton from '@ui/components/ZBackButton.vue'
import ZBadge from '@ui/components/ZBadge.vue'
import ZButton from '@ui/components/ZButton.vue'
import ZDialog from '@ui/components/ZDialog.vue'
import ZEmpty from '@ui/components/ZEmpty.vue'
import ZIcon from '@ui/components/ZIcon.vue'
import ZInput from '@ui/components/ZInput.vue'
import ZSpinner from '@ui/components/ZSpinner.vue'
import { useSuperPanelDrag } from '../composables/useSuperPanelDrag'
import { isDevelopmentPluginName } from '../../../shared/pluginRuntimeNamespace'
import type { PanelSearchSnapshot } from '@shared/commandService'
import defaultAvatar from '@shared/assets/icons/ztools-logo.png'

interface CommandItem {
  name: string
  path: string
  icon?: string
  type?: string
  subType?: string
  featureCode?: string
  pluginName?: string
  pluginExplain?: string
  cmdType?: string
  param?: any
}

interface FolderItem {
  isFolder: true
  id: string
  name: string
  items: CommandItem[]
}

type GridItem = CommandItem | FolderItem

function isFolder(item: GridItem): item is FolderItem {
  return 'isFolder' in item && (item as FolderItem).isFolder === true
}

interface ClipboardContent {
  type: 'text' | 'image' | 'file'
  text?: string
  image?: string
  files?: Array<{ path: string; name: string; isDirectory: boolean }>
}

interface CurrentWindowInfo {
  platform?: 'win32' | 'darwin'
  kind?: 'windows-explorer' | 'windows-file-dialog' | 'mac-finder' | 'mac-file-dialog'
  preciseTarget?: boolean
  app?: string
  title?: string
  className?: string
  hwnd?: number
  windowId?: number
  finderId?: number
  bundleId?: string
  pid?: number
  path?: string
  url?: string
  axRole?: string
  axSubrole?: string
}

interface FileLocationJumpTarget extends CurrentWindowInfo {}

type FileLocationAddressBarTarget = Pick<
  CurrentWindowInfo,
  | 'platform'
  | 'kind'
  | 'preciseTarget'
  | 'hwnd'
  | 'windowId'
  | 'finderId'
  | 'bundleId'
  | 'pid'
  | 'axRole'
  | 'axSubrole'
>

const mode = ref<'pinned' | 'search' | 'loading'>('pinned')
const pinnedCommands = ref<GridItem[]>([])
const searchResults = ref<CommandItem[]>([])
const contentSnapshot = ref<PanelSearchSnapshot>()
const windowSnapshot = ref<PanelSearchSnapshot>()
const selectedIndex = ref(0)
const iconErrors = ref<Set<string>>(new Set())
// 保存当前的剪贴板内容（由搜索结果携带）
const currentClipboardContent = ref<ClipboardContent | null>(null)
// 翻译结果
const translationText = ref('')
const pendingTranslation = ref<{ text: string; sourceText?: string } | null>(null)
// 头像（默认使用内置头像）
const avatar = ref(defaultAvatar)
// 窗口匹配相关状态
const showWindowMatch = ref(false)
const windowMatchResults = ref<CommandItem[]>([])
const windowMatchSelectedIndex = ref(0)
const windowMatchListRef = ref<HTMLElement | null>(null)
const currentWindowInfo = ref<CurrentWindowInfo | null>(null)
const fileLocationJumpTargets = ref<FileLocationJumpTarget[]>([])
const fileLocationJumpLoading = ref(false)
let fileLocationJumpRequestId = 0
// 窗口匹配图标闪动
const windowMatchBlink = ref(false)

/**
 * 为窗口匹配列表中的扁平索引生成稳定的无障碍选项 ID。
 *
 * @param index 选项在合并结果列表中的下标。
 * @returns 对应的 DOM 元素 ID。
 */
function getWindowMatchOptionId(index: number): string {
  return `window-match-option-${index}`
}

const windowMatchItemCount = computed(
  () => fileLocationJumpTargets.value.length + windowMatchResults.value.length
)

const activeWindowMatchIndex = computed(() => {
  // 无匹配项时返回 -1，确保 aria-activedescendant 不会指向失效节点。
  if (windowMatchItemCount.value <= 0) return -1
  return Math.min(Math.max(windowMatchSelectedIndex.value, 0), windowMatchItemCount.value - 1)
})

const windowMatchActiveDescendantId = computed(() =>
  activeWindowMatchIndex.value >= 0
    ? getWindowMatchOptionId(activeWindowMatchIndex.value)
    : undefined
)

// 文件夹弹窗相关状态
const showFolderPopup = ref(false)
const currentFolder = ref<FolderItem | null>(null)
const currentFolderIndex = ref(-1)
const isRenamingFolder = ref(false)
const folderNameInput = ref('')
const folderNameInputRef = ref<InstanceType<typeof ZInput> | null>(null)

const {
  rootGrid,
  folderGrid,
  dragging: isDragging,
  draggedOut,
  targetKey: mergeTargetKey,
  begin: beginDrag,
  cancel: cancelDrag,
  guardClick: guardDragClick,
  itemStyle: dragItemStyle
} = useSuperPanelDrag<GridItem>({
  items: pinnedCommands,
  folderItems: () => currentFolder.value?.items ?? [],
  key: getItemKey,
  canMerge: (item) => !isFolder(item),
  commit: commitDrag
})

// 同步翻译
function syncTranslationForClipboardContent(content: ClipboardContent | null): void {
  if (content?.type !== 'text' || !content.text) {
    translationText.value = ''
    return
  }

  if (pendingTranslation.value?.sourceText === content.text) {
    translationText.value = pendingTranslation.value.text
    return
  }

  translationText.value = ''
}

// 剪贴板内容描述
const clipboardDescription = computed(() => {
  const content = currentClipboardContent.value
  if (!content) return ''

  if (content.type === 'text' && content.text) {
    return `选中的文本 ${content.text.length} 个`
  } else if (content.type === 'image') {
    return '选中的图片'
  } else if (content.type === 'file' && content.files) {
    return `选中的文件 ${content.files.length} 个`
  }
  return ''
})

/**
 * 提交身份操作并以主进程结果更新显示，失败时使用返回快照回滚。
 * @param operation 项目操作
 * @returns 操作结束的 Promise
 */
async function submitPanelMutation(
  operation: import('@shared/commandService').PanelMutation
): Promise<void> {
  const response = await window.ztools.mutateSuperPanelPinned(operation)
  pinnedCommands.value = response.items
  if (currentFolder.value) {
    const folder = pinnedCommands.value.find(
      (item) => isFolder(item) && item.id === currentFolder.value!.id
    )
    if (folder && isFolder(folder)) currentFolder.value = folder
    else closeFolderPopup()
  }
  if (!response.success) console.error('面板操作失败:', response.error)
}

/**
 * 将拖动几何位置转换为身份与插入锚点，业务规则由主进程执行。
 * @param source 拖动源项
 * @param fromFolder 是否从文件夹开始
 * @param outside 是否跨越文件夹边界
 * @param gap 去掉源项后的槽位
 * @param targetKey 合并目标身份
 * @returns 无返回值
 */
function commitDrag(
  source: GridItem,
  fromFolder: boolean,
  outside: boolean,
  gap: number,
  targetKey: string | null
): void {
  const key = getItemKey(source)
  const container = fromFolder && !outside ? currentFolder.value : null
  const flow = (container ? container.items : pinnedCommands.value).filter(
    (item) => getItemKey(item) !== key
  )
  const beforeKey = flow[gap] ? getItemKey(flow[gap]) : undefined
  void submitPanelMutation({
    action: 'move',
    sourceKey: key,
    targetKey: container ? null : targetKey,
    beforeKey,
    containerKey: container ? getItemKey(container) : undefined
  })
  selectedIndex.value = Math.max(0, Math.min(gap, flow.length - 1))
}

/**
 * 合并普通指令到已有文件夹。
 * @param folderIndex 文件夹显示位置
 * @param draggedIndex 指令显示位置
 * @returns 无返回值
 */
function addToFolder(folderIndex: number, draggedIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  const source = pinnedCommands.value[draggedIndex]
  if (folder && source)
    void submitPanelMutation({
      action: 'move',
      sourceKey: getItemKey(source),
      targetKey: getItemKey(folder)
    })
}

/**
 * 移出文件夹，服务端决定是否解散源文件夹。
 * @param folderIndex 文件夹显示位置
 * @param itemIndex 内部指令位置
 * @returns 无返回值
 */
function moveOutOfFolder(folderIndex: number, itemIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (!isFolder(folder) || !folder.items[itemIndex]) return
  const before = pinnedCommands.value[folderIndex + 1]
  void submitPanelMutation({
    action: 'move',
    sourceKey: getItemKey(folder.items[itemIndex]),
    beforeKey: before ? getItemKey(before) : undefined
  })
}

/**
 * 取消文件夹内指令的固定。
 * @param folderIndex 文件夹显示位置
 * @param itemIndex 内部指令位置
 * @returns 无返回值
 */
function unpinFromFolder(folderIndex: number, itemIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (isFolder(folder) && folder.items[itemIndex])
    void submitPanelMutation({ action: 'remove', key: getItemKey(folder.items[itemIndex]) })
}

/**
 * 解散指定文件夹。
 * @param folderIndex 文件夹显示位置
 * @returns 无返回值
 */
function ungroupFolder(folderIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (folder) void submitPanelMutation({ action: 'ungroup', key: getItemKey(folder) })
}

/**
 * 删除指定文件夹及其固定内容。
 * @param folderIndex 文件夹显示位置
 * @returns 无返回值
 */
function deleteFolder(folderIndex: number): void {
  const folder = pinnedCommands.value[folderIndex]
  if (folder) void submitPanelMutation({ action: 'remove', key: getItemKey(folder) })
}

/**
 * 打开固定命令或文件夹对应的操作菜单。
 * @param cmd 触发菜单的固定条目。
 * @returns 菜单选择或关闭后结束的 Promise。
 */
async function handleContextMenu(cmd: GridItem): Promise<void> {
  // 文件夹操作与普通命令操作使用各自的条目顺序和命令 ID。
  if (isFolder(cmd)) {
    const folderIndex = pinnedCommands.value.indexOf(cmd)
    const menuItems = [
      { id: `rename-folder:${folderIndex}`, label: '重命名文件夹', icon: 'settings' },
      { id: `ungroup-folder:${folderIndex}`, label: '解散文件夹', icon: 'folder' },
      {
        id: `delete-folder:${folderIndex}`,
        label: '删除文件夹',
        icon: 'trash',
        danger: true,
        separatorBefore: true
      }
    ]
    await window.ztools.showContextMenu(menuItems)
  } else {
    const itemIndex = pinnedCommands.value.indexOf(cmd)

    // 查找当前可用的文件夹列表
    const folderOptions = pinnedCommands.value
      .map((item, idx) => (isFolder(item) ? { idx, name: item.name } : null))
      .filter(Boolean) as { idx: number; name: string }[]

    // 构建子菜单添加至文件夹
    const addToFolderMenu = folderOptions.map((f) => ({
      id: `add-to-folder:${itemIndex}:${f.idx}`,
      label: f.name,
      icon: 'folder'
    }))

    addToFolderMenu.push({
      id: `new-folder-with:${itemIndex}`,
      label: '新建文件夹',
      icon: 'folder'
    })

    const menuItems = [
      {
        id: 'add-folder-group',
        label: '添加到文件夹',
        icon: 'folder',
        submenu: addToFolderMenu
      },
      {
        id: `unpin:${JSON.stringify({ path: cmd.path, featureCode: cmd.featureCode })}`,
        label: '取消固定',
        icon: 'pin-off'
      }
    ]
    await window.ztools.showContextMenu(menuItems)
  }
}

/**
 * 将焦点恢复到超级面板根容器，保证弹窗关闭后继续接收方向键与 Esc 导航。
 *
 * @returns 无返回值。
 */
function restorePanelFocus(): void {
  // 在浮层卸载完成后把键盘焦点交回超级面板根容器。
  nextTick(() => {
    const panel = document.querySelector<HTMLElement>('.super-panel')
    panel?.focus()
  })
}

// ========== 文件夹弹窗 ==========
function openFolderPopup(folder: FolderItem, index: number): void {
  currentFolder.value = folder
  currentFolderIndex.value = index
  showFolderPopup.value = true
  isRenamingFolder.value = false
}

/**
 * 关闭文件夹弹窗，提交尚未落盘的重命名并清理当前文件夹状态。
 *
 * @returns 无返回值。
 */
function closeFolderPopup(): void {
  // 点击 ZDialog 蒙层关闭时原生 blur 可能被抑制，先提交重命名避免用户编辑丢失。
  if (isRenamingFolder.value) {
    confirmRenameFolder()
  }
  showFolderPopup.value = false
  currentFolder.value = null
  currentFolderIndex.value = -1
  isRenamingFolder.value = false
  restorePanelFocus()
}

/**
 * 响应文件夹 ZDialog 的开关变更，并在关闭时同步清理文件夹状态。
 *
 * @param open 弹窗最新开启状态。
 * @returns 无返回值。
 */
function handleFolderDialogOpenChange(open: boolean): void {
  // 点击蒙层或按下 ESC 关闭弹窗时统一走 closeFolderPopup 收尾。
  if (!open && showFolderPopup.value) {
    closeFolderPopup()
  }
}

/**
 * 窗口匹配抽屉打开时将初始焦点落到结果列表容器，避免落到关闭按钮导致方向键后按 Enter 误关闭。
 *
 * @param event Reka UI 弹窗打开自动聚焦事件。
 * @returns 无返回值。
 */
function handleWindowMatchOpenAutoFocus(event: Event): void {
  // 优先聚焦结果列表容器，使用户可直接用方向键和 Enter 操作，同时保留 Tab 进入关闭按钮的顺序。
  const content = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const listTarget =
    windowMatchListRef.value ?? content?.querySelector<HTMLElement>('.window-match-list')
  if (!listTarget) return
  event.preventDefault()
  listTarget.focus({ preventScroll: true })
}

/**
 * 响应窗口匹配 ZDialog 的开关变更，并在关闭时终止未完成跳转查询。
 *
 * @param open 弹窗最新开启状态。
 * @returns 无返回值。
 */
function handleWindowMatchDialogOpenChange(open: boolean): void {
  // 统一由 closeWindowMatch 取消在途请求并恢复主面板焦点。
  if (!open && showWindowMatch.value) {
    closeWindowMatch()
  }
}

function launchFromFolder(cmd: CommandItem): void {
  closeFolderPopup()
  launch(cmd)
}

// ========== 文件夹重命名 ==========
function startRenameFolder(): void {
  if (!currentFolder.value) return
  isRenamingFolder.value = true
  folderNameInput.value = currentFolder.value.name
  setTimeout(() => {
    folderNameInputRef.value?.focus()
    folderNameInputRef.value?.select()
  }, 200)
}

/**
 * 处理文件夹重命名输入框中的回车确认与 Esc 取消快捷键。
 *
 * @param event 输入框键盘事件。
 * @returns 无返回值。
 */
function handleRenameKeydown(event: KeyboardEvent): void {
  // 拦截 Enter 提交与 Escape 取消，避免 Escape 冒泡关闭整个文件夹弹窗。
  if (event.key === 'Enter') {
    event.preventDefault()
    confirmRenameFolder()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelRenameFolder()
  }
}

/**
 * 将改名动作交给主进程校验和持久化。
 * @returns 无返回值
 */
function confirmRenameFolder(): void {
  if (!currentFolder.value || !isRenamingFolder.value) return
  void submitPanelMutation({
    action: 'rename',
    key: getItemKey(currentFolder.value),
    name: folderNameInput.value
  })
  isRenamingFolder.value = false
}

function cancelRenameFolder(): void {
  isRenamingFolder.value = false
}

/**
 * 打开文件夹内命令的操作菜单。
 * @param indexInFolder 命令在当前文件夹中的显示位置。
 * @returns 菜单选择或关闭后结束的 Promise。
 */
async function handleFolderItemContextMenu(indexInFolder: number): Promise<void> {
  // 命令 ID 同时携带父文件夹和条目位置，以区分当前面板下的操作对象。
  const menuItems = [
    {
      id: `move-out:${currentFolderIndex.value}:${indexInFolder}`,
      label: '移出文件夹',
      icon: 'external-link'
    },
    {
      id: `unpin-from-folder:${currentFolderIndex.value}:${indexInFolder}`,
      label: '取消固定',
      icon: 'pin-off'
    }
  ]
  await window.ztools.showContextMenu(menuItems)
}

// 返回固定列表
function showPinned(): void {
  window.ztools.superPanelShowPinned()
}

// 点击头像：隐藏超级面板，显示主搜索窗口
function showMainWindow(): void {
  window.ztools.superPanelShowMainWindow()
}

// 添加当前窗口到屏蔽列表
async function addBlockedApp(): Promise<void> {
  if (!currentWindowInfo.value) return
  await window.ztools.superPanelAddBlockedApp()
}

// 打开窗口匹配面板
function openWindowMatch(): void {
  showWindowMatch.value = true
  windowMatchBlink.value = false
  windowMatchSelectedIndex.value = 0
  fileLocationJumpTargets.value = []
  loadFileLocationJumpTargets()
  // 如果已有结果（自动搜索过），直接使用；否则发起搜索
  if (windowMatchResults.value.length === 0 && currentWindowInfo.value) {
    window.ztools.superPanelSearchWindowCommands(
      JSON.parse(JSON.stringify(currentWindowInfo.value))
    )
  }
}

/**
 * 关闭窗口匹配面板并使在途的文件位置查询失效。
 *
 * @returns 无返回值。
 */
function closeWindowMatch(): void {
  showWindowMatch.value = false
  fileLocationJumpRequestId++
  restorePanelFocus()
}

// 判断当前触发窗口是否为可精确定位的文件位置窗口
async function getCurrentFileLocationWindowKind(): Promise<CurrentWindowInfo['kind'] | null> {
  const info = currentWindowInfo.value
  console.log('object', info)
  if (!info) return null

  const platform = window.ztools.getPlatform()
  if (info.preciseTarget && info.kind) {
    if (
      info.kind === 'windows-explorer' &&
      platform === 'win32' &&
      hasWindowsAddressBarTarget(info)
    ) {
      return info.kind
    }
    if (
      info.kind === 'windows-file-dialog' &&
      platform === 'win32' &&
      hasWindowsAddressBarTarget(info)
    ) {
      return info.kind
    }
    if (info.kind === 'mac-finder' && platform === 'darwin' && hasMacAddressBarTarget(info)) {
      return info.kind
    }
    if (info.kind === 'mac-file-dialog' && platform === 'darwin' && hasMacAddressBarTarget(info)) {
      return info.kind
    }
  }

  if (platform === 'win32' && hasWindowsAddressBarTarget(info)) {
    if (info.className === 'CabinetWClass' || info.className === 'ExploreWClass') {
      return 'windows-explorer'
    }
    if (await isWindowsFileDialogWindow(info)) {
      return 'windows-file-dialog'
    }
  }

  return null
}

// 判断 Windows 当前窗口是否为可跳转的文件对话框
async function isWindowsFileDialogWindow(info: CurrentWindowInfo): Promise<boolean> {
  if (info.className !== '#32770' || !info.hwnd) return false

  try {
    const result = await window.ztools.superPanelIsFileLocationWindow(info.hwnd)
    return result.supported
  } catch (error) {
    console.error('[SuperPanel] 判断 Windows 文件对话框失败:', error)
  }

  return isCommonWindowsFileDialogTitle(info.title)
}

// 判断 Windows 文件对话框的常见标题
function isCommonWindowsFileDialogTitle(title?: string): boolean {
  return /^(打开|开启|选择|另存为|保存|Open|Choose|Select|Save|Save As)$/i.test(title?.trim() || '')
}

// 判断 Windows 当前窗口是否有可传给地址栏设置的窗口句柄
function hasWindowsAddressBarTarget(info: CurrentWindowInfo): boolean {
  return typeof info.hwnd === 'number' && Number.isFinite(info.hwnd) && info.hwnd > 0
}

function hasMacAddressBarTarget(info: CurrentWindowInfo): boolean {
  if (!info.preciseTarget) return false
  if (info.kind === 'mac-finder') {
    return typeof info.finderId === 'number' && Number.isFinite(info.finderId) && info.finderId > 0
  }
  if (info.kind === 'mac-file-dialog') {
    return typeof info.pid === 'number' && Number.isFinite(info.pid) && info.pid > 0
  }
  return false
}

// 标准化文件位置字符串用于比较
function normalizeFileLocation(value?: string): string | null {
  if (!value) return null
  let normalized = value.trim()
  if (!normalized) return null

  normalized = normalized.replace(/^file:\/\/\//i, '')
  normalized = normalized.replace(/^file:\/\//i, '')
  normalized = normalized.replace(/^\/([A-Za-z]:\/)/, '$1')

  try {
    normalized = decodeURIComponent(normalized)
  } catch {
    // 保留原值用于后续比较
  }

  normalized = normalized.replace(/\\/g, '/')
  if (window.ztools.getPlatform() === 'win32') {
    normalized = normalized.toLowerCase()
  }
  return normalized.replace(/\/+$/, '')
}

// 比较两个文件位置字段是否指向同一地址
function isSameFileLocation(a?: string, b?: string): boolean {
  const left = normalizeFileLocation(a)
  const right = normalizeFileLocation(b)
  return Boolean(left && right && left === right)
}

// 生成快捷跳转列表项的稳定 key
function getFileLocationJumpKey(target: FileLocationJumpTarget, index: number): string {
  return [target.path, target.url, target.hwnd, target.title, target.bundleId, target.pid, index]
    .filter((part) => part !== undefined && part !== null && part !== '')
    .join('|')
}

// 判断快捷跳转目标是否为当前窗口
function isCurrentFileLocationTarget(
  target: FileLocationJumpTarget,
  currentWindow: CurrentWindowInfo
): boolean {
  if (currentWindow.hwnd && target.hwnd) {
    return target.hwnd === currentWindow.hwnd
  }
  if (currentWindow.finderId && target.finderId) {
    return target.finderId === currentWindow.finderId
  }
  if (currentWindow.windowId && target.windowId) {
    return target.windowId === currentWindow.windowId
  }
  return (
    isSameFileLocation(target.path, currentWindow.path) ||
    isSameFileLocation(target.url, currentWindow.url) ||
    isSameFileLocation(target.path, currentWindow.url) ||
    isSameFileLocation(target.url, currentWindow.path)
  )
}

// 加载其它文件位置窗口作为快捷跳转目标
async function loadFileLocationJumpTargets(): Promise<void> {
  fileLocationJumpTargets.value = []
  const requestId = ++fileLocationJumpRequestId
  const currentKind = await getCurrentFileLocationWindowKind()
  if (requestId !== fileLocationJumpRequestId) {
    return
  }
  if (!currentKind) {
    console.log(
      '[SuperPanel] 当前窗口不是文件位置窗口，跳过快捷跳转目标加载:',
      currentWindowInfo.value
    )
    return
  }

  const currentWindow = currentWindowInfo.value
  fileLocationJumpLoading.value = true

  try {
    const rawWindows = (await window.ztools.superPanelGetFileLocationWindows()) as Array<
      FileLocationJumpTarget | string
    >
    const windows = (rawWindows || []).map((item) =>
      typeof item === 'string' ? { path: item, url: item } : item
    )
    if (requestId !== fileLocationJumpRequestId) {
      return
    }

    fileLocationJumpTargets.value = (windows || [])
      .filter((item) => item?.path || item?.url)
      .filter((item) => currentWindow && !isCurrentFileLocationTarget(item, currentWindow))
    windowMatchSelectedIndex.value = 0
    console.log('[SuperPanel] 文件位置快捷跳转目标已加载:', {
      currentKind,
      currentWindow,
      total: windows?.length || 0,
      targets: fileLocationJumpTargets.value.length
    })
  } catch (error) {
    console.error('[SuperPanel] 加载文件位置快捷跳转失败:', error)
    fileLocationJumpTargets.value = []
  } finally {
    if (requestId === fileLocationJumpRequestId) {
      fileLocationJumpLoading.value = false
    }
  }
}

// 格式化快捷跳转路径展示文本
function formatFileLocationJumpPath(target: FileLocationJumpTarget): string {
  const rawPath = target.path || target.url || target.title || ''
  if (/^file:\/\/\//i.test(rawPath)) {
    const withoutScheme = rawPath.replace(/^file:\/\/\//i, '')
    return withoutScheme.replace(/^\/([A-Za-z]:\/)/, '$1')
  }
  return rawPath.replace(/^file:\/\//i, '')
}

// 生成可安全传递给 IPC 的文件位置窗口标识
function toFileLocationAddressBarTarget(
  windowInfo: CurrentWindowInfo
): FileLocationAddressBarTarget | null {
  const platform = window.ztools.getPlatform()
  if (platform === 'win32') {
    return hasWindowsAddressBarTarget(windowInfo) ? { hwnd: windowInfo.hwnd } : null
  }
  if (platform === 'darwin' && hasMacAddressBarTarget(windowInfo)) {
    return {
      platform: 'darwin',
      kind: windowInfo.kind,
      preciseTarget: windowInfo.preciseTarget,
      windowId: windowInfo.windowId,
      finderId: windowInfo.finderId,
      bundleId: windowInfo.bundleId,
      pid: windowInfo.pid,
      axRole: windowInfo.axRole,
      axSubrole: windowInfo.axSubrole
    }
  }
  return null
}

// 将当前文件位置窗口跳转到目标路径
async function jumpToFileLocationTarget(target: FileLocationJumpTarget): Promise<void> {
  const currentWindow = currentWindowInfo.value
  const address = target.path || target.url
  if (!currentWindow || !address) return

  try {
    const addressBarTarget = toFileLocationAddressBarTarget(currentWindow)
    if (!addressBarTarget) return

    console.log('[SuperPanel] 准备执行文件位置快捷跳转:', {
      currentWindow: addressBarTarget,
      target,
      address
    })
    const success = await window.ztools.superPanelSetFileLocationAddressBar(
      addressBarTarget,
      address
    )
    console.log('[SuperPanel] 文件位置快捷跳转结果:', success)
    if (success) {
      closeWindowMatch()
      window.close()
    }
  } catch (error) {
    console.error('[SuperPanel] 文件位置快捷跳转失败:', error)
  }
}

/**
 * 按当前窗口分组的展示快照执行所选指令。
 * @param cmd 所选窗口指令
 * @returns 启动请求处理完成的 Promise
 */
async function launchWindowMatch(cmd: CommandItem): Promise<void> {
  closeWindowMatch()
  await launch(cmd, windowSnapshot.value)
}

/**
 * 获取窗口匹配面板当前可操作项总数。
 *
 * @returns 快捷跳转与窗口命令条目的合计数量。
 */
function getWindowMatchItemCount(): number {
  return windowMatchItemCount.value
}

/**
 * 启动窗口匹配面板中当前高亮的有效条目，无结果时安全忽略。
 *
 * @returns 无返回值。
 */
function launchSelectedWindowMatchItem(): void {
  // 使用经边界夹紧后的活动下标，避免空结果或列表收缩时越界访问。
  const activeIndex = activeWindowMatchIndex.value
  if (activeIndex < 0) return

  const jumpTarget = fileLocationJumpTargets.value[activeIndex]
  if (jumpTarget) {
    jumpToFileLocationTarget(jumpTarget)
    return
  }

  const commandIndex = activeIndex - fileLocationJumpTargets.value.length
  const command = windowMatchResults.value[commandIndex]
  if (command) {
    launchWindowMatch(command)
  }
}

function getItemKey(item: GridItem): string {
  if (isFolder(item)) {
    return `folder-${item.id}`
  }
  return `${item.path}-${item.featureCode || ''}-${item.name}`
}

// 获取当前显示的列表
function getCurrentList(): (GridItem | CommandItem)[] {
  return mode.value === 'pinned' ? pinnedCommands.value : searchResults.value
}

/**
 * 提交面板选择及其展示身份，输入内容由主进程快照提供。
 * @param cmd 所选指令
 * @param snapshot 所选指令所属的查询快照，固定项不需要查询身份
 * @returns 启动请求处理完成的 Promise
 */
async function launch(
  cmd: CommandItem,
  snapshot = mode.value === 'search' ? contentSnapshot.value : undefined
): Promise<void> {
  try {
    console.log('启动指令:', cmd, '剪贴板内容:', currentClipboardContent.value?.type)
    // 快照独立传递，避免指令固定、分组等持久化操作写入临时查询身份。
    const response = await window.ztools.superPanelLaunch(
      JSON.parse(JSON.stringify(cmd)),
      snapshot ? { ...snapshot } : undefined
    )
    if (!response.success) console.error('超级面板启动失败:', response.error)
  } catch (error) {
    console.error('超级面板启动失败:', error)
  }
}

const INTERACTIVE_CONTROL_SELECTOR =
  'button, a, input, textarea, select, [contenteditable="true"], [role="button"]'

/**
 * 处理超级面板各模式下的键盘导航与指令启动，焦点在原生交互控件内时保留控件原生交互。
 *
 * @param event 键盘事件对象。
 * @returns 无返回值。
 */
function handleKeydown(event: KeyboardEvent): void {
  // 已被子组件拦截或处于输入法组合态时不再触发面板快捷键。
  if (event.defaultPrevented || event.isComposing) return

  const isInteractiveTarget =
    event.target instanceof HTMLElement &&
    Boolean(event.target.closest(INTERACTIVE_CONTROL_SELECTOR))

  if (showWindowMatch.value) {
    // Esc 在抽屉任意焦点位置都应立即关闭窗口匹配面板。
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeWindowMatch()
      return
    }

    // 用户主动通过 Tab 进入关闭按钮等原生交互控件时，完整保留控件原生按键行为且不改写列表选中项。
    if (isInteractiveTarget) return

    const itemCount = getWindowMatchItemCount()
    const currentIndex = activeWindowMatchIndex.value
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault()
        if (itemCount > 0 && currentIndex > 0) {
          windowMatchSelectedIndex.value = currentIndex - 1
        }
        break
      case 'ArrowDown':
        event.preventDefault()
        if (itemCount > 0 && currentIndex < itemCount - 1) {
          windowMatchSelectedIndex.value = currentIndex + 1
        }
        break
      case 'Home':
        event.preventDefault()
        if (itemCount > 0) {
          windowMatchSelectedIndex.value = 0
        }
        break
      case 'End':
        event.preventDefault()
        if (itemCount > 0) {
          windowMatchSelectedIndex.value = itemCount - 1
        }
        break
      case 'Enter':
        event.preventDefault()
        launchSelectedWindowMatchItem()
        break
      default:
        return
    }
    scrollToSelected()
    return
  }

  // 焦点位于按钮、链接或输入控件时，将 Enter 与 Space 交由控件自身处理，避免误启动列表指令。
  if ((event.key === 'Enter' || event.key === ' ') && isInteractiveTarget) {
    return
  }

  const list = getCurrentList()
  if (list.length === 0) return

  if (mode.value === 'pinned') {
    // 宫格模式：3 列布局，支持上下左右
    const cols = 3
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault()
        if (selectedIndex.value >= cols) {
          selectedIndex.value -= cols
        }
        break
      case 'ArrowDown':
        event.preventDefault()
        if (selectedIndex.value + cols < list.length) {
          selectedIndex.value += cols
        }
        break
      case 'ArrowLeft':
        event.preventDefault()
        if (selectedIndex.value > 0) {
          selectedIndex.value--
        }
        break
      case 'ArrowRight':
        event.preventDefault()
        if (selectedIndex.value < list.length - 1) {
          selectedIndex.value++
        }
        break
      case 'Enter':
        event.preventDefault()
        {
          const item = list[selectedIndex.value]
          if (item && isFolder(item)) {
            openFolderPopup(item, selectedIndex.value)
          } else if (item) {
            launch(item as CommandItem)
          }
        }
        break
      case 'Escape':
        event.preventDefault()
        if (showFolderPopup.value) {
          closeFolderPopup()
        } else {
          window.close()
        }
        break
    }
  } else {
    // 列表模式：上下导航
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault()
        if (selectedIndex.value > 0) {
          selectedIndex.value--
        }
        break
      case 'ArrowDown':
        event.preventDefault()
        if (selectedIndex.value < list.length - 1) {
          selectedIndex.value++
        }
        break
      case 'Enter':
        event.preventDefault()
        if (list[selectedIndex.value]) {
          launch(list[selectedIndex.value] as CommandItem)
        }
        break
      case 'Escape':
        event.preventDefault()
        if (showFolderPopup.value) {
          closeFolderPopup()
        } else {
          window.close()
        }
        break
    }
  }

  // 确保选中项可见
  scrollToSelected()
}

/**
 * 将当前选中条目滚动到可视区域内，并遵循系统减少动态效果偏好。
 *
 * @returns 无返回值。
 */
function scrollToSelected(): void {
  // 窗口匹配抽屉打开时滚动其独立结果列表，避免误查主面板列表。
  const container = showWindowMatch.value
    ? (windowMatchListRef.value ?? document.querySelector('.window-match-list'))
    : document.querySelector('.search-list') || document.querySelector('.pinned-grid')
  if (!container) return

  const activeWindowMatchId = showWindowMatch.value
    ? windowMatchActiveDescendantId.value
    : undefined
  const selectedEl = (
    activeWindowMatchId
      ? container.querySelector(`[id="${activeWindowMatchId}"]`)
      : container.querySelector('.selected')
  ) as HTMLElement | null
  if (selectedEl) {
    // 系统开启减少动态效果时禁用平滑滚动过渡。
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    selectedEl.scrollIntoView?.({
      block: 'nearest',
      behavior: prefersReducedMotion ? 'auto' : 'smooth'
    })
  }
}

// 滚动到顶部
function scrollToTop(): void {
  nextTick(() => {
    const container =
      document.querySelector('.search-list') || document.querySelector('.pinned-grid')
    if (container) {
      container.scrollTop = 0
    }
  })
}

let cleanupContextMenuListener: (() => void) | null = null

/**
 * 替换已展示的查询身份，通知主进程回收不再可选的快照。
 * @param scope 面板结果区域
 * @param next 新展示快照，清空结果时不传
 * @returns 无返回值
 */
function replaceSearchSnapshot(scope: 'content' | 'window', next?: PanelSearchSnapshot): void {
  const state = scope === 'content' ? contentSnapshot : windowSnapshot
  const previous = state.value
  state.value = next
  if (previous && previous.requestId !== next?.requestId)
    window.ztools.superPanelReleaseSearch({ ...previous })
}

/**
 * 读取超级面板初始化所需的通用外观配置，并同步用户自定义头像。
 *
 * @returns 初始主题色与自定义色配置；无配置或读取失败时返回 null。
 */
async function loadInitialAppearanceSettings(): Promise<{
  primaryColor?: unknown
  customColor?: string
} | null> {
  // 无数据库桥接时保持默认头像与默认主题色。
  if (!window.ztools?.dbGet) return null

  try {
    const settings = await window.ztools.dbGet('settings-general')
    if (settings?.avatar) {
      avatar.value = settings.avatar
    }
    if (!settings) return null

    return {
      primaryColor: settings.primaryColor,
      customColor: settings.customColor
    }
  } catch {
    return null
  }
}

onMounted(() => {
  // 监听超级面板数据（从主进程发送）
  window.ztools.onSuperPanelData((data) => {
    // 新数据可能替换整个视图，先取消手势，避免旧身份写回新列表。
    cancelDrag()
    closeFolderPopup()
    console.log(
      '[SuperPanel] 收到数据, type:',
      data.type,
      'count:',
      data.commands?.length || data.results?.length || 0
    )
    // 保存窗口信息
    currentWindowInfo.value = data.windowInfo ?? null
    // 收到新数据时关闭窗口匹配面板、重置闪动状态
    showWindowMatch.value = false
    fileLocationJumpRequestId++
    windowMatchBlink.value = false
    windowMatchResults.value = []
    replaceSearchSnapshot('window')
    fileLocationJumpTargets.value = []
    fileLocationJumpLoading.value = false

    // 自动发起窗口匹配搜索（用于判断是否需要闪动图标）
    if (data.windowInfo) {
      window.ztools.superPanelSearchWindowCommands(JSON.parse(JSON.stringify(data.windowInfo)))
    }

    if (data.type === 'pinned') {
      mode.value = 'pinned'
      pinnedCommands.value = data.commands || []
      selectedIndex.value = 0
      currentClipboardContent.value = null
      syncTranslationForClipboardContent(null)
      replaceSearchSnapshot('content')
      scrollToTop()
    } else if (data.type === 'search') {
      mode.value = 'search'
      searchResults.value = data.results || []
      replaceSearchSnapshot('content', data.snapshot)
      selectedIndex.value = 0
      // 保存搜索结果携带的剪贴板内容
      currentClipboardContent.value = data.clipboardContent || null
      syncTranslationForClipboardContent(currentClipboardContent.value)
      scrollToTop()
    }
  })

  // 监听窗口匹配搜索结果
  window.ztools.onSuperPanelWindowCommandsData((data) => {
    windowMatchResults.value = data.results || []
    replaceSearchSnapshot('window', data.snapshot)
    windowMatchSelectedIndex.value = 0
    // 有匹配结果且面板未打开时，触发图标闪动
    if (data.results?.length > 0 && !showWindowMatch.value) {
      windowMatchBlink.value = true
    }
  })

  // 监听头像更新事件
  window.ztools.onUpdateAvatar((newAvatar: string) => {
    console.log('[SuperPanel] 收到头像更新:', newAvatar)
    avatar.value = newAvatar || defaultAvatar
  })

  // 监听翻译结果
  window.ztools.onSuperPanelTranslation((data: { text: string; sourceText?: string }) => {
    if (data.text) {
      pendingTranslation.value = data

      if (
        currentClipboardContent.value?.type === 'text' &&
        currentClipboardContent.value.text &&
        data.sourceText === currentClipboardContent.value.text
      ) {
        translationText.value = data.text
      }
    }
  })

  // 监听右键菜单命令
  cleanupContextMenuListener?.()
  cleanupContextMenuListener = window.ztools.onContextMenuCommand(async (command: string) => {
    console.log('[SuperPanel] 收到右键菜单命令:', command)
    if (command.startsWith('unpin:')) {
      const jsonStr = command.replace('unpin:', '')
      try {
        const { path, featureCode } = JSON.parse(jsonStr)
        console.log('[SuperPanel] 准备取消固定:', { path, featureCode })
        await window.ztools.unpinSuperPanelCommand(path, featureCode)
        console.log('[SuperPanel] 取消固定成功')
      } catch (error) {
        console.error('[SuperPanel] 取消固定失败:', error)
      }
    } else if (command.startsWith('rename-folder:')) {
      const folderIndex = parseInt(command.replace('rename-folder:', ''))
      const folder = pinnedCommands.value[folderIndex]
      if (folder && isFolder(folder)) {
        openFolderPopup(folder, folderIndex)
        nextTick(() => startRenameFolder())
      }
    } else if (command.startsWith('ungroup-folder:')) {
      const folderIndex = parseInt(command.replace('ungroup-folder:', ''))
      ungroupFolder(folderIndex)
    } else if (command.startsWith('delete-folder:')) {
      const folderIndex = parseInt(command.replace('delete-folder:', ''))
      deleteFolder(folderIndex)
    } else if (command.startsWith('move-out:')) {
      const parts = command.replace('move-out:', '').split(':')
      const folderIdx = parseInt(parts[0])
      const itemIdx = parseInt(parts[1])
      moveOutOfFolder(folderIdx, itemIdx)
    } else if (command.startsWith('unpin-from-folder:')) {
      const parts = command.replace('unpin-from-folder:', '').split(':')
      const folderIdx = parseInt(parts[0])
      const itemIdx = parseInt(parts[1])
      unpinFromFolder(folderIdx, itemIdx)
    } else if (command.startsWith('add-to-folder:')) {
      const parts = command.replace('add-to-folder:', '').split(':')
      const itemIdx = parseInt(parts[0])
      let folderIdx = parseInt(parts[1])
      // 注意：如果原下标在被拖入目标前面，拖出原元素后目标的下标会减一。但这里我们使用独立的逻辑直接处理：
      if (itemIdx >= 0 && folderIdx >= 0 && itemIdx !== folderIdx) {
        // 由于 addToFolder 会使用 splice 操作数组，先保留引用
        const draggedItem = pinnedCommands.value[itemIdx]
        const targetFolder = pinnedCommands.value[folderIdx]
        if (targetFolder && isFolder(targetFolder) && draggedItem && !isFolder(draggedItem)) {
          // 安全处理 addToFolder 逻辑
          addToFolder(folderIdx, itemIdx)
        }
      }
    } else if (command.startsWith('new-folder-with:')) {
      const itemIdx = parseInt(command.replace('new-folder-with:', ''))
      if (itemIdx >= 0 && itemIdx < pinnedCommands.value.length) {
        const item = pinnedCommands.value[itemIdx] as CommandItem
        if (!isFolder(item)) {
          await submitPanelMutation({ action: 'new-folder', key: getItemKey(item) })
          const folder = pinnedCommands.value.find(
            (candidate) =>
              isFolder(candidate) &&
              candidate.items.some((child) => getItemKey(child) === getItemKey(item))
          )
          if (folder && isFolder(folder)) {
            openFolderPopup(folder, pinnedCommands.value.indexOf(folder))
            nextTick(() => startRenameFolder())
          }
        }
      }
    }
  })

  // 聚焦以接收键盘事件
  const panel = document.querySelector('.super-panel') as HTMLElement
  if (panel) {
    panel.setAttribute('tabindex', '0')
    panel.focus()
  }

  // 通知主进程窗口已准备好
  window.ztools.superPanelReady()
})

// 统一接入平台标识、窗口材质与用户主题色，并在卸载时自动释放监听。
useWindowBootstrap({
  getWindowMaterial: window.ztools?.getWindowMaterial,
  getInitialPrimaryColor: loadInitialAppearanceSettings,
  onPrimaryColorChange: window.ztools?.onUpdatePrimaryColor
})

/**
 * 在无弹窗和重命名输入时保持主面板键盘焦点。
 *
 * @returns 无返回值。
 */
function handleFocusOut(): void {
  // 重命名文件夹或打开 ZDialog 浮层时不抢夺焦点，避免打断输入或弹窗焦点管理。
  if (isRenamingFolder.value || showFolderPopup.value || showWindowMatch.value) return
  const panel = document.querySelector('.super-panel') as HTMLElement
  if (panel) {
    panel.focus()
  }
}

// 统一托管文档失焦监听，卸载时自动释放。
useEventListener(document, 'focusout', handleFocusOut)

onUnmounted(() => {
  replaceSearchSnapshot('content')
  replaceSearchSnapshot('window')
  cleanupContextMenuListener?.()
  cleanupContextMenuListener = null
})
</script>

<style scoped>
.super-panel {
  /* 保持面板外壳透明，直接透出与主窗口共享的原生材质、--window-background-* 叠色与 Linux 模糊/着色层。 */
  background: transparent;
}

/* Linux 下背景交给着色层，面板自身透明以便透出模糊层。 */
.os-linux .super-panel {
  background: transparent;
}

/* Linux 毛玻璃层：与本窗口内的内容隔离，模糊层在最底、着色层其上。
   坐标来自截屏时的屏幕位置，因此左侧/上方可以为负，由面板的 overflow 裁掉。 */
.window-blur-layer {
  position: absolute;
  z-index: -2;
  display: none;
  left: var(--window-blur-left, 0px);
  top: var(--window-blur-top, 0px);
  width: var(--window-blur-width, 0px);
  height: var(--window-blur-height, 0px);
  pointer-events: none;
  user-select: none;
  background-image: var(--window-blur-image, none);
  background-size: 100% 100%;
  background-repeat: no-repeat;
  filter: blur(var(--window-blur-radius, 18px));
}

.os-linux[data-window-blur='on'] .window-blur-layer {
  display: block;
}

/* 着色层承载用户设置的 RGBA 叠色，默认隐藏，仅 Linux 显示。 */
.window-tint-layer {
  position: absolute;
  inset: 0;
  z-index: -1;
  display: none;
  pointer-events: none;
  user-select: none;
  background-color: var(--z-canvas);
}

.os-linux .window-tint-layer {
  display: block;
}

/* ========== 头部 ========== */
.clickable {
  cursor: pointer;
  transition: opacity 0.15s;
}

.clickable:hover {
  opacity: 0.7;
}

/* ========== 宫格模式 ========== */
.grid-item:hover {
  background: var(--z-hover);
}

.grid-item.selected {
  background: var(--z-selection-bg);
}

.command-icon-wrap {
  position: relative;
  flex-shrink: 0;
}

.grid-icon-wrap {
  width: 36px;
  height: 36px;
  margin-bottom: 6px;
}

.list-icon-wrap {
  width: 28px;
  height: 28px;
}

.grid-icon {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  flex-shrink: 0;
  object-fit: contain;
}

.grid-icon-placeholder {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--z-accent-border);
  background: var(--z-accent-soft);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--z-accent);
  font-size: 16px;
  font-weight: bold;
  flex-shrink: 0;
}

.grid-name {
  font-size: 11px;
  font-weight: 500;
  pointer-events: none; /* 防止拖动时文字阻碍拖动 */
  line-height: 14px;
  color: var(--z-fg);
  text-align: center;
  width: 100%;
  padding: 0 2px;
  min-height: 28px;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  word-break: break-all;
  flex-shrink: 0;
}

/* 槽位动画只移动容器，合并提示单独缩放图标。 */
.grid-item {
  touch-action: none;
}

.is-dragging .grid-item {
  cursor: grabbing;
}

.is-dragging .grid-item:hover {
  background: transparent;
}

.grid-item.merge-target {
  background: var(--z-selection-bg);
  box-shadow: inset 0 0 0 2px var(--z-accent);
}

.merge-target > :first-child {
  transform: scale(1.14);
  transition: transform 120ms ease-out;
}

.drag-preview {
  cursor: grabbing;
  background: transparent;
  filter: drop-shadow(0 6px 12px rgb(0 0 0 / 35%));
}

.folder-popup-overlay.dragged-out {
  opacity: 0;
  pointer-events: none;
}

/* ========== 翻译结果 ========== */
.translation-bar {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--z-divider);
  flex-shrink: 0;
  min-height: 0;
}

.translation-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--z-accent);
  background: var(--z-accent-soft);
  border: 1px solid var(--z-accent-border);
  border-radius: 4px;
  padding: 0 4px;
  flex-shrink: 0;
  line-height: 15px;
}

.translation-text {
  font-size: 12px;
  color: var(--z-fg);
  line-height: 16px;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  word-break: break-all;
}

/* ========== 列表模式 ========== */
.list-item:hover {
  background: var(--z-hover);
}

.list-item.selected {
  background: var(--z-selection-bg);
}

.list-icon {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  flex-shrink: 0;
  object-fit: contain;
}

.list-icon-placeholder {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--z-accent-border);
  background: var(--z-accent-soft);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--z-accent);
  font-size: 13px;
  font-weight: bold;
  flex-shrink: 0;
}

/* ========== 空状态和加载状态 ========== */
.empty-state,
.loading-state {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 100px;
  grid-column: 1 / -1;
}

/* ========== 窗口匹配面板 ========== */
.window-match-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--z-fg);
}

.window-match-section + .window-match-section {
  margin-top: 6px;
}

.window-match-section-title {
  padding: 6px 8px 4px;
  font-size: 11px;
  color: var(--z-fg-secondary);
}

.file-location-jump-icon {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--z-accent-border);
  background: var(--z-accent-soft);
  color: var(--z-accent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.file-location-jump-icon svg {
  display: block;
}

.file-location-jump-item .list-name {
  font-family: var(--z-font-mono);
  font-size: 11px;
  font-weight: 400;
  line-height: 1.35;
  overflow: visible;
  text-overflow: clip;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.window-match-empty {
  min-height: 60px;
}

/* ========== 文件夹图标 ========== */
.folder-icon {
  width: 36px;
  height: 36px;
  margin-bottom: 6px;
  border-radius: 8px;
  background: var(--z-control);
  border: 1px solid var(--z-control-border);
  padding: 3px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1fr 1fr;
  gap: 1px;
  flex-shrink: 0;
  overflow: hidden;
}

.folder-thumb {
  width: 100%;
  height: 100%;
  border-radius: 2px;
  object-fit: contain;
}

.folder-thumb-placeholder {
  width: 100%;
  height: 100%;
  border-radius: 2px;
  background: var(--z-accent-soft);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--z-accent);
  font-size: 7px;
  font-weight: bold;
}

.folder-thumb-empty {
  width: 100%;
  height: 100%;
}

/* ========== 文件夹弹窗标题 ========== */
.folder-popup-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--z-fg);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  transition: background 0.15s;
}

.folder-popup-title:hover {
  background: var(--z-hover);
}

/* ========== 窗口匹配图标闪动 ========== */
.window-match-blink {
  animation: blink-highlight 0.5s ease-in-out 3;
  color: var(--z-accent);
}

@keyframes blink-highlight {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.15;
  }
}

@media (prefers-reduced-motion: reduce) {
  .window-match-blink {
    animation: none;
  }

  .clickable,
  .folder-popup-title,
  .grid-item,
  .list-item,
  .merge-target > :first-child {
    transition: none;
  }
}
</style>
