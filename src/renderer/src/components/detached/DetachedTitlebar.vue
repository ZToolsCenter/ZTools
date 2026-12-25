<template>
  <ZTooltipProvider>
    <!-- 间距工具类使用 `!` 覆盖此窗口 HTML 中的全局 margin/padding 重置。 -->
    <div
      :class="[
        'titlebar flex h-[52px] w-full items-center gap-2 overflow-visible px-2! [&.darwin]:pl-[90px]! [-webkit-app-region:drag]',
        platform,
        { 'is-compact': compactWindowHeader }
      ]"
    >
      <!-- macOS 不显示自定义交通灯，使用系统原生的 -->

      <!-- 插件图标和名称 -->
      <div
        class="plugin-info flex shrink-0 items-center gap-2 overflow-visible"
        @dblclick="handleDblClick"
      >
        <div
          :class="[
            'logo-container relative flex size-[35px] items-center justify-center overflow-visible',
            { 'ai-active': aiRequestStatus !== 'idle' }
          ]"
        >
          <!-- AI 状态动画层 -->
          <div v-if="aiRequestStatus !== 'idle'" class="ai-animation-layer">
            <!-- 蒙版层 -->
            <div class="ai-mask"></div>
            <!-- AI 文字 -->
            <div class="ai-text">AI</div>
            <!-- 发送状态：同心圆向外扩散 -->
            <div v-if="aiRequestStatus === 'sending'" class="ai-ripple-container"></div>
            <!-- 接收状态：边缘向内收缩 -->
            <div v-if="aiRequestStatus === 'receiving'" class="ai-pulse-container"></div>
          </div>
          <ZAdaptiveIcon
            v-if="pluginLogo"
            :src="pluginLogo"
            class="plugin-logo relative z-0 size-[35px] shrink-0 rounded-[6px] object-contain [transition:border-radius_0.24s_ease]"
            alt="Plugin Logo"
          />
        </div>
        <span
          v-if="pluginName"
          class="plugin-name max-w-[120px] truncate text-[13px] font-medium text-(--titlebar-text) select-none"
          >{{ pluginName }}</span
        >
      </div>

      <!-- 搜索栏 -->
      <div
        v-if="subInputVisible"
        class="search-container min-w-0 max-w-[300px] flex-1 [-webkit-app-region:no-drag]"
      >
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          class="search-input h-[35px] w-full rounded-[6px] border-none bg-(--titlebar-input-bg) px-2.5! text-[14px] text-(--titlebar-text) outline-none [transition:background_0.2s]"
          placeholder="搜索..."
          @input="handleSearchInput"
          @keydown="handleKeydown"
          @keyup="handleKeyup"
          @blur="modifierForwarder.clear"
        />
      </div>

      <!-- 工具按钮 -->
      <div class="toolbar ml-auto! flex items-center gap-1 [-webkit-app-region:no-drag]">
        <!-- 当前插件存在市场新版本时显示，展开层向左覆盖以保持右侧工具位置稳定。 -->
        <div
          v-if="hasPluginUpdate"
          class="plugin-upgrade-slot"
          :class="{
            expanded: pluginUpdateStatus === 'upgrading' || pluginUpdateStatus === 'error'
          }"
        >
          <ZTooltip :content="pluginUpgradeTitle" side="left">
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
                  class="plugin-upgrade-action market-action !h-full !rounded-none !border-0 !px-2.5 !text-[12px] !font-normal !text-(--titlebar-text) [-webkit-app-region:no-drag] active:enabled:!scale-100"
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
                class="plugin-upgrade-trigger !h-full !w-[26px] !rounded-none !border-y-0 !border-r-0 !p-0 !text-[var(--z-accent)] [-webkit-app-region:no-drag] active:enabled:!scale-100"
                :aria-label="pluginUpgradeTitle"
                @click.stop
              >
                <ZIcon name="plugin-upgrade" :size="17" />
              </ZButton>
            </div>
          </ZTooltip>
        </div>

        <!-- 插件设置按钮 -->
        <ZTooltip content="插件设置" side="left">
          <ZButton
            variant="icon"
            size="icon-sm"
            class="toolbar-btn !rounded-[6px] !text-(--titlebar-icon) [-webkit-app-region:no-drag] hover:enabled:!bg-(--titlebar-hover-bg) hover:enabled:!text-(--titlebar-icon-hover)"
            aria-label="插件设置"
            @click="showPluginSettings"
          >
            <ZIcon name="settings" :size="16" :stroke-width="1.5" />
          </ZButton>
        </ZTooltip>

        <!-- 置顶按钮 -->
        <ZTooltip content="置顶窗口" side="left">
          <ZButton
            variant="icon"
            size="icon-sm"
            :class="[
              'toolbar-btn !rounded-[6px] [-webkit-app-region:no-drag]',
              isPinned
                ? 'active !bg-[var(--z-selection-bg)] !text-[var(--z-accent)] hover:enabled:!bg-[var(--z-selection-bg)] hover:enabled:!text-[var(--z-accent)]'
                : '!text-(--titlebar-icon) hover:enabled:!bg-(--titlebar-hover-bg) hover:enabled:!text-(--titlebar-icon-hover)'
            ]"
            aria-label="置顶窗口"
            @click="togglePin"
          >
            <ZIcon
              name="pin"
              :size="16"
              :stroke-width="1.5"
              :class="{ 'fill-current': isPinned }"
            />
          </ZButton>
        </ZTooltip>

        <!-- 开发者工具按钮 -->
        <ZTooltip content="开发者工具" side="left">
          <ZButton
            variant="icon"
            size="icon-sm"
            class="toolbar-btn !rounded-[6px] !text-(--titlebar-icon) [-webkit-app-region:no-drag] hover:enabled:!bg-(--titlebar-hover-bg) hover:enabled:!text-(--titlebar-icon-hover)"
            aria-label="开发者工具"
            @click="openDevTools"
          >
            <CodeXml :size="16" :stroke-width="1.5" aria-hidden="true" />
          </ZButton>
        </ZTooltip>
      </div>

      <!-- Windows / Linux 窗口控制按钮（macOS 使用系统交通灯） -->
      <div
        v-if="platform !== 'darwin'"
        class="window-controls ml-2! flex gap-1 [-webkit-app-region:no-drag]"
      >
        <ZButton
          variant="icon"
          size="icon-sm"
          class="window-btn minimize-btn !rounded-[6px] !text-(--titlebar-icon) [-webkit-app-region:no-drag] hover:enabled:!bg-(--titlebar-hover-bg) hover:enabled:!text-(--titlebar-icon-hover)"
          aria-label="最小化"
          @click="minimize"
        >
          <svg width="10" height="10" viewBox="0 0 10 10">
            <path d="M 0 5 L 10 5" stroke="currentColor" stroke-width="1" />
          </svg>
        </ZButton>
        <ZButton
          variant="icon"
          size="icon-sm"
          class="window-btn maximize-btn !rounded-[6px] !text-(--titlebar-icon) [-webkit-app-region:no-drag] hover:enabled:!bg-(--titlebar-hover-bg) hover:enabled:!text-(--titlebar-icon-hover)"
          aria-label="最大化"
          @click="maximize"
        >
          <svg width="10" height="10" viewBox="0 0 10 10">
            <rect
              width="9"
              height="9"
              x="0.5"
              y="0.5"
              stroke="currentColor"
              stroke-width="1"
              fill="none"
            />
          </svg>
        </ZButton>
        <ZButton
          variant="icon"
          size="icon-sm"
          class="window-btn close-btn !rounded-[6px] !text-(--titlebar-icon) [-webkit-app-region:no-drag] hover:enabled:!bg-(--win-close-hover) hover:enabled:!text-white"
          aria-label="关闭"
          @click="close"
        >
          <svg width="10" height="10" viewBox="0 0 10 10">
            <path d="M 0 0 L 10 10 M 10 0 L 0 10" stroke="currentColor" stroke-width="1" />
          </svg>
        </ZButton>
      </div>
    </div>
  </ZTooltipProvider>
