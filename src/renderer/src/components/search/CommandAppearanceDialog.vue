<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useId, watch } from 'vue'
import ZAlert from '@ui/components/ZAlert.vue'
import ZAppIcon from '@ui/components/ZAppIcon.vue'
import ZButton from '@ui/components/ZButton.vue'
import ZDialog from '@ui/components/ZDialog.vue'
import ZIcon from '@ui/components/ZIcon.vue'
import ZInput from '@ui/components/ZInput.vue'

/**
 * 指令自定义外观数据结构。
 */
export interface CommandAppearanceValue {
  /** 自定义显示标题；为空时回退至指令原名。 */
  title?: string
  /** 自定义图标地址（压缩后的 PNG DataURL）；为空时回退至原图标。 */
  icon?: string
}

// 限制单张原始图片体积与导出尺寸，避免超大图造成主线程解码卡顿或持久化体积膨胀。
const MAX_ICON_FILE_BYTES = 5 * 1024 * 1024
const MAX_ICON_DIMENSION = 96
const FALLBACK_ICON_DIMENSION = 64
const MAX_ICON_DATA_URL_LENGTH = 64 * 1024
const ICON_OUTPUT_TYPE = 'image/png'

const props = withDefaults(
  defineProps<{
    /** 控制弹窗显示与隐藏（配合 v-model:open 使用）。 */
    open: boolean
    /** 指令原始名称。 */
    name: string
    /** 指令原始图标地址（可选）。 */
    icon?: string
    /** 已保存的自定义外观配置（可选）。 */
    appearance?: CommandAppearanceValue
    /** 父层保存状态；为 true 时锁定交互并禁止关闭。 */
    saving?: boolean
    /** 父层透传的保存失败提示（可选）。 */
    error?: string
  }>(),
  {
    icon: undefined,
    appearance: undefined,
    saving: false,
    error: undefined
  }
)

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'save', payload: CommandAppearanceValue | null): void
}>()

const titleInputId = useId()
const titleInputRef = ref<InstanceType<typeof ZInput> | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const errorAlertRef = ref<HTMLDivElement | null>(null)

const titleDraft = ref('')
const customIconDraft = ref<string | undefined>(undefined)
const localError = ref('')
const isProcessingIcon = ref(false)

// 单调递增的任务令牌，用于拦截关闭、切项或重复选图时的异步串项回调。
let iconTaskToken = 0
let bodyKeydownBound = false

const normalizedOriginalName = computed(() => props.name.trim())
const normalizedTitleDraft = computed(() => titleDraft.value.trim())

// 预览区域实时反映当前草稿，未自定义时自动回退至指令原图标与原名。
const previewIcon = computed(() => customIconDraft.value || props.icon)
const previewTitle = computed(() => normalizedTitleDraft.value || props.name)
const hasCustomIcon = computed(() => Boolean(customIconDraft.value))

// 仅在存在已保存覆盖或草稿覆盖时启用“恢复默认”，避免对本就处于默认态的指令重复提交。
const hasSavedAppearance = computed(() =>
  Boolean(props.appearance?.title?.trim() || props.appearance?.icon?.trim())
)
const hasDraftCustomization = computed(() => {
  const hasCustomTitle = Boolean(
    normalizedTitleDraft.value && normalizedTitleDraft.value !== normalizedOriginalName.value
  )
  return hasCustomTitle || hasCustomIcon.value
})
const canRestoreDefaults = computed(() => hasSavedAppearance.value || hasDraftCustomization.value)

const titlePlaceholder = computed(() =>
  props.name ? `留空使用原名（${props.name}）` : '留空使用原名'
)
const activeError = computed(() => localError.value || props.error?.trim() || '')

/**
 * 废弃所有尚未完成的图标解码压缩任务并复位处理中状态。
 *
 * @returns 无返回值。
 */
function invalidateIconTasks(): void {
  // 递增令牌使在途异步回调失效，防止迟到结果污染新对象或已取消状态。
  iconTaskToken += 1
  isProcessingIcon.value = false
}

/**
 * 根据外部传入属性重置内部草稿状态并清理本地错误。
 *
 * @returns 无返回值。
 */
function syncDraftFromProps(): void {
  // 切换编辑对象或重新打开弹窗前先取消遗留图标处理任务。
  invalidateIconTasks()
  titleDraft.value = props.appearance?.title ?? ''
  customIconDraft.value = props.appearance?.icon?.trim() || undefined
  localError.value = ''
}

