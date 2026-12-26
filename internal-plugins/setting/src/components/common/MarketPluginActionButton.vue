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
      class="icon-btn open-btn"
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

<style scoped>
/* 图标按钮颜色样式（无边框控件统一采用 --z-hover 极性） */
.open-btn {
  color: var(--z-accent);
}

.open-btn:hover:not(:disabled) {
  background: var(--z-hover);
}

.download-btn {
  color: var(--z-accent);
}

.download-btn:hover:not(:disabled) {
  background: var(--z-hover);
}
</style>
