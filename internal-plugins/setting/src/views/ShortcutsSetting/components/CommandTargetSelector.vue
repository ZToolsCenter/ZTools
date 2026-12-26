<script setup lang="ts">
import { ZAdaptiveIcon, ZBackButton, ZBadge, ZButton, ZCard, ZIcon, ZIconBox, ZInput } from '@ui'
import { computed, ref, watch } from 'vue'
import { useEscapeHandler } from '@/composables'
import { weightedSearch } from '@/utils'
import type { ShortcutsSettingCommandTargetOptionBase } from '@/views/ShortcutsSetting/ShortcutsSetting'

interface TargetPluginOption {
  pluginName: string
  pluginTitle: string
  icon?: string
  commands: ShortcutsSettingCommandTargetOptionBase[]
}

const props = withDefaults(
  defineProps<{
    /** 可选目标指令列表。 */
    options: ShortcutsSettingCommandTargetOptionBase[]
    /** 当前已选指令 ID。 */
    selectedCommandId?: string | null
    /** 当目标指令已不在候选列表时的兜底展示项。 */
    selectedOption?: ShortcutsSettingCommandTargetOptionBase | null
    /** 是否在选择器顶部内嵌当前已选目标卡片；默认关闭以交由父编辑器左侧配置区展示。 */
    showSelectedCard?: boolean
  }>(),
  {
    showSelectedCard: false
  }
)

const emit = defineEmits<{
  (e: 'select', value: ShortcutsSettingCommandTargetOptionBase): void
  (e: 'escape'): void
}>()

const selectorQuery = ref('')
const selectedPluginName = ref<string | null>(null)
// 记录加载失败的分组/指令图标地址，失败时回退至默认图标盒。
const failedIcons = ref<Set<string>>(new Set())

/**
 * 判断指定目标图标是否已加载失败。
 *
 * @param src 图标地址。
 * @returns 已记录为失败时返回 true，否则返回 false。
 */
function isIconFailed(src?: string): boolean {
  return Boolean(src && failedIcons.value.has(src))
}

/**
 * 记录加载失败的图标地址，触发回退占位展示。
 *
 * @param src 加载失败的图标地址。
 * @returns 无返回值。
 */
function markIconFailed(src?: string): void {
  if (!src || failedIcons.value.has(src)) return
  // 替换 Set 引用以触发响应式重渲染。
  const next = new Set(failedIcons.value)
  next.add(src)
  failedIcons.value = next
}

const currentTarget = computed(
  () =>
    props.options.find((item) => item.commandId === props.selectedCommandId) ||
    props.selectedOption ||
    null
)

const pluginOptions = computed<TargetPluginOption[]>(() => {
  const pluginMap = new Map<string, TargetPluginOption>()

  // 将扁平目标列表整理成“分组 -> 指令”的两级选择结构。
  for (const item of props.options) {
    const existing = pluginMap.get(item.pluginName)
    if (existing) {
      existing.commands.push(item)
      if (!existing.icon && item.icon) {
        existing.icon = item.icon
      }
      continue
    }

    pluginMap.set(item.pluginName, {
      pluginName: item.pluginName,
      pluginTitle: item.groupTitle,
      icon: item.icon,
      commands: [item]
    })
  }

  return Array.from(pluginMap.values())
    .map((plugin) => ({
      ...plugin,
      commands: [...plugin.commands].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    }))
    .sort((a, b) => a.pluginTitle.localeCompare(b.pluginTitle, 'zh-CN'))
})

const selectedPlugin = computed(
  () => pluginOptions.value.find((item) => item.pluginName === selectedPluginName.value) || null
)

const filteredPlugins = computed(() => {
  const query = selectorQuery.value.trim()
  if (!query) {
    return pluginOptions.value
  }

  // 分组级搜索优先命中分组标题，再兼顾插件名与分组内指令名。
  return weightedSearch(pluginOptions.value, query, [
    { value: (item) => item.pluginTitle || '', weight: 10 },
    { value: (item) => item.pluginName || '', weight: 6 },
    { value: (item) => item.commands.map((command) => command.cmdName).join(' '), weight: 2 }
  ])
})

const filteredPluginCommands = computed(() => {
  const commands = selectedPlugin.value?.commands || []
  const query = selectorQuery.value.trim()
  if (!query) {
    return commands
  }

  // 进入分组后，只在当前分组内搜索可选指令。
  return weightedSearch(commands, query, [
    { value: (item) => item.cmdName || '', weight: 10 },
    { value: (item) => item.label || '', weight: 8 },
    { value: (item) => item.subtitle || '', weight: 4 }
  ])
})

