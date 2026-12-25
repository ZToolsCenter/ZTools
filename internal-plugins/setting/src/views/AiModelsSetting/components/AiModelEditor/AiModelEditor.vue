<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import { ZBadge, ZButton, ZCheckbox, ZIcon, ZInput, ZSelect, ZSettingGroup } from '@ui'
import { computed, ref, watch } from 'vue'
import { BaseDialog, DetailPanel } from '@/components'
import {
  AI_API_FORMAT_OPTIONS,
  AI_REASONING_EFFORTS,
  DEFAULT_AI_API_FORMAT,
  type AiInputModality,
  type AiApiFormat,
  type AiReasoningConfig,
  type AiReasoningEffort,
  type AiReasoningProtocol,
  type AiReasoningResponseField,
  type AiTemperatureCapability,
  type AiProvider,
  type AiProviderInput,
  type AiProviderModelInput,
  type AiRemoteModel,
  normalizeAiApiFormat,
  normalizeAiModelCapabilities
} from '@shared/aiProviderShared'

interface Props {
  editingProvider: AiProvider | null
  isCopying?: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{
  back: []
  save: [provider: AiProviderInput]
}>()

const isEditing = computed(() => props.editingProvider !== null && !props.isCopying)
const editorTitle = computed(() => {
  if (props.isCopying) return '复制供应商'
  return isEditing.value ? '编辑供应商' : '添加供应商'
})
const showPassword = ref(false)
const fetching = ref(false)
const fetchError = ref('')
const saveError = ref('')
const modelQuery = ref('')
const remoteModelQuery = ref('')
const manualModelId = ref('')
const fetchedModels = ref<AiRemoteModel[]>([])
const selectedModelIds = ref<Set<string>>(new Set())
const selectedModelConfigs = ref<Record<string, AiProviderModelInput>>({})
const pendingModelIds = ref<Set<string>>(new Set())
const showModelDialog = ref(false)
const formData = ref({
  name: '',
  apiUrl: '',
  apiKey: '',
  apiFormat: DEFAULT_AI_API_FORMAT as AiApiFormat
})

/**
 * ZSelect 的 v-model 代理：组件发出的值类型宽于 AiApiFormat，
 * 经 normalizeAiApiFormat 归一化后写回表单，保证类型与取值合法。
 * @returns 可读写的 AiApiFormat 代理
 */
const apiFormatProxy = computed<string | number>({
  get: () => formData.value.apiFormat,
  set: (value) => {
    formData.value.apiFormat = normalizeAiApiFormat(value)
  }
})

const reasoningCapabilityOptions = [
  { value: 'provider-default', label: '供应商默认' },
  { value: 'unsupported', label: '不支持推理' },
  { value: 'custom', label: '自定义推理能力' }
]

const temperatureCapabilityOptions = [
  { value: 'unsupported', label: '不支持' },
  { value: 'fixed', label: '固定值' },
  { value: 'range', label: '可调范围' }
]

const reasoningProtocolOptions = [
  { value: 'auto', label: '自动' },
  { value: 'passthrough', label: '不发送参数' },
  { value: 'openai-compatible', label: 'OpenAI 兼容' },
  { value: 'deepseek', label: 'DeepSeek' }
]

const reasoningResponseFieldOptions = [
  { value: 'auto', label: '自动' },
  { value: 'reasoning_content', label: 'reasoning_content' },
  { value: 'reasoning', label: 'reasoning' },
  { value: 'reasoning_text', label: 'reasoning_text' },
  { value: 'reasoning_details', label: 'reasoning_details' }
]

const reasoningEffortLabels: Record<AiReasoningEffort, string> = {
  off: '关闭',
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高'
}
const filteredSelectedModelIds = computed(() => {
  const query = modelQuery.value.trim().toLowerCase()
  const modelIds = Array.from(selectedModelIds.value)
  if (!query) return modelIds
  return modelIds.filter((modelId) => modelId.toLowerCase().includes(query))
})

const filteredRemoteModels = computed(() => {
  const query = remoteModelQuery.value.trim().toLowerCase()
  if (!query) return fetchedModels.value
  return fetchedModels.value.filter((model) => model.id.toLowerCase().includes(query))
})

/**
 * 用编辑目标重置表单、远端模型缓存和选择状态。
 * @param provider 当前编辑的供应商；null 表示新建
 * @returns 无返回值
 */
function resetEditor(provider: AiProvider | null): void {
  formData.value = {
    name: provider?.name || '',
    apiUrl: provider?.apiUrl || '',
    apiKey: provider?.apiKey || '',
    apiFormat: provider?.apiFormat ?? DEFAULT_AI_API_FORMAT
  }
  fetchedModels.value = []
  selectedModelIds.value = new Set(provider?.selectedModels.map((model) => model.modelId) || [])
  selectedModelConfigs.value = Object.fromEntries(
    (provider?.selectedModels || []).map((model) => {
      const capabilities = normalizeAiModelCapabilities(model)
      return [
        model.modelId,
        {
          modelId: model.modelId,
          ...capabilities,
          temperature: capabilities.temperature ?? false
        }
      ]
    })
  )
  pendingModelIds.value = new Set()
  modelQuery.value = ''
  remoteModelQuery.value = ''
  manualModelId.value = ''
  fetchError.value = ''
  saveError.value = ''
  showModelDialog.value = false
  showPassword.value = false
}

watch(() => props.editingProvider, resetEditor, { immediate: true })

/**
 * 从当前供应商的 OpenAI 兼容接口拉取模型并打开选择弹窗。
 * @returns 操作完成后结束的 Promise
 */
async function fetchModels(): Promise<void> {
  if (!formData.value.apiUrl.trim() || !formData.value.apiKey.trim()) {
    fetchError.value = '请先填写 API 地址和密钥'
    return
  }

  fetching.value = true
  fetchError.value = ''
  try {
    const result = await window.ztools.internal.aiProviders.fetchModels(
      formData.value.apiUrl,
      formData.value.apiKey
    )
    if (!result.success || !result.data) {
      fetchError.value = result.error || '获取模型列表失败'
      return
    }

    // 拉取结果仅用于本次弹窗选择，不直接改变已选模型。
    fetchedModels.value = [...result.data].sort((left, right) => left.id.localeCompare(right.id))
    pendingModelIds.value = new Set()
    remoteModelQuery.value = ''
    showModelDialog.value = true
  } catch (error) {
    fetchError.value = error instanceof Error ? error.message : '获取模型列表失败'
  } finally {
    fetching.value = false
  }
}

/**
 * 切换弹窗中尚未添加的远端模型。
 * @param modelId 远端模型 ID
 * @returns 无返回值
 */
function togglePendingModel(modelId: string): void {
  if (selectedModelIds.value.has(modelId)) return

  const next = new Set(pendingModelIds.value)
  if (next.has(modelId)) next.delete(modelId)
  else next.add(modelId)
  pendingModelIds.value = next
}

/**
 * 将弹窗中勾选的远端模型批量加入已选模型。
 * @returns 无返回值
 */
function confirmFetchedModels(): void {
  for (const modelId of pendingModelIds.value) ensureModelConfig(modelId)
  selectedModelIds.value = new Set([...selectedModelIds.value, ...pendingModelIds.value])
  closeModelDialog()
}

/**
 * 关闭远端模型选择弹窗并清理临时选择。
 * @returns 无返回值
 */
function closeModelDialog(): void {
  showModelDialog.value = false
  pendingModelIds.value = new Set()
  remoteModelQuery.value = ''
}

/**
 * 从供应商的已选模型中移除指定模型。
 * @param modelId 要移除的远端模型 ID
 * @returns 无返回值
 */
function removeSelectedModel(modelId: string): void {
  const next = new Set(selectedModelIds.value)
  next.delete(modelId)
  selectedModelIds.value = next
  delete selectedModelConfigs.value[modelId]
}

/**
 * 将手动输入的模型 ID 直接加入已选模型。
 * @returns 无返回值
 */
function addManualModel(): void {
  const modelId = manualModelId.value.trim()
  if (!modelId) return

  ensureModelConfig(modelId)
  selectedModelIds.value = new Set([...selectedModelIds.value, modelId])
  manualModelId.value = ''
}

/**
 * 为新加入的模型补齐宿主统一管理的能力配置。
 * @param modelId 远端模型 ID
 * @returns 当前模型的可编辑配置
 */
function ensureModelConfig(modelId: string): AiProviderModelInput {
  if (!selectedModelConfigs.value[modelId]) {
    selectedModelConfigs.value[modelId] = {
      modelId,
      ...normalizeAiModelCapabilities({ modelId }),
      temperature: false
    }
  }
  return selectedModelConfigs.value[modelId]
}

type ReasoningCapabilityMode = 'provider-default' | 'unsupported' | 'custom'

type TemperatureCapabilityMode = 'unsupported' | 'fixed' | 'range'

type ConfiguredTemperatureCapability = Exclude<AiTemperatureCapability, false>

const contextWindowBytesPerK = 1024
const contextWindowMinK = 4
const contextWindowMaxK = Math.floor(2_000_000 / contextWindowBytesPerK)

const inputModalityOptions: ReadonlyArray<{ value: AiInputModality; label: string }> = [
  { value: 'text', label: '文本' },
  { value: 'image', label: '图片' }
]

/**
 * 判断模型当前采用的推理能力声明模式。
 * @param modelId 正在编辑的远端模型 ID
 * @returns 供应商默认、明确不支持或自定义能力
 */
function reasoningCapabilityMode(modelId: string): ReasoningCapabilityMode {
  const reasoning = ensureModelConfig(modelId).reasoning
  if (reasoning === false) return 'unsupported'
  return reasoning && typeof reasoning === 'object' ? 'custom' : 'provider-default'
}

/**
 * 获取模型已声明的推理配置。
 * @param modelId 正在编辑的远端模型 ID
 * @returns 自定义推理配置；其他模式返回 null
 */
function reasoningConfig(modelId: string): AiReasoningConfig | null {
  const reasoning = ensureModelConfig(modelId).reasoning
  return reasoning && typeof reasoning === 'object' ? reasoning : null
}

/**
 * 判断模型当前采用的温度能力声明模式。
 * @param modelId 正在编辑的远端模型 ID
 * @returns 不支持、固定值或范围模式
 */
function temperatureCapabilityMode(modelId: string): TemperatureCapabilityMode {
  const temperature = ensureModelConfig(modelId).temperature
  if (temperature === false) return 'unsupported'
  return temperature && typeof temperature === 'object' ? temperature.mode : 'unsupported'
}

/**
 * 获取模型已声明的温度配置。
 * @param modelId 正在编辑的远端模型 ID
 * @returns 固定值或范围配置；其他模式返回 null
 */
function temperatureConfig(modelId: string): ConfiguredTemperatureCapability | null {
  const temperature = ensureModelConfig(modelId).temperature
  return temperature && typeof temperature === 'object' ? temperature : null
}

/**
 * 切换模型温度能力声明模式。
 * @param modelId 正在编辑的远端模型 ID
 * @param mode 新的温度能力模式
 * @returns 无返回值
 */
function setTemperatureCapabilityMode(modelId: string, mode: TemperatureCapabilityMode): void {
  const config = ensureModelConfig(modelId)
  if (mode === 'unsupported') {
    config.temperature = false
    return
  }
  const current = temperatureConfig(modelId)
  if (mode === 'fixed') {
    config.temperature = current?.mode === 'fixed' ? current : { mode: 'fixed', value: 1 }
    return
  }
  config.temperature =
    current?.mode === 'range' ? current : { mode: 'range', min: 0, max: 2, default: 0.2 }
}

/**
 * 更新模型温度配置中的数值字段。
 * @param modelId 正在编辑的远端模型 ID
 * @param field 要更新的温度字段
 * @param value 输入的数值
 * @returns 无返回值
 */
function updateTemperatureField(
  modelId: string,
  field: 'value' | 'min' | 'max' | 'default',
  value: number
): void {
  const temperature = temperatureConfig(modelId)
  if (!temperature || !(field in temperature)) return
  ;(temperature as unknown as Record<string, number>)[field] = value
}

/**
 * 获取编辑器中按 K 展示的上下文大小；供应商配置内部仍保存字节数。
 * @param modelId 正在编辑的远端模型 ID
 * @returns 上下文大小（K）
 */
function contextWindowK(modelId: string): number {
  const bytes = Number(ensureModelConfig(modelId).contextWindow)
  return Number.isFinite(bytes) && bytes > 0 ? bytes / contextWindowBytesPerK : 0
}

/**
 * 将编辑器输入的 K 值转换为供应商配置保存的字节数。
 * @param modelId 正在编辑的远端模型 ID
 * @param value 上下文大小（K）
 */
function updateContextWindowK(modelId: string, value: number): void {
  if (!Number.isFinite(value)) return
  ensureModelConfig(modelId).contextWindow = Math.round(value * contextWindowBytesPerK)
}

/**
 * 更新模型支持的输入模态，至少保留一种模态。
 * @param modelId 正在编辑的远端模型 ID
 * @param modality 要切换的输入模态
 * @param enabled 是否声明支持该模态
 * @returns 无返回值
 */
function setInputModality(modelId: string, modality: AiInputModality, enabled: boolean): void {
  const config = ensureModelConfig(modelId)
  const current = config.inputModalities?.length ? [...config.inputModalities] : ['text']
  const next = enabled
    ? Array.from(new Set([...current, modality]))
    : current.filter((item) => item !== modality)
  // 至少保留一种输入模态，避免生成无法调用的空能力声明。
  if (next.length === 0) return
  config.inputModalities = next
}

/**
 * 切换模型推理能力声明模式。
 * @param modelId 正在编辑的远端模型 ID
 * @param mode 新的能力声明模式
 * @returns 无返回值
 */
function setReasoningCapabilityMode(modelId: string, mode: ReasoningCapabilityMode): void {
  const config = ensureModelConfig(modelId)
  if (mode === 'provider-default') {
    // 使用显式清除标记覆盖宿主旧配置，避免字段缺失被合并逻辑理解为沿用旧值。
    config.reasoning = null
    return
  }
  if (mode === 'unsupported') {
    config.reasoning = false
    return
  }
  if (!config.reasoning || typeof config.reasoning !== 'object') {
    config.reasoning = {
      protocol: 'auto',
      efforts: { high: 'high' },
      defaultEffort: 'high',
      responseField: 'auto'
    }
  }
}

/**
 * 获取模型当前启用的推理强度，并保持标准档位顺序。
 * @param modelId 正在编辑的远端模型 ID
 * @returns 当前模型已启用的推理强度
 */
function supportedReasoningEfforts(modelId: string): AiReasoningEffort[] {
  const efforts = reasoningConfig(modelId)?.efforts || {}
  return AI_REASONING_EFFORTS.filter((effort) =>
    Object.prototype.hasOwnProperty.call(efforts, effort)
  )
}

/**
 * 更新自定义推理配置的协议字段。
 * @param modelId 正在编辑的远端模型 ID
 * @param protocol 新的推理请求协议
 * @returns 无返回值
 */
function setReasoningProtocol(modelId: string, protocol: AiReasoningProtocol): void {
  const reasoning = reasoningConfig(modelId)
  if (reasoning) reasoning.protocol = protocol
}

/**
 * 更新自定义推理配置的响应字段。
 * @param modelId 正在编辑的远端模型 ID
 * @param responseField 新的推理响应字段
 * @returns 无返回值
 */
function setReasoningResponseField(modelId: string, responseField: AiReasoningResponseField): void {
  const reasoning = reasoningConfig(modelId)
  if (reasoning) reasoning.responseField = responseField
}

/**
 * 更新模型未被调用方覆盖时使用的推理档位。
 * @param modelId 正在编辑的远端模型 ID
 * @param effort 默认推理档位
 * @returns 无返回值
 */
function setDefaultReasoningEffort(modelId: string, effort: AiReasoningEffort): void {
  const reasoning = reasoningConfig(modelId)
  if (reasoning && Object.prototype.hasOwnProperty.call(reasoning.efforts, effort)) {
    reasoning.defaultEffort = effort
  }
}

/**
 * 更新模型支持的推理强度，同时禁止移除当前默认值。
 * @param modelId 正在编辑的远端模型 ID
 * @param effort 要切换的推理强度
 * @param enabled 是否声明模型支持该强度
 * @returns 无返回值
 */
function toggleSupportedReasoningEffort(
  modelId: string,
  effort: AiReasoningEffort,
  enabled: boolean
): void {
  const reasoning = reasoningConfig(modelId)
  if (!reasoning) return

  // 使用新对象触发 Vue 更新，并让未声明档位保持真正缺席。
  const efforts = { ...reasoning.efforts }
  if (enabled) efforts[effort] = effort === 'off' ? null : effort
  else delete efforts[effort]
  reasoning.efforts = efforts
  if (!enabled && reasoning.defaultEffort === effort) {
    // 当前默认档位被移除后，自动切换到剩余的第一个标准档位。
    const fallbackEffort = AI_REASONING_EFFORTS.find((item) =>
      Object.prototype.hasOwnProperty.call(efforts, item)
    )
    if (fallbackEffort) reasoning.defaultEffort = fallbackEffort
    else delete reasoning.defaultEffort
  }
}

/**
 * 更新单个推理档位发送给供应商的协议值。
 * @param modelId 正在编辑的远端模型 ID
 * @param effort 标准推理档位
 * @param wireValue 用户填写的供应商协议值
 * @returns 无返回值
 */
function setReasoningWireValue(
  modelId: string,
  effort: AiReasoningEffort,
  wireValue: string
): void {
  const reasoning = reasoningConfig(modelId)
  if (!reasoning || !Object.prototype.hasOwnProperty.call(reasoning.efforts, effort)) return
  reasoning.efforts = {
    ...reasoning.efforts,
    [effort]: effort === 'off' && !wireValue.trim() ? null : wireValue
  }
}

/**
 * 校验所有自定义推理能力是否能稳定映射到供应商协议。
 * @returns 首个配置错误；全部有效时返回空字符串
 */
function validateReasoningConfigs(): string {
  for (const modelId of selectedModelIds.value) {
    const reasoning = reasoningConfig(modelId)
    if (!reasoning) continue

    const enabledEfforts = Object.entries(reasoning.efforts)
    if (enabledEfforts.length === 0) {
      return `模型 ${modelId} 至少需要选择一个推理强度`
    }
    for (const [effort, wireValue] of enabledEfforts) {
      // “关闭”允许以 null 表示不发送参数，其余档位必须具备实际协议值。
      if (effort !== 'off' && (typeof wireValue !== 'string' || !wireValue.trim())) {
        return `模型 ${modelId} 的“${reasoningEffortLabels[effort as AiReasoningEffort]}”缺少供应商协议值`
      }
    }
    if (!reasoning.defaultEffort) {
      return `模型 ${modelId} 需要选择一个默认推理强度`
    }
    if (!Object.prototype.hasOwnProperty.call(reasoning.efforts, reasoning.defaultEffort)) {
      return `模型 ${modelId} 的默认推理强度不在支持列表中`
    }
  }
  return ''
}

/**
 * 校验所有自定义温度能力是否满足范围约束。
 * @returns 首个配置错误；全部有效时返回空字符串
 */
function validateTemperatureConfigs(): string {
  for (const modelId of selectedModelIds.value) {
    const temperature = temperatureConfig(modelId)
    if (!temperature) continue
    if (temperature.mode === 'fixed') {
      if (!Number.isFinite(temperature.value) || temperature.value < 0 || temperature.value > 2) {
        return `模型 ${modelId} 的固定温度必须在 0 到 2 之间`
      }
      continue
    }
    if (
      ![temperature.min, temperature.max, temperature.default].every(Number.isFinite) ||
      temperature.min < 0 ||
      temperature.max > 2 ||
      temperature.min > temperature.default ||
      temperature.default > temperature.max
    ) {
      return `模型 ${modelId} 的温度范围必须满足 0 ≤ 最小值 ≤ 默认值 ≤ 最大值 ≤ 2`
    }
  }
  return ''
}

/**
 * 将表单转换为供应商保存请求并提交给父视图。
 * @returns 无返回值
 */
function handleSave(): void {
  // 保存前阻止不完整映射进入宿主持久化层，避免配置被静默降级。
  saveError.value = validateReasoningConfigs()
  if (!saveError.value) saveError.value = validateTemperatureConfigs()
  if (saveError.value) return

  const selectedModels: AiProviderModelInput[] = Array.from(selectedModelIds.value).map(
    (modelId) => ({ ...ensureModelConfig(modelId), modelId })
  )

  emit('save', {
    id: props.editingProvider?.id,
    name: formData.value.name,
    apiUrl: formData.value.apiUrl,
    apiKey: formData.value.apiKey,
    apiFormat: formData.value.apiFormat,
    selectedModels
  })
}
</script>

<template>
  <DetailPanel :title="editorTitle" @back="$emit('back')">
    <div class="flex h-full min-h-0 flex-col">
      <div class="editor-content min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div class="mx-auto flex w-full max-w-[840px] flex-col gap-5">
          <!-- 连接信息分组 -->
          <ZSettingGroup title="连接配置">
            <div class="connection-fields grid gap-4 p-4">
              <div class="min-w-0">
                <label class="mb-1.5 block text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
                  供应商名称 *
                </label>
                <ZInput
                  v-model="formData.name"
                  type="text"
                  class="box-border"
                  placeholder="例如：我的 AI 供应商"
                />
              </div>

