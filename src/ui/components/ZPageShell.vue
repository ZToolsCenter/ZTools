<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

export type ZPageMaxWidth = 'md' | 'lg' | 'xl' | 'full'

const props = withDefaults(
  defineProps<{
    /** 页面主标题 */
    title?: string
    /** 页面副标题说明 */
    description?: string
    /** 内容最大宽度档位 */
    maxWidth?: ZPageMaxWidth
    /** 滚动容器附加类名 */
    class?: HTMLAttributes['class']
    /** 内容容器附加类名 */
    contentClass?: HTMLAttributes['class']
  }>(),
  {
    maxWidth: 'lg'
  }
)

const MAX_WIDTH_CLASSES: Record<ZPageMaxWidth, string> = {
  md: 'max-w-[780px]',
  lg: 'max-w-[840px]',
  xl: 'max-w-[980px]',
  full: 'max-w-none'
}
</script>

<template>
  <!-- 保持 .content-panel 透明透传，确保亚克力/Vibrancy 材质与 E2E 断言一致。 -->
  <div
    :class="
      cn(
        'content-panel h-full overflow-x-hidden overflow-y-auto bg-[var(--bg-color)] px-5 py-4',
        props.class
      )
    "
  >
    <div
      :class="
        cn(
          'mx-auto flex min-h-full w-full flex-col gap-4',
          MAX_WIDTH_CLASSES[maxWidth],
          contentClass
        )
      "
    >
      <header
        v-if="title || description || $slots.header || $slots.actions"
        class="flex flex-wrap items-start justify-between gap-3 px-0.5"
      >
        <div class="min-w-0 flex-1">
          <slot name="header">
            <h2
              v-if="title"
              class="m-0 text-[17px] leading-snug font-semibold tracking-[-0.015em] text-[var(--z-fg)]"
            >
              {{ title }}
            </h2>
            <p
              v-if="description"
              class="mt-0.5 mb-0 text-[12px] leading-snug text-[var(--z-fg-secondary)]"
            >
              {{ description }}
            </p>
          </slot>
        </div>
        <div v-if="$slots.actions" class="flex shrink-0 flex-wrap items-center gap-2">
          <slot name="actions" />
        </div>
      </header>

      <div v-if="$slots.toolbar" class="flex flex-wrap items-center justify-between gap-2.5">
        <slot name="toolbar" />
      </div>

      <slot />
    </div>
  </div>
</template>
