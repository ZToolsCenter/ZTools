<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import { ZBadge, ZButton, ZCard, ZCollapsible, ZEmpty, ZIcon, ZSpinner, ZSwitch } from '@ui'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useToast } from '@/components'
import { ACCOUNT_CHANGED_EVENT } from '@/composables/useZToolsAccount'
import { weightedSearch } from '@/utils'
import { AiProviderEditor, OfficialAiCredits } from './components'
import { useZtoolsSubInput } from '@/composables'
import type {
  AiInputModality,
  AiProvider,
  AiProviderInput,
  AiProviderStore,
  OfficialAiProviderStatus
} from '@shared/aiProviderShared'
import { AI_API_FORMAT_OPTIONS } from '@shared/aiProviderShared'
import type { OfficialAiModel } from '@shared/aiProviderShared'

defineProps<{
  /** 外层提供商页面提供的详情覆盖层容器 */
  overlayTarget?: HTMLElement | null
}>()

const emit = defineEmits<{
  'editor-visible-change': [visible: boolean]
}>()

const { success, error, confirm } = useToast()
const store = ref<AiProviderStore>({ version: 2, providers: [] })
const loading = ref(true)
const isWorking = ref(false)
const showEditor = ref(false)
const editingProvider = ref<AiProvider | null>(null)
const isCopyingProvider = ref(false)
const officialProvider = ref<OfficialAiProviderStatus | null>(null)
const officialError = ref('')
const officialModelsExpanded = ref(false)
const officialPrimaryModels = computed<OfficialAiModel[]>(
  () => officialProvider.value?.catalog.models.slice(0, 3) ?? []
)
const officialOverflowModels = computed<OfficialAiModel[]>(
  () => officialProvider.value?.catalog.models.slice(3) ?? []
)
let officialProviderRequestId = 0
const { value: searchQuery } = useZtoolsSubInput('', '搜索 AI 供应商或模型...')

const providerCount = computed(() => store.value.providers.length)
const modelCount = computed(() =>
  store.value.providers.reduce((sum, item) => sum + item.selectedModels.length, 0)
)

watch(showEditor, (visible) => {
  // 通知父级提供商壳层同步主列表显隐状态。
  emit('editor-visible-change', visible)
})

const filteredProviders = computed(() =>
  weightedSearch(store.value.providers, searchQuery.value || '', [
    { value: (provider) => provider.name, weight: 10 },
    { value: (provider) => provider.apiUrl, weight: 6 },
    {
      value: (provider) => provider.selectedModels.map((model) => model.modelId).join(' '),
      weight: 4
    }
  ])
)

/**
 * 从主进程加载完整的 AI 供应商文档。
 * @returns 操作完成后结束的 Promise
 */
async function loadProviders(): Promise<void> {
  loading.value = true
  try {
    const [result] = await Promise.all([
      window.ztools.internal.aiProviders.getAll(),
      loadOfficialProvider()
    ])
    if (result.success && result.data) {
      store.value = result.data
    } else {
      error(result.error || '加载 AI 供应商失败')
    }
  } catch (cause) {
    console.error('加载 AI 供应商失败:', cause)
    error('加载 AI 供应商失败')
  } finally {
    loading.value = false
  }
}

/**
 * 从主进程刷新官方模型及当前账号登录状态。
 * @returns 官方模型状态刷新完成后结束的 Promise
 */
async function loadOfficialProvider(): Promise<void> {
  const requestId = ++officialProviderRequestId
  try {
    const result = await window.ztools.internal.aiProviders.getOfficial()
    // 账号快速切换时只允许最后一次请求更新页面状态。
    if (requestId !== officialProviderRequestId) return
    if (result.success && result.data) {
      officialProvider.value = result.data
      officialError.value = ''
    } else {
      officialProvider.value = null
      officialError.value = result.error || '官方模型暂不可用'
    }
  } catch (cause) {
    if (requestId !== officialProviderRequestId) return
    console.error('加载 ZTools 官方模型失败:', cause)
    officialProvider.value = null
    officialError.value = '官方模型暂不可用'
  }
}

/**
 * 响应登录、退出或账号切换并刷新官方模型可用状态。
 * @returns 无返回值
 */
function handleAccountChanged(): void {
  void loadOfficialProvider()
}

/**
 * 打开新建供应商编辑面板。
 * @returns 无返回值
 */
