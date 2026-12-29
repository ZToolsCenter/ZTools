<script setup lang="ts">
import {
  ZButton,
  ZIcon,
  ZNumberInput,
  ZSelect,
  ZSettingGroup,
  ZSettingRow,
  ZSwitch,
  ZTooltip,
  type ZNumberInputInvalidReason
} from '@ui'
import { computed, watch } from 'vue'
import { useToast } from '@/components'
import { MAX_PLUGIN_CLOSE_DELAY_MS, PLUGIN_CLOSE_DELAY_UNIT_MS } from '@shared/pluginCloseDelay'
import { useGeneralSettingsContext } from '../useGeneralSettings'

const { error } = useToast()
const {
  settingsLoaded,
  autoPaste,
  mainWindowSleepEnabled,
  mainWindowSleepSeconds,
  autoClear,
  hideMainWindowOnPluginEsc,
  autoBackToSearch,
  pluginCloseDelay,
  windowPositionStrategy,
  windowDefaultHeight,
  clipboardRetentionDays,
  saveSettings
} = useGeneralSettingsContext()

// 记录最近一次确认落库的剪贴板保留天数，并在并发保存时串行执行，避免失败值污染运行时或其他设置保存。
let confirmedClipboardRetentionDays = clipboardRetentionDays.value
let pendingClipboardRetentionSaves = 0
let clipboardRetentionSaveChain: Promise<void> = Promise.resolve()

watch(
  settingsLoaded,
  (isLoaded) => {
    if (isLoaded && pendingClipboardRetentionSaves === 0) {
      confirmedClipboardRetentionDays = clipboardRetentionDays.value
    }
  },
  { immediate: true }
)

const autoPasteOptions = [
  { label: '关闭', value: 'off' },
  { label: '1秒内', value: '1s' },
  { label: '3秒内', value: '3s' },
  { label: '5秒内', value: '5s' },
  { label: '10秒内', value: '10s' }
]

const autoClearOptions = [
  { label: '立即', value: 'immediately' },
  { label: '1分钟', value: '1m' },
  { label: '2分钟', value: '2m' },
  { label: '3分钟', value: '3m' },
  { label: '5分钟', value: '5m' },
  { label: '10分钟', value: '10m' },
  { label: '从不', value: 'never' }
]

const autoBackToSearchOptions = [
  { label: '立即', value: 'immediately' },
  { label: '30秒', value: '30s' },
  { label: '1分钟', value: '1m' },
  { label: '3分钟', value: '3m' },
  { label: '5分钟', value: '5m' },
  { label: '10分钟', value: '10m' },
  { label: '从不', value: 'never' }
]

const windowPositionStrategyOptions = [
  { label: '记住上次位置', value: 'remember' },
  { label: '鼠标屏居中', value: 'cursor' },
  { label: '主屏居中', value: 'primary' },
  { label: '上次活动屏居中', value: 'lastActive' }
]

const pluginCloseDelayUnitOptions = [
  { value: 'seconds', label: '秒' },
  { value: 'minutes', label: '分钟' }
]

const availableAutoBackToSearchOptions = computed(() =>
  hideMainWindowOnPluginEsc.value
    ? autoBackToSearchOptions.filter((option) => option.value === 'immediately')
    : autoBackToSearchOptions
)

const pluginCloseDelayMax = computed(() =>
  Math.floor(MAX_PLUGIN_CLOSE_DELAY_MS / PLUGIN_CLOSE_DELAY_UNIT_MS[pluginCloseDelay.value.unit])
)

/**
 * 保存自动粘贴时间窗口并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleAutoPasteChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateAutoPaste(autoPaste.value)
    console.log('自动粘贴配置已更新:', autoPaste.value)
  } catch (err) {
    console.error('保存自动粘贴配置失败:', err)
  }
}

/**
 * 校验并保存用户提交的主窗口节省模式回收延时。
 *
 * @param nextSeconds 数值输入框提交的秒数。
 * @returns 保存完成后结束的 Promise。
 */
