<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import '@ui/styles/markdown.css'
import {
  ZBadge,
  ZButton,
  ZCard,
  ZCollapsible,
  ZDropdown,
  ZEmpty,
  ZSpinner,
  ZTabs,
  type ZTabItem
} from '@ui'
import { CommandTag, MatchCommandDetailDialog } from '@/components'
import FeatureCard from '../FeatureCard/FeatureCard.vue'
import { usePluginCommandActions } from '@/composables'
import type { DocItem, PluginItem, TabId, TabItem } from './types'
import PluginReleaseNotes from './PluginReleaseNotes.vue'

const props = defineProps<{
  plugin: PluginItem
  activeTab: TabId
  availableTabs: TabItem[]
  // README
  readmeLoading: boolean
  readmeError: string
  renderedMarkdown: string
  readmeContent: string
  // 插件数据
  docKeys: DocItem[]
  dataLoading: boolean
  dataError: string
  expandedDataId: string
  currentDocContent: any
  currentDocType: 'document' | 'attachment'
  isClearing: boolean
}>()

const emit = defineEmits<{
  (e: 'switch-tab', tabId: TabId): void
  (e: 'toggle-data-detail', item: DocItem): void
  (e: 'clear-all-data'): void
}>()

// 插件指令操作（打开 / 固定 / 快捷键 / 别名 / 禁用）+ 匹配指令详情弹窗。
// 仅对已安装（有 path）的插件生效；未安装的市场插件不渲染操作菜单。
const {
  loadAll,
  isCommandDisabled,
  getMenuItems,
  handleMenuSelect,
  handleMatchMenuSelect,
  closeMatchCommandDetail,
  selectedMatchCommand,
  selectedMatchCommandDisabled,
  toggleSelectedMatchCommandDisabled,
  cmdKey,
  normalizeCommand,
  isMatchCommand
} = usePluginCommandActions({
  getPluginName: () => props.plugin.name,
  getPluginPath: () => props.plugin.path,
  getPluginTitle: () => props.plugin.title || props.plugin.name
})

const pluginName = computed(() => props.plugin.name || '')
const hasCommandActions = computed(() => Boolean(props.plugin.path))
const tabItems = computed<ZTabItem[]>(() =>
  props.availableTabs.map((tab) => ({
    value: tab.id,
    label: tab.label
  }))
)

/**
 * 响应插件详情分段标签切换并通知父级更新当前页签。
 *
 * @param value ZTabs 选中的页签标识。
 * @returns 无返回值。
 */
function handleTabChange(value: string): void {
  // 校验选中的页签在当前可用列表中再派发切换事件。
  const matched = props.availableTabs.find((tab) => tab.id === value)
  if (matched) {
    emit('switch-tab', matched.id)
  }
}

// 首次挂载 + 切换插件（组件实例被复用、onMounted 不再触发）时重新加载指令操作数据
onMounted(() => {
  if (hasCommandActions.value) {
    void loadAll()
  }
})

watch(
  () => props.plugin.path,
  (newPath, oldPath) => {
    if (newPath && newPath !== oldPath) {
      void loadAll()
    }
  }
)

function formatJsonData(data: any): string {
  if (!data) return ''
  try {
    return JSON.stringify(data, null, 2)
  } catch {
    return String(data)
  }
}

function formatDate(dateStr?: string): string {
  if (!dateStr) return ''
  try {
    const date = new Date(dateStr)
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  } catch {
    return dateStr
  }
}

/**
 * 在系统浏览器打开 README 中的网页链接，禁止链接接管设置页。
 * @param event Markdown 区域点击事件。
 */
function openReadmeLink(event: MouseEvent): void {
  const anchor = (event.target as Element).closest('a')
  if (!anchor) return

  // README 直接渲染在设置插件文档中，任何默认导航都会替换整个设置页。
  event.preventDefault()
  const href = (anchor.getAttribute('href') || '').trim()
  if (/^(https?:|mailto:)/i.test(href)) {
    window.ztools.shellOpenExternal(href)
  }
}
</script>

