<script setup lang="ts">
import {
  ZButton,
  ZIcon,
  ZInput,
  ZNumberInput,
  ZSelect,
  ZSettingGroup,
  ZSettingRow,
  ZSwitch,
  ZTooltip,
  type ZNumberInputInvalidReason
} from '@ui'
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import type { MouseButtonType } from '@/constants'
import { useToast } from '@/components'
import { useGeneralSettingsContext } from '../useGeneralSettings'

const { error, info } = useToast()
const router = useRouter()
const {
  superPanelEnabled,
  superPanelMouseButton,
  superPanelLongPressMs,
  superPanelBlockedApps,
  floatingBallEnabled,
  floatingBallLetter,
  floatingBallDoubleClickCommand,
  updateFloatingBallEnabled,
  saveSettings
} = useGeneralSettingsContext()

const superPanelMouseButtonOptions = [
  { label: '按下鼠标中键', value: 'middle' },
  { label: '长按鼠标中键', value: 'middle-long' },
  { label: '长按鼠标右键', value: 'right-long' },
  { label: '按下鼠标后退键', value: 'back' },
  { label: '长按鼠标后退键', value: 'back-long' },
  { label: '按下鼠标前进键', value: 'forward' },
  { label: '长按鼠标前进键', value: 'forward-long' }
]

// 超级面板触发模式（映射鼠标按键与长按时长为单一选项值）
const superPanelTriggerMode = computed({
  get: () => {
    // 右键特殊处理，若配置为右键则强制显示为长按右键。
    if (superPanelMouseButton.value === 'right') {
      return 'right-long'
    }
    if (superPanelLongPressMs.value > 0) {
      return `${superPanelMouseButton.value}-long`
    }
    return superPanelMouseButton.value
  },
  set: () => {
    // 实际更新逻辑由 handleSuperPanelTriggerModeChange 处理。
  }
})

/**
 * 跳转到提供商管理页的翻译选项卡。
 *
 * @returns 无返回值。
 */
function goToTranslationProviders(): void {
  router.push({ name: 'Providers', query: { tab: 'translation' } })
}

/**
 * 保存并同步超级面板总开关状态。
 *
 * @returns 配置保存与同步完成后结束的 Promise。
 */
async function handleSuperPanelEnabledChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateSuperPanelConfig({
      enabled: superPanelEnabled.value,
      mouseButton: superPanelMouseButton.value,
      longPressMs: superPanelLongPressMs.value
    })
    console.log('超级面板开关已更新:', superPanelEnabled.value)
  } catch (err) {
    console.error('更新超级面板开关失败:', err)
  }
}

/**
 * 切换超级面板鼠标触发模式（短按 / 长按），并同步更新按键与长按响应时间。
 *
 * @param mode 下拉框选中的触发模式键值。
 * @returns 配置保存与同步完成后结束的 Promise。
 */
async function handleSuperPanelTriggerModeChange(mode: string | number): Promise<void> {
  try {
    const triggerMode = String(mode)
    let mouseButton: MouseButtonType
    let longPressMs: number

    if (triggerMode.endsWith('-long')) {
      // 长按模式下将不足 200ms 的旧时长修正为默认 200ms。
      mouseButton = triggerMode.replace('-long', '') as MouseButtonType
      longPressMs =
        superPanelLongPressMs.value && superPanelLongPressMs.value >= 200
          ? superPanelLongPressMs.value
          : 200
    } else {
      // 短按模式将长按响应时间清零。
      mouseButton = triggerMode as MouseButtonType
      longPressMs = 0
    }

    superPanelMouseButton.value = mouseButton
    superPanelLongPressMs.value = longPressMs

    await saveSettings()
    await window.ztools.internal.updateSuperPanelConfig({
      enabled: superPanelEnabled.value,
      mouseButton: superPanelMouseButton.value,
      longPressMs: superPanelLongPressMs.value
    })
    console.log('超级面板触发模式已更新:', triggerMode)
  } catch (err) {
    console.error('更新超级面板触发模式失败:', err)
  }
}

/**
 * 钳制并保存超级面板长按响应时间（200 至 3000 毫秒）。
 *
 * @returns 配置保存与同步完成后结束的 Promise。
 */
async function handleSuperPanelLongPressMsChange(): Promise<void> {
  try {
    // 限制在合理长按触发区间内，避免误触发或无响应。
    if (!superPanelLongPressMs.value || superPanelLongPressMs.value < 200) {
      superPanelLongPressMs.value = 200
    }
    if (superPanelLongPressMs.value > 3000) {
      superPanelLongPressMs.value = 3000
    }
    await saveSettings()
    await window.ztools.internal.updateSuperPanelConfig({
      enabled: superPanelEnabled.value,
      mouseButton: superPanelMouseButton.value,
      longPressMs: superPanelLongPressMs.value
    })
    console.log('超级面板长按响应时间已更新:', superPanelLongPressMs.value)
  } catch (err) {
    console.error('更新超级面板长按响应时间失败:', err)
  }
}