              <div class="min-w-0">
                <label class="mb-1.5 block text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
                  API 格式 *
                </label>
                <ZSelect
                  v-model="apiFormatProxy"
                  :options="AI_API_FORMAT_OPTIONS"
                  placeholder="选择 API 格式"
                  aria-label="API 格式"
                />
              </div>

              <div class="full-width-field min-w-0">
                <label class="mb-1.5 block text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
                  API 地址 *
                </label>
                <ZInput
                  v-model="formData.apiUrl"
                  type="url"
                  class="box-border font-mono text-[12.5px]"
                  placeholder="https://api.example.com/v1"
                />
              </div>

              <div class="full-width-field min-w-0">
                <label class="mb-1.5 block text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
                  API 密钥 *
                </label>
                <div class="relative flex items-center">
                  <ZInput
                    v-model="formData.apiKey"
                    :type="showPassword ? 'text' : 'password'"
                    class="box-border pr-10 font-mono text-[12.5px]"
                    placeholder="输入 API 密钥"
                  />
                  <ZTooltip :content="showPassword ? '隐藏 API 密钥' : '显示 API 密钥'">
                    <ZButton
                      variant="ghost"
                      type="button"
                      class="!absolute right-1 !size-7 !bg-transparent !p-0 text-[var(--z-fg-secondary)] hover:!bg-[var(--z-control-hover)] hover:text-[var(--z-fg)]"
                      :aria-label="showPassword ? '隐藏 API 密钥' : '显示 API 密钥'"
                      @click="showPassword = !showPassword"
                    >
                      <ZIcon v-if="showPassword" name="eye-off" :size="15" />
                      <ZIcon v-else name="eye" :size="15" />
                    </ZButton>
                  </ZTooltip>
                </div>
              </div>
            </div>
          </ZSettingGroup>

