<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import {
  ZBadge,
  ZButton,
  ZCard,
  ZDropdown,
  ZIcon,
  ZPageShell,
  ZSettingGroup,
  ZSwitch,
  type ZDropdownItem
} from '@ui'
import { Heart, MessageCircle, User } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useToast } from '@/components'
import { useAccountProfile } from '@/composables'
import WeChatPaymentDialog from '@/components/common/WeChatPaymentDialog.vue'
import { GITHUB_LATEST_RELEASE_URL, GITHUB_REPOSITORY_URL } from '@shared/updateSource'

const { info, error, confirm } = useToast()
const router = useRouter()
const { state: account, refresh: refreshAccount } = useAccountProfile()
const supportUid = ref('')

const appVersion = ref('')
const electronVersion = ref('')
const isCheckingUpdate = ref(false)
const autoCheckUpdate = ref(true)
const receiveBetaUpdates = ref(false)
const showUpdateOptions = ref(false)
const currentYear = new Date().getFullYear()
const showBetaUpdateOption = computed(
  () => appVersion.value !== '' && appVersion.value !== '未知' && !appVersion.value.includes('-')
)
const updateOptionItems = computed<ZDropdownItem[]>(() => [
  {
    key: 'toggle-beta',
    label: '接收 Beta 版本更新',
    type: 'checkbox',
    checked: receiveBetaUpdates.value
  }
])

/**
 * 初始化关于页的版本信息和更新偏好。
 * @returns 版本及更新偏好加载完成后的 Promise。
 */
onMounted(async () => {
  // 独立查询 Electron 版本，避免耽误依赖应用版本的更新选项。
  void loadElectronVersion()
  await getAppVersion()
  await loadAutoCheckSetting()
})

async function getAppVersion(): Promise<void> {
  try {
    appVersion.value = await window.ztools.internal.getAppVersion()
  } catch (err) {
    console.error('获取版本失败:', err)
    appVersion.value = '未知'
  }
}

/**
 * 读取当前宿主的 Electron 版本，用于关于页的技术标签。
 * @returns 版本读取结束后的 Promise。
 */
async function loadElectronVersion(): Promise<void> {
  try {
    // 使用主进程报告的运行时版本，兼容不同平台和构建配置。
    const versions = await window.ztools.internal.getSystemVersions()
    electronVersion.value = versions.electron ?? ''
  } catch (err) {
    console.error('获取 Electron 版本失败:', err)
  }
}

async function handleCheckUpdate(): Promise<void> {
  if (isCheckingUpdate.value) return
  isCheckingUpdate.value = true

  try {
    const result = await window.ztools.internal.updaterCheckUpdate()
    if (result.migrationRequired) {
      const shouldOpenRelease = await confirm({
        title: '需要更新 ZTools',
        message:
          '当前版本使用的是较早的更新方式，请安装一次最新完整版本。您的数据、设置和插件都会保留。',
        type: 'info',
        confirmText: '下载最新版本',
        cancelText: '稍后'
      })
      if (shouldOpenRelease) {
        window.ztools.shellOpenExternal(result.releaseUrl || GITHUB_LATEST_RELEASE_URL)
      }
      return
    }
    if (!result.hasUpdate) {
      if (result.error) {
        error('检查更新出错: ' + result.error)
      } else {
        info('当前已是最新版本')
      }
    }
  } catch (err: any) {
    console.error('检查更新失败:', err)
    error('检查更新失败: ' + (err.message || '未知错误'))
  } finally {
    isCheckingUpdate.value = false
  }
}

function openQQGroup(): void {
  window.ztools.shellOpenExternal('https://qm.qq.com/q/fXCzbh3Txe')
}

function openGithub(): void {
  window.ztools.shellOpenExternal(GITHUB_REPOSITORY_URL)
}

/**
 * 为当前官方账号打开微信赞助，未登录时进入个人中心。
 * @returns 赞助入口打开后结束的 Promise。
 */
async function openSponsor(): Promise<void> {
  await refreshAccount()
  if (!account.loggedIn || !account.uid) {
    info('请先登录 ZTools 账号')
    await router.push({ name: 'Account' })
    return
  }
  supportUid.value = account.uid
}

async function loadAutoCheckSetting(): Promise<void> {
  try {
    const data = await window.ztools.internal.dbGet('settings-general')
    if (data) {
      autoCheckUpdate.value = data.autoCheckUpdate ?? true
      receiveBetaUpdates.value = data.receiveBetaUpdates === true
    }
  } catch (err) {
    console.error('加载自动更新设置失败:', err)
  }
}