async function changeMainWindowSleepSeconds(nextSeconds: number): Promise<void> {
  // 保留上一次有效值，避免空输入、零或小数触发立即销毁。
  if (!Number.isSafeInteger(nextSeconds) || nextSeconds < 1) {
    error('请输入大于 0 的整数秒数')
    return
  }
  mainWindowSleepSeconds.value = nextSeconds
  await saveSettings()
}

/**
 * 回收延时被清空回滚时给出错误提示。
 *
 * @returns 无返回值。
 */
function handleInvalidMainWindowSleepSeconds(): void {
  // 保持与原输入校验一致的错误反馈文案。
  error('请输入大于 0 的整数秒数')
}

/**
 * 保存自动清空搜索框延时并同步到主渲染进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleAutoClearChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateAutoClear(autoClear.value)
    console.log('自动清空配置已更新:', autoClear.value)
  } catch (err) {
    console.error('保存自动清空配置失败:', err)
  }
}

/**
 * 保存插件内 ESC 行为，并在启用时同步锁定立即返回搜索。
 *
 * @returns 设置保存和运行时更新完成后结束的 Promise。
 */
async function handleHideMainWindowOnPluginEscChange(): Promise<void> {
  try {
    // 先收敛关联配置，再一次性持久化，避免两个字段短暂不一致。
    if (hideMainWindowOnPluginEsc.value) {
      autoBackToSearch.value = 'immediately'
    }
    await saveSettings()
    const result = await window.ztools.internal.updateHideMainWindowOnPluginEsc(
      hideMainWindowOnPluginEsc.value
    )
    if (!result.success) {
      throw new Error(result.error || '插件 ESC 行为更新失败')
    }
  } catch (err) {
    console.error('保存插件 ESC 行为失败:', err)
  }
}

/**
 * 保存自动返回搜索配置；插件 ESC 直接隐藏启用时强制保持立即返回。
 *
 * @returns 设置保存和运行时更新完成后结束的 Promise。
 */
async function handleAutoBackToSearchChange(): Promise<void> {
  try {
    // 直接隐藏依赖立即返回，防止下次呼出时仍停留在插件页面。
    if (hideMainWindowOnPluginEsc.value) {
      autoBackToSearch.value = 'immediately'
    }
    await saveSettings()
    await window.ztools.internal.updateAutoBackToSearch(autoBackToSearch.value)
    console.log('自动返回搜索配置已更新:', autoBackToSearch.value)
  } catch (err) {
    console.error('保存自动返回搜索配置失败:', err)
  }
}

/**
 * 保存输入的插件关闭时长，输入无效时提示错误并保持原值。
 *
 * @param nextValue 数值输入框提交的时长值。
 * @returns 保存完成后结束的 Promise。
 */
async function changePluginCloseDelayValue(nextValue: number): Promise<void> {
  // 使用同一时长上限，避免数值在主进程中被转换为无效定时器。
  if (!Number.isSafeInteger(nextValue) || nextValue < 0 || nextValue > pluginCloseDelayMax.value) {
    error(`请输入 0 到 ${pluginCloseDelayMax.value} 之间的整数`)
    return
  }
  pluginCloseDelay.value.value = nextValue
  await saveSettings()
}

/**
 * 插件关闭时长被清空回滚时给出范围错误提示。
 *
 * @returns 无返回值。
 */
function handleInvalidPluginCloseDelayValue(): void {
  // 提示当前单位下允许的合法整数区间。
  error(`请输入 0 到 ${pluginCloseDelayMax.value} 之间的整数`)
}

/**
 * 切换插件关闭时长单位，并约束数值在该单位允许的范围内。
 *
 * @param unit 下拉框选择的单位。
 * @returns 保存完成后结束的 Promise。
 */