</template>

<script setup lang="ts">
import { usePreferredDark } from '@vueuse/core'
import ZTooltipProvider from '@ui/components/ZTooltipProvider.vue'
import ZTooltip from '@ui/components/ZTooltip.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  applyPrimaryColor as applySharedPrimaryColor,
  normalizePrimaryColor
} from '@ui/utils/theme'
import ZButton from '@ui/components/ZButton.vue'
import ZIcon from '@ui/components/ZIcon.vue'
import ZSpinner from '@ui/components/ZSpinner.vue'
import { CodeXml } from 'lucide-vue-next'
import { normalizeConfigList } from '@shared/pluginSettings'
import {
  resolveMainPushMenuState,
  toggleMainPushSetting
} from '../../composables/useMainPushSetting'
import ZAdaptiveIcon from '@ui/components/ZAdaptiveIcon.vue'
import { CommonKeyboardModifier, readModifiers } from '@renderer/utils/convertKeyboardEvent'
import { createModifierForwarder } from '@renderer/utils/modifierForwarding'
import type { AiRequestStatus, AiRequestStatusChange } from '@shared/aiRequestStatus'

const platform = ref<'darwin' | 'win32' | 'linux'>('darwin')
const pluginName = ref('Plugin')
const pluginId = ref('') // 插件的实际 name（用于数据库操作，与未分离状态保持一致）
const pluginPath = ref('')
const pluginLogo = ref<string | undefined>(undefined)
const searchQuery = ref('')
const subInputVisible = ref(true) // 子输入框是否可见