/**
 * 拦截弹窗打开期间冒泡至主搜索窗口的非 Escape 键盘事件，防止触发后台搜索导航与快捷键。
 *
 * @param event 冒泡到 body 的原生键盘事件。
 * @returns 无返回值。
 */
function handleBodyKeydown(event: KeyboardEvent): void {
  // 弹窗未开启时不做干预；Escape 放行至 document 交由 Reka UI 统一关闭并阻断。
  if (!props.open || event.key === 'Escape') return
  event.stopPropagation()
}

/**
 * 根据弹窗开关状态绑定或解绑 body 级键盘事件隔离监听。
 *
 * @param active 是否处于开启监听状态。
 * @returns 无返回值。
 */
function setBodyKeydownIsolation(active: boolean): void {
  // 非浏览器环境下跳过 DOM 绑定，避免测试或 SSR 阶段报错。
  if (typeof document === 'undefined' || !document.body) return

  if (active && !bodyKeydownBound) {
    document.body.addEventListener('keydown', handleBodyKeydown)
    bodyKeydownBound = true
  } else if (!active && bodyKeydownBound) {
    document.body.removeEventListener('keydown', handleBodyKeydown)
    bodyKeydownBound = false
  }
}

/**
 * 将焦点落入标题输入框，并在存在已有自定义标题时全选文本以便直接覆盖。
 *
 * @returns 无返回值。
 */
function focusTitleInput(): void {
  // 等待当前帧 DOM 与草稿文本同步后再聚焦，避免聚焦到旧值或尚未挂载的节点。
  nextTick(() => {
    const input = titleInputRef.value
    if (!input) return
    input.focus()
    if (titleDraft.value) {
      input.select()
    }
  })
}

/**
 * 在出现错误提示时将告警区域滚动到可视范围内，避免紧凑子窗内错误被折叠在底部。
 *
 * @returns 无返回值。
 */
function scrollErrorIntoView(): void {
  // 等待 ZAlert 完成挂载布局后再滚动，并兼容未实现 scrollIntoView 的测试环境。
  nextTick(() => {
    errorAlertRef.value?.scrollIntoView?.({ block: 'nearest' })
  })
}

/**
 * 在弹窗打开自动聚焦阶段将焦点落入标题输入框并选中已有自定义标题。
 *
 * @param event Reka UI 打开自动聚焦事件。
 * @returns 无返回值。
 */
function handleOpenAutoFocus(event: Event): void {
  // 接管默认自动聚焦，避免误聚焦隐藏文件输入或右上角关闭按钮。
  event.preventDefault()
  focusTitleInput()
}

/**
 * 同步弹窗开启状态；保存进行中拒绝关闭请求，关闭时同步清理异步图标任务。
 *
 * @param next 弹窗目标开启状态。
 * @returns 无返回值。
 */
function handleOpenChange(next: boolean): void {
  // 保存过程中阻止外部或关闭按钮中途收起弹窗。
  if (!next && props.saving) return
  if (!next) {
    invalidateIconTasks()
    localError.value = ''
  }
  emit('update:open', next)
}

/**
 * 处理弹窗内 Escape 按键：始终阻断冒泡以免触发主搜索窗隐藏，保存中或输入法组合态下禁止关闭。
 *
 * @param event Reka UI 转发的原生键盘事件。
 * @returns 无返回值。
 */
function handleEscapeKeyDown(event: KeyboardEvent): void {
  // 阻止 Escape 继续冒泡到主窗口的 window 监听，避免误清空搜索词或隐藏主窗口。
  event.stopPropagation()

  // 保存中或处于输入法选词状态时拦截关闭动作。
  if (props.saving || event.isComposing || event.keyCode === 229) {
    event.preventDefault()
  }
}

/**
 * 响应取消按钮点击，在非保存状态下关闭弹窗。
 *
 * @returns 无返回值。
 */
function handleCancel(): void {
  // 复用受控开关关闭流程，确保保存态守卫与任务清理一致。
  handleOpenChange(false)
}

/**
 * 响应标题输入框按键事件，在非输入法组合态下按回车提交保存并阻止冒泡至主窗口。
 *
 * @param event 输入框原生键盘事件。
 * @returns 无返回值。
 */
function handleTitleKeydown(event: KeyboardEvent): void {
  // 仅拦截回车提交，且忽略中文等输入法选词确认阶段的回车键。
  if (event.key !== 'Enter') return
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopPropagation()
  handleSave()
}

/**
 * 拦截表单原生提交，防止页面刷新或触发宿主窗口默认行为。
 *
 * @returns 无返回值。
 */
function handleFormSubmit(): void {
  // 统一交由受控保存方法校验后向父层派发。
  handleSave()
}