<template>
  <div class="mx-5 mt-4 pb-5">
    <ZTabs
      :model-value="activeTab"
      :items="tabItems"
      class="mb-4"
      aria-label="插件详情分类"
      @update:model-value="handleTabChange"
    />

    <div class="min-h-[200px]">
      <!-- 详情 Tab -->
      <div v-if="activeTab === 'detail'" class="tab-panel">
        <div v-if="readmeLoading" class="flex flex-col items-center justify-center px-5 py-10">
          <ZSpinner size="sm" label="加载中..." class="flex-col gap-2.5" />
        </div>
        <div
          v-else-if="readmeError"
          class="flex flex-col items-center justify-center px-5 py-10 text-[13px] text-[var(--z-danger)]"
        >
          <span>{{ readmeError }}</span>
        </div>
        <ZCard v-else-if="readmeContent" padding="lg" :hoverable="false">
          <!-- eslint-disable vue/no-v-html -->
          <div
            class="z-markdown markdown-content select-text"
            @click="openReadmeLink"
            v-html="renderedMarkdown"
          ></div>
          <!-- eslint-enable vue/no-v-html -->
        </ZCard>
        <ZEmpty
          v-else
          title="该插件暂无详情说明"
          class="rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-10"
        />
      </div>

      <PluginReleaseNotes
        v-if="activeTab === 'releases'"
        :plugin-name="plugin.name"
        :version="plugin.version"
      />

      <!-- 指令列表 Tab -->
      <div v-if="activeTab === 'commands'" class="tab-panel">
        <div v-if="plugin.features && plugin.features.length > 0" class="flex flex-col gap-2">
          <FeatureCard v-for="feature in plugin.features" :key="feature.code" :feature="feature">
            <template v-for="cmd in feature.cmds" :key="cmdKey(cmd)">
              <!-- 已安装：全部指令支持操作菜单 -->
              <ZDropdown
                v-if="hasCommandActions && isMatchCommand(cmd)"
                align="start"
                :items="
                  getMenuItems(
                    isCommandDisabled(pluginName, feature.code, cmdKey(cmd), cmd.type || 'text'),
                    cmd.type,
                    pluginName,
                    feature.code,
                    cmdKey(cmd)
                  )
                "
                @select="(key) => handleMatchMenuSelect(key, feature, cmd)"
              >
                <CommandTag
                  :command="normalizeCommand(cmd)"
                  :disabled="
                    isCommandDisabled(pluginName, feature.code, cmdKey(cmd), cmd.type || 'text')
                  "
                  show-arrow
                />
              </ZDropdown>
              <ZDropdown
                v-else-if="hasCommandActions"
                align="start"
                :items="
                  getMenuItems(
                    isCommandDisabled(pluginName, feature.code, cmdKey(cmd), cmd.type || 'text'),
                    cmd.type || 'text',
                    pluginName,
                    feature.code,
                    cmdKey(cmd)
                  )
                "
                @select="
                  (key) =>
                    handleMenuSelect(key, pluginName, feature.code, cmdKey(cmd), cmd.type || 'text')
                "
              >
                <CommandTag
                  :command="normalizeCommand(cmd)"
                  :disabled="
                    isCommandDisabled(pluginName, feature.code, cmdKey(cmd), cmd.type || 'text')
                  "
                  show-arrow
                />
              </ZDropdown>
              <!-- 未安装：纯展示 -->
              <CommandTag v-else :command="normalizeCommand(cmd)" />
            </template>
          </FeatureCard>
        </div>
        <ZEmpty
          v-else
          title="暂无指令"
          class="rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-10"
        />
      </div>

      <!-- 数据 Tab -->
      <div v-if="activeTab === 'data'" class="tab-panel">
        <div v-if="dataLoading" class="flex flex-col items-center justify-center px-5 py-10">
          <ZSpinner size="sm" label="加载中..." class="flex-col gap-2.5" />
        </div>
        <div
          v-else-if="dataError"
          class="flex flex-col items-center justify-center px-5 py-10 text-[13px] text-[var(--z-danger)]"
        >
          <span>{{ dataError }}</span>
        </div>
        <div v-else-if="docKeys && docKeys.length > 0" class="flex flex-col gap-3">
          <div class="flex justify-end gap-2 px-0.5">
            <ZButton
              variant="danger"
              size="sm"
              :disabled="isClearing"
              @click="emit('clear-all-data')"
            >
              {{ isClearing ? '清除中...' : '清除全部数据' }}
            </ZButton>
          </div>
          <div class="flex flex-col gap-2">
            <ZCard
              v-for="item in docKeys"
              :key="item.key"
              padding="none"
              :hoverable="false"
              class="overflow-hidden transition-colors duration-150"
              :class="expandedDataId === item.key && '!bg-[var(--z-selection-bg)]'"
            >
              <ZCollapsible
                :open="expandedDataId === item.key"
                unmount-on-hide
                @update:open="emit('toggle-data-detail', item)"
              >
                <template #trigger="{ open }">
                  <ZButton
                    variant="ghost"
                    class="!h-auto w-full !justify-between !rounded-none !border-0 !bg-transparent !px-3.5 !py-2.5 text-left font-normal hover:enabled:!bg-[var(--z-surface-hover)] active:enabled:!scale-100 focus-visible:!shadow-[inset_0_0_0_2px_var(--z-accent)]"
                  >
                    <span
                      class="min-w-0 flex-1 truncate font-mono text-[13px] font-medium text-[var(--z-fg)]"
                    >
                      {{ item.key }}
                    </span>
                    <div class="flex shrink-0 items-center gap-2">
                      <ZBadge :tone="item.type === 'document' ? 'accent' : 'purple'">
                        {{ item.type === 'document' ? '文档' : '附件' }}
                      </ZBadge>
                      <ChevronRight
                        class="shrink-0 text-[var(--z-fg-secondary)] transition-transform duration-200"
                        :class="open && 'rotate-90'"
                        :size="16"
                        aria-hidden="true"
                      />
                    </div>
                  </ZButton>
                </template>
                <div class="border-t border-solid border-[var(--z-divider)] px-3.5 pt-3 pb-3.5">
                  <div class="mb-3 flex flex-wrap gap-4">
                    <div class="flex items-center gap-1.5 text-[12px]">
                      <span class="font-medium text-[var(--z-fg-secondary)]">类型:</span>
                      <ZBadge :tone="currentDocType === 'document' ? 'accent' : 'purple'">
                        {{ currentDocType === 'document' ? '文档' : '附件' }}
                      </ZBadge>
                    </div>
                    <div
                      v-if="currentDocContent?._rev"
                      class="flex items-center gap-1.5 text-[12px]"
                    >
                      <span class="font-medium text-[var(--z-fg-secondary)]">版本:</span>
                      <span class="font-mono text-[var(--z-fg)]">{{ currentDocContent._rev }}</span>
                    </div>
                    <div
                      v-if="currentDocContent?._updatedAt || currentDocContent?.updatedAt"
                      class="flex items-center gap-1.5 text-[12px]"
                    >
                      <span class="font-medium text-[var(--z-fg-secondary)]">更新时间:</span>
                      <span class="font-mono tabular-nums text-[var(--z-fg)]">
                        {{
                          formatDate(currentDocContent._updatedAt || currentDocContent.updatedAt)
                        }}
                      </span>
                    </div>
                  </div>
                  <div
                    class="overflow-x-auto rounded-[6px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] p-3"
                  >
                    <pre
                      class="m-0 break-all whitespace-pre-wrap font-mono text-[12px] leading-normal text-[var(--z-fg)] select-text"
                      >{{ formatJsonData(currentDocContent) }}</pre
                    >
                  </div>
                </div>
              </ZCollapsible>
            </ZCard>
          </div>
        </div>
        <ZEmpty
          v-else
          title="该插件暂无存储数据"
          class="rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-10"
        />
      </div>

      <!-- 额外 Tab 内容（留言等） -->
      <slot name="extra-tabs" />
    </div>

    <MatchCommandDetailDialog
      :visible="!!selectedMatchCommand"
      :command="selectedMatchCommand?.command"
      :disabled="selectedMatchCommandDisabled"
      show-toggle-disabled
      @close="closeMatchCommandDetail"
      @toggle-disabled="toggleSelectedMatchCommandDisabled"
    />
  </div>
</template>

<style scoped>
.tab-panel {
  animation: fadeIn 180ms ease-out;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tab-panel {
    animation: none;
  }
}
</style>