// 分离窗口标题栏聚焦时，同步修饰键按下与抬起给插件。
const modifierForwarder = createModifierForwarder(
  (event) => window.electron.ipcRenderer.send('send-arrow-key', event),
  () => subInputVisible.value
)

const isPinned = ref(false)
const searchInputRef = ref<HTMLInputElement | null>(null)
const aiRequestStatus = ref<AiRequestStatus>('idle') // AI 请求状态
const primaryColor = ref('green')
const customColor = ref('#db2777')
const compactWindowHeader = ref(false)
const prefersDark = usePreferredDark()

// 监听系统明暗切换并在标题栏卸载时自动清理，避免匿名 matchMedia 监听泄漏。
watch(prefersDark, () => {
  applyPrimaryColor()
})

type PluginUpdateStatus = 'idle' | 'available' | 'upgrading' | 'error'

interface PluginMarketDownloadProgress {
  pluginName: string
  taskId: string
  status: 'downloading' | 'installing' | 'success' | 'error' | 'cancelled'
  progress: number | null
  receivedBytes?: number
  totalBytes?: number
  error?: string
}

const pluginUpdateStatus = ref<PluginUpdateStatus>('idle')
const pluginUpdateName = ref('')
const pluginCurrentVersion = ref('')
const pluginLatestVersion = ref('')
const pluginUpgradeProgress = ref<number | null>(null)
const pluginUpgradeError = ref('')
let pluginUpdateRequestSequence = 0
let cleanupPluginUpdateProgressListener: (() => void) | null = null
let cleanupCompactWindowHeaderListener: (() => void) | null = null
let cleanupPluginMenuListener: (() => void) | null = null

const hasPluginUpdate = computed(
  () => pluginUpdateName.value === pluginId.value && pluginUpdateStatus.value !== 'idle'
)
const pluginUpgradeActionText = computed(() => {
  if (pluginUpdateStatus.value === 'error') return '重试升级'
  if (pluginUpdateStatus.value !== 'upgrading') return '立即升级'
  if (pluginUpgradeProgress.value != null) {
    return `升级 ${Math.round(pluginUpgradeProgress.value)}%`
  }
  return '正在安装'
})
const pluginUpgradeTitle = computed(() => {
  if (pluginUpgradeError.value) return pluginUpgradeError.value
  return `发现新版本 ${pluginLatestVersion.value}，当前版本 ${pluginCurrentVersion.value}`
})

/**
 * 清空独立窗口当前插件的更新展示状态。
 * @returns 无返回值
 */