/**
 * 将当前草稿归一化为保存载荷；若标题与图标均与默认值一致则返回 null 表示恢复默认。
 *
 * @returns 归一化后的自定义外观对象，或表示恢复默认的 null。
 */
function buildSavePayload(): CommandAppearanceValue | null {
  // 空白标题或与原名一致时视作未覆盖，避免持久化无意义的冗余字段。
  const nextTitle =
    normalizedTitleDraft.value && normalizedTitleDraft.value !== normalizedOriginalName.value
      ? normalizedTitleDraft.value
      : undefined
  const nextIcon = customIconDraft.value?.trim() || undefined

  if (!nextTitle && !nextIcon) {
    return null
  }

  const payload: CommandAppearanceValue = {}
  if (nextTitle) payload.title = nextTitle
  if (nextIcon) payload.icon = nextIcon
  return payload
}

/**
 * 校验交互状态并向父层派发 save 事件，由父层负责持久化与关闭弹窗。
 *
 * @returns 无返回值。
 */
function handleSave(): void {
  // 保存中或图片仍在压缩时禁止重复或带旧图标提交。
  if (props.saving || isProcessingIcon.value) return
  localError.value = ''
  emit('save', buildSavePayload())
}

/**
 * 单独还原当前草稿中的自定义图标，使预览回退至指令原始图标。
 *
 * @returns 无返回值。
 */
function handleRestoreIcon(): void {
  // 保存中禁止修改草稿；还原前先废弃任何在途的选图压缩任务。
  if (props.saving) return
  invalidateIconTasks()
  customIconDraft.value = undefined
  localError.value = ''
}

/**
 * 触发恢复全部默认：取消未完成图标任务并向父层派发 save(null)。
 *
 * @returns 无返回值。
 */
function handleRestoreDefaults(): void {
  // 保存中、图片处理中或当前已处于默认态时跳过提交。
  if (props.saving || isProcessingIcon.value || !canRestoreDefaults.value) return
  invalidateIconTasks()
  localError.value = ''
  emit('save', null)
}

/**
 * 打开本地文件选择器以挑选自定义图标图片。
 *
 * @returns 无返回值。
 */
function handlePickIcon(): void {
  // 保存或处理中锁定文件选择入口。
  if (props.saving || isProcessingIcon.value) return
  fileInputRef.value?.click()
}

/**
 * 校验本地待处理图片文件的体积与类型边界。
 *
 * @param file 用户选择的本地文件对象。
 * @returns 无返回值。
 * @throws {Error} 当文件为空、超过大小限制或非图片格式时抛出可读错误。
 */
function validateIconFile(file: File): void {
  // 拦截空文件与超大文件，避免占用过多内存解码。
  if (file.size <= 0) {
    throw new Error('所选图片文件为空，请重新选择')
  }
  if (file.size > MAX_ICON_FILE_BYTES) {
    throw new Error('图片文件不能超过 5MB，请选择更小的图片')
  }
  // 浏览器提供了 MIME 类型时前置拦截明显非图片文件；空 MIME 交由后续图像解码兜底校验。
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('请选择有效的图片文件')
  }
}

/**
 * 通过临时 Object URL 将本地图片文件异步解码为 HTMLImageElement，并在结束后释放 URL 资源。
 *
 * @param file 经过前置校验的本地图片文件。
 * @returns 解码完成后解析为图片元素的 Promise。
 * @throws {Error} 当文件损坏或浏览器无法解码该图像格式时拒绝。
 */
function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.decoding = 'async'

    // 无论解码成功或失败都立即释放对象地址，防止内存泄漏。
    const cleanup = (): void => {
      URL.revokeObjectURL(objectUrl)
    }

    img.onload = () => {
      cleanup()
      resolve(img)
    }
    img.onerror = () => {
      cleanup()
      reject(new Error('图片加载失败，请选择有效的图片文件'))
    }

    try {
      img.src = objectUrl
    } catch {
      cleanup()
      reject(new Error('图片读取失败，请重试'))
    }
  })
}

/**
 * 按最大边长等比绘制图片到离屏 Canvas 并导出为 PNG DataURL。
 *
 * @param img 已解码完成的目标图片元素。
 * @param maxDimension 输出图像允许的最大像素边长。
 * @returns 压缩后的 PNG DataURL 字符串。
 * @throws {Error} 当图片尺寸异常、画布上下文不可用或导出结果非法时抛出错误。
 */
