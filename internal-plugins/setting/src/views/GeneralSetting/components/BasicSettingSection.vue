<script setup lang="ts">
import {
  ZButton,
  ZDropdown,
  ZIcon,
  ZSettingGroup,
  ZSettingRow,
  ZSwitch,
  ZTooltip,
  type ZDropdownItem
} from '@ui'
import { computed } from 'vue'
import { HotkeyInput, useToast } from '@/components'
import { useGeneralSettingsContext } from '../useGeneralSettings'

const { error, info } = useToast()
const {
  platform,
  defaultHotkey,
  hotkey,
  launchAtLogin,
  showTrayIcon,
  wakeupBlacklist,
  ignoreHotkeysOnFullscreen,
  saveSettings
} = useGeneralSettingsContext()

// 快捷键预设选项（根据平台区分）
const hotkeyPresets = computed(() => {
  if (platform.value === 'win32') {
    return [
      { label: 'Alt + Space', value: 'Alt+Space' },
      { label: 'Ctrl + Space', value: 'Ctrl+Space' }
    ]
  }
  return [
    { label: 'Command + Space', value: 'Command+Space' },
    { label: 'Option + Space', value: 'Option+Space' }
  ]
})

const hotkeyQuickActionItems = computed<ZDropdownItem[]>(() => [
  ...hotkeyPresets.value.map((preset) => ({
    key: `preset:${preset.value}`,
    label: preset.label,
    shortcut: hotkey.value === preset.value ? '当前' : undefined
  })),
  {
    key: 'reset',
    label: '重置为默认',
    shortcut: defaultHotkey.value,
    separatorBefore: true
  }
])

/**
 * 更新全局呼出快捷键并在注册失败时恢复原值。
 *
 * @param newHotkey 新录制的全局快捷键字符串。
 * @returns 快捷键注册与持久化完成后结束的 Promise。
 */
async function handleHotkeyChange(newHotkey: string): Promise<void> {
  const previousHotkey = hotkey.value
  try {
    // 调用主进程更新全局快捷键注册。
    const result = await window.ztools.internal.updateShortcut(newHotkey)
    if (result.success) {
      await saveSettings()
      console.log('新快捷键设置成功:', hotkey.value)
    } else {
      // 设置失败（被占用等），还原为之前的快捷键。
      hotkey.value = previousHotkey
      error(`快捷键设置失败: ${result.error || '未知错误'}`)
    }
  } catch (err: any) {
    hotkey.value = previousHotkey
    console.error('设置快捷键失败:', err)
    error(`设置快捷键失败: ${err.message || '未知错误'}`)
  }
}

/**
 * 应用指定的快捷键预设并在失败时还原。
 *
 * @param preset 要应用的预设快捷键字符串。
 * @returns 预设应用与保存完成后结束的 Promise。
 */
async function applyHotkeyPreset(preset: string): Promise<void> {
  const previousHotkey = hotkey.value
  try {
    const result = await window.ztools.internal.updateShortcut(preset)
    if (result.success) {
      hotkey.value = preset
      await saveSettings()
      console.log('快捷键预设已应用:', preset)
    } else {
      // 注册失败时保持原快捷键不变。
      hotkey.value = previousHotkey
      error(`快捷键设置失败: ${result.error || '未知错误'}`)
    }
  } catch (err: any) {
    hotkey.value = previousHotkey
    console.error('应用快捷键预设失败:', err)
    error(`应用快捷键预设失败: ${err.message || '未知错误'}`)
  }
}

/**
 * 将全局呼出快捷键重置为当前平台默认值。
 *
 * @returns 快捷键重置与保存完成后结束的 Promise。
 */
async function resetHotkey(): Promise<void> {
  try {
    const result = await window.ztools.internal.updateShortcut(defaultHotkey.value)
    if (result.success) {
      hotkey.value = defaultHotkey.value
      await saveSettings()
      console.log('重置快捷键成功:', hotkey.value)
    } else {
      error(`重置快捷键失败: ${result.error || '未知错误'}`)
    }
  } catch (err: any) {
    console.error('重置快捷键失败:', err)
    error(`重置快捷键失败: ${err.message || '未知错误'}`)
  }
}

/**
 * 处理呼出快捷键快捷菜单项选择（应用预设或恢复默认）。
 *
 * @param key 选中的菜单项键值。
 * @returns 快捷键更新和保存完成后结束的 Promise。
 */
async function handleHotkeyQuickActionSelect(key: string): Promise<void> {
  // 重置分支直接恢复当前平台默认快捷键。
  if (key === 'reset') {
    await resetHotkey()
    return
  }
  // 预设分支提取快捷键字符串并立即应用。
  if (key.startsWith('preset:')) {
    await applyHotkeyPreset(key.slice('preset:'.length))
  }
}

/**
 * 同步开机自动启动开关到系统配置，失败时回滚界面状态。
 *
 * @returns 状态提交或回滚完成后结束的 Promise。
 */
async function handleLaunchAtLoginChange(): Promise<void> {
  try {
    await window.ztools.internal.setLaunchAtLogin(launchAtLogin.value)
    console.log('开机启动设置已更新:', launchAtLogin.value)
  } catch (err) {
    console.error('更新开机启动设置失败:', err)
    // 恢复开关原状，避免界面与系统启动项不一致。
    launchAtLogin.value = !launchAtLogin.value
  }
}

/**
 * 保存并同步系统托盘图标的可见状态。
 *
 * @returns 设置保存与主进程同步完成后结束的 Promise。
 */
