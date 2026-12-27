<script setup lang="ts">
import { ZAppIcon, ZIcon, ZIconBox, ZSettingRow, ZTooltip } from '@ui'
import MarketPluginActionButton from '@/components/common/MarketPluginActionButton.vue'
import PluginUpgradeButton from '@/components/common/PluginUpgradeButton.vue'
import type { Plugin, PluginDownloadState } from '../types'

defineOptions({ inheritAttrs: false })

defineProps<{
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
</script>
<template>
  <ZTooltip :content="plugin.description">
    <ZSettingRow
      card
      clickable
      chevron
      :label="plugin.title || plugin.name"
      label-class="plugin-name text-[13.5px] leading-[1.35] font-semibold truncate"
      class="plugin-card h-full w-full"
      v-bind="$attrs"
      @click="$emit('click')"
    >
      <template #leading>
        <ZAppIcon
          :src="plugin.logo"
          :name="plugin.title || plugin.name"
          :size="44"
          alt="icon"
          loading="lazy"
          decoding="async"
        >
          <template #fallback>
            <ZIconBox size="lg" class="size-11 rounded-[10px]">
              <ZIcon name="plugin" :size="20" />
            </ZIconBox>
          </template>
        </ZAppIcon>
      </template>
      <template #description>
        <p class="m-0 truncate text-[12px] leading-[1.4]">
          {{ plugin.description }}
        </p>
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