function renderImageToPngDataUrl(img: HTMLImageElement, maxDimension: number): string {
  // 校验原始宽高，拦截无固有尺寸的异常图片。
  const sourceWidth = img.naturalWidth || img.width
  const sourceHeight = img.naturalHeight || img.height
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error('无法读取图片尺寸，请更换其他图片')
  }

  // 等比缩小至目标尺寸以内，不放大原本已经很小的图标。
  const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight))
  const width = Math.max(1, Math.round(sourceWidth * scale))
  const height = Math.max(1, Math.round(sourceHeight * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('图标处理初始化失败，请重试')
  }

  ctx.clearRect(0, 0, width, height)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)

  const dataUrl = canvas.toDataURL(ICON_OUTPUT_TYPE)
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('图标转换失败，请更换其他图片')
  }
  return dataUrl
}

/**
 * 校验并压缩本地图片为小尺寸 PNG DataURL，超限时自动降档一次像素尺寸。
 *
 * @param file 用户选择的本地图片文件。
 * @returns 返回合规 PNG DataURL 的 Promise。
 * @throws {Error} 当文件不合法、解码失败或压缩后仍超出体积预算时抛出错误。
 */
async function compressIconToPngDataUrl(file: File): Promise<string> {
  // 先校验文件边界，再执行解码与离屏 Canvas 压缩。
  validateIconFile(file)
  const img = await loadImageFromFile(file)

  let dataUrl = renderImageToPngDataUrl(img, MAX_ICON_DIMENSION)
  if (dataUrl.length > MAX_ICON_DATA_URL_LENGTH) {
    // 若 96px 无损 PNG 仍超出预算，自动降档至 64px 以保证持久化轻量可靠。
    dataUrl = renderImageToPngDataUrl(img, FALLBACK_ICON_DIMENSION)
  }
  if (dataUrl.length > MAX_ICON_DATA_URL_LENGTH) {
    throw new Error('压缩后的图标体积过大，请选择更简洁的图片')
  }
  return dataUrl
}

/**
 * 处理本地图标选择事件，附带令牌校验以防异步串项，并及时反馈处理失败原因。
 *
 * @param event 原生文件输入框 change 事件。
 * @returns 图标处理流程完成后结束的 Promise。
 */
async function handleIconFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null
  const file = input?.files?.[0]

  // 立即清空 input 值，确保连续选择同一文件或重试时仍能触发 change 事件。
  if (input) {
    input.value = ''
  }
  if (!file || props.saving || !props.open) return

  // 生成本次任务独占令牌，覆盖并废止任何先前的在途压缩任务。
  const currentToken = ++iconTaskToken
  isProcessingIcon.value = true
  localError.value = ''

  try {
    const compressedDataUrl = await compressIconToPngDataUrl(file)
    // 若期间发生关闭、切换指令、还原或再次选图，直接丢弃过期结果。
    if (currentToken !== iconTaskToken || !props.open) return
    customIconDraft.value = compressedDataUrl
  } catch (err) {
    if (currentToken !== iconTaskToken || !props.open) return
    localError.value = err instanceof Error && err.message ? err.message : '图标处理失败，请重试'
  } finally {
    // 仅由当前最新任务复位处理中状态，避免旧任务提前解除新任务的加载态。
    if (currentToken === iconTaskToken) {
      isProcessingIcon.value = false
    }
  }
}

watch(
  [
    () => props.open,
    () => props.name,
    () => props.icon,
    () => props.appearance?.title,
    () => props.appearance?.icon
  ],
  ([isOpen, nextName], oldValues) => {
    const prevOpen = oldValues?.[0] ?? false
    const prevName = oldValues?.[1]
    // 弹窗打开或目标指令变更时同步草稿并启用键盘隔离；关闭时释放监听并中止未完成任务。
    setBodyKeydownIsolation(isOpen)
    if (isOpen) {
      syncDraftFromProps()
      // 独立子窗处于打开态且异步载入新目标指令时，补充聚焦并全选已有自定义标题。
      if (prevOpen && nextName !== prevName) {
        focusTitleInput()
      }
    } else {
      invalidateIconTasks()
      localError.value = ''
    }
  },
  { immediate: true }
)

watch(
  activeError,
  (message) => {
    // 出现错误提示时自动滚动至可视区域，清空错误时不改动当前滚动位置。
    if (!message) return
    scrollErrorIntoView()
  },
  { immediate: true }
)

onUnmounted(() => {
  // 组件卸载时兜底清理异步任务与全局事件监听，防止资源泄漏。
  invalidateIconTasks()
  setBodyKeydownIsolation(false)
})
</script>

