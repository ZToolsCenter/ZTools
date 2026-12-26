<template>
  <div
    ref="searchBoxRef"
    class="search-box relative z-10 flex h-[58px] w-full items-center gap-2 overflow-hidden rounded-none px-3 py-[5px] select-none"
    :class="{
      'is-compact': windowStore.compactMainWindowHeader,
      'is-plugin-mode': currentView === 'plugin'
    }"
    :style="{ height: `${mainWindowHeaderHeight}px` }"
    @mousedown="handleMouseDown"
    @dblclick="handleDoubleClick"
  >
    <!-- 拖放蒙版 -->
    <div v-if="isDraggingOver" class="drag-overlay"></div>
    <div class="search-input-container flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
      <!-- 输入框优先进入键盘焦点顺序，避免原生唤醒先聚焦关闭按钮。 -->
      <!-- 主搜索界面始终显示，插件模式下受 subInputVisible 控制 -->
      <!-- order-1 将标签和粘贴内容保留在输入框左侧。 -->
      <div
        v-if="currentView !== 'plugin' || windowStore.subInputVisible"
        class="input-wrapper relative order-1 flex min-w-0 flex-1 items-center"
      >
        <span ref="measureRef" class="measure-text"></span>
        <!-- 独立的占位符显示 -->
        <div v-if="!modelValue && !isComposing" class="placeholder-text">
          {{ currentPlaceholder }}
        </div>
        <input
          ref="inputRef"
          type="text"
          :value="modelValue"
          placeholder=""
          class="search-input h-12 w-auto border-none bg-transparent leading-[1.3] outline-none select-text [-webkit-app-region:no-drag]"
          @input="onInput"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @keydown="onKeydown"
          @keydown.left="(e) => keydownEvent(e, 'left')"
          @keydown.right="(e) => keydownEvent(e, 'right')"
          @keydown.down="(e) => keydownEvent(e, 'down')"
          @keydown.up="(e) => keydownEvent(e, 'up')"
          @keydown.enter="(e) => keydownEvent(e, 'enter')"
          @keydown.tab="(e) => keydownEvent(e, 'tab')"
          @paste="handlePaste"
        />
      </div>
      <!-- 插件模式胶囊标签 -->
      <div
        v-if="currentView === 'plugin' && windowStore.currentPlugin"
        class="plugin-tag inline-flex h-8 max-w-[280px] shrink-0 items-center overflow-hidden rounded-full pr-1 select-none"
        :class="{ 'has-cmd': windowStore.currentPlugin.cmdName }"
      >
        <div class="plugin-tag-left flex h-full min-w-0 items-center gap-1.5">
          <ZAdaptiveIcon
            v-if="windowStore.currentPlugin.logo"
            :src="windowStore.currentPlugin.logo"
            class="plugin-tag-icon size-[20px] shrink-0 rounded-[5px]"
            :force-adaptive="false"
            draggable="false"
          />
          <span class="plugin-tag-title">
            {{ windowStore.currentPlugin.title || windowStore.currentPlugin.name }}
          </span>
        </div>
        <span v-if="windowStore.currentPlugin.cmdName" class="plugin-tag-cmd">
          {{ windowStore.currentPlugin.cmdName }}
        </span>
        <ZTooltip content="返回搜索" side="bottom">
          <ZButton
            variant="icon"
            aria-label="返回搜索"
            class="plugin-tag-close size-[22px] rounded-full border-0 bg-transparent p-0 [-webkit-app-region:no-drag]"
            @click.stop="handleClosePlugin"
          >
            <ZIcon name="close" :size="13" :stroke-width="1.65" />
          </ZButton>
        </ZTooltip>
      </div>
      <!-- 粘贴的图片缩略图 -->
      <div
        v-if="pastedImage"
        class="pasted-image-thumbnail relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] bg-(--z-control) select-none [-webkit-app-region:no-drag] [box-shadow:0_1px_3px_rgba(0,0,0,0.08)]"
      >
        <img
          :src="pastedImage"
          class="h-auto max-h-full w-auto max-w-full object-contain"
          alt="粘贴的图片"
        />
      </div>
      <!-- 粘贴的文件显示 -->
      <div
        v-if="pastedFiles && pastedFiles.length > 0"
        class="pasted-files relative inline-flex h-9 max-w-[200px] shrink items-center gap-2 rounded-[6px] bg-(--z-control) px-3 select-none [-webkit-app-region:no-drag] [box-shadow:0_1px_2px_rgba(0,0,0,0.05)]"
      >
        <div
          class="file-icon flex shrink-0 items-center justify-center text-(--z-accent) opacity-80"
        >
          <ZIcon name="file" :size="16" :stroke-width="2" />
        </div>
        <div class="file-info flex min-w-0 flex-1 items-center gap-1">
          <span class="file-name truncate text-[13px] font-medium text-(--z-fg)">{{
            getFirstFileName(pastedFiles)
          }}</span>
          <span
            v-if="pastedFiles.length > 1"
            class="file-count shrink-0 rounded-[10px] px-1.5 py-0.5 text-[12px] font-semibold text-(--z-accent) [background:color-mix(in_srgb,var(--z-accent)_10%,transparent)]"
            >{{ pastedFiles.length }}</span
          >
        </div>
      </div>
      <!-- 粘贴的文本显示 -->
      <div
        v-if="pastedText"
        class="pasted-text relative inline-flex h-9 max-w-[200px] shrink items-center gap-2 rounded-[6px] bg-(--z-control) px-3 select-none [-webkit-app-region:no-drag] [box-shadow:0_1px_2px_rgba(0,0,0,0.05)]"
        @click="handlePastedTextClick"
      >
        <div
          class="text-icon flex shrink-0 items-center justify-center text-(--z-accent) opacity-80"
        >
          <ZIcon name="text" :size="16" :stroke-width="2" />
        </div>
        <div class="text-info flex min-w-0 flex-1 items-center gap-1">
          <span class="text-content truncate text-[13px] font-medium text-(--z-fg)">{{
            truncatedPastedText
          }}</span>
        </div>
      </div>
    </div>

    <!-- 操作栏 -->
    <div
      ref="searchActionsRef"
      class="search-actions flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]"
    >
      <!-- Tab 键功能提示 -->
      <div
        v-if="tabHintText && currentView !== 'plugin' && modelValue"
        class="tab-target-hint flex items-center gap-[5px] whitespace-nowrap select-none"
      >
        <span class="tab-target-text">{{ tabHintText }}</span>
        <ZKbd class="tab-target-key">Tab</ZKbd>
      </div>
      <!-- 更新提示 -->
      <div
        v-if="windowStore.shouldShowUpdateNotification"
        class="update-notification inline-flex h-8 shrink-0 items-center overflow-hidden rounded-full border border-solid border-[var(--z-accent-border)] bg-[var(--z-accent-soft)] shadow-[var(--z-shadow-xs),var(--z-specular)] transition-[background-color,border-color,box-shadow] duration-150 ease-out select-none [-webkit-app-region:no-drag] hover:border-[color-mix(in_srgb,var(--z-accent)_48%,transparent)] hover:bg-[color-mix(in_srgb,var(--z-accent)_16%,transparent)]"
      >
        <ZTooltip :content="updateActionTitle" side="bottom">
          <ZButton
            variant="ghost"
            class="update-action !h-full !rounded-l-full !rounded-r-none !border-0 !bg-transparent !py-0 !pr-2.5 !pl-[7px] !text-[var(--z-accent)] [-webkit-app-region:no-drag] hover:enabled:!bg-[color-mix(in_srgb,var(--z-accent)_10%,transparent)] hover:enabled:!text-[var(--z-accent)] active:enabled:!scale-100 active:enabled:opacity-75 focus-visible:!shadow-[inset_0_0_0_2px_var(--z-accent)]"
            :aria-label="updateActionTitle"
            @click="handleUpdateClick"
          >
            <UpdateIcon />
            <span
              class="update-text text-[12.5px] leading-none font-medium tracking-[-0.01em] whitespace-nowrap"
              >发现新版本</span
            >
          </ZButton>
        </ZTooltip>
        <ZSeparator
          orientation="vertical"
          class="update-divider h-3.5 bg-[var(--z-accent-border)]"
        />
        <ZTooltip content="关闭本次提示" side="bottom">
          <ZButton
            variant="icon"
            class="update-dismiss !h-full !w-7 !rounded-r-full !rounded-l-none !border-0 !bg-transparent !py-0 !pr-0.5 !pl-0 !text-[color-mix(in_srgb,var(--z-accent)_68%,transparent)] [-webkit-app-region:no-drag] hover:enabled:!bg-[color-mix(in_srgb,var(--z-accent)_14%,transparent)] hover:enabled:!text-[var(--z-accent)] active:enabled:!scale-100 active:enabled:opacity-75 focus-visible:!shadow-[inset_0_0_0_2px_var(--z-accent)]"
            aria-label="关闭更新提示"
            @click="handleDismissUpdateNotification"
          >
            <ZIcon name="close" :size="12" :stroke-width="2.2" />
          </ZButton>
        </ZTooltip>
      </div>
      <!-- 当前插件存在市场新版本时显示，展开层向左覆盖以避免右侧图标位移。 -->
      <div v-if="hasPluginUpdate" class="plugin-upgrade-slot">
        <ZTooltip :content="pluginUpgradeTitle" side="bottom">
          <div
            class="plugin-upgrade-control"
            :class="{
              upgrading: pluginUpdateStatus === 'upgrading',
              error: pluginUpdateStatus === 'error'
            }"
          >
            <div class="plugin-upgrade-actions">
              <ZButton
                variant="ghost"
                size="xs"
                class="plugin-upgrade-action market-action !h-full !rounded-none !border-0 !px-2.5 !text-[12px] !font-normal !text-[var(--z-fg)] [-webkit-app-region:no-drag] active:enabled:!scale-100"
                :disabled="pluginUpdateStatus === 'upgrading'"
                @click.stop="handleOpenPluginMarket"
              >
                进入市场查看
              </ZButton>
              <ZButton
                variant="ghost"
                size="xs"
                class="plugin-upgrade-action upgrade-now-action !h-full !rounded-none !border-y-0 !border-r-0 !px-2.5 !text-[12px] !font-medium [-webkit-app-region:no-drag] active:enabled:!scale-100"
                :disabled="pluginUpdateStatus === 'upgrading'"
                @click.stop="handleUpgradePlugin"
              >
                <ZSpinner v-if="pluginUpdateStatus === 'upgrading'" size="xs" />
                <span>{{ pluginUpgradeActionText }}</span>
              </ZButton>
            </div>
            <ZButton
              variant="ghost"
              size="icon-sm"
              class="plugin-upgrade-trigger !h-full !w-7 !rounded-none !border-y-0 !border-r-0 !p-0 !text-[var(--z-accent)] [-webkit-app-region:no-drag] active:enabled:!scale-100"
              :aria-label="pluginUpgradeTitle"
              @click.stop
            >
              <ZIcon name="plugin-upgrade" :size="18" />
            </ZButton>
          </div>
        </ZTooltip>
      </div>
      <!-- 头像按钮（无更新或插件模式时显示） -->
      <div
        v-if="!windowStore.shouldShowUpdateNotification"
        class="avatar-wrapper relative inline-flex items-center justify-center gap-1.5"
        :class="{
          loading: isPluginLoading,
          'is-default': isDefaultAvatar,
          'ai-active': windowStore.aiRequestStatus !== 'idle',
          'ai-sending': windowStore.aiRequestStatus === 'sending',
          'ai-receiving': windowStore.aiRequestStatus === 'receiving'
        }"
        @click="handleSettingsClick"
      >
        <!-- 插件模式下显示操作提示图标 -->
        <div v-if="windowStore.currentPlugin" class="action-indicator">
          <svg
            width="4"
            height="18"
            viewBox="0 0 4 18"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <circle cx="2" cy="2" r="2" fill="currentColor" opacity="0.7" />
            <circle cx="2" cy="9" r="2" fill="currentColor" opacity="0.7" />
            <circle cx="2" cy="16" r="2" fill="currentColor" opacity="0.7" />
          </svg>
        </div>
        <!-- 头像容器（包含头像、动画层、加载动画）-->
        <div class="avatar-container relative flex size-[38px] items-center justify-center">
          <!-- AI 状态动画层 -->
          <div v-if="windowStore.aiRequestStatus !== 'idle'" class="ai-animation-layer">
            <!-- 蒙版层 -->
            <div class="ai-mask"></div>
            <!-- AI 文字 -->
            <div class="ai-text">AI</div>
            <!-- 发送状态：同心圆向外扩散 -->
            <div v-if="windowStore.aiRequestStatus === 'sending'" class="ai-ripple-container"></div>
            <!-- 接收状态：边缘向内收缩 -->
            <div
              v-if="windowStore.aiRequestStatus === 'receiving'"
              class="ai-pulse-container"
            ></div>
          </div>
          <ZAdaptiveIcon
            :src="avatarUrl"
            :force-adaptive="false"
            :class="[
              'search-btn',
              { 'plugin-logo': windowStore.currentPlugin?.logo && !isPluginLoading },
              { 'is-default': isDefaultAvatar }
            ]"
            draggable="false"
          />
          <ZSpinner
            v-if="isPluginLoading"
            class="avatar-spinner pointer-events-none absolute -inset-1"
            icon-class="size-full stroke-[1.5]"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import ZTooltip from '@ui/components/ZTooltip.vue'