async function changePluginCloseDelayUnit(unit: string | number): Promise<void> {
  if (unit !== 'seconds' && unit !== 'minutes') return
  pluginCloseDelay.value.unit = unit
  // 更长的单位可能使当前数值超过可调度的最大时长。
  pluginCloseDelay.value.value = Math.min(pluginCloseDelay.value.value, pluginCloseDelayMax.value)
  await saveSettings()
}

/**
 * 保存窗口呼出位置策略并同步到主进程。
 *
 * @returns 设置保存与同步完成后结束的 Promise。
 */
async function handleWindowPositionStrategyChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.updateWindowPositionStrategy(windowPositionStrategy.value)
    console.log('窗口呼出位置策略已更新:', windowPositionStrategy.value)
  } catch (err) {
    console.error('保存窗口呼出位置策略失败:', err)
  }
}

/**
 * 校验并保存进入插件时的默认窗口高度，低于下限时恢复默认值。
 *
 * @returns 设置保存与主进程同步完成后结束的 Promise。
 */
async function handleWindowDefaultHeightChange(): Promise<void> {
  try {
    // 兜底无效或过小高度，保证插件视图具备最小可用空间。
    if (!windowDefaultHeight.value || windowDefaultHeight.value < 200) {
      windowDefaultHeight.value = 541
    }
    await saveSettings()
    await window.ztools.internal.setWindowDefaultHeight(windowDefaultHeight.value)
    console.log('插件默认高度已更新:', windowDefaultHeight.value)
  } catch (err) {
    console.error('设置插件默认高度失败:', err)
  }
}

/**
 * 处理插件默认高度的手动越界或非法输入：空白或小于 200 时恢复默认 541px，非整数则保留原值并提示。
 *
 * @param _rawValue 用户手动键入的原始数值或 undefined。
 * @param reason ZNumberInput 判定的校验失败原因。
 * @returns 无返回值。
 */
function handleInvalidWindowDefaultHeight(
  _rawValue: number | undefined,
  reason: ZNumberInputInvalidReason
): void {
  // 与既有语义一致：清空或小于 200px 时回退默认 541px 并持久化，而非被静默钳制为 200px。
  if (reason === 'empty' || reason === 'below-min') {
    windowDefaultHeight.value = 541
    void handleWindowDefaultHeightChange()
    return
  }
  error('请输入不小于 200 的整数高度')
}

/**
 * 将插件默认窗口高度恢复为 541px 并同步到主进程。
 *
 * @returns 重置与同步完成后结束的 Promise。
 */
async function resetWindowDefaultHeight(): Promise<void> {
  try {
    windowDefaultHeight.value = 541
    await saveSettings()
    await window.ztools.internal.setWindowDefaultHeight(541)
    console.log('插件默认高度已重置')
  } catch (err) {
    console.error('重置插件默认高度失败:', err)
  }
}

/**
 * 校验并串行保存剪贴板历史保存天数：使用本次提交的不可变天数快照先写数据库，确认成功后再同步运行时配置，
 * 写入失败时回滚到最近一次确认成功的值，防止并发提交导致数据库与运行时状态分裂或被其他保存夹带。
 *
 * @param explicitDays 可选的显式目标天数（如非法输入回退或重置时传入）。
 * @returns 本次提交排队执行完成后结束的 Promise。
 */
