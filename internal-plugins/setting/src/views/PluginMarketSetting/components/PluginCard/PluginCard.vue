<script setup lang="ts">
import { ref, watch } from 'vue'
import { ZAdaptiveIcon, ZCard, ZIcon, ZIconBox, ZTooltip } from '@ui'
import MarketPluginActionButton from '@/components/common/MarketPluginActionButton.vue'
import PluginUpgradeButton from '@/components/common/PluginUpgradeButton.vue'
import type { Plugin, PluginDownloadState } from '../types'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
  plugin: Plugin
  installingPlugin: string | null
  canUpgrade: boolean
  downloadState?: PluginDownloadState
}>()

defineEmits<{
  (e: 'click'): void
  (e: 'open'): void
  (e: 'download'): void
  (e: 'upgrade'): void
}>()

const iconError = ref(false)

watch(
  () => props.plugin.logo,
  () => {
    // 切换卡片或更新图标地址后重置失败标记，确保新图标正常加载。
    iconError.value = false
  }
)
</script>
<template>
  <ZTooltip :content="plugin.description">
    <ZCard
      padding="none"
      clickable
      tabindex="0"
      class="card plugin-card flex min-w-0 items-center gap-3 px-3.5 py-3 outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
      v-bind="$attrs"
      @click="$emit('click')"
      @keydown.enter.self="$emit('click')"
    >
      <ZIconBox size="lg" flush class="size-11 rounded-[10px]">
        <ZAdaptiveIcon
          v-if="plugin.logo && !iconError"
          :src="plugin.logo"
          class="size-full object-cover"
          alt="icon"
          loading="lazy"
          decoding="async"
          draggable="false"
          @error="iconError = true"
        />
        <ZIcon v-else name="plugin" :size="20" />
      </ZIconBox>
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <div
          class="plugin-name truncate text-[13.5px] leading-[1.35] font-semibold text-[var(--z-fg)]"
        >
          {{ plugin.title || plugin.name }}
        </div>
        <div class="truncate text-[12px] leading-[1.4] text-[var(--z-fg-secondary)]">
          {{ plugin.description }}
        </div>
      </div>
      <div class="shrink-0">
        <PluginUpgradeButton
          v-if="plugin.installed && canUpgrade"
          class="upgrade-btn"
          :version="plugin.version"
          :loading="installingPlugin === plugin.name"
          :download-state="downloadState"
          :disabled="!!installingPlugin && installingPlugin !== plugin.name"
          @click.stop="$emit('upgrade')"
        />
        <MarketPluginActionButton
          v-else
          :installed="plugin.installed"
          :download-state="downloadState"
          :disabled="!!installingPlugin && installingPlugin !== plugin.name"
          @open="$emit('open')"
          @download="$emit('download')"
        />
      </div>
    </ZCard>
  </ZTooltip>
</template>