import ZButton from '@ui/components/ZButton.vue'
import ZIcon from '@ui/components/ZIcon.vue'
import ZKbd from '@ui/components/ZKbd.vue'
import ZSeparator from '@ui/components/ZSeparator.vue'
import ZSpinner from '@ui/components/ZSpinner.vue'
import ZAdaptiveIcon from '@ui/components/ZAdaptiveIcon.vue'
import { resolveMainWindowHeaderHeight } from '@shared/mainWindowLayout'
import type { NavDirectionKey } from '@renderer/utils/convertKeyboardEvent'
import { DEFAULT_AVATAR, useWindowStore } from '../../stores/windowStore'
import UpdateIcon from './UpdateIcon.vue'
import { useSearchBoxKeyboardIme } from './composables/useSearchBoxKeyboardIme'
import { useSearchBoxMenusAndWindow } from './composables/useSearchBoxMenusAndWindow'
import { useSearchBoxPasteDrop, type FileItem } from './composables/useSearchBoxPasteDrop'
import { useSearchBoxPluginUpgrade } from './composables/useSearchBoxPluginUpgrade'

const props = defineProps<{
  modelValue: string
  pastedImage?: string | null
  pastedFiles?: FileItem[] | null
  pastedText?: string | null
  currentView?: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'update:pastedImage', value: string | null): void
  (e: 'update:pastedFiles', value: FileItem[] | null): void
  (e: 'update:pastedText', value: string | null): void
  (e: 'keydown', event: KeyboardEvent): void
  (e: 'arrow-keydown', event: KeyboardEvent, direction: NavDirectionKey): void
  (e: 'composing', isComposing: boolean): void
  (e: 'settings-click'): void
  (e: 'close-plugin'): void
}>()