/**
 * 处理超级面板长按响应时间的手动越界或非法输入：
 * 延续重构前钳制到 200 ~ 3000ms 并保存的语义，非整数时保留原值并提示错误。
 *
 * @param _rawValue 用户手动键入的原始数值或 undefined。
 * @param reason ZNumberInput 判定的校验失败原因。
 * @returns 无返回值。
 */
function handleInvalidSuperPanelLongPressMs(
  _rawValue: number | undefined,
  reason: ZNumberInputInvalidReason
): void {
  // 空白或低于 200ms 时回退下限 200ms，高于 3000ms 时回退上限 3000ms，与原实现保持一致。
  if (reason === 'empty' || reason === 'below-min') {
    superPanelLongPressMs.value = 200
    void handleSuperPanelLongPressMsChange()
    return
  }
  if (reason === 'above-max') {
    superPanelLongPressMs.value = 3000
    void handleSuperPanelLongPressMsChange()
    return
  }
  error('请输入 200 到 3000 之间的整数毫秒数')
}

/**
 * 捕获当前窗口所属应用并加入超级面板屏蔽列表。
 *
 * @returns 屏蔽列表更新与持久化完成后结束的 Promise。
 */
async function handleAddBlockedApp(): Promise<void> {
  try {
    console.log('[Setting] handleAddBlockedApp 开始')
    const windowInfo = await window.ztools.internal.getCurrentWindowInfo()
    console.log('[Setting] getCurrentWindowInfo 返回:', JSON.stringify(windowInfo))
    if (!windowInfo) {
      error('无法获取当前窗口信息')
      return
    }

    // 忽略大小写去重，避免重复添加同一应用。
    const exists = superPanelBlockedApps.value.some(
      (item) => item.app.toLowerCase() === windowInfo.app.toLowerCase()
    )
    if (exists) {
      info('该应用已在屏蔽列表中')
      return
    }

    const label = windowInfo.app.replace(/\.(exe|app)$/i, '')
    superPanelBlockedApps.value.push({
      app: windowInfo.app,
      bundleId: windowInfo.bundleId,
      label
    })

    console.log(
      '[Setting] saveSettings 前, blockedApps:',
      JSON.stringify(superPanelBlockedApps.value)
    )
    await saveSettings()
    console.log('[Setting] saveSettings 完成, 开始调用 updateSuperPanelBlockedApps')
    await window.ztools.internal.updateSuperPanelBlockedApps(
      superPanelBlockedApps.value.map((item) => ({ ...item }))
    )
    console.log('[Setting] updateSuperPanelBlockedApps 完成')
  } catch (err) {
    console.error('添加屏蔽应用失败:', err)
  }
}

/**
 * 从超级面板屏蔽列表中移除指定索引的应用。
 *
 * @param index 要移除的应用索引。
 * @returns 屏蔽列表更新与持久化完成后结束的 Promise。
 */
async function handleRemoveBlockedApp(index: number): Promise<void> {
  try {
    superPanelBlockedApps.value.splice(index, 1)
    await saveSettings()
    await window.ztools.internal.updateSuperPanelBlockedApps(
      superPanelBlockedApps.value.map((item) => ({ ...item }))
    )
  } catch (err) {
    console.error('移除屏蔽应用失败:', err)
  }
}

/**
 * 校验并保存悬浮球显示文字，留空时回退默认字母 Z。
 *
 * @returns 文字同步完成后结束的 Promise。
 */
async function handleFloatingBallLetterChange(): Promise<void> {
  try {
    const letter = floatingBallLetter.value.trim() || 'Z'
    floatingBallLetter.value = letter
    await window.ztools.internal.setFloatingBallLetter(letter)
    console.log('悬浮球文字已更新:', letter)
  } catch (err) {
    console.error('更新悬浮球文字失败:', err)
  }
}

/**
 * 保存悬浮球双击目标指令并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleFloatingBallDoubleClickChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateFloatingBallDoubleClickCommand(
      floatingBallDoubleClickCommand.value
    )
    console.log('悬浮球双击目标指令已更新:', floatingBallDoubleClickCommand.value)
  } catch (err) {
    console.error('保存悬浮球双击目标指令失败:', err)
  }
}

/**
 * 清除悬浮球双击目标指令并同步到主渲染进程。
 *
 * @returns 清除与同步完成后结束的 Promise。
 */
async function handleClearFloatingBallDoubleClick(): Promise<void> {
  try {
    floatingBallDoubleClickCommand.value = ''
    await saveSettings()
    await window.ztools.internal.updateFloatingBallDoubleClickCommand('')
    console.log('悬浮球双击目标指令已清除')
  } catch (err) {
    console.error('清除悬浮球双击目标指令失败:', err)
  }
}
</script>