function resetPluginUpdateState(): void {
  pluginUpdateStatus.value = 'idle'
  pluginUpdateName.value = ''
  pluginCurrentVersion.value = ''
  pluginLatestVersion.value = ''
  pluginUpgradeProgress.value = null
  pluginUpgradeError.value = ''
}

/**
 * 检查独立窗口当前插件的市场版本，并丢弃插件切换后的过期响应。
 * @returns 检查完成后结束的 Promise
 */
async function checkCurrentPluginUpdate(): Promise<void> {
  const currentPluginName = pluginId.value
  const currentPluginPath = pluginPath.value
  const requestSequence = ++pluginUpdateRequestSequence
  resetPluginUpdateState()
  if (!currentPluginName || !currentPluginPath) return

  try {
    const result = await window.ztools.pluginUpdates.check(currentPluginName, currentPluginPath)
    // 标题栏重载或插件上下文变化后，不允许旧响应覆盖当前状态。
    if (
      requestSequence !== pluginUpdateRequestSequence ||
      pluginId.value !== currentPluginName ||
      pluginPath.value !== currentPluginPath
    ) {
      return
    }
    if (!result.success || !result.updateAvailable || !result.latestVersion) return

    pluginUpdateName.value = currentPluginName
    pluginCurrentVersion.value = result.currentVersion || ''
    pluginLatestVersion.value = result.latestVersion
    pluginUpdateStatus.value = 'available'
  } catch (error: unknown) {
    // 更新检查失败不应阻断独立窗口插件的正常使用。
    console.debug('[PluginUpdate] 独立窗口检查更新失败:', error)
  }
}

/**
 * 通过宿主非阻塞 Toast 展示错误提示，替代原生阻塞式 alert 弹窗。
 *
 * @param message 需要向用户展示的错误文案。
 * @returns 无返回值。
 */
function showErrorToast(message: string): void {
  // 统一走主进程 toast 通道，避免打断独立窗口交互焦点。
  if (!message) return
  void window.ztools.showToast?.(message, { type: 'error' })
}

/**
 * 从独立标题栏打开当前插件的市场详情页。
 *
 * @returns 操作完成后结束的 Promise。
 */
async function handleOpenPluginMarket(): Promise<void> {
  const currentPluginName = pluginUpdateName.value
  if (!currentPluginName || pluginUpdateStatus.value === 'upgrading') return

  try {
    const result = await window.ztools.pluginUpdates.openMarket(currentPluginName)
    if (!result.success) {
      showErrorToast(`打开插件市场失败: ${result.error || '未知错误'}`)
    }
  } catch (error: unknown) {
    showErrorToast(`打开插件市场失败: ${error instanceof Error ? error.message : '未知错误'}`)
  }
}

/**
 * 从独立标题栏下载并安装当前插件的市场最新版本。
 *
 * @returns 升级完成后结束的 Promise。
 */
async function handleUpgradePlugin(): Promise<void> {
  const currentPluginName = pluginUpdateName.value
  const currentPluginPath = pluginPath.value
  if (!currentPluginName || !currentPluginPath || pluginUpdateStatus.value === 'upgrading') {
    return
  }

  // 主进程会收起插件内容区，标题栏继续展示下载与安装进度。
  pluginUpdateStatus.value = 'upgrading'
  pluginUpgradeProgress.value = null
  pluginUpgradeError.value = ''
  try {
    const result = await window.ztools.pluginUpdates.upgrade(currentPluginName, currentPluginPath)
    if (!result.success) {
      pluginUpdateStatus.value = 'error'
      pluginUpgradeError.value = result.error || '升级失败'
      showErrorToast(`插件升级失败: ${pluginUpgradeError.value}`)
    } else {
      resetPluginUpdateState()
    }
  } catch (error: unknown) {
    pluginUpdateStatus.value = 'error'
    pluginUpgradeError.value = error instanceof Error ? error.message : '升级失败'
    showErrorToast(`插件升级失败: ${pluginUpgradeError.value}`)
  }
}