const selectorTitle = computed(() =>
  selectedPlugin.value ? selectedPlugin.value.pluginTitle : '所有可用目标'
)
const selectorCount = computed(() =>
  selectedPlugin.value ? filteredPluginCommands.value.length : filteredPlugins.value.length
)
const selectorPlaceholder = computed(() => (selectedPlugin.value ? '搜索该分组的指令' : '搜索分组'))

watch(
  () => props.options,
  (options) => {
    // 目标列表变化后，若当前分组已失效，则退回分组列表避免停留在空子页。
    if (
      selectedPluginName.value &&
      !options.some((item) => item.pluginName === selectedPluginName.value)
    ) {
      selectedPluginName.value = null
      selectorQuery.value = ''
    }
  }
)

/**
 * 进入某个目标分组，显示其下的指令列表。
 *
 * @param pluginName 目标分组标识。
 * @returns 无返回值。
 */
function handleSelectPlugin(pluginName: string): void {
  // 切换层级时清空搜索词，避免分组搜索词误过滤指令列表。
  selectedPluginName.value = pluginName
  selectorQuery.value = ''
}

/**
 * 返回分组列表，并清空当前分组内的搜索关键字。
 *
 * @returns 无返回值。
 */
function handleBackToPlugins(): void {
  // 退出当前分组并复位搜索框。
  selectedPluginName.value = null
  selectorQuery.value = ''
}

/**
 * 处理选择器中的 Esc，优先返回上一级分组列表。
 *
 * @param _event 当前键盘事件。
 * @returns 已消费 ESC 事件。
 */
function handleSelectorEscape(_event: KeyboardEvent): boolean {
  // 位于分组子层时先返回分组列表，否则交由父编辑页关闭。
  if (selectedPluginName.value) {
    handleBackToPlugins()
    return true
  }

  emit('escape')
  return true
}

// 目标选择器优先于详情面板，保证分组级导航先完成返回。
useEscapeHandler(handleSelectorEscape, { priority: 120 })

/**
 * 将用户选中的目标指令回传给父组件。
 *
 * @param target 选中的目标指令选项。
 * @returns 无返回值。
 */
