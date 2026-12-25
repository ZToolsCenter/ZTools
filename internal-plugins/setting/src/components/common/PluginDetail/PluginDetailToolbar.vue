<script setup lang="ts">
import { ZButton, ZDropdown, ZIcon, ZTooltip, type ZDropdownItem } from '@ui'
import { computed, ref } from 'vue'

const props = defineProps<{
  isRunning?: boolean
  isDevelopment?: boolean
  installed?: boolean
  // 已安装插件特有
  isPinned?: boolean
  isDisabled?: boolean
  showPinButton?: boolean
  showDisableToggle?: boolean
  showMarketButton?: boolean
  // 设置
  isAutoKill: boolean
  isAutoDetach: boolean
  isAutoStart: boolean
  isMainPushEnabled: boolean
  showMainPushToggle?: boolean
}>()

const emit = defineEmits<{
  (e: 'open'): void
  (e: 'kill'): void
  (e: 'open-folder'): void
  (e: 'open-market'): void
  (e: 'uninstall'): void
  (e: 'toggle-pin'): void
  (e: 'toggle-disabled', disabled: boolean): void
  (e: 'toggle-auto-kill'): void
  (e: 'toggle-auto-detach'): void
  (e: 'toggle-auto-start'): void
  (e: 'toggle-main-push-enabled'): void
}>()

const settingsMenuOpen = ref(false)
const settingsMenuItems = computed<ZDropdownItem[]>(() => {
  const items: ZDropdownItem[] = []
  // 仅为当前插件提供它支持的可选设置。
  if (props.showDisableToggle) {
    items.push({ key: 'enabled', label: '启用插件', type: 'checkbox', checked: !props.isDisabled })
  }
  if (props.showMainPushToggle) {
    items.push({
      key: 'main-push',
      label: '搜索栏推送',
      type: 'checkbox',
      checked: props.isMainPushEnabled
    })
  }
  items.push(
    { key: 'auto-kill', label: '退出即结束', type: 'checkbox', checked: props.isAutoKill },
    { key: 'auto-detach', label: '自动分离窗口', type: 'checkbox', checked: props.isAutoDetach },
    { key: 'auto-start', label: '跟随启动', type: 'checkbox', checked: props.isAutoStart }
  )
  return items
})

/**
 * 将菜单选择转发为对应的插件设置事件。
 * @param key 被选中的设置项键。
 * @returns 无返回值。
 */
function handleSettingsMenuSelect(key: string): void {
  // 父组件继续以禁用语义接收启用设置的目标状态。
  switch (key) {
    case 'enabled':
      emit('toggle-disabled', !props.isDisabled)
      break
    case 'main-push':
      emit('toggle-main-push-enabled')
      break
    case 'auto-kill':
      emit('toggle-auto-kill')
      break
    case 'auto-detach':
      emit('toggle-auto-detach')
      break
    case 'auto-start':
      emit('toggle-auto-start')
      break
  }
}
</script>

<template>
  <template v-if="installed">
    <ZTooltip
      :content="isDisabled ? '插件已禁用' : '打开'"
      side="bottom"
      :wrap-trigger="isDisabled"
    >
      <ZButton
        variant="icon"
        class="ml-0.5"
        aria-label="打开"
        :disabled="isDisabled"
        @click="emit('open')"
      >
        <ZIcon name="play" :size="15" />
      </ZButton>
    </ZTooltip>
    <ZTooltip v-if="isRunning" content="终止运行" side="bottom">
      <ZButton
        variant="icon"
        class="ml-0.5 !text-[var(--z-warning)] hover:enabled:!bg-[var(--z-warning-soft)]"
        aria-label="终止运行"
        @click="emit('kill')"
      >
        <ZIcon name="stop" :size="15" />
      </ZButton>
    </ZTooltip>
    <ZTooltip content="打开插件目录" side="bottom">
      <ZButton variant="icon" class="ml-0.5" aria-label="打开插件目录" @click="emit('open-folder')">
        <ZIcon name="folder" :size="15" />
      </ZButton>
    </ZTooltip>
    <ZTooltip v-if="showMarketButton" content="查看市场详情" side="bottom">
      <ZButton variant="icon" class="ml-0.5" aria-label="查看市场详情" @click="emit('open-market')">
        <ZIcon name="store" :size="15" />
      </ZButton>
    </ZTooltip>
    <ZTooltip content="卸载" side="bottom">
      <ZButton
        variant="icon"
        class="ml-0.5 hover:enabled:!bg-[var(--z-danger-soft)] hover:enabled:!text-[var(--z-danger)]"
        aria-label="卸载"
        @click="emit('uninstall')"
      >
        <ZIcon name="trash" :size="15" />
      </ZButton>
    </ZTooltip>
    <ZTooltip v-if="showPinButton" :content="isPinned ? '取消置顶' : '置顶'" side="bottom">
      <ZButton
        variant="icon"
        class="ml-0.5"
        :class="
          isPinned &&
          '!bg-[var(--z-selection-bg)] !text-[var(--z-accent)] hover:!bg-[var(--z-selection-bg)]'
        "
        :aria-label="isPinned ? '取消置顶' : '置顶'"
        @click="emit('toggle-pin')"
      >
        <ZIcon name="pin" :size="15" :stroke-width="2" />
      </ZButton>
    </ZTooltip>
    <ZTooltip content="插件设置" side="bottom" wrap-trigger>
      <ZDropdown
        :items="settingsMenuItems"
        align="end"
        :side-offset="6"
        @select="handleSettingsMenuSelect"
        @update:open="settingsMenuOpen = $event"
      >
        <ZButton
          variant="icon"
          class="ml-0.5"
          :class="settingsMenuOpen && '!bg-[var(--z-control-hover)] !text-[var(--z-fg)]'"
          aria-label="插件设置"
        >
          <ZIcon name="settings" :size="15" />
        </ZButton>
      </ZDropdown>
    </ZTooltip>
  </template>
</template>