/**
 * 将主进程发送的市场下载进度同步到独立标题栏升级控件。
 * @param payload 下载或安装阶段的进度数据
 * @returns 无返回值
 */
function handlePluginUpgradeProgress(payload: PluginMarketDownloadProgress): void {
  if (payload.pluginName !== pluginUpdateName.value) return

  if (payload.status === 'downloading') {
    pluginUpgradeProgress.value = payload.progress
  } else if (payload.status === 'installing') {
    pluginUpgradeProgress.value = null
  } else if (payload.status === 'error' || payload.status === 'cancelled') {
    pluginUpdateStatus.value = 'error'
    pluginUpgradeError.value =
      payload.error || (payload.status === 'cancelled' ? '升级已取消' : '升级失败')
  }
}

/**
 * 将当前分离窗口的主题色同步到共享设计令牌。
 *
 * @returns 无返回值。
 */
function applyPrimaryColor(): void {
  // 委托 @ui 共享主题工具，消除本地色表重复定义。
  applySharedPrimaryColor(normalizePrimaryColor(primaryColor.value), customColor.value)
}

/**
 * 注册标题栏的 IPC 监听器并加载界面设置。
 * @returns 设置加载结束后的 Promise。
 */
onMounted(async () => {
  // 仅监听当前独立标题栏发起的市场升级进度。
  cleanupPluginUpdateProgressListener = window.ztools.pluginUpdates.onProgress(
    handlePluginUpgradeProgress
  )
  cleanupCompactWindowHeaderListener = window.ztools.onUpdateCompactMainWindowHeader((enabled) => {
    compactWindowHeader.value = enabled
  })
  cleanupPluginMenuListener = window.electron.ipcRenderer.on(
    'detached-menu-result',
    handlePluginMenuSelection
  )

  // 初始化时获取当前窗口材质
  if (window.ztools?.getWindowMaterial) {
    window.ztools
      .getWindowMaterial()
      .then((material: string) => {
        console.log('标题栏初始化材质:', material)
        document.documentElement.setAttribute('data-material', material)
      })
      .catch((err: Error) => {
        console.error('获取窗口材质失败:', err)
      })
  }

  // 监听主题色更新
  if (window.ztools?.onUpdatePrimaryColor) {
    window.ztools.onUpdatePrimaryColor((data: { primaryColor: string; customColor?: string }) => {
      console.log('标题栏更新主题色:', data)
      primaryColor.value = data.primaryColor
      if (data.customColor) {
        customColor.value = data.customColor
      }
      applyPrimaryColor()
    })
  }

  // 监听初始化事件（注意：preload 已经过滤掉了 event，第一个参数直接就是 data）
  window.electron.ipcRenderer.on('init-titlebar', (data: any) => {
    console.log('收到标题栏初始化数据:', data)
    platform.value = data.platform
    pluginName.value = data.title || data.pluginName
    pluginId.value = data.pluginName // 保存实际的插件 name，用于数据库读写
    pluginPath.value = data.pluginPath || ''
    pluginLogo.value = data.pluginLogo
    aiRequestStatus.value = data.aiRequestStatus || 'idle'
    compactWindowHeader.value = data.compactWindowHeader === true

    // 初始化信息到达后再检查版本，确保请求携带真实插件名和路径。
    void checkCurrentPluginUpdate()

    // 设置窗口标题
    if (data.title) {
      document.title = data.title
    }

    // 设置搜索框初始值
    searchQuery.value = data.searchQuery || ''

    // 设置子输入框可见性
    if (data.subInputVisible !== undefined) {
      subInputVisible.value = data.subInputVisible
    }

    console.log(
      '插件 Logo:',
      pluginLogo.value,
      '搜索框初始值:',
      searchQuery.value,
      '子输入框可见:',
      subInputVisible.value
    )
  })

  // 监听置顶状态变化
  window.electron.ipcRenderer.on('pin-state-changed', (pinned: boolean) => {
    isPinned.value = pinned
  })

  window.electron.ipcRenderer.on('show-plugin-error', (message: string) => {
    if (message) showErrorToast(message)
  })

  // 监听插件设置子输入框占位符
  window.electron.ipcRenderer.on('update-sub-input-placeholder', (data: any) => {
    console.log('更新搜索框占位符:', data)
    // 清空搜索内容
    searchQuery.value = ''
    // 可以在这里更新 placeholder，如果需要的话
  })

  // 监听插件设置子输入框的值
  window.electron.ipcRenderer.on('set-sub-input-value', (text: string) => {
    console.log('设置搜索框值:', text)
    searchQuery.value = text
  })

  // 监听聚焦子输入框
  window.electron.ipcRenderer.on('focus-sub-input', async () => {
    // 显示输入框与请求焦点可能连续到达，等 Vue 挂载输入框再聚焦。
    await nextTick()
    searchInputRef.value?.focus()
  })

  // 监听选中子输入框内容
  window.electron.ipcRenderer.on('select-sub-input', async () => {
    await nextTick()
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
  })

  // 监听子输入框可见性更新（插件调用 removeSubInput 时触发）
  window.electron.ipcRenderer.on('update-sub-input-visible', (visible: boolean) => {
    console.log('更新子输入框可见性:', visible)
    subInputVisible.value = visible
  })

  // 监听 AI 状态变化
  if (window.ztools?.onAiStatusChanged) {
    window.ztools.onAiStatusChanged((change: AiRequestStatusChange) => {
      // 独立标题栏只消费自身插件的状态，避免其他窗口请求串扰。
      if (change.pluginPath === pluginPath.value) {
        aiRequestStatus.value = change.status
      }
    })
  }

  // 先注册 IPC 监听器，再读取设置，避免等待数据库时漏掉首次聚焦。
  try {
    const settings = await window.ztools.dbGet('settings-general')
    if (settings) {
      compactWindowHeader.value = settings.compactMainWindowHeader === true
      if (settings.primaryColor) {
        primaryColor.value = settings.primaryColor
      }
      if (settings.customColor) {
        customColor.value = settings.customColor
      }
      applyPrimaryColor()
    }
  } catch (error) {
    console.error('加载标题栏配置失败:', error)
  }
})