const windowStore = useWindowStore()
const platform = window.ztools.getPlatform()
const mainWindowHeaderHeight = computed(() =>
  resolveMainWindowHeaderHeight(windowStore.compactMainWindowHeader)
)

const searchBoxRef = ref<HTMLDivElement | null>(null)
const searchActionsRef = ref<HTMLDivElement | null>(null)
const inputRef = ref<HTMLInputElement>()
const measureRef = ref<HTMLSpanElement>()

/**
 * 根据当前上下文选择搜索框占位文案。
 */
const placeholderText = computed(() => {
  // 如果在插件模式下,使用子输入框的 placeholder
  if (windowStore.currentPlugin) {
    return windowStore.subInputPlaceholder
  }
  // 否则使用全局 placeholder
  return windowStore.placeholder
})

// 当前实际显示的占位符文字
const currentPlaceholder = computed(() => {
  // 如果有粘贴内容（图片/文件/文本），显示"搜索"
  if (props.pastedImage || props.pastedFiles || props.pastedText) {
    return '搜索'
  }
  // 否则显示完整的占位符文字
  return placeholderText.value
})
const avatarUrl = computed(() => {
  // 优先显示插件图标
  if (windowStore.currentPlugin?.logo) {
    return windowStore.currentPlugin.logo
  }
  // 否则显示用户头像
  return windowStore.avatar
})

