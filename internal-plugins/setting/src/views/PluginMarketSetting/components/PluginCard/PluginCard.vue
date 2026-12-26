<script setup lang="ts">
import { ref, watch } from 'vue'
import { ZAdaptiveIcon, ZIcon, ZIconBox, ZSettingRow, ZTooltip } from '@ui'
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
    <ZSettingRow
      clickable
      chevron
      :label="plugin.title || plugin.name"
      label-class="plugin-name text-[13.5px] leading-[1.35] font-semibold truncate"
      class="plugin-card h-full w-full"
      v-bind="$attrs"
      @click="$emit('click')"
    >
      <template #leading>
        <ZAdaptiveIcon
          v-if="plugin.logo && !iconError"
          :src="plugin.logo"
          class="size-11 shrink-0 rounded-[10px] object-contain"
          alt="icon"
          loading="lazy"
          decoding="async"
          draggable="false"
          @error="iconError = true"
        />
        <ZIconBox v-else size="lg" class="size-11 rounded-[10px]">
          <ZIcon name="plugin" :size="20" />
        </ZIconBox>
      </template>
      <template v-if="plugin.description" #description>
        <div class="truncate text-[12px] leading-[1.4] text-[var(--z-fg-secondary)]">
          {{ plugin.description }}
        </div>
      </template>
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
    </ZSettingRow>
  </ZTooltip>
</template>