async function handleTrayIconChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.setTrayIconVisible(showTrayIcon.value)
    console.log('托盘图标显示状态已更新:', showTrayIcon.value)
  } catch (err) {
    console.error('更新托盘图标显示状态失败:', err)
  }
}

/**
 * 捕获当前激活窗口所属应用并加入快捷键唤醒黑名单。
 *
 * @returns 黑名单更新与持久化完成后结束的 Promise。
 */
async function handleAddWakeupBlacklistApp(): Promise<void> {
  try {
    const windowInfo = await window.ztools.internal.getCurrentWindowInfo()
    if (!windowInfo) {
      error('无法获取当前窗口信息')
      return
    }

    // macOS 优先按 bundleId 去重，其他平台按应用名忽略大小写去重。
    const isDuplicate =
      platform.value === 'darwin' && windowInfo.bundleId
        ? wakeupBlacklist.value.some((item) => item.bundleId === windowInfo.bundleId)
        : wakeupBlacklist.value.some(
            (item) => item.app.toLowerCase() === windowInfo.app.toLowerCase()
          )

    if (isDuplicate) {
      info('该应用已在唤醒黑名单中')
      return
    }

    const label = windowInfo.app.replace(/\.(exe|app)$/i, '')
    wakeupBlacklist.value.push({
      app: windowInfo.app,
      bundleId: windowInfo.bundleId,
      label
    })

    await saveSettings()
    await window.ztools.internal.updateWakeupBlacklist(
      wakeupBlacklist.value.map((item) => ({ ...item }))
    )
  } catch (err) {
    console.error('添加唤醒黑名单失败:', err)
  }
}

/**
 * 从快捷键唤醒黑名单中移除指定索引的应用。
 *
 * @param index 要移除的应用在黑名单中的索引。
 * @returns 黑名单更新与持久化完成后结束的 Promise。
 */
async function handleRemoveWakeupBlacklistApp(index: number): Promise<void> {
  try {
    wakeupBlacklist.value.splice(index, 1)
    await saveSettings()
    await window.ztools.internal.updateWakeupBlacklist(
      wakeupBlacklist.value.map((item) => ({ ...item }))
    )
  } catch (err) {
    console.error('移除唤醒黑名单失败:', err)
  }
}

/**
 * 保存并同步全屏模式下忽略热键的开关状态。
 *
 * @returns 设置保存与主进程同步完成后结束的 Promise。
 */
async function handleIgnoreHotkeysOnFullscreenChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.setIgnoreHotkeysOnFullscreen(ignoreHotkeysOnFullscreen.value)
  } catch (err) {
    console.error('更新全屏忽略热键设置失败:', err)
  }
}
</script>

<template>
  <!-- ==================== 基础 ==================== -->
  <ZSettingGroup title="基础">
    <ZSettingRow label="呼出快捷键" description="设置全局快捷键来呼出应用">
      <div class="flex items-center gap-2">
        <HotkeyInput v-model="hotkey" :platform="platform" @change="handleHotkeyChange" />
        <ZTooltip content="快捷设置" wrap-trigger>
          <ZDropdown :items="hotkeyQuickActionItems" @select="handleHotkeyQuickActionSelect">
            <ZButton variant="icon" type="button" aria-label="快捷设置">
              <ZIcon name="settings" :size="15" />
            </ZButton>
          </ZDropdown>
        </ZTooltip>
      </div>
    </ZSettingRow>

    <ZSettingRow label="开机自动启动" description="登录系统时自动启动应用">
      <ZSwitch
        v-model="launchAtLogin"
        aria-label="开机自动启动"
        @change="handleLaunchAtLoginChange"
      />
    </ZSettingRow>

    <ZSettingRow label="显示托盘图标" description="在系统托盘中显示应用图标">
      <ZSwitch v-model="showTrayIcon" aria-label="显示托盘图标" @change="handleTrayIconChange" />
    </ZSettingRow>

    <div class="flex flex-col px-3.5 py-2.5">
      <div class="flex items-center justify-between gap-3.5">
        <div class="min-w-0 flex-1">
          <span class="block text-[13px] font-medium leading-snug text-[var(--z-fg)]">
            唤醒黑名单
          </span>
          <p class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]">
            在指定应用窗口中按快捷键不唤醒主窗口
          </p>
        </div>
        <ZButton size="sm" class="shrink-0" @click="handleAddWakeupBlacklistApp">
          添加当前窗口
        </ZButton>
      </div>
      <div v-if="wakeupBlacklist.length > 0" class="flex flex-wrap items-center gap-1.5 pt-2">
        <span
          v-for="(app, index) in wakeupBlacklist"
          :key="app.app"
          class="inline-flex h-[26px] items-center gap-1.5 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] pr-1.5 pl-2.5 text-[12px] font-medium text-[var(--z-fg)] shadow-[var(--z-control-shadow)] transition-colors duration-150"
        >
          {{ app.label || app.app }}
          <ZButton
            variant="ghost"
            class="!size-[18px] !min-w-0 !rounded-[4px] !p-0 text-[var(--z-fg-secondary)] hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
            :aria-label="`移除 ${app.label || app.app}`"
            @click="handleRemoveWakeupBlacklistApp(index)"
          >
            <ZIcon name="close" :size="12" />
          </ZButton>
        </span>
      </div>
    </div>

    <ZSettingRow
      label="全屏模式下忽略热键"
      description="当全屏应用激活时禁用快捷键（建议游戏时打开）"
    >
      <ZSwitch
        v-model="ignoreHotkeysOnFullscreen"
        aria-label="全屏模式下忽略热键"
        @change="handleIgnoreHotkeysOnFullscreenChange"
      />
    </ZSettingRow>
  </ZSettingGroup>
</template>