// 判断是否是默认头像
const isDefaultAvatar = computed(() => {
  // 使用严格相等判断，而不是字符串包含判断
  // 这样在打包后路径被处理时也能正确判断
  return avatarUrl.value === DEFAULT_AVATAR
})

const isPluginLoading = computed(() => windowStore.pluginLoading)

// Tab 键功能提示文字
const tabHintText = computed(() => {
  if (windowStore.tabKeyFunction === 'navigate') {
    return '切换选中'
  }

  const target = windowStore.tabTargetCommand
  if (!target) return ''
  const parts = target.split('/')
  return parts.length === 2 ? parts[1] : target
})

const pasteDrop = useSearchBoxPasteDrop(props, emit, inputRef, searchBoxRef)
const {
  isDraggingOver,
  truncatedPastedText,
  getFirstFileName,
  handlePaste,
  handlePastedTextClick
} = pasteDrop

const { isComposing, onCompositionStart, onCompositionEnd, onInput, onKeydown, keydownEvent } =
  useSearchBoxKeyboardIme(
    props,
    emit,
    windowStore,
    platform,
    { inputRef, measureRef, searchBoxRef, searchActionsRef },
    pasteDrop
  )

const {
  handleMouseDown,
  handleDoubleClick,
  handleSettingsClick,
  updateActionTitle,
  handleUpdateClick,
  handleDismissUpdateNotification
} = useSearchBoxMenusAndWindow(props, windowStore, inputRef, platform, showErrorToast)