          <!-- 模型选择与能力配置 -->
          <section class="space-y-2.5">
            <div class="flex items-center justify-between gap-3 px-1">
              <div class="flex items-baseline gap-2">
                <h3
                  class="m-0 text-[12px] font-semibold tracking-[0.01em] text-[var(--z-fg-secondary)]"
                >
                  模型
                </h3>
                <span class="font-mono text-[11.5px] tabular-nums text-[var(--z-fg-muted)]">
                  {{ selectedModelIds.size }} 个已选择
                </span>
              </div>
              <ZTooltip content="从供应商拉取模型" :wrap-trigger="fetching">
                <ZButton
                  type="button"
                  class="min-w-[128px]"
                  :disabled="fetching"
                  @click="fetchModels"
                >
                  <ZIcon name="refresh" :size="14" :class="{ spinning: fetching }" />
                  <span>{{ fetching ? '获取中...' : '从 API 获取模型' }}</span>
                </ZButton>
              </ZTooltip>
            </div>

            <div
              v-if="fetchError"
              class="rounded-[8px] border border-solid border-[var(--danger-border)] bg-[var(--danger-light-bg)] px-3 py-2 text-[12px] text-[var(--z-danger)]"
            >
              {{ fetchError }}
            </div>

            <div class="model-tools grid gap-2.5">
              <ZInput
                v-model="modelQuery"
                icon="search"
                clearable
                class="box-border"
                type="search"
                placeholder="搜索已选模型"
              />
              <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <ZInput
                  v-model="manualModelId"
                  class="box-border font-mono text-[12.5px]"
                  type="text"
                  placeholder="手动输入模型 ID"
                  @keyup.enter="addManualModel"
                />
                <ZButton type="button" @click="addManualModel">添加</ZButton>
              </div>
            </div>