/**
 * 在标题栏卸载时释放 IPC 监听，清理键盘和插件更新状态。
 * @returns 无返回值。
 */
function cleanupTitlebar(): void {
  // 释放长期监听并让尚未返回的版本请求失效。
  cleanupPluginUpdateProgressListener?.()
  cleanupPluginUpdateProgressListener = null
  cleanupCompactWindowHeaderListener?.()
  cleanupCompactWindowHeaderListener = null
  cleanupPluginMenuListener?.()
  cleanupPluginMenuListener = null
  pluginUpdateRequestSequence += 1
  modifierForwarder.clear()
}

onUnmounted(cleanupTitlebar)

// 窗口控制
function minimize(): void {
  window.electron.ipcRenderer.send('titlebar-action', 'minimize')
}

function maximize(): void {
  window.electron.ipcRenderer.send('titlebar-action', 'maximize')
}

function close(): void {
  window.electron.ipcRenderer.send('titlebar-action', 'close')
}

// 置顶切换
function togglePin(): void {
  window.electron.ipcRenderer.send('titlebar-action', 'toggle-pin')
}

// 开发者工具
function openDevTools(): void {
  window.electron.ipcRenderer.send('titlebar-action', 'open-devtools')
}

/**
 * 读取当前插件状态并打开独立的设置菜单。
 * @returns 菜单请求发出后结束的 Promise。
 */