function showAddEditor(): void {
  editingProvider.value = null
  isCopyingProvider.value = false
  showEditor.value = true
}

/**
 * 打开指定供应商的编辑面板。
 * @param provider 要编辑的供应商
 * @returns 无返回值
 */
function handleEdit(provider: AiProvider): void {
  editingProvider.value = provider
  isCopyingProvider.value = false
  showEditor.value = true
}

/**
 * 打开指定供应商的可编辑副本，并为副本生成不重名的名称。
 * @param provider 要复制的供应商
 * @returns 无返回值
 */
function handleCopy(provider: AiProvider): void {
  const existingNames = new Set(store.value.providers.map((item) => item.name.trim().toLowerCase()))
  const baseName = `${provider.name} 副本`
  let copyName = baseName
  let sequence = 2
  while (existingNames.has(copyName.trim().toLowerCase())) {
    copyName = `${baseName} ${sequence}`
    sequence += 1
  }

  // 复制时去掉内部 ID，保存时必须走新增接口；模型配置由编辑器重新建立响应式副本。
  editingProvider.value = {
    ...provider,
    id: '',
    name: copyName,
    selectedModels: provider.selectedModels.map((model) => ({ ...model }))
  }
  isCopyingProvider.value = true
  showEditor.value = true
}

/**
 * 关闭供应商编辑面板并清理编辑目标。
 * @returns 无返回值
 */
function closeEditor(): void {
  showEditor.value = false
  editingProvider.value = null
  isCopyingProvider.value = false
}

/**
 * 供应商编辑面板开始离场时立即隔离键盘焦点，防止滑出期间 Enter/Space 误触旧按钮。
 *
 * @param el 正在执行离场过渡的编辑面板根元素。
 * @returns 无返回值。
 */
function handleEditorBeforeLeave(el: Element): void {
  // 立即标记为 inert 并清理内部残留焦点。
  const target = el as HTMLElement
  target.inert = true
  if (document.activeElement instanceof HTMLElement && target.contains(document.activeElement)) {
    document.activeElement.blur()
  }
}

/**
 * 编辑面板离场过渡被取消时恢复交互能力。
 *
 * @param el 取消离场过渡的编辑面板根元素。
 * @returns 无返回值。
 */
function handleEditorLeaveCancelled(el: Element): void {
  // 面板重新进入可见状态时解除 inert。
  ;(el as HTMLElement).inert = false
}

/**
 * 新建或更新供应商，并在成功后刷新列表。
 * @param provider 供应商连接信息和已选模型
 * @returns 操作完成后结束的 Promise
 */
async function handleSave(provider: AiProviderInput): Promise<void> {
  if (!provider.name.trim() || !provider.apiUrl.trim() || !provider.apiKey.trim()) {
    error('请填写供应商名称、API 地址和密钥')
    return
  }
  if (provider.selectedModels.length === 0) {
    error('请至少选择一个模型')
    return
  }

  isWorking.value = true
  try {
    const result = provider.id
      ? await window.ztools.internal.aiProviders.update(provider)
      : await window.ztools.internal.aiProviders.add(provider)
    if (!result.success) {
      error(result.error || '保存供应商失败')
      return
    }

    success(provider.id ? '供应商已更新' : '供应商已添加')
    await loadProviders()
    closeEditor()
  } catch (cause) {
    console.error('保存 AI 供应商失败:', cause)
    error('保存供应商失败')
  } finally {
    isWorking.value = false
  }
}

/**
 * 确认后删除供应商及其全部模型。
 * @param provider 要删除的供应商
 * @returns 操作完成后结束的 Promise
 */
async function handleDelete(provider: AiProvider): Promise<void> {
  const confirmed = await confirm({
    message: `确定删除“${provider.name}”及其 ${provider.selectedModels.length} 个模型吗？`,
    title: '删除供应商',
    type: 'warning'
  })
  if (!confirmed) return

  isWorking.value = true
  try {
    const result = await window.ztools.internal.aiProviders.delete(provider.id)
    if (!result.success) {
      error(result.error || '删除供应商失败')
      return
    }
    success('供应商已删除')
    await loadProviders()
  } catch (cause) {
    console.error('删除 AI 供应商失败:', cause)
    error('删除供应商失败')
  } finally {
    isWorking.value = false
  }
}

/**
 * 开启或关闭供应商，并同步主进程返回的最新配置。
 * @param provider 要修改状态的供应商
 * @param enabled 是否允许插件发现和调用该供应商
 * @returns 操作完成后结束的 Promise
 */