            <!-- 保持 selected-model-list overflow-y: visible，所有模型配置直接随父容器滚动 -->
            <div
              class="selected-model-list min-h-[120px] divide-y divide-[var(--z-divider)] rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
            >
              <div
                v-for="modelId in filteredSelectedModelIds"
                :key="modelId"
                class="flex flex-col gap-2.5 px-3.5 py-3 text-[13px] text-[var(--z-fg)]"
              >
                <div class="flex w-full items-center justify-between gap-3">
                  <strong
                    class="min-w-0 break-all font-mono text-[13px] font-semibold text-[var(--z-fg)]"
                  >
                    {{ modelId }}
                  </strong>
                  <ZTooltip :content="`移除 ${modelId}`">
                    <ZButton
                      variant="icon"
                      type="button"
                      class="icon-btn shrink-0 hover:enabled:bg-[var(--danger-light-bg)] hover:enabled:text-[var(--z-danger)]"
                      :aria-label="`移除 ${modelId}`"
                      @click="removeSelectedModel(modelId)"
                    >
                      <ZIcon name="trash" :size="14" />
                    </ZButton>
                  </ZTooltip>
                </div>

                <div
                  v-if="selectedModelConfigs[modelId]"
                  class="model-capability-grid grid w-full items-end gap-2"
                >
                  <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                    <span>上下文（K）</span>
                    <ZInput
                      :model-value="contextWindowK(modelId)"
                      :min="contextWindowMinK"
                      :max="contextWindowMaxK"
                      step="1"
                      class="box-border h-8 min-w-0 px-2 py-1 font-mono text-[12px] tabular-nums"
                      type="number"
                      @input="
                        updateContextWindowK(
                          modelId,
                          Number(($event.target as HTMLInputElement).value)
                        )
                      "
                    />
                  </label>
                  <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                    <span>推理能力</span>
                    <ZSelect
                      :model-value="reasoningCapabilityMode(modelId)"
                      :options="reasoningCapabilityOptions"
                      aria-label="推理能力"
                      class="box-border h-8 min-w-0 px-2 py-1 text-[12px]"
                      @change="
                        setReasoningCapabilityMode(modelId, $event as ReasoningCapabilityMode)
                      "
                    />
                  </label>
                  <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                    <span>温度能力</span>
                    <ZSelect
                      :model-value="temperatureCapabilityMode(modelId)"
                      :options="temperatureCapabilityOptions"
                      aria-label="温度能力"
                      class="box-border h-8 min-w-0 px-2 py-1 text-[12px]"
                      @change="
                        setTemperatureCapabilityMode(modelId, $event as TemperatureCapabilityMode)
                      "
                    />
                  </label>
                </div>

