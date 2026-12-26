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
    <div class="flex flex-col gap-3">
      <!-- 快捷键录制区块 -->
      <ZCard padding="none" :hoverable="false" class="flex flex-col gap-2.5 p-3.5">
        <div class="flex items-center justify-between gap-2">
          <label class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">触发快捷键</label>
          <ZBadge v-if="recordedShortcut" tone="success">已录制</ZBadge>
          <span v-else class="text-[11px] text-[var(--z-fg-muted)]">点击下方录制</span>
        </div>
        <HotkeyInput
          v-model="recordedShortcut"
          :platform="platform"
          class="w-full !h-[38px] !min-h-[38px] !rounded-[8px] !text-[13.5px]"
          placeholder="点击录制快捷键"
        />
        <p class="m-0 text-[11.5px] leading-[1.45] text-[var(--z-fg-secondary)]">
          {{
            isAppShortcut
              ? '仅在主窗口激活时生效，不会与其他应用冲突'
              : '支持组合键或双击单个修饰键触发目标指令'
          }}
        </p>
      </ZCard>

      <!-- 目标指令摘要区块 -->
      <ZCard padding="none" :hoverable="false" class="flex flex-col gap-2.5 p-3.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">触发目标</span>
          <ZIcon
            v-if="currentTarget"
            name="check-circle"
            :size="14"
            class="shrink-0 text-[var(--z-success)]"
          />
        </div>
        <div
          v-if="currentTarget"
          class="target-card flex items-center gap-2.5 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-2.5 py-2"
        >
          <ZAdaptiveIcon
            v-if="currentTarget.icon && !targetIconError"
            :src="currentTarget.icon"
            class="size-8 shrink-0 rounded-[8px] object-contain"
            alt="目标图标"
            draggable="false"
            @error="targetIconError = true"
          />
          <ZIconBox v-else size="sm" tone="accent">
            <ZIcon name="command" :size="15" />
          </ZIconBox>
          <div class="min-w-0 flex-1">
            <div class="truncate text-[13px] font-semibold text-[var(--z-fg)]">
              {{ currentTarget.label }}
            </div>
            <div class="mt-0.5 truncate text-[11.5px] text-[var(--z-fg-secondary)]">
              {{ currentTarget.subtitle }}
            </div>
          </div>
        </div>
        <div
          v-else
          class="flex items-center gap-2.5 rounded-[8px] border border-dashed border-[var(--z-control-border)] bg-[color-mix(in_srgb,var(--z-control)_55%,transparent)] px-2.5 py-2.5"
        >
          <ZIconBox size="sm" tone="subtle">
            <ZIcon name="command" :size="14" />
          </ZIconBox>
          <div class="min-w-0 flex-1">
            <div class="text-[12.5px] font-medium text-[var(--z-fg-secondary)]">未选择目标指令</div>
            <div class="mt-0.5 text-[11.5px] text-[var(--z-fg-muted)]">
              请从右侧选择一个目标指令
            </div>
          </div>
        </div>
      </ZCard>

      <!-- Windows 全局快捷键高级选项 -->
      <ZCard
        v-if="!isAppShortcut && platform === 'win32'"
        padding="none"
        :hoverable="false"
        class="flex items-center justify-between gap-3 px-3.5 py-3"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <label
            class="cursor-pointer text-[13px] font-medium text-[var(--z-fg)]"
            for="shortcut-pre-screenshot"
          >
            预截图优化
          </label>
          <span class="text-[11.5px] leading-[1.45] text-[var(--z-fg-secondary)]">
            仅对截图类全局快捷键生效，触发后会优先预抓取屏幕首帧
          </span>
        </div>
        <ZSwitch
          id="shortcut-pre-screenshot"
          v-model="preScreenshotOptimization"
          aria-label="预截图优化"
        />
      </ZCard>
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
      <ZButton @click="emit('back')">取消</ZButton>
      <ZButton variant="solid" :disabled="!recordedShortcut || !currentTarget" @click="handleSave">
        确定
      </ZButton>
    </template>
  </CommandEditorLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ZAdaptiveIcon, ZBadge, ZButton, ZCard, ZIcon, ZIconBox, ZSwitch } from '@ui'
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
const targetIconError = ref(false)

watch(
  () => currentTarget.value?.icon,
  () => {
    // 切换目标指令后重置图标失败标记，确保新目标图标重新尝试渲染。
    targetIconError.value = false
  }
)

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
 *
 * @param rawTarget 原始或持久化的目标指令字符串。
 * @returns 匹配到的目标选项，未命中时返回 null。
 */
function resolveShortcutTargetOption(
  rawTarget: string
): ShortcutsSettingShortcutTargetOption | null {
  // 归一化字符串后比对 canonical 与历史标题候选值。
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
 *
 * @returns 无返回值。
 */
function handleSave(): void {
  // 快捷键和目标指令都就绪后才提交保存。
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
 *
 * @param target 用户选中的目标指令选项。
 * @returns 无返回值。
 */
function handleSelectTarget(target: ShortcutsSettingShortcutTargetOption): void {
  // 保存 canonical target 值供展示与提交复用。
  targetCommand.value = target.value
}

/**
 * 在目标选择器根层按下 Esc 时返回上一层详情面板。
 *
 * @returns 无返回值。
 */
function handleSelectorEscape(): void {
  // 转发返回事件关闭编辑器。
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