function handleClipboardRetentionDaysChange(explicitDays?: number): Promise<void> {
  // 立即捕获本次提交的不可变目标天数，非法或小于 1 天时回退默认 180 天。
  const rawTarget = explicitDays ?? clipboardRetentionDays.value
  const targetDays = !rawTarget || rawTarget < 1 ? 180 : rawTarget
  clipboardRetentionDays.value = targetDays
  pendingClipboardRetentionSaves += 1

  const task = clipboardRetentionSaveChain
    .then(async () => {
      try {
        // 仅原子写入本次目标天数，避免并发修改期间把后续尚未确认的值提前落库。
        const dbResult = await window.ztools.internal.patchGeneralSettings({
          clipboardRetentionDays: targetDays
        })
        if (!dbResult?.ok || dbResult.error) {
          console.error('保存剪贴板历史保存天数失败:', dbResult?.message || dbResult)
          error('保存剪贴板历史保存天数失败')
          // 若当前是队列中最后一次待处理提交，将界面与共享 ref 恢复到最后确认成功的天数。
          if (pendingClipboardRetentionSaves === 1) {
            clipboardRetentionDays.value = confirmedClipboardRetentionDays
          }
          return
        }

        confirmedClipboardRetentionDays = targetDays
        // 使用本次已确认落库的不可变快照同步运行中的 clipboardManager，不重新读取响应式变量。
        const result = await window.ztools.clipboard.updateConfig({
          retentionDays: targetDays
        })
        if (result && !result.success) {
          throw new Error('更新剪贴板历史保存天数配置失败')
        }
        console.log('剪贴板历史保存天数已更新:', targetDays)
      } catch (err) {
        console.error('保存剪贴板历史保存天数失败:', err)
        error('保存剪贴板历史保存天数失败')
        if (pendingClipboardRetentionSaves === 1) {
          clipboardRetentionDays.value = confirmedClipboardRetentionDays
        }
      }
    })
    .finally(() => {
      pendingClipboardRetentionSaves = Math.max(0, pendingClipboardRetentionSaves - 1)
    })

  clipboardRetentionSaveChain = task
  return task
}

/**
 * 处理剪贴板历史保存天数的手动越界或非法输入：输入 0、负数或清空时恢复默认 180 天，禁止被钳制为 1 天导致误删历史。
 *
 * @param _rawValue 用户手动键入的原始数值或 undefined。
 * @param reason ZNumberInput 判定的校验失败原因。
 * @returns 无返回值。
 */
function handleInvalidClipboardRetentionDays(
  _rawValue: number | undefined,
  reason: ZNumberInputInvalidReason
): void {
  // 空白、0 或负数时恢复默认 180 天并同步，避免落盘为 1 天触发误清理。
  if (reason === 'empty' || reason === 'below-min') {
    void handleClipboardRetentionDaysChange(180)
    return
  }
  error('请输入 1 到 3650 之间的整数天数')
}

/**
 * 将剪贴板历史保存天数重置为默认 180 天。
 *
 * @returns 重置与同步完成后结束的 Promise。
 */
async function resetClipboardRetentionDays(): Promise<void> {
  try {
    await handleClipboardRetentionDaysChange(180)
  } catch (err) {
    console.error('重置剪贴板历史保存天数失败:', err)
  }
}
</script>

