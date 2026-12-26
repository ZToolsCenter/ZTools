<script setup lang="ts">
import { ZAdaptiveIcon, ZButton, ZCard, ZIcon, ZIconBox } from '@ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useToast } from '@/components'
import CommandEditorLayout from './CommandEditorLayout.vue'
import CommandTargetSelector from './CommandTargetSelector.vue'
import type { ShortcutsSettingCommandTargetOptionBase } from '@/views/ShortcutsSetting/ShortcutsSetting'
import type { PanelMutationResult } from '@shared/commandService'
import { getPanelItemKey } from '@shared/commandService'
import {
  DIRECT_APP_ALIAS_GROUP_KEY,
  DIRECT_APP_ALIAS_GROUP_TITLE,
  LOCAL_SHORTCUT_ALIAS_GROUP_KEY,
  LOCAL_SHORTCUT_ALIAS_GROUP_TITLE,
  getCommandId
} from '@shared/commandShared'

interface PinnedCommand {
  name: string
  path: string
  icon?: string
  type?: string
  subType?: string
  featureCode?: string
  pluginName?: string
  pluginExplain?: string
  cmdType?: string
}

interface PickerOption extends ShortcutsSettingCommandTargetOptionBase {
  icon?: string
}

const props = defineProps<{
  /** 面板中已固定的指令身份集合，用于过滤不可重复添加的选项。 */
  pinnedKeys: Set<string>
  /** 顶层文件夹分组，供选择放入位置。 */
  folders: Array<{ label: string; value: string }>
  /** 打开时预选的容器键，为空表示添加到顶层。 */
  initialContainerKey?: string | null
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'added', name: string): void
}>()

const { success, error } = useToast()

const SYSTEM_SETTING_GROUP_KEY = '__system_setting__'
const SYSTEM_SETTING_GROUP_TITLE = '系统设置'

const loading = ref(true)
const saving = ref(false)
const options = ref<PickerOption[]>([])
// 选择器选项继承 HistoryState 索引签名，指令载荷按 commandId 单独保存。
const commandMap = new Map<string, PinnedCommand>()
const selected = ref<PickerOption | null>(null)
const selectedIconError = ref(false)
const targetContainerKey = ref<string | null>(props.initialContainerKey || null)

watch(
  () => selected.value?.icon,
  () => {
    // 切换待添加指令时重置图标加载失败状态，避免残留上一项的失败标记。
    selectedIconError.value = false
  }
)

const availableOptions = computed(() =>
  options.value.filter((option) => {
    const command = commandMap.get(option.commandId)
    return !!command && !props.pinnedKeys.has(getPanelItemKey(command))
  })
)

const containerLabel = computed(() => {
  const folder = props.folders.find((item) => item.value === targetContainerKey.value)
  return folder ? `添加到「${folder.label}」` : '添加到顶层'
})

/**
 * 构建直启类指令的持久化载荷。
 * @param command 目录指令。
 * @returns 面板固定项。
 */
function buildDirectCommand(command: any): PinnedCommand {
  return {
    name: command.name,
    path: command.path || '',
    icon: command.icon || '',
    type: 'direct',
    subType: command.subType,
    featureCode: '',
    pluginName: '',
    pluginExplain: '',
    cmdType: 'text'
  }
}

/**
 * 构建插件指令的持久化载荷。
 * @param command 目录指令。
 * @returns 面板固定项。
 */
function buildPluginCommand(command: any): PinnedCommand {
  return {
    name: command.name,
    path: command.path || '',
    icon: command.icon || '',
    type: 'plugin',
    featureCode: command.featureCode || '',
    pluginName: command.pluginName || '',
    pluginExplain: command.pluginExplain || '',
    cmdType: command.cmdType || 'text'
  }
}

/**
 * 构建直启类指令的选择器选项。
 * @param command 目录指令。
 * @param groupKey 分组键。
 * @param groupTitle 分组标题。
 * @returns 选择器选项。
 */
