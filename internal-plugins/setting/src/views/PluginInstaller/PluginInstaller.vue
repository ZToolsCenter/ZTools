<script setup lang="ts">
import {
  ZAlert,
  ZBadge,
  ZButton,
  ZCard,
  ZConfirmDialog,
  ZEmpty,
  ZIcon,
  ZPageShell,
  ZSettingGroup,
  ZSettingRow,
  ZSpinner
} from '@ui'
import { AlertCircle } from 'lucide-vue-next'
import { computed, ref } from 'vue'
import { useToast } from '@/components'
import { useEscapeHandler, useJumpFunction } from '@/composables'
import { PluginInstallerJumpFunction } from '@/views/PluginInstaller/PluginInstaller'
import { useRouter } from 'vue-router'

const router = useRouter()

interface PluginInfo {
  name: string
  title: string
  version: string
  description: string
  author: string
  logo: string
  features: Array<{ code: string; explain?: string }>
  isInstalled: boolean
}

const emit = defineEmits<{
  (e: 'installed', pluginName: string): void
}>()

const { success, error: showError } = useToast()

const loading = ref(true)
const errorMsg = ref('')
const pluginInfo = ref<PluginInfo | null>(null)
const logoError = ref(false)
const installing = ref(false)
const installed = ref(false)
const installedPlugin = ref<any | null>(null)
const showSecurityDialog = ref(false)
const installFilePath = ref<string>()
const securityDialogMessage = computed(
  () =>
    `即将${pluginInfo.value?.isInstalled ? '覆盖安装' : '安装'}第三方插件「${
      pluginInfo.value?.title || pluginInfo.value?.name || ''
    }」。`
)

async function loadPluginInfo(filePath?: string): Promise<void> {
  if (!filePath) {
    errorMsg.value = '未提供插件文件路径'
    loading.value = false
    return
  }

  try {
    const result = await window.ztools.internal.readPluginInfoFromZpx(filePath)
    if (result.success && result.pluginInfo) {
      // 载入新插件信息时复位图标错误状态，避免沿用旧安装包的失败标记。
      logoError.value = false
      pluginInfo.value = result.pluginInfo
      installFilePath.value = filePath
    } else {
      errorMsg.value = result.error || '读取插件信息失败'
    }
  } catch (err: unknown) {
    errorMsg.value = err instanceof Error ? err.message : '读取插件信息失败'
  } finally {
    loading.value = false
  }
}

function handleInstallClick(): void {
  showSecurityDialog.value = true
}

/**
 * 拦截 Reka UI 自带 ESC 关闭，统一交由插件 ESC 栈关闭安全确认框。
 *
 * @param event Reka UI 键盘事件。
 * @returns 无返回值。
 */
function handleSecurityDialogEscapeKeyDown(event: KeyboardEvent): void {
  // 阻止 AlertDialog 直接消费 ESC，确保与插件统一 ESC 栈顺序一致。
  event.preventDefault()
}

/**
 * 关闭插件安装安全提示弹窗并消费 ESC。
 *
 * @param _event 当前键盘事件。
 * @returns 已消费 ESC 事件。
 */
function handleSecurityDialogEscape(_event: KeyboardEvent): boolean {
  showSecurityDialog.value = false
  return true
}

// 安全提示弹窗必须先于安装详情页处理 ESC，避免误退出设置插件。
useEscapeHandler(handleSecurityDialogEscape, {
  enabled: () => showSecurityDialog.value,
  priority: 300
})

async function confirmInstall(): Promise<void> {
  showSecurityDialog.value = false
  if (!installFilePath.value) {
    return
  }

  installing.value = true

  try {
    const result = await window.ztools.internal.installPluginFromPath(installFilePath.value)
    if (result.success) {
      const wasInstalled = pluginInfo.value?.isInstalled
      const actionText = wasInstalled ? '覆盖安装' : '安装'
      success(`插件${actionText}成功`)
      installed.value = true
      installedPlugin.value = result.plugin || null
      if (pluginInfo.value) {
        emit('installed', pluginInfo.value.name)
      }
    } else {
      showError(result.error || '安装失败')
    }
  } catch (err: unknown) {
    showError(err instanceof Error ? err.message : '安装失败')
  } finally {
    installing.value = false
  }
}

async function resolveInstalledPlugin(): Promise<any | null> {
  if (installedPlugin.value?.path) {
    return installedPlugin.value
  }
  if (!pluginInfo.value?.name) {
    return null
  }

  try {
    const plugins = await window.ztools.internal.getAllPlugins()
    const plugin = plugins.find((item: any) => item.name === pluginInfo.value?.name) || null
    installedPlugin.value = plugin
    return plugin
  } catch (err) {
    console.error('查找已安装插件失败:', err)
    return null
  }
}

async function openInstalledPlugin(): Promise<void> {
  const plugin = await resolveInstalledPlugin()
  if (!plugin?.path) {
    showError('无法打开插件: 路径未知')
    return
  }

  try {
    const result = await window.ztools.internal.launch({
      path: plugin.path,
      type: 'plugin',
      name: plugin.title || plugin.name,
      param: {}
    })

    if (result && !result.success) {
      showError(`无法打开插件: ${result.error || '未知错误'}`)
    }
  } catch (err: unknown) {
    console.error('打开插件失败:', err)
    showError(`打开插件失败: ${err instanceof Error ? err.message : '未知错误'}`)
  }
}

