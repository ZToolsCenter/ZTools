<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChartLine, SquareCheckBig, User } from 'lucide-vue-next'
import {
  ZAppIcon,
  ZBadge,
  ZButton,
  ZCard,
  ZIcon,
  ZIconBox,
  ZProgressCircleButton,
  ZSeparator,
  ZTooltip
} from '@ui'
import PluginUpgradeButton from '@/components/common/PluginUpgradeButton.vue'
import { PluginPlatforms, type PluginPlatformInput } from '@/components/common/PluginPlatforms'
import type { PluginDownloadState, PluginItem } from './types'

const props = withDefaults(
  defineProps<{
    plugin: PluginItem
    isLoading?: boolean
    downloadState?: PluginDownloadState
    canUpgrade: boolean
    showSize?: boolean
    showDownloadCount?: boolean
    showSourceBadge: boolean
    /** 是否展示支持平台元信息栏 */
    showPlatforms?: boolean
    /** 显式传入的平台列表；未传入时回退读取 plugin.platform */
    platforms?: PluginPlatformInput
    /** 平台信息是否处于异步加载态 */
    platformsLoading?: boolean
    /** 支持平台元信息栏标题 */
    platformsLabel?: string
  }>(),
  {
    showPlatforms: true,
    platforms: undefined,
    platformsLoading: false,
    platformsLabel: '支持平台'
  }
)

const emit = defineEmits<{
  (e: 'download'): void
  (e: 'upgrade'): void
}>()

// 本插件提供的 provider 能力标签（翻译 / OCR）。
// 仅对已安装插件展示，从主进程聚合后的 provider 列表中按 pluginName 过滤。
const providerTypes = ref<Array<'translation' | 'ocr'>>([])

async function loadProviderTypes(): Promise<void> {
  if (!props.plugin.installed || !props.plugin.name) {
    providerTypes.value = []
    return
  }
  try {
    const res = await window.ztools.internal.providers.getAll()
    if (res.success && Array.isArray(res.data)) {
      const types = new Set<'translation' | 'ocr'>()
      for (const entry of res.data) {
        if (entry.source === 'plugin' && entry.pluginName === props.plugin.name && entry.type) {
          types.add(entry.type)
        }
      }
      providerTypes.value = Array.from(types)
    } else {
      providerTypes.value = []
    }
  } catch {
    providerTypes.value = []
  }
}

watch(
  () => [props.plugin.name, props.plugin.installed],
  () => {
    loadProviderTypes()
  },
  { immediate: true }
)

const providerLabels = computed(() =>
  providerTypes.value.map((type) => ({
    type,
    label: type === 'translation' ? '翻译提供商' : 'OCR 提供商'
  }))
)

const formattedDownloadCount = computed(() =>
  Number(props.plugin.downloadCount || 0).toLocaleString('zh-CN')
)

// 显式传入 platforms（含 null）时优先使用调用方结果，避免市场异步态混入本地字段。
const resolvedPlatforms = computed<PluginPlatformInput>(() =>
  props.platforms !== undefined ? props.platforms : props.plugin.platform
)

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) {
    return `${mb.toFixed(2)} MB`
  }
  const kb = bytes / 1024
  return `${kb.toFixed(2)} KB`
}

function openHomepage(): void {
  if (props.plugin.homepage) {
    window.ztools.shellOpenExternal(props.plugin.homepage)
  }
}

const repositoryUrl = computed(() => {
  if (props.plugin.sourceType !== 'open_source' || !props.plugin.name) return ''
  return `https://github.com/ZToolsCenter/ZTools-plugins/tree/main/plugins/${encodeURIComponent(props.plugin.name)}`
})

function openRepository(): void {
  if (repositoryUrl.value) {
    window.ztools.shellOpenExternal(repositoryUrl.value)
  }
}
</script>

