<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    title?: string
    description?: string
    columns?: 1 | 2
    class?: HTMLAttributes['class']
  }>(),
  {
    columns: 1
  }
)

// 双列合并玻璃网格：单条目跨两列铺满，左列绘制右中缝，非末行统一绘制底边线（含奇数总数时的右侧末项），确保零双重描边与零 1px 错位。
const TWO_COLUMN_GRID_CLASS =
  'grid grid-cols-2 auto-rows-fr [&>*:only-child]:col-span-2 [&>*:nth-child(odd):not(:only-child)]:border-r [&>*:nth-child(odd):not(:only-child)]:border-solid [&>*:nth-child(odd):not(:only-child)]:border-[var(--z-divider)] [&>*:nth-last-child(n+3)]:border-b [&>*:nth-last-child(n+3)]:border-solid [&>*:nth-last-child(n+3)]:border-[var(--z-divider)] [&>*:nth-child(even):nth-last-child(2)]:border-b [&>*:nth-child(even):nth-last-child(2)]:border-solid [&>*:nth-child(even):nth-last-child(2)]:border-[var(--z-divider)]'
</script>

<template>
  <section :class="cn('flex flex-col gap-2', props.class)">
    <div
      v-if="title || $slots.header || $slots.action"
      class="flex items-end justify-between gap-3 px-1"
    >
      <div class="min-w-0">
        <slot name="header">
          <h3
            v-if="title"
            class="m-0 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
          >
            {{ title }}
          </h3>
          <p
            v-if="description"
            class="m-0 text-[11px] text-[var(--z-fg-muted)] mt-0.5 leading-snug"
          >
            {{ description }}
          </p>
        </slot>
      </div>
      <div v-if="$slots.action" class="shrink-0">
        <slot name="action" />
      </div>
    </div>
    <div
      :class="
        cn(
          'rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)] overflow-hidden',
          props.columns === 2
            ? TWO_COLUMN_GRID_CLASS
            : 'divide-y divide-[var(--z-divider)] [&>*]:border-[var(--z-divider)]'
        )
      "
    >
      <slot />
    </div>
  </section>
</template>