const {
  hasPluginUpdate,
  pluginUpdateStatus,
  pluginUpgradeActionText,
  pluginUpgradeTitle,
  handleOpenPluginMarket,
  handleUpgradePlugin
} = useSearchBoxPluginUpgrade(windowStore, showErrorToast)

/**
 * 通过宿主非阻塞 Toast 展示错误提示，替代原生阻塞式 alert 弹窗。
 *
 * @param message 需要向用户展示的错误文案。
 * @returns 无返回值。
 */
function showErrorToast(message: string): void {
  // 统一走主进程 toast 通道，避免阻塞渲染进程与抢占窗口焦点。
  if (!message) return
  void window.ztools.showToast?.(message, { type: 'error' })
}

/**
 * 通知父组件关闭当前插件并返回搜索页。
 * @returns 无返回值。
 */
function handleClosePlugin(): void {
  emit('close-plugin')
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  selectAll: () => inputRef.value?.select()
})
</script>

<style scoped>
.search-box.is-compact {
  padding-block: 3px;
  padding-inline: 8px;
}

.search-box.is-compact .measure-text,
.search-box.is-compact .placeholder-text,
.search-box.is-compact .search-input {
  font-size: 19px;
}

.search-box.is-compact.is-plugin-mode .measure-text,
.search-box.is-compact.is-plugin-mode .placeholder-text,
.search-box.is-compact.is-plugin-mode .search-input {
  font-size: 16px;
}

.search-box.is-compact .search-input {
  height: 38px;
}

.search-box.is-compact .pasted-image-thumbnail {
  width: 38px;
  height: 38px;
}

.search-box.is-compact .pasted-files,
.search-box.is-compact .pasted-text {
  height: 32px;
  padding-inline: 10px;
}

.search-box.is-compact .plugin-tag {
  height: 32px;
  border-radius: 16px;
  padding-right: 3px;
}

.search-box.is-compact .plugin-tag-left {
  height: 100%;
  gap: 5px;
  padding: 0 5px;
}

.search-box.is-compact .plugin-tag.has-cmd .plugin-tag-left {
  padding: 0 18px 0 5px;
}

.search-box.is-compact .plugin-tag-icon {
  width: 18px;
  height: 18px;
}

.search-box.is-compact .plugin-tag-title {
  font-size: 14.5px;
}

.search-box.is-compact .plugin-tag-cmd {
  font-size: 13px;
  padding: 0 2px;
}