function handleSelectTarget(target: ShortcutsSettingCommandTargetOptionBase): void {
  // 直接通知父编辑器更新选中目标。
  emit('select', target)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2.5">
    <ZCard
      v-if="showSelectedCard && currentTarget"
      padding="none"
      :hoverable="false"
      class="target-card flex shrink-0 items-center gap-2.5 px-3 py-2.5"
    >
      <ZAdaptiveIcon
        v-if="currentTarget.icon && !isIconFailed(currentTarget.icon)"
        :src="currentTarget.icon"
        class="size-8 shrink-0 rounded-[8px] object-contain"
        alt="目标图标"
        draggable="false"
        @error="markIconFailed(currentTarget.icon)"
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
      <ZIcon name="check-circle" :size="15" class="shrink-0 text-[var(--z-success)]" />
    </ZCard>

    <ZCard
      padding="none"
      :hoverable="false"
      class="flex min-h-0 flex-1 flex-col overflow-hidden p-3"
    >
      <!-- 固定 28px 标题栏，分组层与指令层保持完全一致的高度与排版，杜绝进入/返回时的跳动。 -->
      <div class="mb-2.5 flex h-[28px] shrink-0 items-center gap-1.5">
        <Transition name="z-back-slide">
          <ZBackButton
            v-if="selectedPlugin"
            size="xs"
            tooltip="返回分组列表"
            side="bottom"
            :animate="false"
            style="--z-back-gap: 6px"
            @click="handleBackToPlugins"
          />
        </Transition>
        <ZAdaptiveIcon
          v-if="selectedPlugin?.icon && !isIconFailed(selectedPlugin.icon)"
          :src="selectedPlugin.icon"
          class="size-[18px] shrink-0 rounded-[4px] object-contain"
          alt=""
          draggable="false"
          @error="markIconFailed(selectedPlugin.icon)"
        />
        <div
          class="selector-title min-w-0 flex-1 truncate text-[12.5px] font-semibold text-[var(--z-fg)]"
        >
          {{ selectorTitle }}
        </div>
        <ZBadge size="xs" tone="neutral" class="shrink-0">
          {{ selectorCount }}
        </ZBadge>
      </div>

      <ZInput
        v-model="selectorQuery"
        size="md"
        icon="search"
        clearable
        class="shrink-0"
        :placeholder="selectorPlaceholder"
      />

      <div class="selector-list mt-2 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        <template v-if="selectedPlugin">
          <ZButton
            v-for="item in filteredPluginCommands"
            :key="item.commandId"
            variant="ghost"
            class="command-selector-item group flex h-auto w-full shrink-0 items-center justify-start gap-2.5 rounded-[8px] py-2 pr-2 pl-2.5 text-left font-normal whitespace-normal text-[var(--z-fg)] active:enabled:scale-100"
            :class="
              selectedCommandId === item.commandId
                ? 'bg-[var(--z-selection-bg)] hover:enabled:bg-[var(--z-selection-bg)]'
                : 'hover:enabled:bg-[var(--z-hover)]'
            "
            @click="handleSelectTarget(item)"
          >
            <ZAdaptiveIcon
              v-if="item.icon && !isIconFailed(item.icon)"
              :src="item.icon"
              class="size-8 shrink-0 rounded-[8px] object-contain"
              alt="指令图标"
              draggable="false"
              @error="markIconFailed(item.icon)"
            />
            <ZIconBox
              v-else
              size="sm"
              :tone="selectedCommandId === item.commandId ? 'accent' : 'default'"
            >
              <ZIcon name="command" :size="14" />
            </ZIconBox>
            <div class="min-w-0 flex-1">
              <div
                class="selector-item-title truncate text-[13px] leading-[1.35] font-medium text-[var(--z-fg)]"
              >
                {{ item.cmdName }}
              </div>
              <div
                class="mt-0.5 truncate text-[11.5px] leading-[1.35] text-[var(--z-fg-secondary)]"
              >
                {{ item.subtitle }}
              </div>
            </div>
            <ZIcon
              v-if="selectedCommandId === item.commandId"
              name="check"
              :size="14"
              :stroke-width="2.2"
              class="shrink-0 text-[var(--z-accent)]"
            />
          </ZButton>
          <div
            v-if="filteredPluginCommands.length === 0"
            class="rounded-[8px] border border-dashed border-[var(--z-divider)] bg-[color-mix(in_srgb,var(--z-control)_50%,transparent)] px-3 py-4 text-center text-[12px] text-[var(--z-fg-secondary)]"
          >
            暂无匹配的指令
          </div>
        </template>

        <template v-else>
          <ZButton
            v-for="plugin in filteredPlugins"
            :key="plugin.pluginName"
            variant="ghost"
            class="plugin-selector-item group flex h-auto w-full shrink-0 items-center justify-start gap-2.5 rounded-[8px] py-2 pr-2 pl-2.5 text-left font-normal whitespace-normal text-[var(--z-fg)] hover:enabled:bg-[var(--z-hover)] active:enabled:scale-100"
            @click="handleSelectPlugin(plugin.pluginName)"
          >
            <ZAdaptiveIcon
              v-if="plugin.icon && !isIconFailed(plugin.icon)"
              :src="plugin.icon"
              class="size-8 shrink-0 rounded-[8px] object-contain"
              alt="分组图标"
              draggable="false"
              @error="markIconFailed(plugin.icon)"
            />
            <ZIconBox
              v-else
              size="sm"
              :tone="currentTarget?.pluginName === plugin.pluginName ? 'accent' : 'default'"
            >
              <ZIcon name="command" :size="14" />
            </ZIconBox>
            <div class="min-w-0 flex-1">
              <div class="truncate text-[13px] leading-[1.35] font-medium text-[var(--z-fg)]">
                {{ plugin.pluginTitle }}
              </div>
              <div
                class="mt-0.5 truncate text-[11.5px] leading-[1.35] tabular-nums text-[var(--z-fg-secondary)]"
              >
                {{ plugin.commands.length }} 个指令
              </div>
            </div>
            <span
              v-if="currentTarget?.pluginName === plugin.pluginName"
              class="size-1.5 shrink-0 rounded-full bg-[var(--z-accent)]"
              aria-hidden="true"
            />
            <ZIcon
              name="chevron-right"
              :size="14"
              class="shrink-0 text-[var(--z-fg-muted)] opacity-60 transition-[transform,opacity] duration-150 group-hover:translate-x-0.5 group-hover:opacity-100 motion-reduce:transition-none"
            />
          </ZButton>
          <div
            v-if="filteredPlugins.length === 0"
            class="rounded-[8px] border border-dashed border-[var(--z-divider)] bg-[color-mix(in_srgb,var(--z-control)_50%,transparent)] px-3 py-4 text-center text-[12px] text-[var(--z-fg-secondary)]"
          >
            暂无匹配的分组
          </div>
        </template>
      </div>
    </ZCard>
  </div>
</template>

<style scoped>
/* 保留 padding-inline-end: 12px 与自动滚动条以兼容 E2E 契约，并通过负右外边距让列表与搜索框右缘对齐。 */
.selector-list {
  padding-block: 3px;
  padding-inline-start: 3px;
  padding-inline-end: 12px;
  margin-inline-start: -3px;
  margin-inline-end: -12px;
  scrollbar-width: auto;
}
</style>