async function handleToggleProvider(provider: AiProvider, enabled: boolean): Promise<void> {
  if (provider.enabled === enabled) return

  isWorking.value = true
  try {
    const result = await window.ztools.internal.aiProviders.setEnabled(provider.id, enabled)
    if (!result.success) {
      error(result.error || '更新供应商状态失败')
      return
    }
    if (result.data) store.value = result.data
    success(enabled ? '供应商已开启' : '供应商已关闭')
  } catch (cause) {
    console.error('更新 AI 供应商状态失败:', cause)
    error('更新供应商状态失败')
  } finally {
    isWorking.value = false
  }
}

/**
 * 将 API 密钥转换为适合列表展示的掩码。
 * @param apiKey 完整 API 密钥
 * @returns 掩码后的密钥
 */
function maskApiKey(apiKey: string): string {
  if (apiKey.length <= 8) return '********'
  return `${apiKey.slice(0, 4)}****${apiKey.slice(-4)}`
}

/**
 * 将接口格式枚举值转换为展示用标签。
 * @param apiFormat 供应商接口格式
 * @returns 格式标签
 */
function formatLabel(apiFormat: AiProvider['apiFormat']): string {
  return (
    AI_API_FORMAT_OPTIONS.find((option) => option.value === apiFormat)?.label ||
    'OpenAI Chat Completions'
  )
}

/**
 * 读取官方模型可展示的图标地址。
 * @param model 官方模型目录项
 * @returns 去除首尾空白后的图标地址
 */
function officialModelIcon(model: OfficialAiModel): string {
  return model.icon?.trim() || ''
}

/**
 * 判断官方模型是否支持指定输入模态，并为旧目录数据保留文本输入默认值。
 * @param model 官方模型目录项
 * @param modality 要检查的输入模态
 * @returns 模型是否支持该输入模态
 */
function officialModelSupportsModality(model: OfficialAiModel, modality: AiInputModality): boolean {
  const modalities = model.capabilities.inputModalities
  return modalities?.length ? modalities.includes(modality) : modality === 'text'
}

/**
 * 将上下文窗口 token 数格式化为紧凑文本。
 * @param value 上下文窗口 token 数
 * @returns 使用 K 或 M 单位的上下文窗口文本
 */