function buildDirectOption(command: any, groupKey: string, groupTitle: string): PickerOption {
  const commandId = getCommandId({
    type: 'direct',
    subType: command.subType,
    path: command.path,
    name: command.name,
    cmdType: 'text'
  })
  return {
    commandId,
    type: 'direct',
    subType: command.subType,
    path: command.path,
    groupKey,
    groupTitle,
    featureCode: command.path,
    subtitle: command.path,
    pluginName: groupKey,
    pluginTitle: groupTitle,
    cmdName: command.name,
    cmdType: 'text',
    icon: command.icon,
    label: `${groupTitle} / ${command.name}`
  }
}

/**
 * 构建插件指令的选择器选项。
 * @param command 目录指令。
 * @param cmdType 指令类型。
 * @returns 选择器选项。
 */
function buildPluginOption(command: any, cmdType: string): PickerOption {
  const commandId = getCommandId({
    type: 'plugin',
    path: command.path,
    pluginName: command.pluginName,
    featureCode: command.featureCode,
    name: command.name,
    cmdType
  })
  return {
    commandId,
    type: 'plugin',
    path: command.path,
    groupKey: command.pluginName,
    groupTitle: command.pluginTitle || command.pluginName,
    featureCode: command.featureCode || '',
    subtitle: command.featureCode || '',
    pluginName: command.pluginName,
    pluginTitle: command.pluginTitle || command.pluginName,
    cmdName: command.name,
    cmdType: cmdType as ShortcutsSettingCommandTargetOptionBase['cmdType'],
    icon: command.icon,
    label: `${command.pluginTitle || command.pluginName} / ${command.name}`
  }
}

/**
 * 读取指令目录并整理成可添加的指令列表。
 * @returns 指令列表加载完成后的 Promise。
 */
async function loadOptions(): Promise<void> {
  loading.value = true
  try {
    const result = await window.ztools.internal.getCommands()
    const nextOptions: PickerOption[] = []
    const seen = new Set<string>()
    commandMap.clear()

    const addOption = (option: PickerOption, command: PinnedCommand): void => {
      if (!command.path || !command.name) return
      if (seen.has(option.commandId)) return
      seen.add(option.commandId)
      commandMap.set(option.commandId, command)
      nextOptions.push(option)
    }

    for (const command of result.commands || []) {
      if (command.disabled) continue
      if (command.type === 'direct' && command.subType === 'app') {
        addOption(
          buildDirectOption(command, DIRECT_APP_ALIAS_GROUP_KEY, DIRECT_APP_ALIAS_GROUP_TITLE),
          buildDirectCommand(command)
        )
        continue
      }
      if (command.type === 'direct' && command.subType === 'local-shortcut') {
        addOption(
          buildDirectOption(
            command,
            LOCAL_SHORTCUT_ALIAS_GROUP_KEY,
            LOCAL_SHORTCUT_ALIAS_GROUP_TITLE
          ),
          buildDirectCommand(command)
        )
        continue
      }
      if (command.type === 'direct' && command.subType === 'system-setting') {
        addOption(
          buildDirectOption(command, SYSTEM_SETTING_GROUP_KEY, SYSTEM_SETTING_GROUP_TITLE),
          buildDirectCommand(command)
        )
        continue
      }
      if (command.type === 'plugin' && command.pluginName && command.name) {
        addOption(
          buildPluginOption(command, command.cmdType || 'text'),
          buildPluginCommand(command)
        )
      }
    }

    for (const command of result.regexCommands || []) {
      if (command.disabled) continue
      if (command.type !== 'plugin' || !command.pluginName || !command.name) continue
      addOption(buildPluginOption(command, command.cmdType || 'text'), buildPluginCommand(command))
    }

    nextOptions.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    options.value = nextOptions
  } catch (err) {
    console.error('加载可选指令失败:', err)
    error('加载可用指令失败')
  } finally {
    loading.value = false
  }
}

/**
 * 记录选择器选中的目标指令。
 * @param option 选中的指令选项。
 * @returns 无返回值。
 */
function handleSelect(option: ShortcutsSettingCommandTargetOptionBase): void {
  selected.value = option as PickerOption
}

/**
 * 把选中的指令固定到超级面板，成功后将最新快照回传给父页。
 * @returns 保存完成后结束的 Promise。
 */
