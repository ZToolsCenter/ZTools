<template>
  <ZTooltipProvider>
    <div
      class="update-window relative flex h-screen w-screen flex-col overflow-hidden bg-transparent font-sans text-fg outline-none select-none"
      tabindex="0"
      @keydown="handleKeydown"
    >
      <!-- 顶栏：可拖拽窗口区域，左侧为应用标识与版本胶囊，右侧为窗口控制按钮 -->
      <header
        class="header flex shrink-0 items-center gap-3.5 px-5 pt-4 pb-3.5 [-webkit-app-region:drag]"
      >
        <div
          class="flex size-11 shrink-0 items-center justify-center rounded-[11px] border border-solid border-divider bg-surface p-1 shadow-[0_2px_8px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.72)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.08)]"
        >
          <img :src="logo" alt="ZTools" class="size-full object-contain" draggable="false" />
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <h1 class="truncate text-[16px] leading-snug font-semibold tracking-[-0.015em] text-fg">
              发现新版本
            </h1>
            <ZBadge
              v-if="displayVersion"
              tone="accent"
              class="shrink-0 rounded-full px-2 py-[2px] font-mono text-[11.5px] leading-tight font-semibold tracking-[-0.01em] tabular-nums"
            >
              {{ displayVersion }}
            </ZBadge>
          </div>
          <p class="mt-0.5 truncate text-[12px] leading-snug text-fg-secondary">
            {{ headerSubtitle }}
          </p>
        </div>

        <div class="flex shrink-0 items-center gap-1 self-start [-webkit-app-region:no-drag]">
          <ZTooltip content="最小化" side="bottom">
            <ZButton
              variant="icon"
              size="icon-sm"
              class="[-webkit-app-region:no-drag]"
              aria-label="最小化更新窗口"
              @click="minimizeWindow"
            >
              <Minus :size="14" :stroke-width="1.9" aria-hidden="true" />
            </ZButton>
          </ZTooltip>
          <ZTooltip content="关闭" side="bottom" :wrap-trigger="isBusy">
            <ZButton
              variant="icon"
              size="icon-sm"
              class="[-webkit-app-region:no-drag]"
              aria-label="关闭更新窗口"
              :disabled="isBusy"
              @click="closeWindow"
            >
              <ZIcon name="close" :size="14" :stroke-width="1.9" />
            </ZButton>
          </ZTooltip>
        </div>
      </header>

      <!-- 正文：半透明毛玻璃内嵌卡片承载可滚动更新日志 -->
      <main class="flex min-h-0 flex-1 flex-col px-5 pb-3.5">
        <div
          class="content relative flex-1 overflow-y-auto rounded-[10px] border border-solid border-divider bg-surface shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
        >
          <!-- eslint-disable vue/no-v-html -->
          <div
            class="changelog z-markdown z-markdown-compact px-4 py-3.5 select-text"
            v-html="parsedChangelog"
          ></div>
          <!-- eslint-enable vue/no-v-html -->
        </div>
      </main>

      <!-- 状态与进度条：仅在下载、就绪、安装或失败时展示 -->
      <section v-if="status !== 'available'" class="shrink-0 px-5 pb-3">
        <ZAlert
          v-if="status === 'error'"
          tone="danger"
          compact
          class="update-status error"
          :description="statusText"
        />

        <div
          v-else
          class="update-status flex flex-col gap-2 rounded-[8px] border border-solid border-divider bg-surface px-3.5 py-2.5 text-[12px]"
          :class="status"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2 font-medium text-fg">
              <ZSpinner
                v-if="status === 'downloading' || status === 'installing'"
                size="xs"
                icon-class="stroke-[2.1]"
              />
              <CircleCheck
                v-else-if="status === 'downloaded'"
                :size="14"
                :stroke-width="2.1"
                class="shrink-0 text-success"
                aria-hidden="true"
              />
              <span class="truncate">{{ statusText }}</span>
            </div>
            <span
              v-if="status === 'downloading'"
              class="shrink-0 font-mono text-[11.5px] font-medium tabular-nums text-fg-secondary"
            >
              {{ progressText }}
            </span>
          </div>

          <ZProgress
            v-if="status === 'downloading'"
            :model-value="hasKnownProgress ? downloadProgress : null"
            :indeterminate="!hasKnownProgress"
            aria-label="更新下载进度"
          />
        </div>
      </section>

      <!-- 底栏：左辅下载渠道与说明，右主取消与主操作按钮 -->
      <footer
        class="footer flex shrink-0 items-center justify-between gap-3 border-t border-solid border-divider px-5 py-3.5"
      >
        <div class="source-area flex min-w-0 flex-1 items-center">
          <div v-if="showSourceSelector" class="source-selector flex min-w-0 items-center gap-1.5">
            <span class="mr-0.5 shrink-0 text-[12px] font-medium text-fg-secondary">下载渠道</span>
            <div class="shrink-0" @keydown.stop>
              <ZSelect
                :model-value="selectedSourceID ?? undefined"
                :options="sourceOptions"
                size="md"
                :disabled="sourceSelectionDisabled"
                class="w-[124px] px-2.5 text-[12px]"
                @update:model-value="handleSourceChange"
              />
            </div>
            <ZTooltip
              v-if="isQuarkSource"
              :content="QUARK_SOURCE_TOOLTIP"
              side="top"
              :delay-duration="150"
            >
              <ZButton
                variant="icon"
                class="!size-6 !rounded-full cursor-help"
                aria-label="查看夸克网盘下载说明"
                @keydown.stop
              >
                <CircleHelp :size="14" :stroke-width="1.9" aria-hidden="true" />
              </ZButton>
            </ZTooltip>
          </div>
        </div>

        <div class="footer-actions flex shrink-0 items-center justify-end gap-2.5">
          <ZButton
            variant="default"
            size="md"
            class="min-w-[82px]"
            :disabled="status === 'installing' || isCancelling"
            @click="handleSecondaryAction"
          >
            {{ secondaryButtonText }}
          </ZButton>
          <ZButton
            variant="solid"
            size="md"
            class="min-w-[108px]"
            :loading="isBusy"
            :disabled="isBusy || !selectedSource"
            @click="startUpdate"
          >
            <ZIcon v-if="!isBusy" :name="primaryButtonIcon" :size="13.5" :stroke-width="2" />
            <span>{{ primaryButtonText }}</span>
          </ZButton>
        </div>
      </footer>
    </div>
  </ZTooltipProvider>