async function showPluginSettings(): Promise<void> {
  try {
    console.log('当前插件名称:', pluginName.value)

    // 读取当前插件的配置状态
    const outKillPluginData = await window.ztools.dbGet('out-kill-plugin')
    const autoDetachPluginData = await window.ztools.dbGet('auto-detach-plugin')

    console.log('读取到的配置数据:', { outKillPluginData, autoDetachPluginData })

    // 确保数据是数组
    const outKillPluginList: string[] = normalizeConfigList(outKillPluginData)
    const autoDetachPluginList: string[] = normalizeConfigList(autoDetachPluginData)

    const currentName = pluginId.value
    const isAutoKill = !!currentName && outKillPluginList.includes(currentName)
    const isAutoDetach = !!currentName && autoDetachPluginList.includes(currentName)
    const mainPushState = await resolveMainPushMenuState(currentName)

    // 显示菜单
    const menuItems = [
      ...(mainPushState.supported
        ? [
            {
              id: 'toggle-main-push',
              label: '搜索栏推送',
              type: 'checkbox',
              checked: mainPushState.enabled
            }
          ]
        : []),
      {
        id: 'toggle-auto-kill',
        label: '退出到后台立即结束运行',
        type: 'checkbox',
        checked: isAutoKill
      },
      {
        id: 'toggle-auto-detach',
        label: '自动分离为独立窗口',
        type: 'checkbox',
        checked: isAutoDetach
      }
    ]

    // 结果由标题栏的常驻监听接收，取消菜单时无需回收单次监听。
    window.electron.ipcRenderer.send('show-plugin-menu', menuItems)
  } catch (error) {
    console.error('显示插件设置菜单失败:', error)
  }
}

/**
 * 将菜单选择应用到当前插件，保留菜单打开期间其他插件的配置变化。
 * @param selection 主进程回传的菜单命令。
 * @returns 配置更新完成后结束的 Promise。
 */
async function handlePluginMenuSelection(selection: { id: string }): Promise<void> {
  const currentName = pluginId.value
  if (!currentName) return

  try {
    if (selection.id === 'toggle-main-push') {
      await toggleMainPushSetting(currentName)
      return
    }

    // 重新读取最新列表，只切换当前插件对应的条目。
    let configKey: string
    if (selection.id === 'toggle-auto-kill') configKey = 'out-kill-plugin'
    else if (selection.id === 'toggle-auto-detach') configKey = 'auto-detach-plugin'
    else return
    const plugins = normalizeConfigList(await window.ztools.dbGet(configKey))
    const updated = plugins.includes(currentName)
      ? plugins.filter((name) => name !== currentName)
      : [...plugins, currentName]
    await window.ztools.dbPut(configKey, updated)
  } catch (error) {
    console.error('更新插件设置失败:', error)
  }
}

// 搜索输入
function handleSearchInput(): void {
  window.electron.ipcRenderer.send('search-input', searchQuery.value)
}

// macOS 双击标题栏
function handleDblClick(): void {
  if (platform.value === 'darwin') {
    window.electron.ipcRenderer.send('titlebar-dblclick')
  }
}

/**
 * 处理 ESC 清空输入（包含纯空白），并拦截、转发回车、Tab 及方向键至插件。
 * @param event 键盘事件对象。
 * @returns 无返回值。
 */
function handleKeydown(event: KeyboardEvent): void {
  // 先同步修饰键，保证插件能监听子输入框中的按下状态。
  modifierForwarder.handleKeydown(event)

  // ESC 按原始长度判断待清空的内容，保证纯空白也同步通知插件。
  if (event.key === 'Escape') {
    event.preventDefault()
    if (searchQuery.value.length > 0) {
      searchQuery.value = ''
      // 触发变动回调，通知插件
      handleSearchInput()
    }
    return
  }

  // 提取当前生效的修饰键
  const modifiers = readModifiers(event)

  // 回车键传递给插件
  if (event.key === 'Enter') {
    event.preventDefault()
    sendKeyToPlugin('Enter', modifiers)
    return
  }

  // Tab 键传递给插件（同时阻止宿主标题栏 DOM 焦点跳转）
  if (event.key === 'Tab') {
    event.preventDefault()
    sendKeyToPlugin('Tab', modifiers)
    return
  }

  // 上下左右方向键传递给插件
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    // 上下方向键阻止默认行为并发送给插件
    event.preventDefault()
    sendArrowKeyToPlugin(event.key, modifiers)
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    // 左右方向键允许在输入框中移动光标，不阻止默认行为
    // 但仍然发送给插件（某些插件可能需要）
    sendArrowKeyToPlugin(event.key, modifiers)
  }
}

