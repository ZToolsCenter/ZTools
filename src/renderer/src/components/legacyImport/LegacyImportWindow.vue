<template>
  <div
    class="startup-dialog-window relative flex h-screen w-screen flex-col overflow-hidden bg-canvas font-sans text-fg outline-none select-none"
    tabindex="0"
    @keydown="handleKeydown"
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
          检测到旧版本 ZTools 数据
        </h1>
        <p class="mt-0.5 truncate text-[12px] leading-snug text-fg-secondary">
          ZTools 3.0 数据初始化
        </p>
      </div>
    </header>

    <!-- 正文：迁移模式选择与 L1 毛玻璃详情卡片 -->
    <main class="content flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 pb-3.5">
      <p class="text-[13px] leading-[1.6] text-fg-secondary">
        选择要从 ZTools 2.x 迁移的数据范围。
      </p>

      <ZRadioGroup
        :model-value="mode"
        :options="migrationModeOptions"
        variant="cards"
        :columns="3"
        :disabled="isImporting"
        orientation="horizontal"
        aria-label="迁移模式"
        class="mode-options"
        item-class="mode-option min-h-[96px]"
        @update:model-value="handleModeChange"
      />

      <section
        class="migration-details flex flex-1 flex-col rounded-[10px] border border-solid border-divider bg-surface px-4 py-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
      >
        <div class="text-[12.5px] font-semibold text-fg">
          {{ mode === 'full' ? '完整迁移内容' : mode === 'compact' ? '精简迁移内容' : '全新开始' }}
        </div>
        <ul
          v-if="mode === 'full'"
          class="mt-2 list-disc space-y-1 pl-4 text-[12.5px] leading-[1.58] text-fg-secondary marker:text-fg-muted"
        >
          <li>通用设置、插件安装状态、插件文件与私有数据、AI 模型</li>
          <li>固定指令、超级面板布局、本地启动项、快捷键和指令别名</li>
          <li>使用历史、推荐排序、搜索偏好和上次匹配状态</li>
          <li>插件自动启动、自动分离、退出关闭、mainPush 和窗口尺寸</li>
          <li>开发插件项目注册表和 MCP 插件权限</li>
        </ul>
        <ul
          v-else-if="mode === 'compact'"
          class="mt-2 list-disc space-y-1 pl-4 text-[12.5px] leading-[1.58] text-fg-secondary marker:text-fg-muted"
        >
          <li>通用设置与界面偏好</li>
          <li>插件安装清单、禁用状态、插件文件、私有数据和附件</li>
          <li>AI 模型配置</li>
        </ul>
        <ul
          v-else
          class="mt-2 list-disc space-y-1 pl-4 text-[12.5px] leading-[1.58] text-fg-secondary marker:text-fg-muted"
        >
          <li>不迁移任何设置、插件、私有数据、快捷键和使用记录</li>
          <li>旧版本数据继续保留，可在需要时手动处理</li>
        </ul>
        <p
          v-if="mode !== 'fresh'"
          class="mt-auto border-t border-solid border-divider pt-2.5 text-[11.5px] leading-[1.55] text-fg-muted"
        >
          不迁移同步账号、服务密钥、可重建缓存和浏览器会话。旧数据不会被删除。
        </p>
      </section>
    </main>

    <!-- 底栏：左辅状态提示，右主确认操作按钮 -->
    <footer
      class="footer flex shrink-0 items-center justify-between gap-3 border-t border-solid border-divider px-5 py-3.5"
    >
      <span class="text-[12px] text-fg-muted">
        {{ isImporting ? '正在迁移数据，请稍候...' : '旧版本数据目录将保持原样' }}
      </span>
      <div class="flex shrink-0 items-center justify-end gap-2.5 [-webkit-app-region:no-drag]">
        <ZButton
          variant="solid"
          size="md"
          class="min-w-[96px]"
          :loading="isImporting"
          :disabled="isImporting"
          @click="confirmChoice"
        >
          <span>确定</span>
        </ZButton>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ZButton from '@ui/components/ZButton.vue'
import ZRadioGroup, { type ZRadioOption, type ZRadioValue } from '@ui/components/ZRadioGroup.vue'
import { useWindowBootstrap } from '@ui/composables/useWindowBootstrap'
import logo from '../../assets/logo.png'

type LegacyMigrationMode = 'full' | 'compact' | 'fresh'

const migrationModeOptions: ZRadioOption[] = [
  {
    value: 'full',
    label: '完整迁移',
    description: '迁移设置、插件数据、快捷键、固定项、历史和插件行为配置。',
    badge: '推荐'
  },
  {
    value: 'compact',
    label: '精简迁移',
    description: '只迁移通用设置、插件安装与私有数据、AI 模型。'
  },
  {
    value: 'fresh',
    label: '全新开始',
    description: '不迁移旧版本数据，使用全新的 ZTools 3.0 数据。'
  }
]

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

const isImporting = ref(false)
const mode = ref<LegacyMigrationMode>('full')

/**
 * 响应共享单选卡片组变更并同步当前选中的迁移模式。
 *
 * @param value ZRadioGroup 派发的新模式键值。
 * @returns 无返回值。
 */
function handleModeChange(value: ZRadioValue): void {
  // 正在执行迁移或收到非法值时忽略变更，保持状态一致。
  if (isImporting.value) return
  if (value === 'full' || value === 'compact' || value === 'fresh') {
    mode.value = value
  }
}

/**
 * 等待浏览器完成两帧渲染，使提交状态在执行迁移前可见。
 *
 * @returns 两帧渲染完成后结束的 Promise。
 */
function waitNextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve())
    })
  })
}

/**
 * 根据当前选项确认导入旧数据或全新开始。
 *
 * @returns 选择提交完成后结束的 Promise。
 */
async function confirmChoice(): Promise<void> {
  if (isImporting.value) return

  // 先锁定选项和确认按钮，避免重复提交迁移决定。
  isImporting.value = true
  await waitNextFrame()

  // 全新开始沿用主进程已有的 fresh 分支，其余选项提交对应迁移模式。
  if (mode.value === 'fresh') {
    window.electron?.ipcRenderer.send('legacy-import:choose', { action: 'fresh' })
    return
  }
  window.electron?.ipcRenderer.send('legacy-import:choose', {
    action: 'import',
    mode: mode.value
  })
}

/**
 * 支持按 Enter 确认当前选择，并忽略输入法组合态。
 *
 * @param event 当前键盘事件。
 * @returns 无返回值。
 */
function handleKeydown(event: KeyboardEvent): void {
  // 输入法组合态下不触发快捷键提交。
  if (event.isComposing) return
  if (event.key === 'Enter') {
    void confirmChoice()
  }
}

onMounted(() => {
  // 聚焦外壳容器，确保打开后即可直接响应 Enter 快捷键。
  document.querySelector<HTMLElement>('.startup-dialog-window')?.focus()
})
</script>

<style src="../startupDialog.css"></style>
