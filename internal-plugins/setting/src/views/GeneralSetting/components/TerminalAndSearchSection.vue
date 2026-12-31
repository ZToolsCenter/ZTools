<script setup lang="ts">
import { ZButton, ZIcon, ZInput, ZSelect, ZSettingGroup, ZSettingRow, ZSwitch, ZTooltip } from '@ui'
import { computed } from 'vue'
import { DEFAULT_AVATAR, DEFAULT_PLACEHOLDER, type ListQuickLaunchModifier } from '@/constants'
import { useGeneralSettingsContext } from '../useGeneralSettings'

const {
  platform,
  terminal,
  terminalCustomCommand,
  placeholder,
  avatar,
  showSearchPlaceholder,
  showSearchLogo,
  searchMode,
  listQuickLaunchModifier,
  gridRowWrap,
  showRecentInSearch,
  showMatchRecommendation,
  recentRows,
  pinnedRows,
  localAppSearch,
  spaceOpenCommand,
  tabKeyFunction,
  tabTargetCommand,
  saveSettings
} = useGeneralSettingsContext()

const defaultAvatar = DEFAULT_AVATAR
const defaultPlaceholder = DEFAULT_PLACEHOLDER

const recentRowsOptions = [
  { label: '1行', value: 1 },
  { label: '2行', value: 2 },
  { label: '3行', value: 3 },
  { label: '4行', value: 4 }
]

const pinnedRowsOptions = [
  { label: '1行', value: 1 },
  { label: '2行', value: 2 },
  { label: '3行', value: 3 },
  { label: '4行', value: 4 }
]

const searchModeOptions = [
  { label: '聚合模式', value: 'aggregate' },
  { label: '列表模式', value: 'list' }
]

// 列表模式数字快捷启动修饰键选项（macOS 使用系统修饰键命名并提供 Command）
const listQuickLaunchModifierOptions = computed(() => {
  if (platform.value === 'darwin') {
    return [
      { label: '关闭', value: 'off' },
      { label: 'Option', value: 'alt' },
      { label: 'Control', value: 'ctrl' },
      { label: 'Command', value: 'meta' }
    ]
  }
  return [
    { label: '关闭', value: 'off' },
    { label: 'Alt', value: 'alt' },
    { label: 'Ctrl', value: 'ctrl' }
  ]
})

// 非 macOS 平台若读到同步而来的 meta 修饰键，在下拉展示层面回退为关闭避免空白占位。
const displayedListQuickLaunchModifier = computed<ListQuickLaunchModifier>(() =>
  platform.value !== 'darwin' && listQuickLaunchModifier.value === 'meta'
    ? 'off'
    : listQuickLaunchModifier.value
)

const tabKeyFunctionOptions = [
  { label: '切换选中', value: 'navigate' },
  { label: '目标指令', value: 'target-command' }
]

// 终端预设选项（按平台；仅 UI 标签，启动逻辑在主进程 terminalLauncher）
const terminalOptions = computed(() => {
  if (platform.value === 'win32') {
    return [
      { label: '系统默认', value: 'default' },
      { label: 'Windows Terminal', value: 'wt' },
      { label: 'PowerShell', value: 'powershell' },
      { label: 'CMD', value: 'cmd' },
      { label: '自定义', value: 'custom' }
    ]
  }
  if (platform.value === 'linux') {
    return [
      { label: '系统默认', value: 'default' },
      { label: 'GNOME Terminal', value: 'gnome-terminal' },
      { label: 'Konsole', value: 'konsole' },
      { label: 'XTerm', value: 'xterm' },
      { label: '自定义', value: 'custom' }
    ]
  }
  return [
    { label: '系统默认 (Terminal)', value: 'default' },
    { label: 'Ghostty', value: 'ghostty' },
    { label: 'iTerm2', value: 'iterm2' },
    { label: '自定义', value: 'custom' }
  ]
})

const terminalDescription = computed(() => {
  // 按运行平台展示对应文件管理器名称，避免在 Windows / Linux 上出现 macOS 专有文案。
  if (platform.value === 'win32') {
    return '从文件资源管理器唤出「在终端打开」时使用的终端'
  }
  if (platform.value === 'darwin') {
    return '从 Finder 唤出「在终端打开」时使用的终端'
  }
  return '从文件管理器唤出「在终端打开」时使用的终端'
})

/**
 * 校验并保存搜索框占位提示文字，留空时自动回退默认值。
 *
 * @returns 设置保存与主渲染进程更新完成后结束的 Promise。
 */
async function handlePlaceholderChange(): Promise<void> {
  try {
    // 空白内容回退为默认提示文案，避免搜索框缺少引导。
    if (!placeholder.value.trim()) {
      placeholder.value = defaultPlaceholder
    }
    await saveSettings()
    await window.ztools.internal.updatePlaceholder(placeholder.value)
    console.log('搜索框提示文字已更新:', placeholder.value)
  } catch (err) {
    console.error('保存搜索框提示文字失败:', err)
  }
}

