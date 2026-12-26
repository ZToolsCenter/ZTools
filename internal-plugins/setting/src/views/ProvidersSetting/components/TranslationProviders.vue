<script setup lang="ts">
import {
  ZBadge,
  ZButton,
  ZCard,
  ZEmpty,
  ZSettingGroup,
  ZSettingRow,
  ZSwitch,
  type ZBadgeTone
} from '@ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useToast } from '@/components'

interface ProviderEntry {
  id: string
  type: 'translation'
  label: string
  description: string
  source: 'builtin' | 'plugin'
  pluginName?: string
  pluginPath?: string
  pluginLogo?: string
}

interface ProviderSettings {
  enabled: Partial<Record<'translation', string[]>>
  defaultId: Partial<Record<'translation', string>>
  params: Record<string, Record<string, unknown>>
}

const { success, error } = useToast()

const providers = ref<ProviderEntry[]>([])
const settings = ref<ProviderSettings>({ enabled: {}, defaultId: {}, params: {} })
const loading = ref(true)
// 内置 Bergamot 引擎状态
const engineStatus = ref<'idle' | 'downloading' | 'initializing' | 'ready' | 'error'>('idle')
const engineError = ref('')
const engineEnabled = ref(false)

const enabledIds = computed(() => new Set(settings.value.enabled.translation || []))
const defaultId = computed(() => settings.value.defaultId.translation)
const pluginProviders = computed(() => providers.value.filter((p) => p.source === 'plugin'))

async function load(): Promise<void> {
  loading.value = true
  try {
    const [allRes, setRes] = await Promise.all([
      window.ztools.internal.providers.getAll('translation'),
      window.ztools.internal.providers.getSettings()
    ])
    if (allRes.success && allRes.data) providers.value = allRes.data
    if (setRes.success && setRes.data) settings.value = setRes.data
  } catch (err) {
    console.error('加载翻译提供商失败:', err)
    error('加载翻译提供商失败')
  } finally {
    loading.value = false
  }
}

function isEnabled(p: ProviderEntry): boolean {
  return enabledIds.value.has(p.id)
}

function isDefault(p: ProviderEntry): boolean {
  return defaultId.value === p.id
}

async function handleToggle(p: ProviderEntry, enabled: boolean): Promise<void> {
  try {
    const res = await window.ztools.internal.providers.setEnabled(p.id, enabled)
    if (res.success && res.data) {
      settings.value = res.data
      success(enabled ? '已启用' : '已禁用')
    } else {
      error(res.error || '操作失败')
    }
  } catch (err) {
    console.error('切换翻译提供商失败:', err)
    error('操作失败')
  }
}

async function handleSetDefault(p: ProviderEntry): Promise<void> {
  try {
    const res = await window.ztools.internal.providers.setDefault('translation', p.id)
    if (res.success && res.data) {
      settings.value = res.data
      success(`已设为默认：${p.label}`)
    } else {
      error(res.error || '操作失败')
    }
  } catch (err) {
    console.error('设置默认翻译提供商失败:', err)
    error('操作失败')
  }
}

// 内置 Bergamot 引擎开关与状态轮询
const bergamot = computed(() => providers.value.find((p) => p.id === 'builtin-bergamot'))

/**
 * 同步引擎开关及实际加载状态，待命期间开关仍然开启。
 * @returns 状态刷新完成的 Promise。
 */
async function refreshEngineStatus(): Promise<void> {
  try {
    const res = await window.ztools.internal.providers.getTranslationStatus()
    engineEnabled.value = res.enabled
    engineStatus.value = res.status
    engineError.value = res.error || ''
  } catch {
    /* 下次轮询重新同步 */
  }
}

/**
 * 保存用户开关并刷新状态，加载和空闲回收由主进程负责。
 * @param enabled 是否启用离线翻译。
 * @returns 操作完成的 Promise。
 */
async function handleBergamotToggle(enabled: boolean): Promise<void> {
  try {
    await window.ztools.internal.providers.setTranslationEnabled(enabled)
    await refreshEngineStatus()
  } catch (err) {
    console.error('切换翻译引擎失败:', err)
    error('切换翻译引擎失败')
  }
}