.search-box.is-compact .plugin-tag-close {
  width: 20px;
  height: 20px;
}

.search-box.is-compact .search-btn,
.search-box.is-compact .avatar-container {
  width: 34px;
  height: 34px;
}

.search-box.is-compact .avatar-spinner {
  inset: -3px;
}

.search-box.is-compact .update-notification {
  height: 26px;
}

.search-box.is-compact .update-action {
  gap: 5px;
  padding-right: 8px;
  padding-left: 5px;
}

.search-box.is-compact .update-text {
  font-size: 11.5px;
}

.search-box.is-compact .update-action :deep(.update-icon) {
  width: 16px;
  height: 16px;
}

.search-box.is-compact .update-divider {
  height: 12px;
}

.search-box.is-compact .update-dismiss {
  width: 24px;
}

/* 拖放蒙版 */
.drag-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.3);
  z-index: 1000;
  pointer-events: none;
  animation: fadeIn 0.15s ease;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.measure-text {
  position: absolute;
  white-space: pre;
  font-size: 22px;
  line-height: 1.3; /* 与 .search-input 保持一致 */
  font-family: var(--z-font-sans);
  font-weight: 400;
  letter-spacing: inherit;
  pointer-events: none;
  visibility: hidden;
  left: -9999px;
}

.placeholder-text {
  position: absolute;
  left: 0;
  color: rgba(0, 0, 0, 0.38);
  font-size: 22px;
  font-weight: 300;
  line-height: 1.3;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  font-family: var(--z-font-sans);
}

.search-input {
  color: rgba(0, 0, 0, 0.85);
  font-size: 22px;
  font-weight: 400;
  line-height: 1.3;
  font-family: var(--z-font-sans);
}

/* 插件模式下子输入框对齐 uTools 字号与占位符层次 */
.search-box.is-plugin-mode .measure-text,
.search-box.is-plugin-mode .placeholder-text,
.search-box.is-plugin-mode .search-input {
  font-size: 18px;
}

.search-box.is-plugin-mode .placeholder-text {
  font-weight: 300;
  color: rgba(0, 0, 0, 0.44);
}

.search-box.is-plugin-mode .search-input {
  font-weight: 400;
}

@media (prefers-color-scheme: dark) {
  .placeholder-text,
  .search-box.is-plugin-mode .placeholder-text {
    color: rgba(255, 255, 255, 0.46);
  }

  .search-input {
    color: rgba(255, 255, 255, 0.88);
  }
}

/* 移除了原生 placeholder 样式，因为现在使用独立的占位符元素 */

.plugin-tag {
  height: 32px;
  border: none;
  border-radius: 16px;
  padding-right: 4px;
  background: rgba(0, 0, 0, 0.065);
  -webkit-app-region: no-drag;
  transition: background-color 0.18s ease;
  cursor: default;
}

.plugin-tag:hover {
  background: rgba(0, 0, 0, 0.095);
}

/* 有 cmd 时对齐 uTools 双段极性：右侧整体更亮，左侧斜切段略深 */
.plugin-tag.has-cmd {
  background: rgba(255, 255, 255, 0.62);
}

.plugin-tag.has-cmd:hover {
  background: rgba(255, 255, 255, 0.78);
}

/* 左侧区域：icon + 标题 */
.plugin-tag-left {
  height: 100%;
  padding: 0 6px;
}

/* 有 cmd 时，左侧使用更深底色 + 13px 斜切右边缘 */
.plugin-tag.has-cmd .plugin-tag-left {
  background: rgba(0, 0, 0, 0.055);
  padding: 0 20px 0 6px;
  clip-path: polygon(0 0, 100% 0, calc(100% - 13px) 100%, 0 100%);
}