</template>

<script setup lang="ts">
import ZTooltipProvider from '@ui/components/ZTooltipProvider.vue'
import '@ui/styles/markdown.css'
import { renderSafeMarkdown } from '@ui/utils/markdown'
import { CircleCheck, CircleHelp, Minus } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import ZAlert from '@ui/components/ZAlert.vue'
import ZBadge from '@ui/components/ZBadge.vue'
import ZButton from '@ui/components/ZButton.vue'
import ZIcon from '@ui/components/ZIcon.vue'
import ZProgress from '@ui/components/ZProgress.vue'
import ZSelect, { type ZSelectOption, type ZSelectValue } from '@ui/components/ZSelect.vue'
import ZSpinner from '@ui/components/ZSpinner.vue'
import ZTooltip from '@ui/components/ZTooltip.vue'
import { useWindowBootstrap } from '@ui/composables/useWindowBootstrap'
import logo from '../../assets/logo.png'
import { getDefaultUpdateSourceID, isInAppUpdateSource } from '@shared/updateSource'

interface UpdateInfo {
  version: string
  changelog: string
  releaseNotes?: string
  downloadUrl?: string
  manualDownloadRequired?: boolean
  releaseUrl?: string
  sources?: UpdateDownloadSource[]
}

interface UpdateDownloadSource {
  id: number
  platformName: string
  downloadUrl: string
  isDirect: boolean
  feedUrl?: string
}

interface DownloadProgress {
  percent?: number
  transferred?: number
  total?: number
}

interface GeneralAppearanceSettings {
  primaryColor?: unknown
  customColor?: string
}

const QUARK_SOURCE_TOOLTIP =
  '通过夸克网盘下载并转存时，ZTools 可能获得少量渠道收益，用于分担服务器和持续维护成本。感谢你的支持。'

