<script setup lang="ts">
import { ZAdaptiveIcon, ZButton, ZCard, ZIcon, ZIconBox, ZInput } from '@ui'
import { computed, nextTick, ref, watch } from 'vue'
import CommandEditorLayout from './CommandEditorLayout.vue'
import CommandTargetSelector from './CommandTargetSelector.vue'
import type {
  ShortcutsSettingAliasCommandOption as AliasCommandOption,
  ShortcutsSettingAliasDialogState as AliasDialogState
} from '@/views/ShortcutsSetting/ShortcutsSetting'

const MAX_ICON_SIZE = 96
const ICON_OUTPUT_TYPE = 'image/png'
const ICON_OUTPUT_QUALITY = 0.92

const props = withDefaults(
  defineProps<{
    visible: boolean
    initialState: AliasDialogState | null
    targetOptions: AliasCommandOption[]
    saving?: boolean
  }>(),
  {
    saving: false
  }
)

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'save', value: AliasDialogState): void
  (e: 'cancel'): void
}>()

const fileInputRef = ref<HTMLInputElement | null>(null)
const aliasInputRef = ref<InstanceType<typeof ZInput> | null>(null)
const mode = ref<AliasDialogState['mode']>('create')
const originalCommandId = ref<string | undefined>()
const originalAlias = ref<string | undefined>()
const alias = ref('')
const icon = ref<string | undefined>()
const target = ref<AliasCommandOption | null>(null)

/**
 * 在编辑页渲染后聚焦别名输入框。
 * @param select 是否同时选中已有别名。
 * @returns 无返回值。
 */
function focusAliasInput(select = true): void {
  // 打开或切换编辑对象时，等 Vue 更新输入值后再聚焦和选中。
  nextTick(() => {
    const input = aliasInputRef.value
    input?.focus()
    if (select) {
      input?.select()
    }
  })
}

watch(
  () => props.initialState,
  (state) => {
    // 弹窗每次打开或切换编辑对象时，都用外部状态覆盖内部编辑态，避免残留上一次输入
    mode.value = state?.mode || 'create'
    originalCommandId.value = state?.originalCommandId
    originalAlias.value = state?.originalAlias
    alias.value = state?.alias || ''
    icon.value = state?.icon || undefined
    target.value = state?.target || null
  },
  { immediate: true }
)

// 预览图标优先使用 alias 自定义图标，未设置时回退到目标指令图标
const displayIcon = computed(() => icon.value || target.value?.icon)
const displayIconError = ref(false)
const targetIconError = ref(false)
const dialogTitle = computed(() => (mode.value === 'edit' ? '编辑指令别名' : '添加指令别名'))
const canSave = computed(() => Boolean(alias.value.trim() && target.value && !props.saving))

watch(displayIcon, () => {
  // 切换或重新上传别名图标后复位失败状态，允许新图标正常展示。
  displayIconError.value = false
})

watch(
  () => target.value?.icon,
  () => {
    // 切换触发目标后复位目标图标失败状态。
    targetIconError.value = false
  }
)

function handleCancel(): void {
  emit('cancel')
  emit('update:visible', false)
}

/**
 * 接收共享目标选择器回传的目标指令。
 */
function handleSelectTarget(nextTarget: AliasCommandOption): void {
  target.value = nextTarget
}

/**
 * 在目标选择器根层按下 Esc 时关闭当前 alias 对话框。
 */
function handleSelectorEscape(): void {
  handleCancel()
}

function handlePickIcon(): void {
  fileInputRef.value?.click()
}

function handleClearIcon(): void {
  icon.value = undefined
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('图标加载失败'))
    }
    img.src = objectUrl
  })
}

async function compressIcon(file: File): Promise<string> {
  const img = await loadImage(file)
  const scale = Math.min(1, MAX_ICON_SIZE / Math.max(img.width, img.height))
  const width = Math.max(1, Math.round(img.width * scale))
  const height = Math.max(1, Math.round(img.height * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('图标处理失败')
  }

  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)
  return canvas.toDataURL(ICON_OUTPUT_TYPE, ICON_OUTPUT_QUALITY)
}

