<script setup lang="ts">
import {
  useClipboardCopy,
  ZAccordion,
  ZBadge,
  ZButton,
  ZEmpty,
  ZIcon,
  ZJsonViewer,
  ZPageShell,
  ZSettingGroup,
  ZSettingRow,
  ZSwitch,
  type ZAccordionItem
} from '@ui'
import { Server } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useToast, DetailPanel } from '@/components'

const { success, error } = useToast()
const { copy } = useClipboardCopy()

const MCP_PORT = 36579
const MCP_DISABLED_PLUGINS_KEY = 'settings-mcp-disabled-plugins'

interface McpToolEntry {
  pluginName: string
  pluginPath: string
  pluginLogo?: string
  toolName: string
  mcpName: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  enabled: boolean
}

interface McpPluginGroup {
  pluginName: string
  pluginPath: string
  pluginLogo?: string
  enabled: boolean
  tools: McpToolEntry[]
}

const enabled = ref(false)
const apiKey = ref('')
const running = ref(false)
const mcpTools = ref<McpToolEntry[]>([])
const savingPluginPath = ref('')
const selectedTool = ref<McpToolEntry | null>(null)

const mcpEndpoint = computed(() => `http://127.0.0.1:${MCP_PORT}/mcp`)
const mcpEndpointWithKey = computed(
  () => `${mcpEndpoint.value}?key=${encodeURIComponent(apiKey.value)}`
)
const selectedToolSchema = computed(() => {
  if (!selectedTool.value) return null
  return {
    description: selectedTool.value.description,
    inputSchema: selectedTool.value.inputSchema,
    ...(selectedTool.value.outputSchema !== undefined
      ? { outputSchema: selectedTool.value.outputSchema }
      : {})
  }
})

const pluginGroups = computed<McpPluginGroup[]>(() => {
  const groups = new Map<string, McpPluginGroup>()

  for (const tool of [...mcpTools.value].sort((a, b) => a.mcpName.localeCompare(b.mcpName))) {
    const current = groups.get(tool.pluginPath)
    if (current) {
      current.tools.push(tool)
      continue
    }

    groups.set(tool.pluginPath, {
      pluginName: tool.pluginName,
      pluginPath: tool.pluginPath,
      pluginLogo: tool.pluginLogo,
      enabled: tool.enabled,
      tools: [tool]
    })
  }

  return [...groups.values()].sort((a, b) => a.pluginName.localeCompare(b.pluginName))
})

const pluginAccordionItems = computed<ZAccordionItem<McpPluginGroup>[]>(() =>
  pluginGroups.value.map((plugin) => ({
    value: plugin.pluginPath,
    data: plugin
  }))
)

/**
 * 复制 MCP 服务地址或密钥内容（支持 Electron 非焦点下的 legacy 降级）并提示用户。
 *
 * @param text 待复制的文本。
 * @param message 复制成功提示语。
 * @returns 复制流程完成后结束的 Promise。
 */
async function copyText(text: string, message: string): Promise<void> {
  // 仅在剪贴板 API 或 execCommand('copy') 明确返回 true 时提示成功。
  const ok = await copy(text)
  if (ok) {
    success(message)
  } else {
    error('复制失败')
  }
}

async function loadConfig(): Promise<void> {
  try {
    const [configResult, statusResult, toolsResult] = await Promise.all([
      window.ztools.internal.mcpServerGetConfig(),
      window.ztools.internal.mcpServerStatus(),
      window.ztools.internal.mcpServerTools()
    ])

    if (configResult.success && configResult.config) {
      enabled.value = configResult.config.enabled
      apiKey.value = configResult.config.apiKey
    }
    if (statusResult.success) {
      running.value = statusResult.running ?? false
    }
    if (toolsResult.success) {
      mcpTools.value = toolsResult.data || []
    }
  } catch (err) {
    console.error('加载 MCP 服务配置失败:', err)
  }
}

/**
 * 保存 MCP 服务配置，并更新页面上的监听状态。
 * @returns 设置处理结束后完成的 Promise。
 */
