<script setup lang="ts">
import { toRef } from 'vue'
import { Cpu } from 'lucide-vue-next'
import { ZBadge } from '@ui'
import { DetailPanel } from '@/components'
import type { PluginPlatformInput } from '@/components/common/PluginPlatforms'
import PluginDetailHeader from './PluginDetailHeader.vue'
import PluginDetailTabs from './PluginDetailTabs.vue'
import PluginDetailToolbar from './PluginDetailToolbar.vue'
import type { PluginDownloadState, PluginItem, PluginUninstallOptions, TabId } from './types'
import { usePluginDetail } from './usePluginDetail'

const props = withDefaults(
  defineProps<{
    plugin: PluginItem
    isLoading?: boolean
    downloadState?: PluginDownloadState
    isRunning?: boolean
    // 已安装插件特有
    isPinned?: boolean
    isDisabled?: boolean
    // 功能开关
    showPinButton?: boolean
    showDisableToggle?: boolean
    showDetail?: boolean
    /** 横滑入场期间保留加载态，暂缓求值已消毒的 README HTML。 */
    deferReadme?: boolean
    showCommands?: boolean
    showComments?: boolean
    showData?: boolean
    showSize?: boolean
    showDownloadCount?: boolean
    showSourceBadge?: boolean
    showMarketButton?: boolean
    /** 是否展示支持平台栏 */
    showPlatforms?: boolean
    /** 显式传入的平台列表；缺省时由头部组件读取 plugin.platform */
    platforms?: PluginPlatformInput
    /** 平台信息是否正在加载 */
    platformsLoading?: boolean
    /** 平台信息栏标题 */
    platformsLabel?: string
    initialTab?: TabId
  }>(),
  {
    showDetail: true,
    showCommands: true,
    showData: true,
    showSourceBadge: true,
    showPlatforms: true,
    platforms: undefined,
    platformsLoading: false,
    platformsLabel: '支持平台'
  }
)

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'open'): void
  (e: 'download'): void
  (e: 'upgrade'): void
  (e: 'uninstall', options: PluginUninstallOptions): void
  (e: 'kill'): void
  (e: 'open-folder'): void
  (e: 'open-market'): void
  (e: 'toggle-pin'): void
  (e: 'toggle-disabled', disabled: boolean): void
  (e: 'tab-switch', tabId: TabId): void
}>()

const pluginRef = toRef(props, 'plugin')
const isRunningRef = toRef(props, 'isRunning')

const {
  // 设置状态
  isAutoKill,
  isAutoDetach,
  isAutoStart,
  isMainPushEnabled,
  pluginHasMainPush,
  toggleAutoKill,
  toggleAutoDetach,
  toggleAutoStart,
  toggleMainPushEnabled,
  // Tab
  activeTab,
  availableTabs,
  switchTab,
  // README
  readmeContent,
  readmeLoading,
  readmeError,
  renderedMarkdown,
  // 插件数据
  docKeys,
  dataLoading,
  dataError,
  expandedDataId,
  currentDocContent,
  currentDocType,
  isClearing,
  handleClearAllData,
  toggleDataDetail,
  // 内存
  memoryInfo,
  memoryLoading,
  // 版本
  canUpgrade,
  // 操作
  handleUninstall
} = usePluginDetail({
  plugin: pluginRef,
  isRunning: isRunningRef,
  showDetail: props.showDetail,
  showComments: props.showComments,
  showCommands: props.showCommands,
  showData: props.showData,
  initialTab: props.initialTab
})

function onSwitchTab(tabId: TabId): void {
  switchTab(tabId)
  emit('tab-switch', tabId)
}
</script>

<template>
  <DetailPanel title="插件详情" @back="emit('back')">
    <template #header-right>
      <PluginDetailToolbar
        :is-running="isRunning"
        :is-development="plugin.isDevelopment"
        :installed="plugin.installed"
        :is-pinned="isPinned"
        :is-disabled="isDisabled"
        :show-pin-button="showPinButton"
        :show-disable-toggle="showDisableToggle"
        :show-market-button="showMarketButton"
        :is-auto-kill="isAutoKill"
        :is-auto-detach="isAutoDetach"
        :is-auto-start="isAutoStart"
        :is-main-push-enabled="isMainPushEnabled"
        :show-main-push-toggle="pluginHasMainPush"
        @open="emit('open')"
        @kill="emit('kill')"
        @open-folder="emit('open-folder')"
        @open-market="emit('open-market')"
        @uninstall="handleUninstall((options) => emit('uninstall', options))"
        @toggle-pin="emit('toggle-pin')"
        @toggle-disabled="emit('toggle-disabled', $event)"
        @toggle-auto-kill="toggleAutoKill"
        @toggle-auto-detach="toggleAutoDetach"
        @toggle-auto-start="toggleAutoStart"
        @toggle-main-push-enabled="toggleMainPushEnabled"
      />
    </template>

    <PluginDetailHeader
      :plugin="plugin"
      :is-loading="isLoading"
      :download-state="downloadState"
      :can-upgrade="canUpgrade"
      :show-size="showSize"
      :show-download-count="showDownloadCount"
      :show-source-badge="showSourceBadge"
      :show-platforms="showPlatforms"
      :platforms="platforms"
      :platforms-loading="platformsLoading"
      :platforms-label="platformsLabel"
      @download="emit('download')"
      @upgrade="emit('upgrade')"
    >
      <template #title-badge>
        <ZBadge v-if="isDisabled" tone="warning">已禁用</ZBadge>
      </template>
      <template #meta-extra>
        <template v-if="plugin.installed && isRunning">
          <div class="h-8 w-px shrink-0 bg-[var(--z-divider)]"></div>
          <div class="flex flex-1 flex-col items-center gap-1 text-center">
            <div class="text-[11px] font-medium text-[var(--z-fg-secondary)]">内存</div>
            <div class="flex items-center justify-center text-[var(--z-fg-secondary)]">
              <Cpu :size="15" aria-hidden="true" />
            </div>
            <div v-if="memoryLoading" class="text-[14px] text-[var(--z-fg-secondary)]">...</div>
            <div
              v-else-if="memoryInfo"
              class="text-[14px] font-medium tabular-nums text-[var(--z-fg)]"
            >
              {{ memoryInfo.total }} MB
            </div>
            <div v-else class="text-[14px] font-medium text-[var(--z-fg)]">-</div>
          </div>
        </template>
      </template>
    </PluginDetailHeader>

    <PluginDetailTabs
      :plugin="plugin"
      :active-tab="activeTab"
      :available-tabs="availableTabs"
      :readme-loading="deferReadme || readmeLoading"
      :readme-error="readmeError"
      :rendered-markdown="!deferReadme && activeTab === 'detail' ? renderedMarkdown : ''"
      :readme-content="readmeContent"
      :doc-keys="docKeys"
      :data-loading="dataLoading"
      :data-error="dataError"
      :expanded-data-id="expandedDataId"
      :current-doc-content="currentDocContent"
      :current-doc-type="currentDocType"
      :is-clearing="isClearing"
      @switch-tab="onSwitchTab"
      @toggle-data-detail="toggleDataDetail"
      @clear-all-data="handleClearAllData"
    >
      <template #extra-tabs>
        <slot name="extra-tabs" />
      </template>
    </PluginDetailTabs>
  </DetailPanel>
</template>