                <fieldset
                  class="m-0 flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-2 rounded-[6px] border border-solid border-[var(--z-divider)] px-2.5 py-1.5"
                >
                  <legend class="px-1 text-[11px] text-[var(--z-fg-secondary)]">输入模态</legend>
                  <ZCheckbox
                    v-for="modality in inputModalityOptions"
                    :key="modality.value"
                    :model-value="
                      Boolean(
                        selectedModelConfigs[modelId].inputModalities?.includes(modality.value)
                      )
                    "
                    :label="modality.label"
                    class="min-h-[24px] text-[11.5px]"
                    @change="setInputModality(modelId, modality.value, $event)"
                  />
                </fieldset>

                <div
                  v-if="temperatureCapabilityMode(modelId) === 'fixed'"
                  class="temperature-settings-grid grid min-w-0 gap-2"
                >
                  <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                    <span>固定温度</span>
                    <ZInput
                      min="0"
                      max="2"
                      step="0.1"
                      class="box-border h-8 min-w-0 px-2 py-1 font-mono text-[12px] tabular-nums"
                      type="number"
                      :model-value="
                        temperatureConfig(modelId)?.mode === 'fixed'
                          ? temperatureConfig(modelId)?.value
                          : ''
                      "
                      @input="
                        updateTemperatureField(
                          modelId,
                          'value',
                          ($event.target as HTMLInputElement).valueAsNumber
                        )
                      "
                    />
                  </label>
                </div>
                <div
                  v-else-if="temperatureCapabilityMode(modelId) === 'range'"
                  class="temperature-settings-grid grid min-w-0 gap-2"
                >
                  <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                    <span>最小温度</span>
                    <ZInput
                      min="0"
                      max="2"
                      step="0.1"
                      class="box-border h-8 min-w-0 px-2 py-1 font-mono text-[12px] tabular-nums"
                      type="number"
                      :model-value="
                        temperatureConfig(modelId)?.mode === 'range'
                          ? temperatureConfig(modelId)?.min
                          : ''
                      "
                      @input="
                        updateTemperatureField(
                          modelId,
                          'min',
                          ($event.target as HTMLInputElement).valueAsNumber
                        )
                      "
                    />
                  </label>
                  <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                    <span>最大温度</span>
                    <ZInput
                      min="0"
                      max="2"
                      step="0.1"
                      class="box-border h-8 min-w-0 px-2 py-1 font-mono text-[12px] tabular-nums"
                      type="number"
                      :model-value="
                        temperatureConfig(modelId)?.mode === 'range'
                          ? temperatureConfig(modelId)?.max
                          : ''
                      "
                      @input="
                        updateTemperatureField(
                          modelId,
                          'max',
                          ($event.target as HTMLInputElement).valueAsNumber
                        )
                      "
                    />
                  </label>
                  <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                    <span>默认温度</span>
                    <ZInput
                      min="0"
                      max="2"
                      step="0.1"
                      class="box-border h-8 min-w-0 px-2 py-1 font-mono text-[12px] tabular-nums"
                      type="number"
                      :model-value="
                        temperatureConfig(modelId)?.mode === 'range'
                          ? temperatureConfig(modelId)?.default
                          : ''
                      "
                      @input="
                        updateTemperatureField(
                          modelId,
                          'default',
                          ($event.target as HTMLInputElement).valueAsNumber
                        )
                      "
                    />
                  </label>
                </div>