/**
 * 将搜索框占位提示文字恢复为默认值并通知主渲染进程。
 *
 * @returns 重置与同步完成后结束的 Promise。
 */
async function handleResetPlaceholder(): Promise<void> {
  try {
    placeholder.value = defaultPlaceholder
    await saveSettings()
    await window.ztools.internal.updatePlaceholder(placeholder.value)
    console.log('搜索框提示文字已重置')
  } catch (err) {
    console.error('重置搜索框提示文字失败:', err)
  }
}

/**
 * 打开本地图片选择器以更新搜索框头像。
 *
 * @returns 头像选择、保存与同步完成后结束的 Promise。
 */
async function handleSelectAvatar(): Promise<void> {
  try {
    const result = await window.ztools.internal.selectAvatar()
    if (result.success && result.path) {
      avatar.value = result.path
      await saveSettings()
      await window.ztools.internal.updateAvatar(avatar.value)
      console.log('头像已更新:', avatar.value)
    } else if (result.error) {
      console.error('选择头像失败:', result.error)
    }
  } catch (err) {
    console.error('选择头像失败:', err)
  }
}

/**
 * 将搜索框头像恢复为默认图标并通知主渲染进程。
 *
 * @returns 头像重置与同步完成后结束的 Promise。
 */
async function handleResetAvatar(): Promise<void> {
  try {
    avatar.value = defaultAvatar
    await saveSettings()
    await window.ztools.internal.updateAvatar(avatar.value)
    console.log('头像已重置')
  } catch (err) {
    console.error('重置头像失败:', err)
  }
}

/**
 * 保存搜索框显示模式并同步到主渲染进程。
 *
 * @returns 模式保存与同步完成后结束的 Promise。
 */
async function handleSearchModeChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateSearchMode(searchMode.value)
    console.log('搜索框模式已更新:', searchMode.value)
  } catch (err) {
    console.error('保存搜索框模式配置失败:', err)
  }
}

/**
 * 持久化并向主渲染进程同步四项搜索偏好（右侧 Logo、输入提示文案、列表数字快启修饰键与聚合网格同行循环）。
 *
 * @returns 设置保存与主渲染进程同步完成后结束的 Promise。
 */
async function handleSearchPreferencesChange(): Promise<void> {
  try {
    // 先确认数据库写入成功，避免落库失败时向主窗口同步未持久化状态。
    const saved = await saveSettings()
    if (!saved) return
    // 将完整搜索偏好快照同步给宿主主窗口。
    await window.ztools.internal.updateSearchPreferences({
      listQuickLaunchModifier: listQuickLaunchModifier.value,
      gridRowWrap: gridRowWrap.value,
      showSearchLogo: showSearchLogo.value,
      showSearchPlaceholder: showSearchPlaceholder.value
    })
    console.log('搜索偏好配置已更新:', {
      listQuickLaunchModifier: listQuickLaunchModifier.value,
      gridRowWrap: gridRowWrap.value,
      showSearchLogo: showSearchLogo.value,
      showSearchPlaceholder: showSearchPlaceholder.value
    })
  } catch (err) {
    console.error('保存搜索偏好配置失败:', err)
  }
}

/**
 * 校验并更新列表模式数字快捷启动修饰键，然后持久化并同步搜索偏好。
 *
 * @param value 下拉选择器提交的修饰键值。
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleListQuickLaunchModifierChange(value: string | number): Promise<void> {
  // 仅接受契约定义的修饰键枚举，过滤无效事件值。
  if (value !== 'off' && value !== 'alt' && value !== 'ctrl' && value !== 'meta') {
    return
  }
  listQuickLaunchModifier.value = value
  await handleSearchPreferencesChange()
}

/**
 * 保存「搜索框显示最近使用」开关并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleShowRecentInSearchChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateShowRecentInSearch(showRecentInSearch.value)
    console.log('显示最近使用配置已更新:', showRecentInSearch.value)
  } catch (err) {
    console.error('保存显示最近使用配置失败:', err)
  }
}

/**
 * 保存「匹配推荐」开关并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleShowMatchRecommendationChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateMatchRecommendation(showMatchRecommendation.value)
    console.log('匹配推荐配置已更新:', showMatchRecommendation.value)
  } catch (err) {
    console.error('保存匹配推荐配置失败:', err)
  }
}

/**
 * 保存最近使用显示行数并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleRecentRowsChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateRecentRows(recentRows.value)
    console.log('最近使用行数已更新:', recentRows.value)
  } catch (err) {
    console.error('保存最近使用行数配置失败:', err)
  }
}

/**
 * 保存固定栏显示行数并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handlePinnedRowsChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updatePinnedRows(pinnedRows.value)
    console.log('固定栏行数已更新:', pinnedRows.value)
  } catch (err) {
    console.error('保存固定栏行数配置失败:', err)
  }
}

/**
 * 保存本地应用搜索开关并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleLocalAppSearchChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateLocalAppSearch(localAppSearch.value)
    console.log('本地应用搜索配置已更新:', localAppSearch.value)
  } catch (err) {
    console.error('保存本地应用搜索配置失败:', err)
  }
}

/**
 * 保存空格打开指令开关并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleSpaceOpenCommandChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateSpaceOpenCommand(spaceOpenCommand.value)
    console.log('空格打开指令已更新:', spaceOpenCommand.value)
  } catch (err) {
    console.error('保存空格打开指令失败:', err)
  }
}

/**
 * 保存 Tab 键行为模式并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleTabKeyFunctionChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateTabKeyFunction(tabKeyFunction.value)
    console.log('Tab 键功能已更新:', tabKeyFunction.value)
  } catch (err) {
    console.error('保存 Tab 键功能失败:', err)
  }
}

/**
 * 保存 Tab 键目标指令并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleTabTargetChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateTabTarget(tabTargetCommand.value)
    console.log('Tab 键目标指令已更新:', tabTargetCommand.value)
  } catch (err) {
    console.error('保存 Tab 键目标指令失败:', err)
  }
}

/**
 * 清空 Tab 键目标指令并同步到主渲染进程。
 *
 * @returns 清除与同步完成后结束的 Promise。
 */
