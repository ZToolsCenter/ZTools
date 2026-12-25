<script setup lang="ts">
import { ZPageShell } from '@ui'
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
    v-if="settingsLoaded"
    title="通用设置"
    description="自定义启动器外观、窗口材质、快捷键与基础行为"
  >
    <BasicSettingSection />
    <AppearanceSettingSection />
    <TerminalAndSearchSection />
    <BehaviorSettingSection />
    <SuperPanelAndFloatingBallSection />
    <NetworkAndDevSettingSection />
  </ZPageShell>
  <div v-else class="content-panel h-full bg-[var(--z-canvas)]" aria-busy="true"></div>
</template>
