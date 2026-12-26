<template>
  <div
    class="startup-dialog-window relative flex h-screen w-screen flex-col overflow-hidden bg-canvas font-sans text-fg outline-none select-none"
    tabindex="0"
    @keydown.esc="quitApp"
  >
    <!-- 顶栏：可拖拽窗口区域，左侧为圆角品牌 Logo 基座与标题 -->
    <header
      class="header window-drag-region flex shrink-0 items-center gap-3.5 px-5 pt-4 pb-3.5 [-webkit-app-region:drag]"
    >
      <div
        class="flex size-11 shrink-0 items-center justify-center rounded-[11px] border border-solid border-divider bg-surface p-1 shadow-[0_2px_8px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.72)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.08)]"
      >
        <img :src="logo" alt="ZTools" class="size-full object-contain" draggable="false" />
      </div>

      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[16px] leading-snug font-semibold tracking-[-0.015em] text-fg">
          需要开启辅助功能权限
        </h1>
        <p class="mt-0.5 truncate text-[12px] leading-snug text-fg-secondary">
          ZTools 启动权限检查
        </p>
      </div>
    </header>

    <!-- 正文：L1 毛玻璃权限说明卡片与实时状态条 -->
    <main class="content flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 pb-3.5">
      <section
        class="rounded-[10px] border border-solid border-divider bg-surface px-4 py-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
      >
        <div class="flex flex-col gap-1.5 text-[13.5px] leading-[1.62] text-fg">
          <p>ZTools 需要辅助功能权限来响应快捷键并完成键盘与窗口操作。</p>
          <p>请在“系统设置 → 隐私与安全性 → 辅助功能”中允许 ZTools。</p>
        </div>
        <p
          class="mt-2.5 border-t border-solid border-divider pt-2.5 text-[12px] leading-[1.55] text-fg-secondary"
        >
          若系统设置已开启但仍无法授权，可重置旧记录；应用重启后需要重新授权。
        </p>
      </section>

      <ZAlert
        :tone="statusTone"
        compact
        class="permission-status mt-auto items-center"
        :class="statusExtraClass"
        :description="statusMessage"
      >
        <template #icon>
          <span class="status-dot size-2 shrink-0 rounded-full" aria-hidden="true"></span>
        </template>
      </ZAlert>
    </main>

    <!-- 底栏：左辅重置权限，右主退出与打开系统设置按钮 -->
    <footer
      class="footer flex shrink-0 items-center justify-between gap-2.5 border-t border-solid border-divider px-5 py-3.5"
    >
      <div class="flex shrink-0 items-center [-webkit-app-region:no-drag]">
        <ZButton
          :variant="isConfirmingReset ? 'danger-solid' : 'danger'"
          size="md"
          :class="{ 'text-danger': !isConfirmingReset }"
          :loading="isResetting"
          :disabled="isResetting"
          @click="resetPermission"
        >
          {{ resetButtonText }}
        </ZButton>
      </div>

      <div class="flex shrink-0 items-center justify-end gap-2.5 [-webkit-app-region:no-drag]">
        <ZButton
          variant="default"
          size="md"
          class="min-w-[84px]"
          :disabled="isResetting"
          @click="quitApp"
        >
          退出应用
        </ZButton>
        <ZButton
          variant="solid"
          size="md"
          class="min-w-[112px]"
          :disabled="isResetting"
          @click="openSettings"
        >
          打开系统设置
        </ZButton>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import ZAlert, { type ZAlertTone } from '@ui/components/ZAlert.vue'
import ZButton from '@ui/components/ZButton.vue'
import { useWindowBootstrap } from '@ui/composables/useWindowBootstrap'
import logo from '../../assets/logo.png'

interface GeneralAppearanceSettings {
  primaryColor?: unknown
  customColor?: string
}

/**
 * 安全读取通用设置中的用户主题色配置，用于初始化窗口主色与前景色。
 *
 * @returns 主题色初始化配置；无数据库桥接或读取异常时返回 null。
 */
async function loadInitialPrimaryColor(): Promise<{
  primaryColor?: unknown
  customColor?: string
} | null> {
  // 无数据库桥接时回退默认主题色。
  if (!window.ztools?.dbGet) return null

  try {
    const settings = (await window.ztools.dbGet(
      'settings-general'
    )) as GeneralAppearanceSettings | null
    if (!settings) return null
    return {
      primaryColor: settings.primaryColor,
      customColor: settings.customColor
    }
  } catch {
    return null
  }
}

// 统一接入平台标识、窗口材质、亚克力柔和叠色与用户主题色。
useWindowBootstrap({
  getWindowMaterial: window.ztools?.getWindowMaterial,
  getInitialPrimaryColor: loadInitialPrimaryColor,
  onPrimaryColorChange: window.ztools?.onUpdatePrimaryColor,
  acrylicOverlay: true
})