async function handleClearTabTarget(): Promise<void> {
  try {
    tabTargetCommand.value = ''
    await saveSettings()
    await window.ztools.internal.updateTabTarget('')
    console.log('Tab 键目标指令已清除')
  } catch (err) {
    console.error('清除 Tab 键目标指令失败:', err)
  }
}

/**
 * 应用指定的 Tab 键目标指令预设并持久化。
 *
 * @param preset 要填充的预设指令路径。
 * @returns 预设保存与同步完成后结束的 Promise。
 */
async function applyTabTargetPreset(preset: string): Promise<void> {
  try {
    tabTargetCommand.value = preset
    await saveSettings()
    await window.ztools.internal.updateTabTarget(preset)
    console.log('Tab 键目标指令预设已应用:', preset)
  } catch (err) {
    console.error('应用 Tab 键目标指令预设失败:', err)
  }
}
</script>

<template>
  <!-- ==================== 终端打开 ==================== -->
  <ZSettingGroup title="终端打开">
    <ZSettingRow label="打开终端应用" :description="terminalDescription">
      <ZSelect
        v-model="terminal"
        class="w-[180px]"
        :options="terminalOptions"
        @change="saveSettings"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="terminal === 'custom'"
      label="自定义命令"
      description="用 {path} 代表目标目录，如 ghostty --working-directory={path}"
    >
      <ZInput
        v-model="terminalCustomCommand"
        class="w-[220px]"
        placeholder="alacritty --working-directory={path}"
        @blur="saveSettings"
        @keyup.enter="saveSettings"
      />
    </ZSettingRow>
  </ZSettingGroup>

  <!-- ==================== 搜索 ==================== -->
  <ZSettingGroup title="搜索">
    <ZSettingRow
      label="显示输入提示文字"
      description="仅作用于主搜索页，关闭后隐藏空白输入框中的提示文案"
    >
      <ZSwitch
        v-model="showSearchPlaceholder"
        aria-label="显示输入提示文字"
        @change="handleSearchPreferencesChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="showSearchPlaceholder"
      label="搜索框提示文字"
      description="自定义搜索框的占位提示文字"
    >
      <div class="flex items-center gap-2">
        <ZInput
          v-model="placeholder"
          class="w-[220px]"
          placeholder="输入提示文字"
          @blur="handlePlaceholderChange"
          @keyup.enter="handlePlaceholderChange"
        />
        <ZTooltip v-if="placeholder !== defaultPlaceholder" content="重置">
          <ZButton size="icon" aria-label="重置搜索框提示文字" @click="handleResetPlaceholder">
            <ZIcon name="refresh" :size="15" />
          </ZButton>
        </ZTooltip>
      </div>
    </ZSettingRow>

    <ZSettingRow
      label="显示搜索框右侧 Logo"
      description="仅作用于主搜索页，关闭后隐藏头像并收起右侧空位；插件页保留图标与菜单"
    >
      <ZSwitch
        v-model="showSearchLogo"
        aria-label="显示搜索框右侧 Logo"
        @change="handleSearchPreferencesChange"
      />
    </ZSettingRow>

    <ZSettingRow v-if="showSearchLogo" label="搜索框头像" description="自定义搜索框右侧显示的头像">
      <div class="flex items-center gap-2.5">
        <img
          v-if="avatar"
          :src="avatar"
          :class="[
            'size-[34px] rounded-full border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] object-cover shadow-[var(--z-control-shadow)]',
            { 'default-avatar': avatar === defaultAvatar }
          ]"
          alt="头像预览"
          draggable="false"
        />
        <ZButton size="sm" @click="handleSelectAvatar">选择图片</ZButton>
        <ZTooltip v-if="avatar !== defaultAvatar" content="重置">
          <ZButton size="icon" aria-label="重置头像" @click="handleResetAvatar">
            <ZIcon name="refresh" :size="15" />
          </ZButton>
        </ZTooltip>
      </div>
    </ZSettingRow>

    <ZSettingRow label="搜索框模式" description="选择搜索框的显示模式">
      <ZSelect
        v-model="searchMode"
        class="w-[156px]"
        :options="searchModeOptions"
        @change="handleSearchModeChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="searchMode === 'list'"
      label="列表数字快捷启动"
      description="按住修饰键时在列表前 9 项图标上显示 1-9，配合数字键快速启动"
    >
      <ZSelect
        :model-value="displayedListQuickLaunchModifier"
        class="w-[156px]"
        :options="listQuickLaunchModifierOptions"
        aria-label="列表数字快捷启动"
        @change="handleListQuickLaunchModifierChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="searchMode === 'aggregate'"
      label="网格同行左右循环"
      description="聚合模式下按左右方向键到达行首或行尾时，在同一行内循环切换"
    >
      <ZSwitch
        v-model="gridRowWrap"
        aria-label="网格同行左右循环"
        @change="handleSearchPreferencesChange"
      />
    </ZSettingRow>

    <ZSettingRow label="搜索框显示最近使用" description="开启后搜索框将显示最近使用的应用">
      <ZSwitch
        v-model="showRecentInSearch"
        aria-label="搜索框显示最近使用"
        @change="handleShowRecentInSearchChange"
      />
    </ZSettingRow>

    <ZSettingRow
      label="匹配推荐"
      description="开启后显示匹配推荐分组(建议不要关闭否则带 over 匹配无法正常运行)"
    >
      <ZSwitch
        v-model="showMatchRecommendation"
        aria-label="匹配推荐"
        @change="handleShowMatchRecommendationChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="showRecentInSearch && searchMode === 'aggregate'"
      label="最近使用显示行数"
      description="设置最近使用列表显示的行数（每行9个）"
    >
      <ZSelect
        v-model="recentRows"
        class="w-[156px]"
        :options="recentRowsOptions"
        @change="handleRecentRowsChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="searchMode === 'aggregate'"
      label="固定栏显示行数"
      description="设置已固定应用列表显示的行数（每行9个）"
    >
      <ZSelect
        v-model="pinnedRows"
        class="w-[156px]"
        :options="pinnedRowsOptions"
        @change="handlePinnedRowsChange"
      />
    </ZSettingRow>

    <ZSettingRow label="本地应用搜索" description="开启后搜索结果将包含本地安装的应用">
      <ZSwitch
        v-model="localAppSearch"
        aria-label="本地应用搜索"
        @change="handleLocalAppSearchChange"
      />
    </ZSettingRow>

    <ZSettingRow label="空格打开指令" description="搜索框为空时按空格键打开选中的指令">
      <ZSwitch
        v-model="spaceOpenCommand"
        aria-label="空格键打开指令"
        @change="handleSpaceOpenCommandChange"
      />
    </ZSettingRow>

    <ZSettingRow label="Tab 功能" description="设置 Tab 键用于切换选中项，或直接进入指定指令">
      <ZSelect
        v-model="tabKeyFunction"
        class="w-[156px]"
        :options="tabKeyFunctionOptions"
        @change="handleTabKeyFunctionChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="tabKeyFunction === 'target-command'"
      label="Tab 键目标指令"
      description="配置后在搜索框输入文字按 Tab 键可直接进入对应指令，常用于快速打开 AI 对话等场景"
      class="items-start"
    >
      <div class="flex flex-col items-end gap-2">
        <div class="flex items-center gap-2">
          <ZInput
            v-model="tabTargetCommand"
            class="w-[220px]"
            placeholder="例如：AI助手/对话"
            @blur="handleTabTargetChange"
            @keyup.enter="handleTabTargetChange"
          />
          <ZTooltip v-if="tabTargetCommand" content="清除">
            <ZButton size="icon" aria-label="清除 Tab 键目标指令" @click="handleClearTabTarget">
              <ZIcon name="close" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
        <div class="flex gap-1.5">
          <ZButton
            size="xs"
            :active="tabTargetCommand === 'AI助手/AI对话'"
            @click="applyTabTargetPreset('AI助手/AI对话')"
          >
            AI提问
          </ZButton>
        </div>
      </div>
    </ZSettingRow>
  </ZSettingGroup>
</template>