<template>
  <!-- ==================== 行为 ==================== -->
  <ZSettingGroup title="行为">
    <ZSettingRow label="自动粘贴搜索框" description="复制文本后在设定时间内打开窗口自动粘贴">
      <ZSelect
        v-model="autoPaste"
        class="w-[156px]"
        :options="autoPasteOptions"
        @change="handleAutoPasteChange"
      />
    </ZSettingRow>

    <ZSettingRow
      label="隐藏主窗口后节省模式"
      description="搜索窗口和超级面板各自隐藏达到设定时间后释放内存，下次唤醒时重新加载。搜索窗口会等待其中的插件退出。"
    >
      <ZSwitch
        v-model="mainWindowSleepEnabled"
        aria-label="隐藏主窗口后节省模式"
        @change="saveSettings"
      />
    </ZSettingRow>

    <ZSettingRow v-if="mainWindowSleepEnabled" label="隐藏后等待时间">
      <div class="flex items-center gap-2">
        <ZNumberInput
          :model-value="mainWindowSleepSeconds"
          :min="1"
          :step="1"
          integer
          aria-label="隐藏后等待时间"
          class="w-[120px]"
          @change="changeMainWindowSleepSeconds"
          @invalid="handleInvalidMainWindowSleepSeconds"
        />
        <span class="text-[12.5px] text-[var(--z-fg-secondary)]">秒</span>
      </div>
    </ZSettingRow>

    <ZSettingRow label="自动清空搜索框" description="窗口显示状态切换后自动清空搜索框内容的时间">
      <ZSelect
        v-model="autoClear"
        class="w-[156px]"
        :options="autoClearOptions"
        @change="handleAutoClearChange"
      />
    </ZSettingRow>

    <ZSettingRow
      label="插件内 ESC 直接隐藏"
      description="在插件中按 ESC 直接隐藏主窗口，下次呼出时显示搜索"
    >
      <ZSwitch
        v-model="hideMainWindowOnPluginEsc"
        aria-label="插件内 ESC 直接隐藏"
        @change="handleHideMainWindowOnPluginEscChange"
      />
    </ZSettingRow>

    <ZSettingRow
      label="自动返回到搜索"
      description="主窗口打开插件后隐藏，在设定时间后自动返回搜索界面"
    >
      <ZSelect
        v-model="autoBackToSearch"
        class="w-[156px]"
        :options="availableAutoBackToSearchOptions"
        @change="handleAutoBackToSearchChange"
      />
    </ZSettingRow>

    <ZSettingRow
      label="插件延时关闭时间"
      description="退出插件或隐藏主窗口后开始计时，继续使用时取消计时。设为 0 可停用。"
    >
      <div class="flex shrink-0 items-center gap-2">
        <ZNumberInput
          :model-value="pluginCloseDelay.value"
          :min="0"
          :max="pluginCloseDelayMax"
          :step="1"
          integer
          aria-label="插件延时关闭时间"
          class="w-[96px] min-w-0"
          @change="changePluginCloseDelayValue"
          @invalid="handleInvalidPluginCloseDelayValue"
        />
        <ZSelect
          :model-value="pluginCloseDelay.unit"
          :options="pluginCloseDelayUnitOptions"
          aria-label="插件延时关闭单位"
          class="w-[86px] min-w-0"
          @change="changePluginCloseDelayUnit"
        />
      </div>
    </ZSettingRow>

    <ZSettingRow label="窗口呼出位置" description="每次呼出主窗口时的定位策略">
      <ZSelect
        v-model="windowPositionStrategy"
        class="w-[156px]"
        :options="windowPositionStrategyOptions"
        @change="handleWindowPositionStrategyChange"
      />
    </ZSettingRow>

    <ZSettingRow label="插件默认高度" description="设置进入插件时的默认高度（像素）">
      <div class="flex items-center gap-2">
        <ZNumberInput
          v-model="windowDefaultHeight"
          :min="200"
          :step="1"
          integer
          aria-label="插件默认高度"
          class="w-[120px]"
          placeholder="600"
          @change="handleWindowDefaultHeightChange"
          @invalid="handleInvalidWindowDefaultHeight"
        />
        <ZTooltip v-if="windowDefaultHeight !== 541" content="重置">
          <ZButton size="icon" aria-label="重置插件默认高度" @click="resetWindowDefaultHeight">
            <ZIcon name="refresh" :size="15" />
          </ZButton>
        </ZTooltip>
      </div>
    </ZSettingRow>

    <ZSettingRow label="剪贴板历史保存天数" description="剪贴板历史记录的保留时长（天）">
      <div class="flex items-center gap-2">
        <ZNumberInput
          v-model="clipboardRetentionDays"
          :min="1"
          :max="3650"
          :step="1"
          integer
          aria-label="剪贴板历史保存天数"
          class="w-[120px]"
          placeholder="180"
          @change="() => handleClipboardRetentionDaysChange()"
          @invalid="handleInvalidClipboardRetentionDays"
        />
        <ZTooltip v-if="clipboardRetentionDays !== 180" content="重置">
          <ZButton
            size="icon"
            aria-label="重置剪贴板历史保存天数"
            @click="resetClipboardRetentionDays"
          >
            <ZIcon name="refresh" :size="15" />
          </ZButton>
        </ZTooltip>
      </div>
    </ZSettingRow>
  </ZSettingGroup>
</template>