async function handleFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null
  const file = input?.files?.[0]
  if (!file) return

  try {
    // 上传图标先压缩成小尺寸 DataURL，避免 alias 文档过大导致持久化失败
    icon.value = await compressIcon(file)
  } catch (error) {
    console.error('处理别名图标失败:', error)
  }

  if (input) {
    // 清空 input，允许连续选择同一个文件时也能重新触发 change
    input.value = ''
  }
}

/**
 * 校验别名与目标指令均已填写后向父组件派发保存事件。
 *
 * @returns 无返回值。
 */
function handleSave(): void {
  // 表单未满足提交条件或正在保存时拦截键盘回车与重复提交。
  if (!canSave.value) return
  emit('save', {
    mode: mode.value,
    originalCommandId: originalCommandId.value,
    originalAlias: originalAlias.value,
    alias: alias.value,
    icon: icon.value,
    target: target.value
  })
}

defineExpose({
  focusAliasInput
})
</script>

<template>
  <CommandEditorLayout :title="dialogTitle" @back="handleCancel">
    <div class="flex flex-col gap-3">
      <!-- 自定义别名输入区块 -->
      <ZCard padding="none" :hoverable="false" class="flex flex-col gap-2 p-3.5">
        <label class="text-[12px] font-semibold text-[var(--z-fg-secondary)]" for="command-alias">
          自定义别名
        </label>
        <ZInput
          id="command-alias"
          ref="aliasInputRef"
          v-model="alias"
          placeholder="输入自定义别名"
          @keyup.enter="handleSave"
        />
      </ZCard>

      <!-- 别名图标配置区块 -->
      <ZCard padding="none" :hoverable="false" class="flex flex-col gap-2.5 p-3.5">
        <label class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">别名图标</label>
        <div class="flex items-center gap-3">
          <ZAdaptiveIcon
            v-if="displayIcon && !displayIconError"
            :src="displayIcon"
            class="size-10 shrink-0 rounded-[9px] object-contain"
            alt="别名图标"
            draggable="false"
            @error="displayIconError = true"
          />
          <ZIconBox v-else size="lg">
            <ZIcon name="command" :size="20" />
          </ZIconBox>
          <div class="flex min-w-0 flex-1 flex-col gap-1.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <ZButton size="sm" type="button" @click="handlePickIcon">上传图标</ZButton>
              <ZButton size="sm" type="button" :disabled="!icon" @click="handleClearIcon">
                清除图标
              </ZButton>
            </div>
            <p class="m-0 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]">
              未上传时默认使用目标指令图标
            </p>
          </div>
        </div>
        <input
          ref="fileInputRef"
          type="file"
          accept="image/*"
          class="hidden"
          @change="handleFileChange"
        />
      </ZCard>

      <!-- 目标指令摘要区块 -->
      <ZCard padding="none" :hoverable="false" class="flex flex-col gap-2.5 p-3.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12px] font-semibold text-[var(--z-fg-secondary)]">触发目标</span>
          <ZIcon
            v-if="target"
            name="check-circle"
            :size="14"
            class="shrink-0 text-[var(--z-success)]"
          />
        </div>
        <div
          v-if="target"
          class="target-card flex items-center gap-2.5 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-2.5 py-2"
        >
          <ZAdaptiveIcon
            v-if="target.icon && !targetIconError"
            :src="target.icon"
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
              {{ target.label }}
            </div>
            <div class="mt-0.5 truncate text-[11.5px] text-[var(--z-fg-secondary)]">
              {{ target.subtitle }}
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
    </div>

    <template #target>
      <CommandTargetSelector
        :options="targetOptions"
        :selected-command-id="target?.commandId || null"
        :selected-option="target"
        @select="handleSelectTarget"
        @escape="handleSelectorEscape"
      />
    </template>

    <template #footer>
      <ZButton type="button" @click="handleCancel">取消</ZButton>
      <ZButton variant="solid" type="button" :disabled="!canSave" @click="handleSave">
        {{ saving ? '保存中...' : '确定' }}
      </ZButton>
    </template>
  </CommandEditorLayout>
</template>