const version = ref('')
const changelog = ref('')
const updateInfo = ref<UpdateInfo | null>(null)
const status = ref<'available' | 'downloading' | 'downloaded' | 'installing' | 'error'>('available')
const downloadProgress = ref(0)
const transferredBytes = ref(0)
const totalBytes = ref(0)
const updateError = ref('')
const isCancelling = ref(false)
const selectedSourceID = ref<number | null>(null)

const stopUpdateListeners: Array<() => void> = []

/**
 * 从通用设置中读取更新窗口初始主题色配置。
 *
 * @returns 主题色初始化配置；读取失败或无配置时返回 null。
 */
async function loadInitialAppearanceSettings(): Promise<{
  primaryColor?: unknown
  customColor?: string
} | null> {
  // 无数据库桥接时回退到默认主题色。
  if (!window.ztools?.dbGet) return null

  try {
    const settings = (await window.ztools.dbGet(
      'settings-general'
    )) as GeneralAppearanceSettings | null
    if (!settings) return null

    return {
      primaryColor: settings.primaryColor,
      customColor: settings.customColor
    }
  } catch {
    return null
  }
}

// 统一接入平台标识、窗口材质与用户主题色，背景叠色由共享 style.css 与 --window-background-* 驱动。
useWindowBootstrap({
  getWindowMaterial: window.ztools?.getWindowMaterial,
  getInitialPrimaryColor: loadInitialAppearanceSettings,
  onPrimaryColorChange: window.ztools?.onUpdatePrimaryColor
})

// 更新日志来自远端更新源，统一交由共享安全渲染器解析并消毒。
const parsedChangelog = computed(() => renderSafeMarkdown(changelog.value))

const displayVersion = computed(() => {
  const raw = version.value.trim()
  if (!raw) return ''
  return /^v/i.test(raw) ? raw : `v${raw}`
})

const headerSubtitle = computed(() => {
  if (status.value === 'downloading') return '正在后台下载安装包，可随时最小化'
  if (status.value === 'downloaded') return '安装包已就绪，点击立即安装并重启'
  if (status.value === 'installing') return '正在应用更新，请稍候...'
  if (status.value === 'error') return '更新遇到问题，可重试或切换下载渠道'
  return 'ZTools 更新向导'
})

const isBusy = computed(() => status.value === 'downloading' || status.value === 'installing')
const hasKnownProgress = computed(() => totalBytes.value > 0)
const progressText = computed(() => {
  if (hasKnownProgress.value) return `${Math.round(downloadProgress.value)}%`
  return formatBytes(transferredBytes.value)
})
const statusText = computed(() => {
  if (status.value === 'downloading') return '正在下载更新...'
  if (status.value === 'downloaded') return '更新已下载，准备安装'
  if (status.value === 'installing') return '正在安装更新...'
  return updateError.value || '更新下载失败，请重试'
})
const availableSources = computed(() => updateInfo.value?.sources ?? [])
const sourceOptions = computed<ZSelectOption[]>(() =>
  availableSources.value.map((source) => ({
    label: source.platformName,
    value: source.id
  }))
)
const selectedSource = computed(
  () =>
    availableSources.value.find((source) => source.id === selectedSourceID.value) ??
    availableSources.value[0]
)
const isQuarkSource = computed(() => Boolean(selectedSource.value?.platformName.includes('夸克')))
const showSourceSelector = computed(() => availableSources.value.length > 1)
const sourceSelectionDisabled = computed(
  () => status.value !== 'available' && status.value !== 'error'
)
const primaryButtonText = computed(() => {
  if (status.value === 'downloading') return `下载中 ${progressText.value}`
  if (status.value === 'downloaded') return '立即安装'
  if (status.value === 'installing') return '正在安装...'
  if (selectedSource.value && !isInAppUpdateSource(selectedSource.value)) {
    return '去下载'
  }
  if (status.value === 'error') return '重试下载'
  return '下载并安装'
})
const primaryButtonIcon = computed(() => {
  if (status.value === 'downloaded') return 'check'
  if (selectedSource.value && !isInAppUpdateSource(selectedSource.value)) return 'external-link'
  if (status.value === 'error') return 'refresh'
  return 'download'
})
const secondaryButtonText = computed(() => {
  if (isCancelling.value) return '正在取消...'
  return status.value === 'downloading' ? '取消下载' : '稍后更新'
})