                <template v-if="reasoningCapabilityMode(modelId) === 'custom'">
                  <div class="reasoning-settings-grid grid gap-2">
                    <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                      <span>推理协议</span>
                      <ZSelect
                        :model-value="reasoningConfig(modelId)?.protocol"
                        :options="reasoningProtocolOptions"
                        aria-label="推理协议"
                        class="box-border h-8 min-w-0 px-2 py-1 text-[12px]"
                        @change="setReasoningProtocol(modelId, $event as AiReasoningProtocol)"
                      />
                    </label>
                    <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                      <span>默认强度</span>
                      <ZSelect
                        :model-value="reasoningConfig(modelId)?.defaultEffort"
                        :options="
                          supportedReasoningEfforts(modelId).map((value) => ({
                            label: reasoningEffortLabels[value],
                            value
                          }))
                        "
                        aria-label="默认强度"
                        class="box-border h-8 min-w-0 px-2 py-1 text-[12px]"
                        @change="setDefaultReasoningEffort(modelId, $event as AiReasoningEffort)"
                      />
                    </label>
                    <label class="grid min-w-0 gap-1 text-[11px] text-[var(--z-fg-secondary)]">
                      <span>响应字段</span>
                      <ZSelect
                        :model-value="reasoningConfig(modelId)?.responseField"
                        :options="reasoningResponseFieldOptions"
                        aria-label="响应字段"
                        class="box-border h-8 min-w-0 px-2 py-1 text-[12px]"
                        @change="
                          setReasoningResponseField(modelId, $event as AiReasoningResponseField)
                        "
                      />
                    </label>
                  </div>