.plugin-tag-title {
  font-size: 16px;
  font-weight: 400;
  line-height: 1.2;
  font-family: var(--z-font-sans);
  color: rgba(0, 0, 0, 0.88);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-tag-cmd {
  font-size: 14px;
  font-weight: 400;
  line-height: 1.2;
  font-family: var(--z-font-sans);
  color: rgba(0, 0, 0, 0.72);
  padding: 0 3px 0 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.plugin-tag-close {
  width: 22px;
  height: 22px;
  color: rgba(0, 0, 0, 0.45);
  background: transparent;
}

.plugin-tag-close:focus {
  outline: none;
}

.plugin-tag-close:hover:enabled {
  color: rgba(0, 0, 0, 0.8);
  background: rgba(0, 0, 0, 0.08);
}

.plugin-tag-close:active:enabled {
  background: rgba(0, 0, 0, 0.12);
  transform: scale(0.92);
}

@media (prefers-color-scheme: dark) {
  .plugin-tag {
    background: rgba(255, 255, 255, 0.11);
  }

  .plugin-tag:hover {
    background: rgba(255, 255, 255, 0.15);
  }

  .plugin-tag.has-cmd {
    background: rgba(255, 255, 255, 0.155);
  }

  .plugin-tag.has-cmd:hover {
    background: rgba(255, 255, 255, 0.185);
  }

  .plugin-tag.has-cmd .plugin-tag-left {
    background: rgba(0, 0, 0, 0.22);
  }

  .plugin-tag-title {
    color: rgba(255, 255, 255, 0.89);
  }

  .plugin-tag-cmd {
    color: rgba(255, 255, 255, 0.76);
  }

  .plugin-tag-close {
    color: rgba(255, 255, 255, 0.52);
  }

  .plugin-tag-close:hover:enabled {
    color: rgba(255, 255, 255, 0.9);
    background: rgba(255, 255, 255, 0.12);
  }

  .plugin-tag-close:active:enabled {
    background: rgba(255, 255, 255, 0.16);
  }
}

.pasted-image-thumbnail {
  border: 1px solid rgba(0, 0, 0, 0.15);
}

/* 文件粘贴：实线描边（与图片一致） */
.pasted-files {
  border: 1px solid rgba(0, 0, 0, 0.15);
}

/* 文本粘贴：虚线描边，可点击 */
.pasted-text {
  border: 1px dashed rgba(0, 0, 0, 0.2);
  cursor: pointer;
  transition: all 0.2s;
}

.pasted-text:hover {
  background: var(--z-hover);
  border-color: rgba(0, 0, 0, 0.3);
}

/* 暗色模式下使用透明白色描边（必须放在所有描边定义之后） */
@media (prefers-color-scheme: dark) {
  .pasted-image-thumbnail,
  .pasted-files {
    border-color: rgba(255, 255, 255, 0.15);
  }

  .pasted-text {
    border-color: rgba(255, 255, 255, 0.2);
  }

  .pasted-text:hover {
    border-color: rgba(255, 255, 255, 0.3);
  }
}

.plugin-upgrade-slot {
  position: relative;
  z-index: 4;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
}

.plugin-upgrade-control {
  position: absolute;
  top: 0;
  right: 0;
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  transition:
    width 0.16s ease,
    background-color 0.12s ease,
    border-color 0.18s ease,
    color 0.12s ease;
}

.plugin-upgrade-control:hover,
.plugin-upgrade-control:focus-within,
.plugin-upgrade-control.upgrading,
.plugin-upgrade-control.error {
  width: 214px;
  border-color: color-mix(in srgb, var(--z-fg) 10%, transparent);
  background: var(--z-control);
}

.plugin-upgrade-actions {
  height: 100%;
  display: flex;
  align-items: stretch;
  flex-shrink: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.1s ease;
}

.plugin-upgrade-control:hover .plugin-upgrade-actions,
.plugin-upgrade-control:focus-within .plugin-upgrade-actions,
.plugin-upgrade-control.upgrading .plugin-upgrade-actions,
.plugin-upgrade-control.error .plugin-upgrade-actions {
  opacity: 1;
  pointer-events: auto;
}

.plugin-upgrade-action + .plugin-upgrade-action {
  border-left: 1px solid color-mix(in srgb, var(--z-fg) 9%, transparent);
}

.plugin-upgrade-trigger {
  border-left: 1px solid transparent;
}

.plugin-upgrade-control:hover .plugin-upgrade-trigger,
.plugin-upgrade-control:focus-within .plugin-upgrade-trigger,
.plugin-upgrade-control.upgrading .plugin-upgrade-trigger,
.plugin-upgrade-control.error .plugin-upgrade-trigger {
  border-left-color: color-mix(in srgb, var(--z-fg) 9%, transparent);
}

.upgrade-now-action {
  min-width: 76px;
  color: var(--z-accent) !important;
}

.plugin-upgrade-control.error {
  border-color: var(--z-danger-border);
}

.plugin-upgrade-control.error .upgrade-now-action {
  color: var(--z-danger) !important;
}

/* Tab 键目标提示 */
.tab-target-hint {
  opacity: 0.55;
  transition: opacity 0.2s;
}

.tab-target-hint:hover {
  opacity: 0.85;
}

.tab-target-text {
  font-size: 12px;
  color: var(--z-fg);
  font-weight: 400;
}

@media (prefers-reduced-motion: no-preference) {
  .update-action:hover :deep(.update-icon-arrow) {
    transform: translateY(-1px);
  }
}

.search-btn {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  object-fit: cover;
  cursor: pointer;
  transition:
    transform 0.2s,
    box-shadow 0.2s,
    border-radius 0.24s ease;
  -webkit-app-region: no-drag;
  /* 按钮不可拖动 */
  border: none;
  outline: none;
  position: relative;
  z-index: 1;
}

/* 插件图标：保持原本形状，不使用圆形遮罩 */
.search-btn.plugin-logo {
  border-radius: 6px;
  object-fit: contain;
}

/* AI 调用期间将插件图标裁成圆形，避免圆形状态层外露出矩形四角。 */
.avatar-wrapper.ai-active .search-btn.plugin-logo {
  border-radius: 50%;
}

.search-btn:not(.plugin-logo):hover {
  transform: scale(0.96);
  box-shadow: 0 0 6px 1px color-mix(in srgb, var(--z-accent), transparent 60%);
}

.search-btn:active {
  transform: scale(0.95);
}

.avatar-wrapper.loading .search-btn {
  opacity: 0.9;
}

.action-indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--z-fg-secondary);
  opacity: 0.6;
  transition: opacity 0.2s;
}

