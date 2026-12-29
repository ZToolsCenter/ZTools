<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { zNavItemVariants } from '../styles/variants'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    /** 是否处于当前激活态（展示中性玻璃底与左侧 3×14px 主题色竖条）。 */
    active?: boolean
    /** 透传给原生按钮的无障碍当前项标识。 */
    ariaCurrent?: 'page' | 'true' | undefined
    /** 是否禁用导航项交互。 */
    disabled?: boolean
    /** 根按钮附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    active: false,
    ariaCurrent: undefined,
    disabled: false
  }
)
</script>

<template>
  <button
    type="button"
    :disabled="disabled"
    :aria-current="ariaCurrent"
    :data-active="active ? '' : undefined"
    :class="cn(zNavItemVariants({ active }), props.class)"
  >
    <span
      v-if="$slots.leading"
      :class="
        cn(
          'inline-flex shrink-0 items-center justify-center transition-colors duration-150 ease-out motion-reduce:transition-none',
          active
            ? 'text-[var(--z-accent)]'
            : 'text-[var(--z-fg-secondary)] group-hover:text-[var(--z-fg)]'
        )
      "
    >
      <slot name="leading" />
    </span>

    <span class="min-w-0 flex-1 truncate">
      <slot />
    </span>

    <span v-if="$slots.trailing" class="inline-flex shrink-0 items-center">
      <slot name="trailing" />
    </span>
  </button>
</template>