/**
 * 处理子输入框的修饰键抬起，同步给插件以结束按下状态。
 * @param event 键盘事件对象。
 * @returns 无返回值。
 */
function handleKeyup(event: KeyboardEvent): void {
  modifierForwarder.handleKeyup(event)
}

/**
 * 发送方向键按键事件至插件。
 * @param key 方向键键名（ArrowLeft/ArrowRight/ArrowUp/ArrowDown）。
 * @param modifiers 修饰键列表。
 * @returns 无返回值。
 */
function sendArrowKeyToPlugin(key: string, modifiers: CommonKeyboardModifier[] = []): void {
  const keyCodeMap: Record<string, string> = {
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    ArrowUp: 'Up',
    ArrowDown: 'Down'
  }

  const keyCode = keyCodeMap[key]
  if (keyCode) {
    // 发送 keyDown 事件
    window.electron.ipcRenderer.send('send-arrow-key', {
      type: 'keyDown',
      keyCode,
      modifiers
    })
    // 短暂延迟后发送 keyUp 事件
    setTimeout(() => {
      window.electron.ipcRenderer.send('send-arrow-key', {
        type: 'keyUp',
        keyCode,
        modifiers
      })
    }, 10)
  }
}

/**
 * 发送通用功能键按键事件至插件（用于回车键、Tab 键等）。
 * @param key 目标键名字符串（例如 'Enter'、'Tab'）。
 * @param modifiers 修饰键列表。
 * @returns 无返回值。
 */
function sendKeyToPlugin(key: string, modifiers: CommonKeyboardModifier[] = []): void {
  // 发送 keyDown 事件
  window.electron.ipcRenderer.send('send-arrow-key', {
    type: 'keyDown',
    keyCode: key,
    modifiers
  })
  // 短暂延迟后发送 keyUp 事件
  setTimeout(() => {
    window.electron.ipcRenderer.send('send-arrow-key', {
      type: 'keyUp',
      keyCode: key,
      modifiers
    })
  }, 10)
}
</script>
<style>
body {
  background: var(--titlebar-bg);
}
</style>

<style scoped>
.titlebar.is-compact {
  height: 40px;
}

.titlebar.is-compact .logo-container,
.titlebar.is-compact .plugin-logo {
  width: 30px;
  height: 30px;
}

.titlebar.is-compact .search-input {
  height: 30px;
}

/* AI 调用期间将插件图标裁成圆形，避免圆形状态层外露出矩形四角。 */
.logo-container.ai-active .plugin-logo {
  border-radius: 50%;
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
  font-size: 11px;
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

/* 插件名称 */
/* 搜索栏 */
.search-input::placeholder {
  color: var(--titlebar-icon);
  opacity: 0.5;
}

.search-input:focus {
  background: var(--titlebar-input-focus-bg);
}

/* 工具按钮 */
.plugin-upgrade-slot {
  position: relative;
  z-index: 4;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  transition:
    width 0.16s ease,
    flex-basis 0.16s ease;
}

.plugin-upgrade-slot:hover,
.plugin-upgrade-slot:focus-within,
.plugin-upgrade-slot.expanded {
  width: 214px;
  flex-basis: 214px;
}

.plugin-upgrade-control {
  position: absolute;
  top: 0;
  right: 0;
  width: 28px;
  height: 28px;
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
  border-color: color-mix(in srgb, var(--titlebar-text) 10%, transparent);
  background: var(--titlebar-input-bg);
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
  border-left: 1px solid color-mix(in srgb, var(--titlebar-text) 9%, transparent);
}

.plugin-upgrade-trigger {
  border-left: 1px solid transparent;
}

.plugin-upgrade-control:hover .plugin-upgrade-trigger,
.plugin-upgrade-control:focus-within .plugin-upgrade-trigger,
.plugin-upgrade-control.upgrading .plugin-upgrade-trigger,
.plugin-upgrade-control.error .plugin-upgrade-trigger {
  border-left-color: color-mix(in srgb, var(--titlebar-text) 9%, transparent);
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
</style>
