<script setup lang="ts">
import { type Component, type HTMLAttributes } from 'vue'
import { Inbox } from 'lucide-vue-next'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    title?: string
    description?: string
    icon?: Component
    /** 紧凑模式，适合超级面板等小尺寸容器。 */
    compact?: boolean
    /** 是否包裹标准 L1 卡片边框与表面底色。 */
    framed?: boolean
    class?: HTMLAttributes['class']
    titleClass?: HTMLAttributes['class']
  }>(),
  {
    title: '暂无内容',
    icon: () => Inbox,
    compact: false,
    framed: false
  }
)
</script>

<template>
  <div
    :class="
      cn(
        'flex w-full flex-col items-center justify-center text-center select-none',
        compact ? 'px-4 py-6' : 'px-6 py-12',
        framed &&
          'rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]',
        props.class
      )
    "
  >
    <div
      :class="
        cn(
          'inline-flex items-center justify-center rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] text-[var(--z-fg-secondary)] shadow-[var(--z-card-shadow)]',
          compact ? 'mb-2 size-9' : 'mb-3 size-11'
        )
      "
    >
      <component :is="icon" :class="compact ? 'size-4' : 'size-5'" />
    </div>
    <p
      :class="
        cn(
          'm-0 font-medium',
          compact ? 'text-[13px] text-[var(--z-fg-secondary)]' : 'text-[14px] text-[var(--z-fg)]',
          titleClass
        )
      "
    >
      {{ title }}
    </p>
    <p
      v-if="description"
      class="m-0 text-[12px] text-[var(--z-fg-secondary)] mt-1 max-w-[380px] text-balance leading-relaxed"
    >
      {{ description }}
    </p>
    <div v-if="$slots.default" class="mt-4">
      <slot />
    </div>
  </div>
</template>