.avatar-wrapper:hover .action-indicator {
  opacity: 1;
}

.search-btn.is-default {
  opacity: 1;
}

/* AI 动画层 */
.ai-animation-layer {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  pointer-events: none;
  z-index: 2;
}

/* AI 蒙版层 */
.ai-mask {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.7);
  z-index: 1;
}

/* 暗色模式下使用黑色蒙版 */
@media (prefers-color-scheme: dark) {
  .ai-mask {
    background: rgba(0, 0, 0, 0.3);
  }
}

/* AI 文字 */
.ai-text {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  font-size: 12px;
  font-weight: 600;
  color: var(--z-accent);
  z-index: 3;
  letter-spacing: 0.5px;
}

/* 发送状态：从小到大扩散 */
.ai-ripple-container {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  display: inline-block;
  z-index: 2;
}

.ai-ripple-container::after,
.ai-ripple-container::before {
  content: '';
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  border: 2px solid var(--z-accent);
  position: absolute;
  left: 0;
  top: 0;
  animation: animloader-sending 2s linear infinite;
  animation-fill-mode: backwards;
}

.ai-ripple-container::after {
  animation-delay: 1s;
}

@keyframes animloader-sending {
  0% {
    transform: scale(0);
    opacity: 1;
  }
  100% {
    transform: scale(1);
    opacity: 0;
  }
}

/* 接收状态：从大到小收缩 */
.ai-pulse-container {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  display: inline-block;
  z-index: 2;
}

.ai-pulse-container::after,
.ai-pulse-container::before {
  content: '';
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  border: 2px solid var(--z-accent);
  position: absolute;
  left: 0;
  top: 0;
  animation: animloader-receiving 2s linear infinite;
  animation-fill-mode: backwards;
}

.ai-pulse-container::after {
  animation-delay: 1s;
}

@keyframes animloader-receiving {
  0% {
    transform: scale(1);
    opacity: 0;
  }
  100% {
    transform: scale(0);
    opacity: 1;
  }
}
</style>
