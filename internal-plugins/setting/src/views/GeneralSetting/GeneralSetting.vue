<script setup lang="ts">
import { ZPageShell, ZSpinner } from '@ui'
import AppearanceSettingSection from './components/AppearanceSettingSection.vue'
import BasicSettingSection from './components/BasicSettingSection.vue'
import BehaviorSettingSection from './components/BehaviorSettingSection.vue'
import NetworkAndDevSettingSection from './components/NetworkAndDevSettingSection.vue'
import SuperPanelAndFloatingBallSection from './components/SuperPanelAndFloatingBallSection.vue'
import TerminalAndSearchSection from './components/TerminalAndSearchSection.vue'
import { useGeneralSettings } from './useGeneralSettings'

// 初始化并向各设置域子组件注入共享状态与持久化能力。
const { settingsLoaded } = useGeneralSettings()
</script>

<template>
  <ZPageShell
    title="通用设置"
    description="配置外观、快捷键与基础行为"
    :aria-busy="!settingsLoaded"
  >
    <template v-if="settingsLoaded">
      <BasicSettingSection />
      <AppearanceSettingSection />
      <TerminalAndSearchSection />
      <BehaviorSettingSection />
      <SuperPanelAndFloatingBallSection />
      <NetworkAndDevSettingSection />
    </template>
    <div v-else class="flex min-h-[300px] flex-1 flex-col items-center justify-center py-12">
      <ZSpinner size="md" label="正在加载设置..." class="flex-col gap-3" />
    </div>
  </ZPageShell>
</template>
