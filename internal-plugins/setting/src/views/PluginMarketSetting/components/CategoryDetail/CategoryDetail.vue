<script setup lang="ts">
import { computed, ref } from 'vue'
import { ZEmpty } from '@ui'
import { DetailPanel } from '@/components'
import { shuffleArray } from '@/utils'
import { PluginCard } from '../PluginCard'
import { RefreshButton } from '../RefreshButton'
import type { Plugin, CategoryInfo, CategoryLayoutSection, PluginDownloadState } from '../types'

const props = defineProps<{
  category: CategoryInfo
  layout: CategoryLayoutSection[]
  installingPlugin: string | null
  downloadStates: Record<string, PluginDownloadState | undefined>
  pluginMap: Map<string, Plugin>
  canUpgrade: (plugin: Plugin) => boolean
}>()

defineEmits<{
  (e: 'back'): void
  (e: 'click-plugin', plugin: Plugin): void
  (e: 'open-plugin', plugin: Plugin): void
  (e: 'download-plugin', plugin: Plugin): void
  (e: 'upgrade-plugin', plugin: Plugin): void
}>()

function interpolateTemplate(template: string): string {
  return template
    .replace(/\$\{title\}/g, props.category.title)
    .replace(/\$\{count\}/g, String(props.category.plugins.length))
}

interface ResolvedSection {
  key: string
  type: string
  title?: string
  plugins: Plugin[]
  count?: number
}

// 用于追踪 random 区块的刷新版本号
const randomVersion = ref(0)

const resolvedSections = computed<ResolvedSection[]>(() => {
  if (props.layout.length === 0) {
    return [{ key: 'all', type: 'list', plugins: props.category.plugins }]
  }

  const sections: ResolvedSection[] = []

  for (let i = 0; i < props.layout.length; i++) {
    const section = props.layout[i]
    const title = section.title ? interpolateTemplate(section.title) : undefined

    if (section.type === 'list') {
      sections.push({
        key: `list-${i}`,
        type: 'list',
        title,
        plugins: props.category.plugins
      })
    } else if (section.type === 'fixed') {
      const pluginNames = section.plugins || []
      const fixedPlugins = pluginNames
        .map((name) => props.pluginMap.get(name))
        .filter((p): p is Plugin => !!p)
      if (fixedPlugins.length > 0) {
        sections.push({ key: `fixed-${i}`, type: 'fixed', title, plugins: fixedPlugins })
      }
    } else if (section.type === 'random') {
      const count = section.count || 4
      // 分类详情页范围较小，从该分类的全部插件中随机选取，允许与 fixed 区块重复
      const shuffled = shuffleArray(props.category.plugins)
      sections.push({
        key: `random-${i}-${randomVersion.value}`,
        type: 'random',
        title,
        plugins: shuffled.slice(0, count),
        count
      })
    }
  }

  return sections
})

function shuffleSection(): void {
  randomVersion.value++
}
</script>
<template>
  <DetailPanel
    :title="category.title"
    :subtitle="category.description || undefined"
    @back="$emit('back')"
  >
    <template v-if="category.icon" #header-prefix>
      <img
        :src="category.icon"
        alt=""
        class="size-5 shrink-0 rounded-[5px] object-cover"
        draggable="false"
      />
    </template>

    <div
      class="category-detail-content mx-auto flex min-h-full max-w-[980px] flex-col gap-3.5 px-5 py-3.5"
    >
      <ZEmpty
        v-if="!category.plugins.length"
        title="暂无插件"
        class="min-h-[280px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
      />

      <div v-for="section in resolvedSections" :key="section.key" class="flex flex-col gap-2">
        <div
          v-if="section.title || section.type === 'random'"
          class="flex items-center justify-between px-1"
        >
          <span
            v-if="section.title"
            class="text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
          >
            {{ section.title }}
          </span>
          <RefreshButton v-if="section.type === 'random'" @click="shuffleSection()" />
        </div>
        <div class="grid grid-cols-2 gap-2.5">
          <PluginCard
            v-for="plugin in section.plugins"
            :key="plugin.name"
            :plugin="plugin"
            :installing-plugin="installingPlugin"
            :download-state="downloadStates[plugin.name]"
            :can-upgrade="canUpgrade(plugin)"
            @click="$emit('click-plugin', plugin)"
            @open="$emit('open-plugin', plugin)"
            @download="$emit('download-plugin', plugin)"
            @upgrade="$emit('upgrade-plugin', plugin)"
          />
        </div>
      </div>
    </div>
  </DetailPanel>
</template>