async function handleAutoCheckUpdateChange(): Promise<void> {
  try {
    // 更新数据库中的设置
    const data = (await window.ztools.internal.dbGet('settings-general')) || {}
    data.autoCheckUpdate = autoCheckUpdate.value
    await window.ztools.internal.dbPut('settings-general', data)
    // 通知主进程
    await window.ztools.internal.updaterSetAutoCheck(autoCheckUpdate.value)
  } catch (err) {
    console.error('更新自动检查更新设置失败:', err)
  }
}

/**
 * 切换 Beta 更新订阅，并在开启时立即检查一次新版本。
 * @param key 被选中的更新选项键。
 * @returns 设置保存和可选更新检查完成后的 Promise。
 */
async function handleUpdateOptionSelect(key: string): Promise<void> {
  if (key !== 'toggle-beta') return

  // 立即同步复选项，保存时使用本次操作的目标状态。
  const enabled = !receiveBetaUpdates.value
  receiveBetaUpdates.value = enabled
  try {
    // 与自动检查更新共用设备级设置，确保自动和手动检查读取同一状态。
    const data = (await window.ztools.internal.dbGet('settings-general')) || {}
    data.receiveBetaUpdates = enabled
    await window.ztools.internal.dbPut('settings-general', data)

    // 开启订阅后立即检查，避免用户等待下一次定时检查。
    if (enabled && receiveBetaUpdates.value && autoCheckUpdate.value) {
      await window.ztools.internal.updaterCheckUpdate()
    }
  } catch (err) {
    console.error('更新 Beta 版本订阅设置失败:', err)
    error('Beta 更新设置保存失败')
  }
}
</script>
<template>
  <ZPageShell title="关于" description="版本信息、自动更新与社区支持">
    <template #actions>
      <div
        class="inline-flex shrink-0 items-center gap-2 rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-1 pr-1.5 pl-3 shadow-[var(--z-card-shadow)]"
      >
        <label
          class="cursor-pointer whitespace-nowrap text-[12.5px] font-medium text-[var(--z-fg-secondary)]"
          for="auto-check-update"
        >
          自动检查更新
        </label>
        <ZSwitch
          id="auto-check-update"
          v-model="autoCheckUpdate"
          size="sm"
          aria-label="自动检查更新"
          @change="handleAutoCheckUpdateChange"
        />
        <ZTooltip v-if="showBetaUpdateOption" content="更新选项" wrap-trigger>
          <ZDropdown
            :items="updateOptionItems"
            align="end"
            :side-offset="8"
            @select="handleUpdateOptionSelect"
            @update:open="showUpdateOptions = $event"
          >
            <ZButton
              variant="icon"
              type="button"
              aria-label="更新选项"
              :class="showUpdateOptions && '!bg-[var(--z-control-hover)] !text-[var(--z-fg)]'"
            >
              <ZIcon name="more" :size="16" />
            </ZButton>
          </ZDropdown>
        </ZTooltip>
      </div>
    </template>

    <!-- 品牌与版本主卡片（L1） -->
    <ZCard
      padding="lg"
      :hoverable="false"
      class="flex flex-wrap items-center justify-between gap-4 sm:flex-nowrap"
    >
      <div class="flex min-w-0 items-center gap-4">
        <div class="size-16 shrink-0">
          <img
            src="/logo.png"
            alt="ZTools"
            draggable="false"
            class="size-full rounded-[15px] shadow-[0_4px_14px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.08)]"
          />
        </div>
        <div class="flex min-w-0 flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2.5">
            <h2
              class="m-0 text-[21px] leading-tight font-bold tracking-[-0.02em] text-[var(--z-fg)]"
            >
              ZTools
            </h2>
            <ZBadge class="px-2 py-0.5 font-mono text-[12px] tabular-nums">
              v{{ appVersion }}
            </ZBadge>
          </div>
          <p class="m-0 text-[13px] leading-[1.45] text-[var(--z-fg-secondary)]">
            跨平台轻量级效率启动器与插件工具箱
          </p>
        </div>
      </div>

      <ZButton
        variant="solid"
        :loading="isCheckingUpdate"
        class="shrink-0"
        @click="handleCheckUpdate"
      >
        <ZIcon v-if="!isCheckingUpdate" name="refresh" :size="15" />
        <span>{{ isCheckingUpdate ? '检查中...' : '检查更新' }}</span>
      </ZButton>
    </ZCard>

    <!-- 社区与支持卡片网格 -->
    <section class="space-y-2">
      <h3
        class="m-0 px-1 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
      >
        社区与支持
      </h3>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <ZCard :hoverable="false" class="flex flex-col items-center text-center">
          <div
            class="mb-2.5 flex size-[38px] items-center justify-center rounded-[9px] bg-[var(--z-accent-soft)] text-[var(--z-accent)]"
          >
            <User :size="19" :stroke-width="1.8" />
          </div>
          <div class="mb-0.5 text-[11.5px] text-[var(--z-fg-secondary)]">作者</div>
          <div class="text-[13.5px] font-semibold text-[var(--z-fg)]">Zing</div>
        </ZCard>

        <ZCard
          clickable
          role="button"
          tabindex="0"
          class="flex flex-col items-center text-center outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
          @click="openQQGroup"
          @keydown.enter.prevent="openQQGroup"
          @keydown.space.prevent="openQQGroup"
        >
          <div
            class="mb-2.5 flex size-[38px] items-center justify-center rounded-[9px] bg-[var(--z-success-soft)] text-[var(--z-success)]"
          >
            <MessageCircle :size="19" :stroke-width="1.8" />
          </div>
          <div class="mb-0.5 text-[11.5px] text-[var(--z-fg-secondary)]">QQ 交流群</div>
          <div
            class="inline-flex items-center gap-1 font-mono text-[12.5px] font-semibold tabular-nums text-[var(--z-fg)]"
          >
            1076942619
            <ZIcon
              name="external-link"
              :size="12"
              class="text-[var(--z-fg-secondary)] opacity-75"
            />
          </div>
        </ZCard>

        <ZCard
          clickable
          role="button"
          tabindex="0"
          class="flex flex-col items-center text-center outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
          @click="openGithub"
          @keydown.enter.prevent="openGithub"
          @keydown.space.prevent="openGithub"
        >
          <div
            class="mb-2.5 flex size-[38px] items-center justify-center rounded-[9px] border border-solid border-[var(--z-card-border)] bg-[var(--z-control)] text-[var(--z-fg)]"
          >
            <ZIcon name="github" :size="19" />
          </div>
          <div class="mb-0.5 text-[11.5px] text-[var(--z-fg-secondary)]">开源地址</div>
          <div
            class="inline-flex items-center gap-1 text-[13.5px] font-semibold text-[var(--z-fg)]"
          >
            GitHub
            <ZIcon
              name="external-link"
              :size="12"
              class="text-[var(--z-fg-secondary)] opacity-75"
            />
          </div>
        </ZCard>

        <ZCard
          clickable
          role="button"
          tabindex="0"
          class="flex flex-col items-center text-center outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
          @click="openSponsor"
          @keydown.enter.prevent="openSponsor"
          @keydown.space.prevent="openSponsor"
        >
          <div
            class="mb-2.5 flex size-[38px] items-center justify-center rounded-[9px] bg-[var(--z-danger-soft)] text-[var(--z-danger)]"
          >
            <Heart :size="19" :stroke-width="1.8" />
          </div>
          <div class="mb-0.5 text-[11.5px] text-[var(--z-fg-secondary)]">赞助支持</div>
          <div class="text-[13.5px] font-semibold text-[var(--z-fg)]">支持作者</div>
        </ZCard>
      </div>
    </section>

    <!-- 核心技术栈（L1 分组卡片，保留 .about-techs .tech-tag 契约） -->
    <ZSettingGroup title="运行环境与核心技术">
      <div class="about-techs flex flex-wrap gap-2 px-3.5 py-3">
        <ZBadge class="tech-tag px-2.5 py-1 font-mono text-[12px] tabular-nums">
          {{ electronVersion ? `Electron ${electronVersion}` : 'Electron' }}
        </ZBadge>
        <ZBadge class="tech-tag px-2.5 py-1 font-mono text-[12px] tabular-nums">Vue 3</ZBadge>
        <ZBadge class="tech-tag px-2.5 py-1 font-mono text-[12px] tabular-nums">TypeScript</ZBadge>
        <ZBadge class="tech-tag px-2.5 py-1 font-mono text-[12px] tabular-nums">LMDB</ZBadge>
        <ZBadge class="tech-tag px-2.5 py-1 font-mono text-[12px] tabular-nums">Fuse.js</ZBadge>
      </div>
    </ZSettingGroup>

    <!-- 版权信息 -->
    <footer class="pt-1 text-center text-[12px] text-[var(--z-fg-muted)]">
      Copyright &copy; 2025-{{ currentYear }} ZTools. All rights reserved.
    </footer>
  </ZPageShell>
  <WeChatPaymentDialog
    v-if="supportUid && supportUid === account.uid"
    :key="supportUid"
    :uid="supportUid"
    kind="support"
    @close="supportUid = ''"
  />
</template>