async function confirmAdd(): Promise<void> {
  const current = selected.value
  if (!current || saving.value) return
  const command = commandMap.get(current.commandId)
  if (!command) {
    error('待添加指令已失效，请重新选择')
    return
  }
  saving.value = true
  try {
    const result: PanelMutationResult = await window.ztools.internal.mutateSuperPanelPinned({
      action: 'add',
      item: { ...command },
      containerKey: targetContainerKey.value || undefined
    })
    if (!result.success) {
      error(result.error || '添加失败')
      return
    }
    success(`已添加「${command.name}」`)
    emit('added', command.name)
  } catch (err: any) {
    console.error('添加面板内容失败:', err)
    error(err?.message || '添加失败')
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void loadOptions()
})
</script>

<template>
  <CommandEditorLayout title="添加面板内容" @back="emit('back')">
    <div class="flex flex-col gap-3">
      <!-- 放置位置选择区块 -->
      <ZCard padding="none" :hoverable="false" class="flex flex-col gap-2.5 p-3.5">
        <span class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">放置位置</span>
        <div class="flex flex-wrap gap-1.5">
          <ZButton
            size="sm"
            type="button"
            :class="
              !targetContainerKey
                ? '!border-[var(--z-selection-border)] !bg-[var(--z-selection-bg)] !font-semibold !text-[var(--z-fg)] !shadow-none'
                : ''
            "
            @click="targetContainerKey = null"
          >
            顶层
          </ZButton>
          <ZButton
            v-for="folder in folders"
            :key="folder.value"
            size="sm"
            type="button"
            :class="
              targetContainerKey === folder.value
                ? '!border-[var(--z-selection-border)] !bg-[var(--z-selection-bg)] !font-semibold !text-[var(--z-fg)] !shadow-none'
                : ''
            "
            @click="targetContainerKey = folder.value"
          >
            {{ folder.label }}
          </ZButton>
        </div>
        <p class="m-0 text-[11.5px] leading-[1.45] text-[var(--z-fg-secondary)]">
          面板已有文件夹时可直接选择放入位置，否则将追加到顶层
        </p>
      </ZCard>

      <!-- 待添加指令摘要区块 -->
      <ZCard padding="none" :hoverable="false" class="flex flex-col gap-2.5 p-3.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">待添加指令</span>
          <ZIcon
            v-if="selected"
            name="check-circle"
            :size="14"
            class="shrink-0 text-[var(--z-success)]"
          />
        </div>

        <div
          v-if="selected"
          class="target-card flex items-center gap-2.5 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-2.5 py-2"
        >
          <ZAdaptiveIcon
            v-if="selected.icon && !selectedIconError"
            :src="selected.icon"
            class="size-8 shrink-0 rounded-[8px] object-contain"
            alt="指令图标"
            draggable="false"
            @error="selectedIconError = true"
          />
          <ZIconBox v-else size="sm" tone="accent">
            <ZIcon name="command" :size="15" />
          </ZIconBox>
          <div class="min-w-0 flex-1">
            <div class="truncate text-[13px] font-semibold text-[var(--z-fg)]">
              {{ selected.cmdName }}
            </div>
            <div class="mt-0.5 truncate text-[11.5px] text-[var(--z-fg-secondary)]">
              {{ selected.label }}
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
            <div class="text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
              {{ loading ? '正在加载可用指令…' : '未选择待添加指令' }}
            </div>
            <div class="mt-0.5 text-[11.5px] text-[var(--z-fg-muted)]">
              从右侧列表中选择一个指令后点击确定
            </div>
          </div>
        </div>

        <p class="m-0 text-[11.5px] leading-[1.45] text-[var(--z-fg-secondary)]">
          {{ containerLabel }}
        </p>
      </ZCard>
    </div>

    <template #target>
      <CommandTargetSelector
        :options="availableOptions"
        :selected-command-id="selected?.commandId || null"
        @select="handleSelect"
        @escape="emit('back')"
      />
    </template>

    <template #footer>
      <ZButton type="button" @click="emit('back')">取消</ZButton>
      <ZButton variant="solid" type="button" :disabled="!selected || saving" @click="confirmAdd">
        {{ saving ? '添加中…' : '确定' }}
      </ZButton>
    </template>
  </CommandEditorLayout>
</template>
