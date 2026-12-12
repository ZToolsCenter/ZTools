<template>
  <CommandEditorLayout
    :title="
      editingShortcut
        ? isAppShortcut
          ? '编辑应用快捷键'
          : '编辑全局快捷键'
        : isAppShortcut
          ? '添加应用快捷键'
          : '添加全局快捷键'
    "
    @back="emit('back')"
  >
    <div class="form-item">
      <label class="form-label">快捷键</label>
      <HotkeyInput v-model="recordedShortcut" :platform="platform" placeholder="点击录制快捷键" />
      <span v-if="isAppShortcut" class="form-hint">
        应用快捷键仅在 ZTools 窗口激活时生效，不会与其他应用冲突
      </span>
    </div>

    <div v-if="!isAppShortcut && platform === 'win32'" class="form-item">
      <div class="form-toggle-row">
        <label class="form-label" for="shortcut-pre-screenshot">预截图优化</label>
        <label class="toggle">
          <input id="shortcut-pre-screenshot" v-model="preScreenshotOptimization" type="checkbox" />
          <span class="toggle-slider"></span>
        </label>
      </div>
      <span class="form-hint">仅对截图类全局快捷键生效，触发后会优先预抓取屏幕首帧</span>
    </div>

    <template #target>
      <CommandTargetSelector
        :options="targetOptions"
        :selected-command-id="currentTarget?.commandId || null"
        @select="handleSelectTarget"
        @escape="handleSelectorEscape"
      />
    </template>

    <template #footer>
      <button class="btn" @click="emit('back')">取消</button>
      <button class="btn" :disabled="!recordedShortcut || !currentTarget" @click="handleSave">
        确定
      </button>
    </template>
  </CommandEditorLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { HotkeyInput } from '@/components'
import CommandEditorLayout from '@/views/ShortcutsSetting/components/CommandEditorLayout.vue'
import CommandTargetSelector from '@/views/ShortcutsSetting/components/CommandTargetSelector.vue'
import {
  buildShortcutTargetCandidates,
  normalizeShortcutTargetValue,
  type ShortcutsSettingShortcutTargetOption
} from '@/views/ShortcutsSetting/ShortcutsSetting'

interface GlobalShortcut {
  id: string
  shortcut: string
  target: string
  enabled: boolean
  preScreenshotOptimization?: boolean
}

const props = defineProps<{
  editingShortcut?: GlobalShortcut | null
  prefillTarget?: string
  targetOptions: ShortcutsSettingShortcutTargetOption[]
  isAppShortcut?: boolean
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'save', shortcut: string, target: string, preScreenshotOptimization: boolean): void
}>()

// 平台信息（用于区分 Alt/Option 显示）
const platform = ref<'darwin' | 'win32' | 'linux'>('darwin')

// 录制状态
const recordedShortcut = ref('')
const targetCommand = ref('')
const preScreenshotOptimization = ref(false)

const currentTarget = computed(() => resolveShortcutTargetOption(targetCommand.value))

// 初始化编辑数据
watch(
  () => props.editingShortcut,
  (newVal) => {
    if (newVal) {
      recordedShortcut.value = newVal.shortcut
      targetCommand.value = normalizeShortcutTargetValue(newVal.target)
      preScreenshotOptimization.value = newVal.preScreenshotOptimization ?? false
    } else {
      recordedShortcut.value = ''
      targetCommand.value = normalizeShortcutTargetValue(props.prefillTarget || '')
      preScreenshotOptimization.value = false
    }
  },
  { immediate: true }
)

watch(
  () => props.prefillTarget,
  (newVal) => {
    if (!props.editingShortcut) {
      targetCommand.value = normalizeShortcutTargetValue(newVal || '')
    }
  }
)

/**
 * 将存量快捷键目标字符串解析回当前可选的目标指令。
 */
function resolveShortcutTargetOption(
  rawTarget: string
): ShortcutsSettingShortcutTargetOption | null {
  const normalizedTarget = normalizeShortcutTargetValue(rawTarget)
  if (!normalizedTarget) {
    return null
  }

  return (
    props.targetOptions.find((item) =>
      buildShortcutTargetCandidates(item).includes(normalizedTarget)
    ) || null
  )
}

/**
 * 保存快捷键编辑结果，并优先回写当前目标的 canonical 字符串。
 */
function handleSave(): void {
  if (!recordedShortcut.value || !currentTarget.value) {
    return
  }

  emit(
    'save',
    recordedShortcut.value,
    currentTarget.value.value,
    !props.isAppShortcut && preScreenshotOptimization.value
  )
}

/**
 * 接收选择器选中的目标指令，并同步更新待保存字符串。
 */
function handleSelectTarget(target: ShortcutsSettingShortcutTargetOption): void {
  targetCommand.value = target.value
}

/**
 * 在目标选择器根层按下 Esc 时返回上一层详情面板。
 */
function handleSelectorEscape(): void {
  emit('back')
}

// 初始化平台信息
onMounted(() => {
  const pf = window.ztools.internal.getPlatform()
  if (pf === 'darwin' || pf === 'win32' || pf === 'linux') {
    platform.value = pf
  }
})
</script>
