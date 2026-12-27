<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue'
import { ZIcon, ZProgressCircleButton } from '@ui'
import type { PluginDownloadState } from './PluginDetail/types'

const props = withDefaults(
  defineProps<{
    version?: string
    loading?: boolean
    disabled?: boolean
    downloadState?: PluginDownloadState
    /** 按钮尺寸（默认 28px 对齐行内 ZButton[icon]，详情头部可传 36px）。 */
    size?: number
    /** 透传给内部按钮的额外类名（如详情头部 rounded-[8px]）。 */
    buttonClass?: HTMLAttributes['class']
  }>(),
  {
    size: 28
  }
)
const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
}>()

/**
 * 校验升级进度并限制为圆环可显示的百分比。
 * @returns 0 到 100 的进度，未知进度返回 null。
 */
const progress = computed(() => {
  // 未获取下载总量时使用共享圆环的等待动画。
  const value = props.downloadState?.progress
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : null
})
/**
 * 为升级按钮生成与下载按钮一致的阶段提示与无障碍说明。
 * @returns 当前升级状态说明。
 */
const statusText = computed(() => {
  return props.downloadState?.status === 'installing' ? '安装中' : '取消下载'
})
// 按按钮尺寸匹配图标字号，保证列表行内（28px）与详情页头部（36px）视觉比例统一。
const iconSize = computed(() => (props.size >= 36 ? 18 : 15))
</script>

<template>
  <div class="upgrade-control inline-flex shrink-0 items-center text-[var(--z-accent)]">
    <ZProgressCircleButton
      type="button"
      :class="['upgrade-icon-btn', buttonClass]"
      :size="size"
      :active="!!loading"
      :progress="progress"
      :title="`升级到 v${version}`"
      :active-title="statusText"
      :aria-label="loading ? statusText : `升级到 v${version}`"
      :aria-busy="!!loading"
      :disabled="disabled || downloadState?.status === 'installing' || (loading && !downloadState)"
      @click="emit('click', $event)"
    >
      <ZIcon name="plugin-upgrade" :size="iconSize" />
    </ZProgressCircleButton>
  </div>
</template>