// 仅在引擎启用且面板可见时发起查询；离开页面即清理轮询。
watch(engineEnabled, (enabled, _, onCleanup) => {
  if (!enabled) return
  const timer = setInterval(() => {
    if (!document.hidden) void refreshEngineStatus()
  }, 1500)
  onCleanup(() => clearInterval(timer))
})

const engineStatusText = computed(() => {
  switch (engineStatus.value) {
    case 'downloading':
      return '正在下载翻译模型...'
    case 'initializing':
      return '正在初始化翻译引擎...'
    case 'ready':
      return '翻译引擎就绪'
    case 'error':
      return '翻译引擎初始化失败'
    default:
      return engineEnabled.value ? '待命，翻译时加载' : ''
  }
})

const engineStatusTone = computed<ZBadgeTone>(() => {
  if (engineStatus.value === 'ready') return 'success'
  if (engineStatus.value === 'error') return 'danger'
  return 'accent'
})

onMounted(() => {
  void load()
  void refreshEngineStatus()
})
</script>

<template>
  <div class="flex flex-1 flex-col gap-4">
    <!-- 内置 Bergamot 引擎设置分组 -->
    <ZSettingGroup title="内置离线引擎">
      <ZSettingRow
        label="离线翻译引擎（内置）"
        description="选中文字触发超级面板时，自动翻译为中文显示（使用 Bergamot 离线翻译引擎，首次启用需下载约 55MB 模型）"
      >
        <template #badge>
          <ZBadge v-if="bergamot" tone="accent">内置</ZBadge>
          <ZBadge v-if="engineStatusText" :tone="engineStatusTone">{{ engineStatusText }}</ZBadge>
        </template>
        <ZSwitch
          :model-value="engineEnabled"
          aria-label="启用离线翻译引擎"
          @change="handleBergamotToggle"
        />
      </ZSettingRow>
      <div
        v-if="engineStatus === 'error' && engineError"
        class="bg-[var(--z-danger-soft)] px-4 py-2.5 text-[12px] leading-relaxed text-[var(--z-danger)]"
      >
        {{ engineError }}
      </div>
    </ZSettingGroup>

    <!-- 插件翻译提供商列表 -->
    <section v-if="pluginProviders.length > 0" class="flex flex-col gap-2">
      <h3
        class="m-0 px-1 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
      >
        插件翻译提供商
      </h3>
      <div class="flex flex-col gap-2.5">
        <ZCard
          v-for="p in pluginProviders"
          :key="p.id"
          padding="lg"
          class="flex items-center justify-between gap-4"
        >
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <img
                v-if="p.pluginLogo"
                :src="p.pluginLogo"
                class="size-5 shrink-0 rounded-[4px] object-contain"
                alt=""
                @error="($event.target as HTMLImageElement).style.display = 'none'"
              />
              <h4 class="m-0 text-[14px] font-semibold text-[var(--z-fg)]">{{ p.label }}</h4>
              <ZBadge tone="purple">插件</ZBadge>
              <span v-if="p.pluginName" class="text-[11.5px] text-[var(--z-fg-secondary)]">
                来自：{{ p.pluginName }}
              </span>
            </div>
            <p
              v-if="p.description"
              class="mt-1.5 mb-0 text-[12px] leading-relaxed text-[var(--z-fg-secondary)]"
            >
              {{ p.description }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-2.5">
            <ZButton
              size="sm"
              :variant="isDefault(p) ? 'primary' : 'default'"
              :disabled="!isEnabled(p)"
              @click="handleSetDefault(p)"
            >
              {{ isDefault(p) ? '默认' : '设为默认' }}
            </ZButton>
            <ZSwitch
              size="sm"
              :model-value="isEnabled(p)"
              :aria-label="`启用${p.label}翻译提供商`"
              @change="handleToggle(p, $event)"
            />
          </div>
        </ZCard>
      </div>
    </section>

    <!-- 空状态（仅当既无内置也无插件且引擎未启用时） -->
    <ZEmpty
      v-if="!loading && providers.length === 0 && engineStatus === 'idle'"
      title="暂无翻译提供商"
      description="启用上方离线引擎，或安装支持翻译的插件即可接入"
      class="min-h-[240px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
    />
  </div>
</template>