<template>
  <div class="px-5 pt-3.5">
    <ZCard padding="none" :hoverable="false" class="overflow-hidden">
      <div class="flex items-start justify-between gap-4 p-4">
        <!-- 左侧：图标 + 信息 -->
        <div class="flex min-w-0 flex-1 items-start gap-4">
          <ZAppIcon
            :src="plugin.logo"
            :name="plugin.title || plugin.name"
            :size="64"
            class="rounded-[12px]"
            alt="插件图标"
          >
            <template #fallback>
              <ZIconBox class="size-16 rounded-[12px]">
                <ZIcon name="plugin" :size="28" />
              </ZIconBox>
            </template>
          </ZAppIcon>
          <div class="flex min-w-0 flex-1 flex-col gap-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="detail-title text-[18px] leading-tight font-bold text-[var(--z-fg)]">
                {{ plugin.title || plugin.name }}
              </span>
              <slot name="title-badge" />
              <ZBadge
                v-if="showSourceBadge"
                :tone="plugin.sourceType === 'closed_source' ? 'warning' : 'accent'"
              >
                {{
                  plugin.sourceLabel ||
                  (plugin.sourceType === 'closed_source' ? '闭源插件' : '开源插件')
                }}
              </ZBadge>
              <ZTooltip
                v-for="p in providerLabels"
                :key="p.type"
                :content="`本插件提供 ${p.label}（可在「设置 → 提供商」中启用）`"
                side="top"
              >
                <ZBadge tone="purple">
                  {{ p.label }}
                </ZBadge>
              </ZTooltip>
            </div>
            <div class="break-words text-[13px] leading-[1.5] text-[var(--z-fg-secondary)]">
              {{ plugin.description || '暂无描述' }}
            </div>
          </div>
        </div>

        <!-- 右侧：按钮（保留 .detail-actions 契约以兼容升级 E2E 用例） -->
        <div class="detail-actions flex shrink-0 items-center gap-2">
          <ZTooltip v-if="repositoryUrl" content="查看插件仓库" side="bottom">
            <ZButton
              variant="icon"
              class="size-9 rounded-[8px]"
              aria-label="查看插件仓库"
              @click="openRepository"
            >
              <ZIcon name="github" :size="18" />
            </ZButton>
          </ZTooltip>
          <template v-if="plugin.installed">
            <PluginUpgradeButton
              v-if="canUpgrade"
              :size="36"
              button-class="rounded-[8px]"
              :version="plugin.version"
              :loading="isLoading"
              :download-state="downloadState"
              @click="emit('upgrade')"
            />
          </template>
          <ZProgressCircleButton
            v-else
            class="shrink-0 rounded-[8px]"
            title="下载"
            :active-title="downloadState?.status === 'installing' ? '安装中' : '取消下载'"
            :size="36"
            :active="!!downloadState"
            :progress="downloadState?.progress ?? null"
            :disabled="downloadState?.status === 'installing' || (isLoading && !downloadState)"
            @click="emit('download')"
          >
            <ZIcon name="download" :size="18" :stroke-width="2" />
          </ZProgressCircleButton>
        </div>
      </div>

      <!-- 统计元信息栏 -->
      <div class="flex items-center border-t border-solid border-[var(--z-divider)] py-3.5">
        <div class="flex flex-1 flex-col items-center gap-1 text-center">
          <div class="text-[11px] font-medium text-[var(--z-fg-secondary)]">开发者</div>
          <div class="flex items-center justify-center text-[var(--z-fg-secondary)]">
            <User :size="15" aria-hidden="true" />
          </div>
          <ZButton
            v-if="plugin.author && plugin.homepage"
            variant="link"
            class="text-[14px]"
            @click="openHomepage"
          >
            {{ plugin.author }}
          </ZButton>
          <div v-else-if="plugin.author" class="text-[14px] font-medium text-[var(--z-fg)]">
            {{ plugin.author }}
          </div>
          <div v-else class="text-[14px] font-medium text-[var(--z-fg)]">未知</div>
        </div>

        <ZSeparator orientation="vertical" class="h-8" />

        <div class="flex flex-1 flex-col items-center gap-1 text-center">
          <div class="text-[11px] font-medium text-[var(--z-fg-secondary)]">版本</div>
          <div class="flex items-center justify-center text-[var(--z-fg-secondary)]">
            <SquareCheckBig :size="15" aria-hidden="true" />
          </div>
          <div class="text-[14px] font-medium tabular-nums text-[var(--z-fg)]">
            {{ plugin.version || '-' }}
          </div>
        </div>

        <template v-if="showSize">
          <ZSeparator orientation="vertical" class="h-8" />
          <div class="flex flex-1 flex-col items-center gap-1 text-center">
            <div class="text-[11px] font-medium text-[var(--z-fg-secondary)]">大小</div>
            <div class="flex items-center justify-center text-[var(--z-fg-secondary)]">
              <ZIcon name="download" :size="15" :stroke-width="2" />
            </div>
            <div class="text-[14px] font-medium tabular-nums text-[var(--z-fg)]">
              {{ formatSize(plugin.size) || '-' }}
            </div>
          </div>
        </template>

        <template v-if="showDownloadCount">
          <ZSeparator orientation="vertical" class="h-8" />
          <div class="flex flex-1 flex-col items-center gap-1 text-center">
            <div class="text-[11px] font-medium text-[var(--z-fg-secondary)]">下载量</div>
            <div class="flex items-center justify-center text-[var(--z-fg-secondary)]">
              <ChartLine :size="15" aria-hidden="true" />
            </div>
            <div class="text-[14px] font-medium tabular-nums text-[var(--z-fg)]">
              {{ formattedDownloadCount }}
            </div>
          </div>
        </template>

        <slot name="meta-extra" />
      </div>

      <!-- 平台兼容性信息栏 -->
      <div
        v-if="showPlatforms"
        class="plugin-platforms-row flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-solid border-[var(--z-divider)] px-4 py-2.5"
      >
        <div class="flex items-center gap-1.5 text-[12px] font-medium text-[var(--z-fg-secondary)]">
          <ZIcon name="monitor" :size="14" class="text-[var(--z-fg-muted)]" />
          <span>{{ platformsLabel }}</span>
        </div>
        <PluginPlatforms
          :platforms="resolvedPlatforms"
          :loading="platformsLoading"
          variant="detail"
        />
      </div>
    </ZCard>
  </div>
</template>