function formatContextWindow(value: number): string {
  if (value >= 1_048_576 && value % 1_048_576 === 0) return `${value / 1_048_576}M`
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}K`
  return `${Math.round(value / 1024)}K`
}

onMounted(() => {
  // 先订阅账号变化，避免首次加载期间完成登录时漏掉刷新事件。
  window.addEventListener(ACCOUNT_CHANGED_EVENT, handleAccountChanged)
  void loadProviders()
})

onBeforeUnmount(() => {
  window.removeEventListener(ACCOUNT_CHANGED_EVENT, handleAccountChanged)
  // 使卸载前仍在执行的请求失效，禁止回写已销毁页面。
  officialProviderRequestId += 1
  emit('editor-visible-change', false)
})

defineExpose({
  showAddEditor,
  providerCount,
  modelCount
})
</script>

<template>
  <div class="flex flex-1 flex-col gap-2">
    <div
      v-if="loading && !officialProvider && store.providers.length === 0"
      class="flex min-h-[280px] flex-1 flex-col items-center justify-center py-12"
    >
      <ZSpinner size="md" label="正在加载供应商..." class="flex-col gap-3" />
    </div>

    <!-- 官方模型卡片 -->
    <ZCard
      v-if="officialProvider"
      role="article"
      padding="none"
      :hoverable="false"
      class="provider-item px-4 py-3.5"
    >
      <header class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex min-w-0 items-center gap-2">
          <h3 class="m-0 text-[14.5px] font-semibold text-[var(--z-fg)]">
            {{ officialProvider.catalog.provider.name }}
          </h3>
          <ZBadge tone="accent">官方</ZBadge>
        </div>
        <div class="flex flex-wrap items-center justify-end gap-1.5">
          <OfficialAiCredits v-if="officialProvider.loggedIn" />
          <span v-else class="text-[12px] text-[var(--z-fg-secondary)]">
            登录 ZTools 账号后可调用
          </span>
        </div>
      </header>
      <div
        class="official-model-table-wrap relative mt-2.5 overflow-x-hidden rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)]"
      >
        <div class="official-model-table-scroller">
          <table
            class="official-model-table w-full min-w-0 table-fixed border-separate border-spacing-0 text-[12px] text-[var(--z-fg)]"
            :class="
              officialOverflowModels.length > 0 && officialModelsExpanded && 'has-overflow-rows'
            "
          >
            <colgroup>
              <col class="w-[29%]" />
              <col class="w-[11%]" />
              <col class="w-[9%]" />
              <col class="w-[9%]" />
              <col class="w-[13%]" />
              <col class="w-[11%]" />
              <col class="w-[18%]" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">模型</th>
                <th scope="col">上下文</th>
                <th scope="col">输入</th>
                <th scope="col">输出</th>
                <th scope="col">缓存读取</th>
                <th scope="col">模态</th>
                <th scope="col">思考</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="model in officialPrimaryModels"
                :key="model.id"
                class="transition-colors duration-150 hover:bg-[var(--z-surface-hover)]"
              >
                <td class="min-w-0">
                  <span class="flex min-w-0 items-center gap-[7px]">
                    <img
                      v-if="officialModelIcon(model)"
                      class="size-[20px] shrink-0 object-contain"
                      :src="officialModelIcon(model)"
                      :alt="model.name || model.id"
                    />
                    <span
                      v-else
                      class="grid size-[20px] shrink-0 place-items-center rounded-[4px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg-secondary)]"
                      aria-hidden="true"
                    >
                      <ZIcon name="brain" :size="12" />
                    </span>
                    <span class="flex min-w-0 flex-col">
                      <strong class="truncate text-[12px] font-semibold text-[var(--z-fg)]">
                        {{ model.name || model.id }}
                      </strong>
                    </span>
                  </span>
                </td>
                <td>
                  <ZBadge tone="neutral" class="tabular-nums">
                    {{ formatContextWindow(model.capabilities.contextWindow) }}
                  </ZBadge>
                </td>
                <td class="tabular-nums">{{ model.pricing?.input || '—' }}</td>
                <td class="tabular-nums">{{ model.pricing?.output || '—' }}</td>
                <td class="tabular-nums">
                  {{ model.pricing?.cacheRead || '—' }}
                </td>
                <td>
                  <span
                    class="inline-flex min-w-[34px] items-center justify-end gap-1.5 text-[var(--z-fg-secondary)]"
                    role="img"
                    :aria-label="
                      officialModelSupportsModality(model, 'image')
                        ? '支持文本和图片输入'
                        : '支持文本输入'
                    "
                  >
                    <ZTooltip
                      v-if="officialModelSupportsModality(model, 'text')"
                      content="文本输入"
                    >
                      <span
                        class="inline-flex size-3.5 shrink-0 items-center justify-center"
                        aria-hidden="true"
                      >
                        <ZIcon name="text" :size="14" />
                      </span>
                    </ZTooltip>
                    <ZTooltip
                      v-if="officialModelSupportsModality(model, 'image')"
                      content="图片输入"
                    >
                      <span
                        class="inline-flex size-3.5 shrink-0 items-center justify-center"
                        aria-hidden="true"
                      >
                        <ZIcon name="image" :size="14" />
                      </span>
                    </ZTooltip>
                  </span>
                </td>
                <td>
                  <span v-if="model.capabilities.reasoning.supported">
                    {{
                      model.capabilities.reasoning.efforts.map((item) => item.label).join('、') ||
                      '—'
                    }}
                  </span>
                  <span v-else>—</span>
                </td>
              </tr>
            </tbody>
          </table>

          <ZCollapsible
            v-if="officialOverflowModels.length > 0"
            v-model:open="officialModelsExpanded"
            trigger-position="bottom"
          >
            <table
              class="official-model-table w-full min-w-0 table-fixed border-separate border-spacing-0 text-[12px] text-[var(--z-fg)]"
            >
              <colgroup>
                <col class="w-[29%]" />
                <col class="w-[11%]" />
                <col class="w-[9%]" />
                <col class="w-[9%]" />
                <col class="w-[13%]" />
                <col class="w-[11%]" />
                <col class="w-[18%]" />
              </colgroup>
              <tbody>
                <tr
                  v-for="model in officialOverflowModels"
                  :key="model.id"
                  class="transition-colors duration-150 hover:bg-[var(--z-surface-hover)]"
                >
                  <td class="min-w-0">
                    <span class="flex min-w-0 items-center gap-[7px]">
                      <img
                        v-if="officialModelIcon(model)"
                        class="size-[20px] shrink-0 object-contain"
                        :src="officialModelIcon(model)"
                        :alt="model.name || model.id"
                      />
                      <span
                        v-else
                        class="grid size-[20px] shrink-0 place-items-center rounded-[4px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg-secondary)]"
                        aria-hidden="true"
                      >
                        <ZIcon name="brain" :size="12" />
                      </span>
                      <span class="flex min-w-0 flex-col">
                        <strong class="truncate text-[12px] font-semibold text-[var(--z-fg)]">
                          {{ model.name || model.id }}
                        </strong>
                      </span>
                    </span>
                  </td>
                  <td>
                    <ZBadge tone="neutral" class="tabular-nums">
                      {{ formatContextWindow(model.capabilities.contextWindow) }}
                    </ZBadge>
                  </td>
                  <td class="tabular-nums">{{ model.pricing?.input || '—' }}</td>
                  <td class="tabular-nums">{{ model.pricing?.output || '—' }}</td>
                  <td class="tabular-nums">
                    {{ model.pricing?.cacheRead || '—' }}
                  </td>
                  <td>
                    <span
                      class="inline-flex min-w-[34px] items-center justify-end gap-1.5 text-[var(--z-fg-secondary)]"
                      role="img"
                      :aria-label="
                        officialModelSupportsModality(model, 'image')
                          ? '支持文本和图片输入'
                          : '支持文本输入'
                      "
                    >
                      <ZTooltip
                        v-if="officialModelSupportsModality(model, 'text')"
                        content="文本输入"
                      >
                        <span
                          class="inline-flex size-3.5 shrink-0 items-center justify-center"
                          aria-hidden="true"
                        >
                          <ZIcon name="text" :size="14" />
                        </span>
                      </ZTooltip>
                      <ZTooltip
                        v-if="officialModelSupportsModality(model, 'image')"
                        content="图片输入"
                      >
                        <span
                          class="inline-flex size-3.5 shrink-0 items-center justify-center"
                          aria-hidden="true"
                        >
                          <ZIcon name="image" :size="14" />
                        </span>
                      </ZTooltip>
                    </span>
                  </td>
                  <td>
                    <span v-if="model.capabilities.reasoning.supported">
                      {{
                        model.capabilities.reasoning.efforts.map((item) => item.label).join('、') ||
                        '—'
                      }}
                    </span>
                    <span v-else>—</span>
                  </td>
                </tr>
              </tbody>
            </table>

            <template #trigger="{ open }">
              <button
                type="button"
                class="appearance-none font-[inherit] flex h-7 w-full cursor-pointer items-center justify-center gap-1 border-0 border-t border-solid border-[var(--z-divider)] bg-transparent text-[11.5px] font-medium text-[var(--z-fg-secondary)] select-none outline-none transition-[background-color,color,box-shadow] duration-150 ease-out hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-accent)] active:bg-[var(--z-active)] focus-ring:shadow-[inset_0_0_0_2px_var(--z-accent)] motion-reduce:transition-none"
              >
                <ZIcon
                  name="chevron-down"
                  :size="12"
                  class="transition-transform duration-200"
                  :class="open && 'rotate-180'"
                />
                <span>{{
                  open ? '收起' : `展开全部（其余 ${officialOverflowModels.length} 个）`
                }}</span>
              </button>
            </template>
          </ZCollapsible>
        </div>
      </div>
    </ZCard>

    <ZCard
      v-else-if="officialError"
      padding="md"
      :hoverable="false"
      class="text-[12px] text-[var(--z-fg-secondary)]"
    >
      ZTools 官方模型：{{ officialError }}
    </ZCard>

    <!-- 自定义供应商列表 -->
    <ZCard
      v-for="provider in filteredProviders"
      :key="provider.id"
      role="article"
      padding="none"
      class="provider-item flex flex-col gap-3 px-4 py-3"
      :class="{ 'provider-disabled': !provider.enabled }"
    >
      <header class="flex items-start justify-between gap-4">
        <div class="provider-identity min-w-0 flex-1">
          <h3 class="m-0 mb-1 text-[14.5px] font-semibold text-[var(--z-fg)]">
            {{ provider.name }}
          </h3>
          <div class="truncate font-mono text-[12px] text-[var(--z-fg-secondary)]">
            {{ provider.apiUrl }}
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <ZTooltip :content="provider.enabled ? '关闭供应商' : '开启供应商'">
            <div class="mr-1.5 flex cursor-pointer items-center gap-2">
              <span
                class="hidden min-w-[36px] text-right text-[11.5px] text-[var(--z-fg-secondary)] sm:inline"
              >
                {{ provider.enabled ? '已开启' : '未开启' }}
              </span>
              <ZSwitch
                size="sm"
                :model-value="provider.enabled"
                :disabled="isWorking"
                :aria-label="provider.enabled ? '关闭供应商' : '开启供应商'"
                @change="handleToggleProvider(provider, $event)"
              />
            </div>
          </ZTooltip>
          <ZTooltip content="编辑供应商" :wrap-trigger="isWorking">
            <ZButton
              variant="icon"
              class="icon-btn"
              aria-label="编辑供应商"
              :disabled="isWorking"
              @click="handleEdit(provider)"
            >
              <ZIcon name="settings" :size="15" />
            </ZButton>
          </ZTooltip>
          <ZTooltip content="复制供应商" :wrap-trigger="isWorking">
            <ZButton
              variant="icon"
              class="icon-btn"
              aria-label="复制供应商"
              :disabled="isWorking"
              @click="handleCopy(provider)"
            >
              <ZIcon name="copy" :size="15" />
            </ZButton>
          </ZTooltip>
          <ZTooltip content="删除供应商" :wrap-trigger="isWorking">
            <ZButton
              variant="danger-icon"
              class="icon-btn"
              aria-label="删除供应商"
              :disabled="isWorking"
              @click="handleDelete(provider)"
            >
              <ZIcon name="trash" :size="15" />
            </ZButton>
          </ZTooltip>
        </div>
      </header>

      <div
        class="provider-meta flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] text-[var(--z-fg-secondary)]"
      >
        <span class="tabular-nums">{{ provider.selectedModels.length }} 个模型</span>
        <span>{{ formatLabel(provider.apiFormat) }}</span>
        <span class="font-mono tabular-nums">{{ maskApiKey(provider.apiKey) }}</span>
      </div>

      <div class="model-tags flex flex-wrap gap-1.5">
        <code
          v-for="model in provider.selectedModels"
          :key="model.ref"
          class="max-w-full break-all rounded-[4px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] px-2 py-0.5 font-mono text-[11.5px] leading-snug text-[var(--z-fg)]"
        >
          {{ model.modelId }}
        </code>
      </div>
    </ZCard>

    <ZEmpty
      v-if="!loading && !officialProvider && store.providers.length === 0"
      framed
      title="暂无 AI 供应商"
      description="添加供应商后选择需要使用的模型"
      class="min-h-[280px] flex-1"
    />

    <ZEmpty
      v-else-if="!loading && filteredProviders.length === 0 && (searchQuery || !officialProvider)"
      framed
      title="没有匹配的供应商或模型"
      class="min-h-[260px] flex-1"
    />

    <Teleport :to="overlayTarget || 'body'" :disabled="!overlayTarget">
      <Transition
        name="z-nav-next"
        @before-leave="handleEditorBeforeLeave"
        @leave-cancelled="handleEditorLeaveCancelled"
      >
        <AiProviderEditor
          v-if="showEditor"
          :editing-provider="editingProvider"
          :is-copying="isCopyingProvider"
          @back="closeEditor"
          @save="handleSave"
        />
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.official-model-table th,
.official-model-table td {
  box-sizing: border-box;
  overflow: hidden;
  padding: 5px 8px;
  border-bottom: 1px solid var(--z-divider);
  text-align: right;
  white-space: nowrap;
}

.official-model-table thead th {
  height: 28px;
  color: var(--z-fg-secondary);
  font-size: 11px;
  font-weight: 600;
}

.official-model-table tbody td {
  height: 32px;
}

.official-model-table:not(.has-overflow-rows) tbody tr:last-child td {
  border-bottom: 0;
}

.official-model-table th:first-child,
.official-model-table td:first-child {
  text-align: left;
}

.provider-disabled .provider-identity,
.provider-disabled .provider-meta,
.provider-disabled .model-tags {
  opacity: 0.52;
}

@media (max-width: 700px) {
  .official-model-table-wrap {
    overflow-x: auto;
  }

  .official-model-table-scroller {
    min-width: 560px;
  }
}
</style>
