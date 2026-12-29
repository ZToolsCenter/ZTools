<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { zIconBoxVariants, type ZIconBoxSize, type ZIconBoxTone } from '../styles/variants'
import { cn } from '../utils/cn'

export type { ZIconBoxSize, ZIconBoxTone }

const props = withDefaults(
  defineProps<{
    /** 图标容器尺寸档位（28 / 32 / 36 / 40px）。 */
    size?: ZIconBoxSize
    /** 图标容器表面色调。 */
    tone?: ZIconBoxTone
    /** 是否贴边裁切内部图像（用于插件图标等全幅图片）。 */
    flush?: boolean
    /** 容器附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    size: 'md',
    tone: 'default',
    flush: false
  }
)
</script>

<template>
  <div :class="cn(zIconBoxVariants({ size, tone, flush }), props.class)">
    <slot />
  </div>
</template>
