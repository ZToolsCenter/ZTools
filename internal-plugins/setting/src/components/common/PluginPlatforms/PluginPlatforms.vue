<script setup lang="ts">
import { computed } from 'vue'
import { ZBadge, ZSkeleton } from '@ui'
import PlatformIcon from './PlatformIcon.vue'
import { getPluginPlatformMetas, type PluginPlatformInput } from './platforms'

const props = withDefaults(
  defineProps<{
    /** 原始平台声明或市场可用平台列表 */
    platforms?: PluginPlatformInput
    /** 是否正在异步加载平台信息（仅详情态展示骨架占位） */
    loading?: boolean
    /** 展示密度：detail 使用中性胶囊徽标；list 使用轻量无框元信息行 */
    variant?: 'detail' | 'list'
    /** 未知或缺失时的展示文案（仅 detail 态使用） */
    unknownText?: string
  }>(),
  {
    loading: false,
    variant: 'detail',
    unknownText: '未知'
  }
)

const platformMetas = computed(() => getPluginPlatformMetas(props.platforms))

const ariaLabel = computed(() => {
  if (!platformMetas.value) return props.unknownText
  return platformMetas.value.map((item) => item.label).join('、')
})
</script>

<template>
  <!-- 详情加载态：保持与徽标接近的高度，避免异步返回时产生跳动 -->
  <div
    v-if="loading && variant === 'detail'"
    class="plugin-platforms inline-flex flex-wrap items-center gap-1.5"
    role="status"
    aria-label="正在获取可用平台"
  >
    <ZSkeleton rounded="full" class="h-[22px] w-[74px]" />
    <ZSkeleton rounded="full" class="h-[22px] w-[66px]" />
  </div>

  <!-- 详情已解析态：沿用 ZBadge 中性平底，保证深浅色克制对比 -->
  <div
    v-else-if="platformMetas && variant === 'detail'"
    class="plugin-platforms inline-flex flex-wrap items-center gap-1.5"
    :aria-label="ariaLabel"
  >
    <ZBadge
      v-for="item in platformMetas"
      :key="item.id"
      tone="neutral"
      size="md"
      class="plugin-platform-item gap-1.5 px-2.5 text-[var(--z-fg)]"
    >
      <PlatformIcon :platform="item.id" :size="13" class="text-[var(--z-fg-secondary)]" />
      <span>{{ item.label }}</span>
    </ZBadge>
  </div>

  <!-- 列表已解析态：无框轻量元信息，避免与版本和状态徽标叠加造成视觉过载 -->
  <div
    v-else-if="platformMetas && variant === 'list'"
    class="plugin-platforms inline-flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] leading-[1.4] text-[var(--z-fg-muted)]"
    :aria-label="ariaLabel"
  >
    <span
      v-for="item in platformMetas"
      :key="item.id"
      class="plugin-platform-item inline-flex items-center gap-1 whitespace-nowrap"
    >
      <PlatformIcon :platform="item.id" :size="11" class="opacity-85" />
      <span>{{ item.label }}</span>
    </span>
  </div>

  <!-- 详情未知/缺失态：显式标明未知，不误标为全平台 -->
  <span
    v-else-if="variant === 'detail'"
    class="plugin-platforms-unknown text-[12px] font-medium text-[var(--z-fg-muted)]"
  >
    {{ unknownText }}
  </span>
</template>
