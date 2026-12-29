<script setup lang="ts">
import { ZBadge, ZButton, ZIcon, ZProgressCircleButton, ZTooltip } from '@ui'
import type { PluginDownloadState } from './PluginDetail/types'

defineOptions({ inheritAttrs: false })

defineProps<{
  installed: boolean
  disabled?: boolean
  unavailable?: boolean
  downloadState?: PluginDownloadState
}>()
defineEmits<{ open: []; download: [] }>()
</script>

<template>
  <ZTooltip v-if="installed" content="打开">
    <ZButton
      variant="icon"
      aria-label="打开"
      class="icon-btn open-btn text-[var(--z-accent)] hover:enabled:bg-[var(--z-hover)] hover:enabled:text-[var(--z-accent)] active:enabled:bg-[var(--z-active)]"
      v-bind="$attrs"
      @click.stop="$emit('open')"
    >
      <ZIcon name="play" :size="14" :stroke-width="2" />
    </ZButton>
  </ZTooltip>
  <ZTooltip v-else-if="unavailable" content="该插件已从官方市场下架">
    <ZBadge tone="neutral" class="text-[var(--z-fg-muted)]" v-bind="$attrs">已下架</ZBadge>
  </ZTooltip>
  <ZProgressCircleButton
    v-else
    class="download-btn"
    title="下载"
    :active-title="downloadState?.status === 'installing' ? '安装中' : '取消下载'"
    :active="!!downloadState"
    :progress="downloadState?.progress ?? null"
    :disabled="disabled || (!!downloadState && downloadState.status !== 'downloading')"
    v-bind="$attrs"
    @click.stop="$emit('download')"
  >
    <ZIcon name="download" :size="14" :stroke-width="2" />
  </ZProgressCircleButton>
</template>