async function saveConfig(): Promise<void> {
  try {
    const result = await window.ztools.internal.mcpServerSaveConfig({
      enabled: enabled.value,
      port: MCP_PORT,
      apiKey: apiKey.value
    })

    // 启动或重启失败时也从主进程刷新实际服务状态。
    if (!result.success) {
      error(`保存失败：${result.error}`)
    } else if (result.config) {
      apiKey.value = result.config.apiKey
    }

    const statusResult = await window.ztools.internal.mcpServerStatus()
    running.value = statusResult.success ? (statusResult.running ?? false) : false
  } catch (err: unknown) {
    error(`保存失败：${err instanceof Error ? err.message : '未知错误'}`)
  }
}

async function handleServiceToggle(): Promise<void> {
  await saveConfig()
}

async function togglePlugin(plugin: McpPluginGroup, value: boolean): Promise<void> {
  try {
    savingPluginPath.value = plugin.pluginPath
    const current = await window.ztools.internal.dbGet(MCP_DISABLED_PLUGINS_KEY)
    const disabled = new Set<string>(
      Array.isArray(current) ? current.filter((item: unknown) => typeof item === 'string') : []
    )

    if (value) {
      disabled.delete(plugin.pluginPath)
    } else {
      disabled.add(plugin.pluginPath)
    }

    await window.ztools.internal.dbPut(MCP_DISABLED_PLUGINS_KEY, [...disabled])
    await loadConfig()
  } catch (err: unknown) {
    error(`更新插件状态失败：${err instanceof Error ? err.message : '未知错误'}`)
  } finally {
    savingPluginPath.value = ''
  }
}

function openToolDetail(tool: McpToolEntry): void {
  selectedTool.value = tool
}

function closeToolDetail(): void {
  selectedTool.value = null
}

onMounted(() => {
  loadConfig()
})
</script>