function outPlugin(): void {
  router.replace({ name: 'GeneralSetting' })
  window.ztools.outPlugin()
}

useJumpFunction<PluginInstallerJumpFunction>((state) => {
  if (state.installFilePath) {
    console.log(state.installFilePath)
    loadPluginInfo(state.installFilePath)
  }
})
</script>
<template>
  <ZPageShell
    title="安装本地插件"
    description="核对插件信息并确认安装"
    max-width="md"
    content-class="min-h-full py-2"
  >
    <!-- 加载状态 -->
    <div
      v-if="loading"
      class="flex min-h-[300px] flex-1 flex-col items-center justify-center py-12"
    >
      <ZSpinner size="lg" label="正在读取插件信息..." class="flex-col gap-3" />
    </div>

    <!-- 错误状态 -->
    <ZEmpty
      v-else-if="errorMsg"
      framed
      :icon="AlertCircle"
      title="无法读取插件信息"
      :description="errorMsg"
      class="min-h-[300px] flex-1"
    />

    <!-- 插件信息 -->
    <div v-else-if="pluginInfo" class="mx-auto flex w-full max-w-[500px] flex-col gap-4">
      <ZCard :hoverable="false" padding="lg" class="flex items-center gap-4">
        <img
          v-if="pluginInfo.logo && !logoError"
          :src="pluginInfo.logo"
          class="size-16 shrink-0 rounded-[12px] object-contain"
          alt="插件图标"
          draggable="false"
          @error="logoError = true"
        />
        <div
          v-else
          class="flex size-16 shrink-0 items-center justify-center rounded-[12px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg-secondary)]"
        >
          <ZIcon name="plugin" :size="28" />
        </div>
        <div class="min-w-0 flex-1">
          <h2 class="m-0 truncate text-[18px] font-semibold tracking-[-0.015em] text-[var(--z-fg)]">
            {{ pluginInfo.title || pluginInfo.name }}
          </h2>
          <p
            class="mt-1 mb-0 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--z-fg-secondary)]"
          >
            {{ pluginInfo.description || '暂无描述' }}
          </p>
        </div>
      </ZCard>

      <ZSettingGroup title="插件信息">
        <ZSettingRow label="插件名称">
          <code class="font-mono text-[12.5px] text-[var(--z-fg)]">{{ pluginInfo.name }}</code>
        </ZSettingRow>
        <ZSettingRow label="版本号">
          <ZBadge tone="accent" class="tabular-nums">v{{ pluginInfo.version }}</ZBadge>
        </ZSettingRow>
        <ZSettingRow label="开发者">
          <span class="text-[13px] font-medium text-[var(--z-fg)]">{{ pluginInfo.author }}</span>
        </ZSettingRow>
        <ZSettingRow v-if="pluginInfo.features?.length" label="功能列表" vertical>
          <div class="flex flex-wrap gap-1.5">
            <ZBadge v-for="feature in pluginInfo.features" :key="feature.code" tone="neutral">
              {{ feature.explain || feature.code }}
            </ZBadge>
          </div>
        </ZSettingRow>
      </ZSettingGroup>

      <!-- 已安装提示 -->
      <ZAlert
        v-if="pluginInfo.isInstalled"
        tone="warning"
        title="该插件已安装"
        description="继续安装将覆盖已有版本，插件数据会保留"
      />

      <!-- 安装按钮 -->
      <div class="flex items-center gap-2.5 pt-1">
        <template v-if="installed">
          <ZButton size="lg" class="flex-1" @click="outPlugin">完成</ZButton>
          <ZButton variant="solid" size="lg" class="flex-1" @click="openInstalledPlugin">
            <ZIcon name="play" :size="15" />
            <span>打开</span>
          </ZButton>
        </template>
        <ZButton
          v-else
          variant="solid"
          size="lg"
          class="w-full"
          :loading="installing"
          :disabled="installing"
          @click="handleInstallClick"
        >
          <span v-if="installing">安装中...</span>
          <span v-else-if="pluginInfo.isInstalled">覆盖安装</span>
          <span v-else>安装插件</span>
        </ZButton>
      </div>
    </div>

    <!-- 安全提示确认框 -->
    <ZConfirmDialog
      v-model:open="showSecurityDialog"
      title="安全提示"
      :message="securityDialogMessage"
      tone="danger"
      confirm-text="已知风险，继续安装"
      cancel-text="取消"
      :on-escape-key-down="handleSecurityDialogEscapeKeyDown"
      @confirm="confirmInstall"
    >
      <div class="flex flex-col gap-2 text-[13px] leading-relaxed">
        <p v-if="pluginInfo?.isInstalled" class="m-0 text-[var(--z-fg-secondary)]">
          覆盖安装会替换插件文件，但会保留插件数据。
        </p>
        <p class="m-0 font-medium text-[var(--z-danger)]">
          第三方插件可能包含恶意代码，存在隐私泄露、数据损坏等安全风险。请仅安装来自可信来源的插件。
        </p>
      </div>
    </ZConfirmDialog>
  </ZPageShell>
</template>