                  <fieldset
                    class="reasoning-efforts-field m-0 grid min-w-0 gap-x-3 gap-y-2 rounded-[6px] border border-solid border-[var(--z-divider)] px-2.5 py-2"
                  >
                    <legend class="px-1 text-[11px] text-[var(--z-fg-secondary)]">
                      支持的推理强度与供应商协议值
                    </legend>
                    <div
                      v-for="effort in AI_REASONING_EFFORTS"
                      :key="effort"
                      class="grid min-w-0 grid-cols-[58px_minmax(0,1fr)] items-center gap-2"
                    >
                      <ZCheckbox
                        :model-value="
                          Object.prototype.hasOwnProperty.call(
                            reasoningConfig(modelId)?.efforts || {},
                            effort
                          )
                        "
                        :label="reasoningEffortLabels[effort]"
                        class="text-[11.5px]"
                        @change="toggleSupportedReasoningEffort(modelId, effort, $event)"
                      />
                      <ZInput
                        class="box-border w-full min-w-0 font-mono text-[12px]"
                        type="text"
                        :disabled="
                          !Object.prototype.hasOwnProperty.call(
                            reasoningConfig(modelId)?.efforts || {},
                            effort
                          )
                        "
                        :placeholder="effort === 'off' ? '留空表示不发送参数' : effort"
                        :model-value="reasoningConfig(modelId)?.efforts[effort] ?? ''"
                        @input="
                          setReasoningWireValue(
                            modelId,
                            effort,
                            ($event.target as HTMLInputElement).value
                          )
                        "
                      />
                    </div>
                  </fieldset>
                </template>
              </div>
              <div
                v-if="selectedModelIds.size === 0"
                class="flex min-h-[118px] items-center justify-center text-[13px] text-[var(--z-fg-secondary)]"
              >
                暂未添加模型
              </div>
              <div
                v-else-if="filteredSelectedModelIds.length === 0"
                class="flex min-h-[118px] items-center justify-center text-[13px] text-[var(--z-fg-secondary)]"
              >
                没有匹配模型
              </div>
            </div>
          </section>
        </div>
      </div>