<template>
  <!-- ==================== 超级面板 ==================== -->
  <ZSettingGroup title="超级面板">
    <ZSettingRow label="启用超级面板" description="长按鼠标按键弹出超级面板，快速访问应用和插件">
      <ZSwitch
        v-model="superPanelEnabled"
        aria-label="超级面板"
        @change="handleSuperPanelEnabledChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="superPanelEnabled"
      label="鼠标按键弹出"
      description="选择触发超级面板的鼠标按键"
    >
      <ZSelect
        v-model="superPanelTriggerMode"
        class="w-[180px]"
        :options="superPanelMouseButtonOptions"
        @change="handleSuperPanelTriggerModeChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="superPanelEnabled && superPanelTriggerMode.endsWith('-long')"
      label="长按响应时间"
      description="长按鼠标按键多少毫秒后弹出超级面板"
    >
      <ZNumberInput
        v-model="superPanelLongPressMs"
        :min="200"
        :max="3000"
        :step="1"
        integer
        aria-label="长按响应时间"
        class="w-[120px]"
        placeholder="500"
        @change="handleSuperPanelLongPressMsChange"
        @invalid="handleInvalidSuperPanelLongPressMs"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="superPanelEnabled"
      label="翻译"
      description="翻译能力已迁移至「提供商 → 翻译」，点击前往管理翻译引擎与提供商"
    >
      <ZButton size="sm" @click="goToTranslationProviders">前往翻译</ZButton>
    </ZSettingRow>

    <div v-if="superPanelEnabled" class="flex flex-col px-3.5 py-2.5">
      <div class="flex items-center justify-between gap-3.5">
        <div class="min-w-0 flex-1">
          <span class="block text-[13px] font-medium leading-snug text-[var(--z-fg)]">
            屏蔽弹出
          </span>
          <p class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]">
            在指定应用窗口中不触发超级面板
          </p>
        </div>
        <ZButton size="sm" class="shrink-0" @click="handleAddBlockedApp">添加当前窗口</ZButton>
      </div>
      <div v-if="superPanelBlockedApps.length > 0" class="flex flex-wrap items-center gap-1.5 pt-2">
        <span
          v-for="(app, index) in superPanelBlockedApps"
          :key="app.app"
          class="inline-flex h-[26px] items-center gap-1.5 rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] pr-1.5 pl-2.5 text-[12px] font-medium text-[var(--z-fg)] shadow-[var(--z-control-shadow)] transition-colors duration-150"
        >
          {{ app.label || app.app }}
          <ZButton
            variant="ghost"
            class="!size-[18px] !min-w-0 !rounded-[4px] !p-0 text-[var(--z-fg-secondary)] hover:!bg-[var(--z-danger-soft)] hover:!text-[var(--z-danger)]"
            :aria-label="`移除 ${app.label || app.app}`"
            @click="handleRemoveBlockedApp(index)"
          >
            <ZIcon name="close" :size="12" />
          </ZButton>
        </span>
      </div>
    </div>
  </ZSettingGroup>

  <!-- ==================== 悬浮球 ==================== -->
  <ZSettingGroup title="悬浮球">
    <ZSettingRow
      label="显示悬浮球"
      description="在桌面显示一个置顶悬浮球，点击可快速启动/隐藏主界面，支持拖入文件到悬浮球"
    >
      <ZSwitch
        v-model="floatingBallEnabled"
        aria-label="悬浮球"
        @change="updateFloatingBallEnabled"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="floatingBallEnabled"
      label="悬浮球文字"
      description="自定义悬浮球上显示的文字，默认为 Z"
    >
      <ZInput
        v-model="floatingBallLetter"
        :maxlength="2"
        class="w-[88px]"
        input-class="text-center"
        placeholder="Z"
        @blur="handleFloatingBallLetterChange"
        @keyup.enter="handleFloatingBallLetterChange"
      />
    </ZSettingRow>

    <ZSettingRow
      v-if="floatingBallEnabled"
      label="悬浮球双击目标指令"
      description="配置后双击悬浮球可直接进入对应指令，常用于快速打开 AI 对话等场景"
    >
      <div class="flex items-center gap-2">
        <ZInput
          v-model="floatingBallDoubleClickCommand"
          class="w-[220px]"
          placeholder="例如：AI助手/对话"
          @blur="handleFloatingBallDoubleClickChange"
          @keyup.enter="handleFloatingBallDoubleClickChange"
        />
        <ZTooltip v-if="floatingBallDoubleClickCommand" content="清除">
          <ZButton
            size="icon"
            aria-label="清除悬浮球双击目标指令"
            @click="handleClearFloatingBallDoubleClick"
          >
            <ZIcon name="close" :size="15" />
          </ZButton>
        </ZTooltip>
      </div>
    </ZSettingRow>
  </ZSettingGroup>
</template>