<template>
  <ZDialog
    :open="open"
    variant="window"
    title="自定义外观"
    :close-on-overlay="false"
    :close-on-escape="!saving"
    :on-escape-key-down="handleEscapeKeyDown"
    :on-open-auto-focus="handleOpenAutoFocus"
    class="command-appearance-dialog"
    body-class="px-5 pt-2.5 pb-4"
    footer-class="justify-between border-t border-solid border-[var(--z-divider)] px-5 py-3.5"
    @update:open="handleOpenChange"
  >
    <form class="flex flex-col gap-3.5" novalidate @submit.prevent="handleFormSubmit">
      <!-- 实时效果预览与图标操作区块 -->
      <div
        class="flex items-center gap-3.5 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] px-3.5 py-3"
      >
        <!-- 仿主搜索网格尺寸的紧凑预览块 -->
        <div
          class="flex w-[88px] shrink-0 flex-col items-center justify-center rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-nested-surface)] px-2 py-2 select-none"
        >
          <ZAppIcon :src="previewIcon" :name="previewTitle" :size="36" alt="指令外观预览" />
          <span
            class="mt-1.5 w-full truncate text-center text-[12px] leading-[16px] font-medium text-[var(--z-fg)]"
            :title="previewTitle"
          >
            {{ previewTitle }}
          </span>
        </div>

        <!-- 图标更换与单独还原控件 -->
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">图标</span>
            <span
              class="text-[11px] leading-none"
              :class="
                hasCustomIcon ? 'font-medium text-[var(--z-accent)]' : 'text-[var(--z-fg-muted)]'
              "
            >
              {{ hasCustomIcon ? '已自定义' : '默认图标' }}
            </span>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <ZButton
              size="sm"
              variant="default"
              type="button"
              :loading="isProcessingIcon"
              :disabled="saving || isProcessingIcon"
              @click="handlePickIcon"
            >
              <ZIcon v-if="!isProcessingIcon" name="upload" :size="13" />
              {{ isProcessingIcon ? '处理中...' : hasCustomIcon ? '更换图标' : '选择图标' }}
            </ZButton>
            <ZButton
              size="sm"
              variant="ghost"
              type="button"
              :disabled="!hasCustomIcon || saving || isProcessingIcon"
              @click="handleRestoreIcon"
            >
              <ZIcon name="reset" :size="13" />
              还原图标
            </ZButton>
          </div>

          <p class="m-0 text-[11px] leading-[1.4] text-[var(--z-fg-muted)]">
            支持常见图片格式，最大 5MB，自动压缩为小尺寸 PNG
          </p>
        </div>
      </div>

      <!-- 显示名称编辑区块 -->
      <div class="flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-2">
          <label
            :for="titleInputId"
            class="shrink-0 text-[12px] font-semibold text-[var(--z-fg-secondary)]"
          >
            显示名称
          </label>
          <span class="min-w-0 truncate text-[11px] text-[var(--z-fg-muted)]" :title="name">
            原名：{{ name }}
          </span>
        </div>
        <ZInput
          :id="titleInputId"
          ref="titleInputRef"
          v-model="titleDraft"
          size="sm"
          clearable
          maxlength="80"
          :disabled="saving"
          :placeholder="titlePlaceholder"
          @keydown="handleTitleKeydown"
        />
      </div>

      <!-- 本地选图或父层保存失败提示 -->
      <div v-if="activeError" ref="errorAlertRef">
        <ZAlert tone="danger" compact :description="activeError" class="py-2 text-[12px]" />
      </div>

      <!-- 隐藏文件选择器置于表单末尾并排除焦点顺序，避免干扰弹窗自动聚焦 -->
      <input
        ref="fileInputRef"
        type="file"
        accept="image/*"
        tabindex="-1"
        aria-hidden="true"
        class="hidden"
        @change="handleIconFileChange"
      />
    </form>

    <template #footer>
      <ZButton
        size="md"
        variant="ghost"
        type="button"
        :disabled="saving || isProcessingIcon || !canRestoreDefaults"
        @click="handleRestoreDefaults"
      >
        <ZIcon name="reset" :size="13" />
        恢复默认
      </ZButton>

      <div class="flex items-center gap-2">
        <ZButton size="md" variant="default" type="button" :disabled="saving" @click="handleCancel">
          取消
        </ZButton>
        <ZButton
          size="md"
          variant="solid"
          type="button"
          :loading="saving"
          :disabled="saving || isProcessingIcon"
          @click="handleSave"
        >
          {{ saving ? '保存中...' : '保存' }}
        </ZButton>
      </div>
    </template>
  </ZDialog>
</template>