      <div
        class="editor-footer flex shrink-0 items-center justify-end gap-2 border-t border-solid border-[var(--z-divider)] bg-[var(--z-surface)] px-5 py-3"
      >
        <span v-if="saveError" class="mr-auto min-w-0 break-all text-[12px] text-[var(--z-danger)]">
          {{ saveError }}
        </span>
        <ZButton @click="$emit('back')">取消</ZButton>
        <ZButton
          variant="solid"
          class="btn-solid"
          :disabled="fetching || selectedModelIds.size === 0"
          @click="handleSave"
        >
          保存
        </ZButton>
      </div>
    </div>

    <BaseDialog
      v-model:visible="showModelDialog"
      title="选择供应商模型"
      :subtitle="`共 ${fetchedModels.length} 个模型`"
      max-width="620px"
      @close="closeModelDialog"
    >
      <div class="min-w-0 space-y-3">
        <ZInput
          v-model="remoteModelQuery"
          icon="search"
          clearable
          class="box-border w-full"
          type="search"
          placeholder="搜索供应商模型"
        />

        <div
          class="max-h-[min(360px,50vh)] min-h-[220px] divide-y divide-[var(--z-divider)] overflow-y-auto rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)]"
        >
          <div
            v-for="model in filteredRemoteModels"
            :key="model.id"
            class="grid min-h-[38px] cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-1.5 text-[12.5px] text-[var(--z-fg)] transition-colors hover:bg-[var(--z-surface-hover)]"
            :class="{
              'cursor-default opacity-60 hover:bg-transparent': selectedModelIds.has(model.id)
            }"
            @click="togglePendingModel(model.id)"
          >
            <ZCheckbox
              :model-value="selectedModelIds.has(model.id) || pendingModelIds.has(model.id)"
              :disabled="selectedModelIds.has(model.id)"
              :aria-label="`选择模型 ${model.id}`"
              @click.stop
              @change="togglePendingModel(model.id)"
            />
            <span class="break-all font-mono">{{ model.id }}</span>
            <ZBadge v-if="selectedModelIds.has(model.id)" tone="neutral">已添加</ZBadge>
          </div>
          <div
            v-if="fetchedModels.length === 0"
            class="flex min-h-[218px] items-center justify-center text-[13px] text-[var(--z-fg-secondary)]"
          >
            供应商未返回模型
          </div>
          <div
            v-else-if="filteredRemoteModels.length === 0"
            class="flex min-h-[218px] items-center justify-center text-[13px] text-[var(--z-fg-secondary)]"
          >
            没有匹配模型
          </div>
        </div>
      </div>

      <template #footer>
        <ZButton type="button" @click="closeModelDialog">取消</ZButton>
        <ZButton
          variant="solid"
          type="button"
          :disabled="pendingModelIds.size === 0"
          @click="confirmFetchedModels"
        >
          添加{{ pendingModelIds.size > 0 ? ` ${pendingModelIds.size} 个模型` : '' }}
        </ZButton>
      </template>
    </BaseDialog>
  </DetailPanel>
</template>

<style scoped>
.connection-fields {
  grid-template-columns: minmax(180px, 0.7fr) minmax(260px, 1.3fr);
}

.full-width-field {
  grid-column: 1 / -1;
}

.model-tools {
  grid-template-columns: minmax(180px, 0.8fr) minmax(260px, 1.2fr);
}

.model-capability-grid {
  grid-template-columns: minmax(110px, 0.8fr) minmax(180px, 1.2fr) auto;
}

.temperature-settings-grid {
  grid-template-columns: repeat(3, minmax(120px, 1fr));
}

.reasoning-settings-grid {
  grid-template-columns: repeat(3, minmax(140px, 1fr));
}

.reasoning-efforts-field {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.spinning {
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 700px) {
  .connection-fields,
  .model-tools,
  .reasoning-settings-grid,
  .reasoning-efforts-field,
  .temperature-settings-grid {
    grid-template-columns: 1fr;
  }

  .connection-fields .full-width-field {
    grid-column: auto;
  }
}
</style>
