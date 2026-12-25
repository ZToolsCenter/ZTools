<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from 'reka-ui'
import { cn } from '../utils/cn'

const props = withDefaults(
  defineProps<{
    /** 受控展开状态；省略时由组件内部自行维护。 */
    open?: boolean
    /** 非受控模式下的默认展开状态。 */
    defaultOpen?: boolean
    /** 禁用展开与收起交互。 */
    disabled?: boolean
    /** 收起时是否卸载内容 DOM。 */
    unmountOnHide?: boolean
    /** 触发器位置：位于折叠内容上方或下方。 */
    triggerPosition?: 'top' | 'bottom'
    /** 根容器附加样式类。 */
    class?: HTMLAttributes['class']
    /** 折叠内容容器附加样式类。 */
    contentClass?: HTMLAttributes['class']
  }>(),
  {
    open: undefined,
    defaultOpen: false,
    disabled: false,
    unmountOnHide: false,
    triggerPosition: 'top'
  }
)

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

/**
 * 向上同步折叠面板的开闭状态。
 *
 * @param next 最新展开状态。
 * @returns 无返回值。
 */
function handleOpenChange(next: boolean): void {
  // 支持外部以 v-model:open 或受控模式接管展开逻辑。
  emit('update:open', next)
}
</script>

<template>
  <CollapsibleRoot
    v-slot="{ open: isOpen }"
    :open="open"
    :default-open="defaultOpen"
    :disabled="disabled"
    :unmount-on-hide="unmountOnHide"
    :class="cn('w-full', props.class)"
    @update:open="handleOpenChange"
  >
    <template v-if="triggerPosition === 'top' && $slots.trigger">
      <div v-if="$slots['trigger-aside']" class="relative flex items-center">
        <CollapsibleTrigger as-child>
          <slot name="trigger" :open="isOpen" />
        </CollapsibleTrigger>
        <div class="absolute top-1/2 right-3.5 flex -translate-y-1/2 items-center">
          <slot name="trigger-aside" :open="isOpen" />
        </div>
      </div>
      <CollapsibleTrigger v-else as-child>
        <slot name="trigger" :open="isOpen" />
      </CollapsibleTrigger>
    </template>

    <CollapsibleContent
      :class="
        cn(
          'overflow-hidden data-[state=open]:animate-[z-collapsible-down_200ms_cubic-bezier(0.22,1,0.36,1)] data-[state=closed]:animate-[z-collapsible-up_160ms_ease-in] motion-reduce:animate-none',
          contentClass
        )
      "
    >
      <slot :open="isOpen" />
    </CollapsibleContent>

    <CollapsibleTrigger v-if="triggerPosition === 'bottom' && $slots.trigger" as-child>
      <slot name="trigger" :open="isOpen" />
    </CollapsibleTrigger>
  </CollapsibleRoot>
</template>