const isChecking = ref(false)
const isConfirmingReset = ref(false)
const isResetting = ref(false)
const resetSucceeded = ref(false)
const resetError = ref('')
let stopGrantedListener: (() => void) | undefined
let stopResetListener: (() => void) | undefined
let checkingTimer: number | undefined
let resetConfirmTimer: number | undefined

const statusMessage = computed(() => {
  if (resetSucceeded.value) return '权限记录已重置，正在重新启动 ZTools...'
  if (resetError.value) return resetError.value
  if (isResetting.value) return '正在重置辅助功能权限...'
  if (isConfirmingReset.value) return '再次点击“确认重置”将清除当前授权记录'
  if (isChecking.value) return '正在检测授权状态...'
  return '等待开启辅助功能权限'
})

const statusTone = computed<ZAlertTone>(() => {
  if (resetError.value) return 'danger'
  if (resetSucceeded.value) return 'success'
  if (isConfirmingReset.value) return 'warning'
  return 'info'
})

const statusExtraClass = computed(() => {
  if (resetError.value) return 'error'
  if (resetSucceeded.value) return 'success'
  if (isChecking.value || isResetting.value) {
    return 'checking !border-[var(--z-accent-border)] !bg-[var(--z-accent-soft)] !text-[var(--z-fg)]'
  }
  return ''
})

const resetButtonText = computed(() => {
  if (isResetting.value) return '重置中...'
  return isConfirmingReset.value ? '确认重置' : '重置权限'
})

/**
 * 短暂切换到检测中状态，提供触发系统设置后的即时视觉反馈。
 *
 * @returns 无返回值。
 */
function showCheckingState(): void {
  window.clearTimeout(checkingTimer)
  isChecking.value = true
  checkingTimer = window.setTimeout(() => {
    isChecking.value = false
  }, 1000)
}

/**
 * 通知主进程打开系统辅助功能权限设置面板。
 *
 * @returns 无返回值。
 */
function openSettings(): void {
  // 清除旧错误并进入检测态，方便用户观察授权回执。
  resetError.value = ''
  showCheckingState()
  window.electron.ipcRenderer.send('accessibility-permission:open-settings')
}

/**
 * 通过二次确认机制触发主进程重置旧的辅助功能权限记录。
 *
 * @returns 无返回值。
 */
function resetPermission(): void {
  if (isResetting.value) return

  // 首次点击进入 5 秒二次确认窗口，防止误触重置导致应用重启。
  if (!isConfirmingReset.value) {
    resetError.value = ''
    isConfirmingReset.value = true
    window.clearTimeout(resetConfirmTimer)
    resetConfirmTimer = window.setTimeout(() => {
      isConfirmingReset.value = false
    }, 5000)
    return
  }

  // 二次确认后锁定按钮并请求主进程执行重置。
  window.clearTimeout(resetConfirmTimer)
  window.clearTimeout(checkingTimer)
  isConfirmingReset.value = false
  isChecking.value = false
  isResetting.value = true
  resetError.value = ''
  window.electron.ipcRenderer.send('accessibility-permission:reset')
}

/**
 * 通知主进程退出应用。
 *
 * @returns 无返回值。
 */
function quitApp(): void {
  window.electron.ipcRenderer.send('accessibility-permission:quit')
}

onMounted(() => {
  // 聚焦窗口以支持 Esc 快捷退出。
  document.querySelector<HTMLElement>('.startup-dialog-window')?.focus()

  // 监听主进程推送的授权成功与权限重置结果。
  stopGrantedListener = window.electron.ipcRenderer.on('accessibility-permission:granted', () => {
    window.clearTimeout(checkingTimer)
    isChecking.value = true
  })
  stopResetListener = window.electron.ipcRenderer.on(
    'accessibility-permission:reset-result',
    (result: { success: boolean; error?: string }) => {
      isResetting.value = false
      resetSucceeded.value = result.success
      resetError.value = result.success ? '' : result.error || '重置辅助功能权限失败'
    }
  )
})

onBeforeUnmount(() => {
  // 清理定时器与 IPC 监听器，避免销毁后残留回调。
  window.clearTimeout(checkingTimer)
  window.clearTimeout(resetConfirmTimer)
  stopGrantedListener?.()
  stopResetListener?.()
})
</script>

<style src="../startupDialog.css"></style>

<style scoped>
.permission-status .status-dot {
  background: var(--z-warning);
}

.permission-status.checking .status-dot {
  background: var(--z-accent);
  animation: status-pulse 1.1s ease-in-out infinite;
}

.permission-status.success .status-dot {
  background: var(--z-success);
}

.permission-status.error .status-dot {
  background: var(--z-danger);
}

@keyframes status-pulse {
  50% {
    opacity: 0.35;
  }
}

@media (prefers-reduced-motion: reduce) {
  .permission-status.checking .status-dot {
    animation: none;
  }
}
</style>
