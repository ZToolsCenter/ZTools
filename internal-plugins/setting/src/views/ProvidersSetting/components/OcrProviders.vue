<script setup lang="ts">
import { ZBadge, ZButton, ZCard, ZEmpty, ZSpinner, ZSwitch } from '@ui'
import { computed, onMounted, ref } from 'vue'
import { useToast } from '@/components'

interface ProviderEntry {
  id: string
  type: 'ocr'
  label: string
  description: string
  source: 'builtin' | 'plugin'
  pluginName?: string
  pluginPath?: string
  pluginLogo?: string
}

interface ProviderSettings {
  enabled: Partial<Record<'ocr', string[]>>
  defaultId: Partial<Record<'ocr', string>>
  params: Record<string, Record<string, unknown>>
}

const { success, error } = useToast()

const providers = ref<ProviderEntry[]>([])
const settings = ref<ProviderSettings>({ enabled: {}, defaultId: {}, params: {} })
const loading = ref(true)

const enabledIds = computed(() => new Set(settings.value.enabled.ocr || []))
const defaultId = computed(() => settings.value.defaultId.ocr)

async function load(): Promise<void> {
  loading.value = true
  try {
    const [allRes, setRes] = await Promise.all([
      window.ztools.internal.providers.getAll('ocr'),
      window.ztools.internal.providers.getSettings()
    ])
    if (allRes.success && allRes.data) providers.value = allRes.data
    if (setRes.success && setRes.data) settings.value = setRes.data
  } catch (err) {
    console.error('加载 OCR 提供商失败:', err)
    error('加载 OCR 提供商失败')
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
    console.error('切换 OCR 提供商失败:', err)
    error('操作失败')
  }
}

async function handleSetDefault(p: ProviderEntry): Promise<void> {
  try {
    const res = await window.ztools.internal.providers.setDefault('ocr', p.id)
    if (res.success && res.data) {
      settings.value = res.data
      success(`已设为默认：${p.label}`)
    } else {
      error(res.error || '操作失败')
    }
  } catch (err) {
    console.error('设置默认 OCR 提供商失败:', err)
    error('操作失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="flex flex-1 flex-col gap-4">
    <div
      v-if="loading && providers.length === 0"
      class="flex min-h-[280px] flex-1 flex-col items-center justify-center py-12"
    >
      <ZSpinner size="md" label="正在加载 OCR 提供商..." class="flex-col gap-3" />
    </div>

    <!-- 插件 OCR 提供商列表 -->
    <div v-else-if="providers.length > 0" class="flex flex-col gap-2">
      <ZCard
        v-for="p in providers"
        :key="p.id"
        padding="none"
        class="flex items-center justify-between gap-4 px-4 py-3"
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
            <h3 class="m-0 text-[14px] font-semibold text-[var(--z-fg)]">{{ p.label }}</h3>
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
            :active="isDefault(p)"
            :disabled="!isEnabled(p)"
            @click="handleSetDefault(p)"
          >
            {{ isDefault(p) ? '默认' : '设为默认' }}
          </ZButton>
          <ZSwitch
            size="sm"
            :model-value="isEnabled(p)"
            :aria-label="`启用${p.label}OCR提供商`"
            @change="handleToggle(p, $event)"
          />
        </div>
      </ZCard>
    </div>

    <!-- 空状态 -->
    <ZEmpty
      v-if="!loading && providers.length === 0"
      title="暂无 OCR 提供商"
      description="安装支持 OCR 的插件即可接入，安装后会在此列出"
      framed
      class="min-h-[280px] flex-1"
    />
  </div>
</template>