/**
 * 将字节数格式化为 MB 字符串，用于未知总大小时的下载进度展示。
 *
 * @param bytes 已下载的字节数。
 * @returns 保留一位小数的 MB 文本。
 */
function formatBytes(bytes: number): string {
  // 过滤非法或非正数输入，避免出现 NaN MB。
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 更新用户通过下拉选择器切换的下载渠道标识。
 *
 * @param value ZSelect 派发的渠道标识。
 * @returns 无返回值。
 */
function handleSourceChange(value: ZSelectValue): void {
  // 仅接受合法数值渠道 ID，防止脏值覆盖当前选择。
  const nextId = typeof value === 'number' ? value : Number(value)
  if (Number.isFinite(nextId)) {
    selectedSourceID.value = nextId
  }
}

/**
 * 使用当前选中的下载渠道执行更新，人工渠道成功打开后关闭更新窗口。
 *
 * @returns 操作处理完成后结束的 Promise。
 */
const startUpdate = async (): Promise<void> => {
  if (isBusy.value || !updateInfo.value || !selectedSource.value) return

  updateError.value = ''
  try {
    // 人工渠道只打开浏览器，不进入应用内下载状态。
    if (!isInAppUpdateSource(selectedSource.value)) {
      const result = await window.ztools.updater.startUpdate(selectedSource.value.id)
      if (!result.success) {
        updateError.value = result.error || '打开下载页面失败'
        status.value = 'error'
      } else {
        closeWindow()
      }
      return
    }

    if (status.value === 'downloaded') {
      status.value = 'installing'
      const result = await window.ztools.updater.installDownloadedUpdate()
      if (!result.success) {
        updateError.value = result.error || '安装更新失败'
        status.value = 'error'
      }
      return
    }

    status.value = 'downloading'
    downloadProgress.value = 0
    transferredBytes.value = 0
    totalBytes.value = 0
    const result = await window.ztools.updater.startUpdate(selectedSource.value.id)
    if (result.cancelled) return
    if (!result.success) {
      updateError.value = result.error || '下载更新失败'
      status.value = 'error'
    } else {
      status.value = 'installing'
    }
  } catch (error) {
    updateError.value = error instanceof Error ? error.message : '更新失败，请重试'
    status.value = 'error'
  }
}

/**
 * 取消当前下载，并将窗口恢复为可重新下载的状态。
 *
 * @returns 取消操作完成后结束的 Promise。
 */
const cancelDownload = async (): Promise<void> => {
  if (status.value !== 'downloading' || isCancelling.value) return

  isCancelling.value = true
  try {
    const result = await window.ztools.updater.cancelUpdate()
    if (!result.success) {
      // 下载可能恰好完成，只有仍处于下载态时才展示取消失败。
      if (status.value === 'downloading') {
        updateError.value = result.error || '取消下载失败'
        status.value = 'error'
      }
      return
    }

    // 取消后保留版本信息和下载源，方便用户重新发起下载。
    downloadProgress.value = 0
    transferredBytes.value = 0
    totalBytes.value = 0
    updateError.value = ''
    status.value = 'available'
  } catch (error) {
    updateError.value = error instanceof Error ? error.message : '取消下载失败'
    status.value = 'error'
  } finally {
    isCancelling.value = false
  }
}

/**
 * 根据当前下载状态执行取消下载或关闭窗口。
 *
 * @returns 操作完成后结束的 Promise。
 */
const handleSecondaryAction = async (): Promise<void> => {
  if (status.value === 'downloading') {
    await cancelDownload()
    return
  }
  closeWindow()
}

/**
 * 在非下载和非安装阶段关闭更新窗口。
 *
 * @returns 无返回值。
 */
const closeWindow = (): void => {
  if (isBusy.value) return
  // 发送 closeWindow 事件给主进程
  window.electron?.ipcRenderer.send('updater:close-window')
}

/**
 * 请求主进程最小化更新窗口，同时保留当前更新状态。
 *
 * @returns 无返回值。
 */
const minimizeWindow = (): void => {
  window.electron?.ipcRenderer.send('updater:minimize-window')
}

/**
 * 处理更新窗口键盘操作，下载期间按 Escape 时取消下载。
 *
 * @param e 键盘事件。
 * @returns 无返回值。
 */
const handleKeydown = (e: KeyboardEvent): void => {
  // 输入法组合态下不触发快捷键。
  if (e.isComposing) return

  if (e.key === 'Escape' && status.value !== 'installing') {
    void handleSecondaryAction()
  } else if (e.key === 'Enter' && !isBusy.value) {
    // 焦点位于交互控件内时交给控件自身响应，避免误触主操作。
    if (
      e.target instanceof HTMLElement &&
      e.target.closest('button, a, [role="combobox"], [role="listbox"]')
    ) {
      return
    }
    void startUpdate()
  }
}

onMounted(() => {
  // 聚焦窗口以接收 Escape / Enter 键盘快捷键。
  const el = document.querySelector<HTMLElement>('.update-window')
  el?.focus()

  // 监听主进程下发的更新信息与下载状态事件。
  stopUpdateListeners.push(
    window.electron.ipcRenderer.on(
      'update-info',
      (info: UpdateInfo & { downloadStatus?: { status?: string } }) => {
        updateInfo.value = info
        version.value = info.version
        changelog.value = info.changelog
        if (!info.sources?.some((source) => source.id === selectedSourceID.value)) {
          selectedSourceID.value = getDefaultUpdateSourceID(info.sources ?? [])
        }
        if (info.downloadStatus?.status === 'downloaded') status.value = 'downloaded'
        else if (info.downloadStatus?.status === 'downloading') status.value = 'downloading'
      }
    ),
    window.electron.ipcRenderer.on('update-download-start', () => {
      status.value = 'downloading'
      updateError.value = ''
    }),
    window.electron.ipcRenderer.on('update-download-progress', (progress: DownloadProgress) => {
      status.value = 'downloading'
      transferredBytes.value = progress.transferred ?? 0
      totalBytes.value = progress.total ?? 0
      downloadProgress.value = Math.max(0, Math.min(100, progress.percent ?? 0))
    }),
    window.electron.ipcRenderer.on('update-downloaded', () => {
      downloadProgress.value = 100
      status.value = 'downloaded'
    }),
    window.electron.ipcRenderer.on('update-download-cancelled', () => {
      downloadProgress.value = 0
      transferredBytes.value = 0
      totalBytes.value = 0
      updateError.value = ''
      status.value = 'available'
    }),
    window.electron.ipcRenderer.on('update-download-failed', (data: { error?: string }) => {
      updateError.value = data.error || '更新下载失败，请重试'
      status.value = 'error'
    })
  )

  // 请求主进程推送当前更新信息。
  window.electron?.ipcRenderer.send('updater:window-ready')
})

onBeforeUnmount(() => {
  // 清理所有 IPC 监听。
  stopUpdateListeners.forEach((stop) => stop())
  stopUpdateListeners.length = 0
})
</script>

<style>
/* 置于 @layer base，避免覆盖 Tailwind CSS v4 utilities 层，并复用 style.css 的原生材质叠色。 */
@layer base {
  #updater-app {
    width: 100%;
    height: 100%;
    overflow: hidden;
  }
}
</style>

<style scoped>
.update-window {
  border: 1px solid rgba(0, 0, 0, 0.09);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65);
}

:global(.os-windows) .update-window,
:global(.os-linux) .update-window {
  border-radius: 8px;
}

/* Linux 共享 style.css 将 body 设为透明以配合模糊层，非透明更新窗口由外壳直接承载画布底色。 */
:global(.os-linux) .update-window {
  background-color: var(--z-canvas);
}

@media (prefers-color-scheme: dark) {
  .update-window {
    border-color: rgba(255, 255, 255, 0.11);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }
}
</style>