<template>
  <div class="relative h-full overflow-hidden bg-[var(--z-canvas)]">
    <Transition name="list-slide">
      <ZPageShell
        v-show="!selectedTool"
        title="MCP 服务"
        :description="`通过端口 ${MCP_PORT} 暴露插件 MCP 工具`"
        class="absolute inset-0"
      >
        <template #actions>
          <div
            class="header-toggle inline-flex min-h-[32px] shrink-0 items-center gap-2.5 rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-1 pr-2.5 pl-3 shadow-[var(--z-card-shadow)]"
          >
            <label
              for="mcp-service-toggle"
              class="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[12.5px] font-medium text-[var(--z-fg)]"
            >
              <span
                class="size-1.5 rounded-full transition-colors duration-150"
                :class="
                  enabled && running
                    ? 'bg-[var(--z-success)]'
                    : enabled
                      ? 'bg-[var(--z-warning)]'
                      : 'bg-[var(--z-fg-muted)]'
                "
              />
              MCP 服务
            </label>
            <ZSwitch
              id="mcp-service-toggle"
              v-model="enabled"
              size="sm"
              aria-label="MCP 服务"
              @change="handleServiceToggle"
            />
          </div>
        </template>

        <template v-if="enabled">
          <ZSettingGroup title="服务配置">
            <ZSettingRow label="服务地址" vertical>
              <template #badge>
                <ZBadge :tone="running ? 'success' : 'neutral'">
                  <span
                    class="size-1.5 rounded-full"
                    :class="running ? 'bg-[var(--z-success)]' : 'bg-[var(--z-fg-muted)]'"
                  />
                  {{ running ? '运行中' : '未启动' }}
                </ZBadge>
              </template>
              <div class="flex w-full items-center gap-2">
                <code
                  class="flex min-h-[32px] min-w-0 flex-1 items-center break-all rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] px-3 py-1 font-mono text-[12.5px] tabular-nums text-[var(--z-fg)] select-text"
                >
                  {{ mcpEndpoint }}
                </code>
                <ZButton variant="solid" @click="copyText(mcpEndpointWithKey, '带密钥地址已复制')">
                  复制
                </ZButton>
              </div>
            </ZSettingRow>
          </ZSettingGroup>

          <section class="flex flex-1 flex-col gap-2">
            <div class="flex items-end justify-between gap-3 px-1">
              <div>
                <div class="flex items-center gap-2">
                  <h3
                    class="m-0 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
                  >
                    支持 MCP 的插件
                  </h3>
                  <ZBadge tone="neutral" class="tabular-nums">
                    {{ pluginGroups.length }}
                  </ZBadge>
                </div>
                <p class="mt-0.5 mb-0 text-[11.5px] leading-relaxed text-[var(--z-fg-muted)]">
                  关闭某个插件后，它的所有 MCP 工具都会从服务端隐藏。
                </p>
              </div>
            </div>

            <ZAccordion v-if="pluginAccordionItems.length" :items="pluginAccordionItems">
              <template #trigger="{ data: plugin, open }">
                <ZButton
                  variant="ghost"
                  class="!h-auto w-full !justify-start !rounded-none !border-0 !bg-transparent !py-3 !pr-[64px] !pl-4 text-left hover:!bg-[var(--z-surface-hover)] active:enabled:!scale-100 focus-visible:!shadow-[inset_0_0_0_2px_var(--z-accent)]"
                >
                  <div class="flex min-w-0 items-center gap-2.5">
                    <ZIcon
                      name="chevron-down"
                      :size="12"
                      class="shrink-0 text-[var(--z-fg-secondary)] transition-transform duration-200"
                      :class="open ? 'rotate-0' : '-rotate-90'"
                    />
                    <img
                      v-if="plugin.pluginLogo"
                      :src="plugin.pluginLogo"
                      :alt="plugin.pluginName"
                      class="size-7 shrink-0 rounded-[6px] object-contain"
                    />
                    <div
                      v-else
                      class="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] bg-[var(--z-control)] text-[12.5px] font-semibold text-[var(--z-fg-secondary)]"
                    >
                      {{ plugin.pluginName.slice(0, 1) }}
                    </div>
                    <div class="flex min-w-0 flex-col gap-0.5">
                      <span class="truncate text-[13.5px] font-medium text-[var(--z-fg)]">
                        {{ plugin.pluginName }}
                      </span>
                      <span class="text-[11.5px] tabular-nums text-[var(--z-fg-secondary)]">
                        {{ plugin.tools.length }} 个工具 ·
                        {{ plugin.enabled ? '已暴露' : '已禁用' }}
                      </span>
                    </div>
                  </div>
                </ZButton>
              </template>

              <template #trigger-aside="{ data: plugin }">
                <ZSwitch
                  size="sm"
                  :model-value="plugin.enabled"
                  :disabled="savingPluginPath === plugin.pluginPath"
                  :aria-label="plugin.pluginName"
                  @change="togglePlugin(plugin, $event)"
                />
              </template>

              <template #content="{ data: plugin }">
                <div
                  class="flex flex-col gap-2 border-t border-solid border-[var(--z-divider)] px-4 pt-3 pb-3.5"
                >
                  <div
                    v-for="tool in plugin.tools"
                    :key="tool.mcpName"
                    class="rounded-[7px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-3 py-2.5"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex min-w-0 flex-wrap items-center gap-2">
                        <code
                          class="font-mono text-[12px] font-medium text-[var(--z-fg)] select-text"
                        >
                          {{ tool.mcpName }}
                        </code>
                        <code
                          class="font-mono text-[11.5px] text-[var(--z-fg-secondary)] select-text"
                        >
                          {{ tool.toolName }}
                        </code>
                      </div>
                      <ZButton size="sm" @click="openToolDetail(tool)">详情</ZButton>
                    </div>
                    <p
                      class="mt-1.5 mb-0 text-[12.5px] leading-relaxed text-[var(--z-fg-secondary)]"
                    >
                      {{ tool.description }}
                    </p>
                  </div>
                </div>
              </template>
            </ZAccordion>

            <ZEmpty
              v-else
              framed
              title="暂无 MCP 工具"
              description="当前没有插件声明 MCP 工具"
              class="min-h-[240px] flex-1"
            />
          </section>
        </template>

        <ZEmpty
          v-else
          framed
          :icon="Server"
          title="MCP 服务未开启"
          description="开启右上角「MCP 服务」开关后，外部 MCP 客户端可连接并调用插件工具"
          class="min-h-[300px] flex-1"
        />
      </ZPageShell>
    </Transition>

    <Transition name="slide">
      <DetailPanel
        v-if="selectedTool"
        :title="selectedTool.toolName"
        :subtitle="`${selectedTool.pluginName} · ${selectedTool.mcpName}`"
        @back="closeToolDetail"
      >
        <div class="px-5 py-3.5">
          <div class="mx-auto max-w-[840px]">
            <ZJsonViewer :data="selectedToolSchema" :deep="4" :virtual-height="460" />
          </div>
        </div>
      </DetailPanel>
    </Transition>
  </div>
</template>
