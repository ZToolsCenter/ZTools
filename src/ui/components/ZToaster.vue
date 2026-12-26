<script setup lang="ts">
import { type HTMLAttributes } from 'vue'
import {
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastRoot,
  ToastTitle,
  ToastViewport
} from 'reka-ui'
import { X } from 'lucide-vue-next'
import { zToasterIconVariants, zToasterVariants, type ZToastType } from '../styles/variants'
import ZIcon from './ZIcon.vue'
import { cn } from '../utils/cn'

export type { ZToastType }

export interface ZToastItem {
  id: string | number
  message: string
  type?: ZToastType
  description?: string
  duration?: number
  open: boolean
}

const props = withDefaults(
  defineProps<{
    /** 当前队列中的通知条目列表。 */
    toasts: ZToastItem[]
    /** 默认自动关闭时长（毫秒）。 */
    duration?: number
    /** 滑动关闭方向，顶部居中布局默认向上滑动关闭。 */
    swipeDirection?: 'up' | 'down' | 'left' | 'right'
    /** 通知区域的无障碍标签。 */
    label?: string
    /** 视口容器附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    duration: 3000,
    swipeDirection: 'up',
    label: '通知'
  }
)

const emit = defineEmits<{
  dismiss: [id: string | number]
}>()

const ICON_NAME_MAP: Record<ZToastType, string> = {
  success: 'check-circle',
  error: 'alert-circle',
  warning: 'alert-triangle',
  info: 'info'
}

/**
 * 解析单条通知对应的语义图标名称。
 *
 * @param type 通知语义类型。
 * @returns ZIcon 可识别的图标名。
 */
function resolveIconName(type?: ZToastType): string {
  // 缺省语义回退至 info 图标。
  return ICON_NAME_MAP[type ?? 'info']
}

/**
 * 换算 Reka UI ToastRoot 所需的自动关闭时长，支持 0 作为常驻通知。
 *
 * @param itemDuration 单条通知传入的持续时长（毫秒）。
 * @returns 传给 ToastRoot 的有效毫秒数。
 */
function resolveDuration(itemDuration?: number): number {
  // 显式传入非正数时按常驻通知处理，避免立即跳过展示。
  const effective = itemDuration ?? props.duration
  return effective <= 0 ? Number.POSITIVE_INFINITY : effective
}

/**
 * 监听 Reka UI ToastRoot 的开闭状态并在关闭时通知外部移除条目。
 *
 * @param id 触发变更的通知唯一标识。
 * @param next 最新展开状态。
 * @returns 无返回值。
 */
function handleOpenChange(id: string | number, next: boolean): void {
  // 仅在由展开转为关闭时通知队列执行退出与清理。
  if (!next) {
    emit('dismiss', id)
  }
}
</script>

<template>
  <!-- 桌面端失焦不暂停倒计时，确保后台状态通知与 E2E 等待按预期自动收起；悬停暂停保持开启 -->
  <ToastProvider
    :label="label"
    :duration="duration"
    :swipe-direction="swipeDirection"
    :disable-window-blur-pause="true"
  >
    <ToastRoot
      v-for="item in toasts"
      :key="item.id"
      :open="item.open"
      :duration="resolveDuration(item.duration)"
      :class="zToasterVariants({ type: item.type ?? 'info' })"
      @update:open="handleOpenChange(item.id, $event)"
    >
      <span :class="zToasterIconVariants({ type: item.type ?? 'info' })">
        <ZIcon :name="resolveIconName(item.type)" :size="13" :stroke-width="2.2" />
      </span>

      <div class="min-w-0 flex-1">
        <ToastTitle class="toast-content block break-words text-[13px] font-medium leading-[1.4]">
          {{ item.message }}
        </ToastTitle>
        <ToastDescription
          v-if="item.description"
          class="mt-0.5 block break-words text-[12px] font-normal leading-[1.4] text-[var(--z-fg-secondary)]"
        >
          {{ item.description }}
        </ToastDescription>
      </div>

      <ToastClose
        class="appearance-none ml-0.5 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[var(--z-fg-muted)] opacity-70 outline-none transition-[opacity,background-color,color,border-color,box-shadow] duration-150 hover:bg-[var(--z-hover)] hover:text-[var(--z-fg)] hover:opacity-100 active:bg-[var(--z-active)] focus-ring:border-[var(--z-accent)] focus-ring:opacity-100 focus-ring:shadow-[0_0_0_2px_var(--z-accent-ring)]"
        aria-label="关闭通知"
      >
        <X class="size-3.5" :stroke-width="2" />
      </ToastClose>
    </ToastRoot>

    <ToastViewport
      :class="
        cn(
          'pointer-events-none fixed top-4 left-1/2 z-[40000] m-0 flex max-w-[calc(100vw-32px)] -translate-x-1/2 list-none flex-col items-center gap-2 p-0 outline-none',
          props.class
        )
      "
    />
  </ToastProvider>
</template>
