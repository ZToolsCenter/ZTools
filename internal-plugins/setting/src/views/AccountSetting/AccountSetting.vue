<script setup lang="ts">
import {
  vImgFade,
  ZBadge,
  ZButton,
  ZCard,
  ZInput,
  ZPageShell,
  ZSettingGroup,
  ZSettingRow,
  ZTooltip
} from '@ui'
import { ChevronRight } from 'lucide-vue-next'
import zCoinIcon from '@/assets/icons/zcoin.svg'
import defaultAvatar from '@/assets/image/default.png'
import { BaseDialog, useToast } from '@/components'
import { useAccountProfile } from '@/composables'
import { useLinuxDOAuth } from '@/composables/useLinuxDOAuth'
import { notifyAccountChanged } from '@/composables/useZToolsAccount'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import MyPlugins from './MyPlugins.vue'
import QuarkPromotionDialog from './QuarkPromotionDialog.vue'
import WeChatPaymentDialog from '@/components/common/WeChatPaymentDialog.vue'

const router = useRouter()
const { success, error, warning, confirm } = useToast()
const {
  enabled: linuxDOEnabled,
  failure: linuxDOFailure,
  checkAvailability,
  authorize
} = useLinuxDOAuth()
const bindingLinuxDO = ref(false)
const {
  state: accountProfile,
  refresh: refreshAccountProfile,
  update: updateAccountProfile,
  clear: clearAccountProfile
} = useAccountProfile()

const loadingProfile = ref(true)
const loadingStats = ref(false)
const showMyPlugins = ref(false)
const promotionUid = ref('')
const rechargeUid = ref('')
const editingNickname = ref(false)
const nicknameInput = ref('')
const updatingNickname = ref(false)
const deletingAccount = ref(false)
const changingPassword = ref(false)
const showPasswordDialog = ref(false)
const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const stats = ref<{
  documentCount: number
  attachmentCount: number
  storageBytes: number
  monthlyTraffic: number
} | null>(null)

const username = computed(() => accountProfile.uid)
const nickname = computed(() => accountProfile.nickname)
const avatar = computed(() => accountProfile.avatarUrl || defaultAvatar)
const displayName = computed(() => accountProfile.nickname || accountProfile.uid || 'ZTools 用户')
const cloudStats = computed(() => [
  { label: '云空间占用', value: formatBytes(stats.value?.storageBytes) },
  { label: '文档数量', value: stats.value?.documentCount ?? 0 },
  { label: '附件数量', value: stats.value?.attachmentCount ?? 0 },
  { label: '本月流量', value: formatBytes(stats.value?.monthlyTraffic) }
])

onMounted(() => {
  void loadAccount()
  void checkAvailability()
})

/**
 * 浏览器授权成功后，将 LINUX DO 账号绑定到当前 ZTools 账号。
 * @returns 当前绑定流程结束的 Promise。
 */
async function bindLinuxDO(): Promise<void> {
  const uid = accountProfile.uid
  if (!uid || bindingLinuxDO.value) return
  bindingLinuxDO.value = true
  try {
    // 等待浏览器授权，并检查等待期间是否切换了 ZTools 账号。
    const result = await authorize(uid)
    if (accountProfile.uid !== uid) return
    if (result?.status !== 'authorized') {
      if (linuxDOFailure.value) error(linuxDOFailure.value)
      return
    }
    const bound = await window.ztools.internal.syncLinuxDOAuth({
      action: 'bind',
      bindFor: uid,
      ...result.authorization
    })
    if (!bound.success) throw new Error(bound.error || '绑定失败，请重试')

    // 确保成功通知和资料更新只影响本次绑定的账号。
    if (accountProfile.uid !== uid) return
    await updateAccountProfile(
      { ...accountProfile, linuxDoUsername: result.linuxDoUsername, updatedAt: Date.now() },
      uid
    )
    success('已绑定 LINUX DO')
  } catch (err) {
    error(err instanceof Error ? err.message : '绑定失败，请重试')
  } finally {
    bindingLinuxDO.value = false
  }
}

/**
 * 校验登录状态，先展示账号资料，再加载云同步用量。
 * @returns 资料加载完成后结束的 Promise
 */
async function loadAccount(): Promise<void> {
  try {
    // 个人中心进入时强制读取服务端，确保跨设备修改立即覆盖本机缓存。
    await refreshAccountProfile({ force: true })
    if (!accountProfile.loggedIn) {
      await router.replace({ name: 'GeneralSetting' })
      return
    }
    // 账号操作可在用量请求期间使用，用量卡片继续显示骨架。
    loadingProfile.value = false
    await loadCloudStats()
  } catch (err: unknown) {
    console.error('加载个人中心失败:', err)
    error('加载个人中心失败')
  } finally {
    loadingProfile.value = false
  }
}

/**
 * 加载当前账号的云存储与流量统计。
 * @returns 统计加载完成后结束的 Promise
 */
async function loadCloudStats(): Promise<void> {
  loadingStats.value = true

  try {
    const result = await window.ztools.internal.syncGetAccountStats()
    if (!result.success || !result.stats) {
      stats.value = null
      return
    }

    stats.value = {
      documentCount: result.stats.documentCount || 0,
      attachmentCount: result.stats.attachmentCount || 0,
      storageBytes: result.stats.storageBytes || 0,
      monthlyTraffic: result.stats.monthlyTraffic || 0
    }
  } finally {
    loadingStats.value = false
  }
}

/**
 * 选择并上传新的账号头像。
 * @returns 头像选择与上传完成后结束的 Promise
 */
async function changeAvatar(): Promise<void> {
  // 先由主进程选择本地图片，再交给同步服务上传。
  const selected = await window.ztools.internal.selectImageFile()
  if (!selected.success || !selected.path) {
    if (selected.error) error(selected.error)
    return
  }

  const uploaded = await window.ztools.internal.syncUploadAccountAvatar(selected.path)
  if (!uploaded.success || !uploaded.profile) {
    error(uploaded.error || '头像上传失败')
    return
  }

  // 上传成功后写入共享状态，侧边栏与个人中心在同一轮渲染中更新。
  await updateAccountProfile(
    {
      uid: uploaded.profile.uid || username.value,
      nickname: uploaded.profile.nickname || nickname.value,
      avatarUrl: uploaded.profile.avatarUrl || '',
      zCoinBalance: uploaded.profile.zCoinBalance ?? accountProfile.zCoinBalance,
      linuxDoUsername: uploaded.profile.linuxDoUsername ?? accountProfile.linuxDoUsername,
      updatedAt: Date.now()
    },
    username.value
  )
  success('账号头像已更新')
}

/**
 * 将兑换接口返回的最新余额同步到当前账号资料。
 * @param redemption 校验成功的账号和余额。
 * @returns 余额缓存更新完成后结束的 Promise。
 */
async function updateZCoinBalance(redemption: { uid: string; balance: number }): Promise<void> {
  // 领取期间若切换账号，旧请求的余额不能写入新账号。
  if (!accountProfile.loggedIn || accountProfile.uid !== redemption.uid) return
  await updateAccountProfile(
    { ...accountProfile, zCoinBalance: redemption.balance, updatedAt: Date.now() },
    redemption.uid
  )
}

/**
 * 退出当前账号并返回通用设置页面。
 * @returns 退出流程完成后结束的 Promise
 */
async function logout(): Promise<void> {
  try {
    const result = await window.ztools.internal.accountLogout()
    if (!result.success) throw new Error(result.error || '退出登录失败')

    clearAccountProfile()
    notifyAccountChanged()
    success('已退出登录')
    await router.replace({ name: 'GeneralSetting' })
  } catch (err: unknown) {
    error(err instanceof Error ? err.message : '退出登录失败')
  }
}

/**
 * 确认后永久删除当前服务端账号，并在成功后退出 ZTools 登录。
 * @returns 删除账号流程完成后结束的 Promise
 */
async function deleteAccount(): Promise<void> {
  const confirmed = await confirm({
    title: '删除账号',
    message: `确定永久删除账号“${username.value}”吗？\n\n云同步数据、评论及其他账号相关数据将被删除，且无法恢复。`,
    type: 'danger',
    confirmText: '永久删除'
  })
  if (!confirmed) return

  try {
    deletingAccount.value = true
    const result = await window.ztools.internal.accountDelete()
    if (!result.success) throw new Error(result.error || '删除账号失败')

    // 主进程已完成服务端删除与本地会话清理，立即清空共享资料状态。
    clearAccountProfile()
    notifyAccountChanged()
    success('账号已删除')
    await router.replace({ name: 'GeneralSetting' })
  } catch (err: unknown) {
    error(err instanceof Error ? err.message : '删除账号失败')
  } finally {
    deletingAccount.value = false
  }
}

/**
 * 打开修改密码弹窗并清空上一次输入，避免密码残留在界面状态中。
 * @returns 无返回值
 */
function openPasswordDialog(): void {
  currentPassword.value = ''
  newPassword.value = ''
  confirmPassword.value = ''
  showPasswordDialog.value = true
}

/**
 * 关闭修改密码弹窗并清理敏感输入。
 * @returns 无返回值
 */
function closePasswordDialog(): void {
  if (changingPassword.value) return
  showPasswordDialog.value = false
  currentPassword.value = ''
  newPassword.value = ''
  confirmPassword.value = ''
}

/**
 * 校验并提交新密码，成功后退出当前登录但保留本地账号数据。
 * @returns 修改密码流程完成后结束的 Promise
 */
async function changePassword(): Promise<void> {
  const current = currentPassword.value
  const next = newPassword.value
  if (!current || !next || !confirmPassword.value) {
    warning('请完整填写密码')
    return
  }
  const passwordBytes = new TextEncoder().encode(next).length
  if (passwordBytes < 6 || passwordBytes > 72) {
    warning('新密码长度应为 6-72 字节')
    return
  }
  if (next !== confirmPassword.value) {
    warning('两次输入的新密码不一致')
    return
  }
  if (current === next) {
    warning('新密码不能与当前密码相同')
    return
  }

  try {
    changingPassword.value = true
    // 主进程负责请求服务端、撤销 token，并切回默认登录数据空间。
    const result = await window.ztools.internal.accountChangePassword({
      currentPassword: current,
      newPassword: next
    })
    if (!result.success) throw new Error(result.error || '修改密码失败')
    showPasswordDialog.value = false
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    clearAccountProfile()
    notifyAccountChanged()
    success('密码已修改，请使用新密码重新登录')
    await router.replace({ name: 'GeneralSetting' })
  } catch (err: unknown) {
    error(err instanceof Error ? err.message : '修改密码失败')
  } finally {
    changingPassword.value = false
  }
}

/**
 * 进入昵称编辑状态并填充当前昵称。
 * @returns 无返回值
 */
function startEditNickname(): void {
  nicknameInput.value = nickname.value || username.value
  editingNickname.value = true
}

/**
 * 取消昵称编辑并清空临时输入。
 * @returns 无返回值
 */
function cancelEditNickname(): void {
  editingNickname.value = false
  nicknameInput.value = ''
}

/**
 * 保存当前输入的新昵称并同步账号资料缓存。
 * @returns 昵称保存完成后结束的 Promise
 */
async function saveNickname(): Promise<void> {
  const newNickname = nicknameInput.value.trim()
  if (!newNickname) {
    warning('昵称不能为空')
    return
  }

  if (newNickname === nickname.value) {
    editingNickname.value = false
    return
  }

  try {
    updatingNickname.value = true

    const account = await window.ztools.internal.accountGetSession()
    if (!account.success || !account.session?.token) {
      error('未登录，无法修改昵称')
      return
    }

    const result = await window.ztools.internal.syncUpdateNickname({
      nickname: newNickname
    })
    if (!result.success || !result.profile) {
      error(result.error || '更新昵称失败')
      return
    }

    // 保存服务端最终资料，共享状态会直接驱动侧边栏更新展示名称。
    await updateAccountProfile(
      {
        uid: result.profile.uid || username.value,
        nickname: result.profile.nickname || newNickname,
        avatarUrl: result.profile.avatarUrl || accountProfile.avatarUrl,
        zCoinBalance: result.profile.zCoinBalance ?? accountProfile.zCoinBalance,
        linuxDoUsername: result.profile.linuxDoUsername ?? accountProfile.linuxDoUsername,
        updatedAt: Date.now()
      },
      username.value
    )
    editingNickname.value = false
    success('昵称已更新')
  } catch (err: unknown) {
    error(err instanceof Error ? err.message : '更新昵称失败')
  } finally {
    updatingNickname.value = false
  }
}

/**
 * 将字节数格式化为适合界面展示的容量文本。
 * @param value 要格式化的字节数
 * @returns 带容量单位的文本
 */
function formatBytes(value?: number): string {
  const size = Number(value || 0)
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`
}
</script>

<template>
  <div
    v-if="showMyPlugins && accountProfile.loggedIn"
    class="content-panel relative h-full overflow-hidden bg-[var(--bg-color)]"
  >
    <MyPlugins :key="username" @back="showMyPlugins = false" />
  </div>

  <ZPageShell
    v-else-if="loadingProfile"
    title="个人中心"
    description="管理账号资料、安全设置与云同步用量"
    max-width="md"
  >
    <div role="status" class="flex flex-col gap-5">
      <span class="sr-only">正在加载个人中心</span>
      <div aria-hidden="true" class="flex flex-col gap-5">
        <ZCard :hoverable="false" padding="lg" class="flex items-center gap-4">
          <div class="flex flex-col items-center gap-1.5">
            <span class="size-[68px] rounded-full bg-[var(--z-control)] animate-pulse" />
            <span class="h-3.5 w-12 rounded bg-[var(--z-control)] animate-pulse" />
          </div>
          <div class="flex flex-col gap-2">
            <span class="h-5 w-32 rounded bg-[var(--z-control)] animate-pulse" />
            <span class="h-3.5 w-28 rounded bg-[var(--z-control)] animate-pulse" />
          </div>
        </ZCard>

        <ZSettingGroup title="账号资料">
          <div
            v-for="row in 3"
            :key="row"
            class="flex min-h-[52px] items-center justify-between px-4 py-3"
          >
            <span class="h-3.5 w-16 rounded bg-[var(--z-control)] animate-pulse" />
            <span class="h-3.5 w-28 rounded bg-[var(--z-control)] animate-pulse" />
          </div>
        </ZSettingGroup>

        <ZSettingGroup title="云同步用量">
          <div class="grid grid-cols-2 gap-2.5 p-3.5 max-[640px]:grid-cols-1">
            <div
              v-for="item in cloudStats"
              :key="item.label"
              class="flex flex-col gap-2 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)]/50 p-3.5"
            >
              <span class="h-3.5 w-16 rounded bg-[var(--z-control)] animate-pulse" />
              <span class="h-5 w-20 rounded bg-[var(--z-control)] animate-pulse" />
            </div>
          </div>
        </ZSettingGroup>

        <div class="flex items-center justify-between gap-3">
          <span class="h-8 w-24 rounded-[6px] bg-[var(--z-control)] animate-pulse" />
          <span class="h-8 w-24 rounded-[6px] bg-[var(--z-control)] animate-pulse" />
        </div>
      </div>
    </div>
  </ZPageShell>

  <ZPageShell
    v-else-if="accountProfile.loggedIn"
    title="个人中心"
    description="管理账号资料、安全设置与云同步用量"
    max-width="md"
  >
    <!-- 账号概览卡片 -->
    <ZCard :hoverable="false" padding="lg" class="flex items-center gap-4">
      <ZButton
        variant="ghost"
        type="button"
        class="group !h-auto shrink-0 flex-col gap-1.5 !rounded-[8px] !p-1 text-[12px] text-[var(--z-accent)] hover:!bg-[var(--z-surface-hover)] hover:!text-[var(--z-accent)]"
        @click="changeAvatar"
      >
        <img
          v-img-fade
          class="size-[68px] rounded-full border border-solid border-[var(--z-card-border)] bg-[var(--z-control)] object-cover transition-opacity duration-150 group-hover:opacity-85"
          :src="avatar"
          alt=""
        />
        <span class="font-medium group-hover:underline">修改头像</span>
      </ZButton>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <strong class="truncate text-[18px] font-semibold tracking-[-0.01em] text-[var(--z-fg)]">
            {{ displayName }}
          </strong>
          <ZBadge v-if="accountProfile.linuxDoUsername" tone="accent">
            @{{ accountProfile.linuxDoUsername }}
          </ZBadge>
        </div>
        <p class="mt-1 mb-0 text-[12.5px] text-[var(--z-fg-secondary)]">ZTools 云同步账号</p>
      </div>
    </ZCard>

    <!-- 账号资料 -->
    <ZSettingGroup title="账号资料" aria-label="账号资料">
      <ZSettingRow label="用户名">
        <span class="font-mono text-[13px] text-[var(--z-fg)] break-all">{{ username }}</span>
      </ZSettingRow>

      <ZSettingRow label="昵称">
        <div v-if="!editingNickname" class="flex items-center gap-2">
          <span class="text-[13.5px] text-[var(--z-fg)] break-all">
            {{ nickname || username }}
          </span>
          <ZButton
            variant="ghost"
            size="xs"
            class="text-[var(--z-accent)] hover:enabled:text-[var(--z-accent)]"
            @click="startEditNickname"
          >
            修改
          </ZButton>
        </div>
        <div v-else class="flex flex-wrap items-center justify-end gap-2">
          <ZInput
            v-model="nicknameInput"
            maxlength="50"
            class="w-[200px] max-w-full"
            type="text"
            placeholder="输入昵称"
            @keyup.enter="saveNickname"
            @keyup.esc="cancelEditNickname"
          />
          <ZButton variant="solid" :disabled="updatingNickname" @click="saveNickname">
            {{ updatingNickname ? '保存中...' : '保存' }}
          </ZButton>
          <ZButton :disabled="updatingNickname" @click="cancelEditNickname">取消</ZButton>
        </div>
      </ZSettingRow>

      <ZSettingRow label="Z 币">
        <template #badge>
          <ZTooltip
            content="用途：兑换官方 AI 积分，开通或续费官方数据同步。获取：完成「免费领币」的每日任务，或使用微信支付充值。"
          >
            <ZButton
              variant="ghost"
              type="button"
              class="!size-4 !min-w-0 cursor-help !rounded-full !border !border-solid !border-[var(--z-fg-muted)] !p-0 font-mono text-[10px] leading-none font-semibold text-[var(--z-fg-secondary)] hover:!border-[var(--z-border-strong)] hover:!bg-transparent hover:!text-[var(--z-fg)]"
              aria-label="了解 Z 币"
            >
              ?
            </ZButton>
          </ZTooltip>
        </template>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <span class="inline-flex items-center gap-1.5">
            <img :src="zCoinIcon" width="18" height="18" class="shrink-0" alt="" />
            <span
              class="font-mono text-[14px] font-semibold tabular-nums text-[var(--z-fg)]"
              data-testid="zcoin-balance"
            >
              {{ accountProfile.zCoinBalance?.toLocaleString() ?? '—' }}
            </span>
          </span>
          <ZButton
            variant="ghost"
            size="sm"
            class="text-[var(--z-accent)] hover:enabled:text-[var(--z-accent)]"
            @click="rechargeUid = username"
          >
            充值
          </ZButton>
          <ZButton size="sm" class="zcoin-claim-button" @click="promotionUid = username">
            免费领币
          </ZButton>
        </div>
      </ZSettingRow>
    </ZSettingGroup>

    <!-- 账号安全 -->
    <ZSettingGroup title="账号安全" aria-label="账号安全">
      <ZSettingRow v-if="linuxDOEnabled || accountProfile.linuxDoUsername" label="LINUX DO">
        <span
          v-if="accountProfile.linuxDoUsername"
          class="font-mono text-[13px] text-[var(--z-fg)]"
        >
          @{{ accountProfile.linuxDoUsername }}
        </span>
        <ZButton v-else size="sm" :disabled="bindingLinuxDO" @click="bindLinuxDO">
          {{ bindingLinuxDO ? '等待授权…' : '绑定' }}
        </ZButton>
      </ZSettingRow>

      <ZSettingRow label="密码" description="定期修改密码可保护账号安全">
        <ZButton size="sm" data-testid="change-password" @click="openPasswordDialog">
          修改密码
        </ZButton>
      </ZSettingRow>
    </ZSettingGroup>

    <!-- 我的插件入口 -->
    <ZSettingGroup title="插件历史">
      <ZButton
        variant="ghost"
        type="button"
        class="plugins-entry !h-auto min-h-[54px] w-full !justify-between gap-4 !rounded-none !border-0 !bg-transparent !px-4 !py-3 text-left font-normal !whitespace-normal text-[var(--z-fg)] hover:!bg-[var(--z-surface-hover)] focus-visible:!shadow-[inset_0_0_0_2px_var(--z-accent)]"
        @click="showMyPlugins = true"
      >
        <div class="min-w-0 flex-1">
          <div class="text-[13.5px] font-medium leading-snug text-[var(--z-fg)]">我的插件</div>
          <p class="mt-0.5 mb-0 text-[12px] text-[var(--z-fg-secondary)]">
            查看市场安装记录、跨设备批量重装或管理已同步历史
          </p>
        </div>
        <ChevronRight class="size-4 shrink-0 text-[var(--z-fg-secondary)]" />
      </ZButton>
    </ZSettingGroup>

    <!-- 云同步用量 -->
    <ZSettingGroup title="云同步用量">
      <span v-if="loadingStats" class="sr-only" role="status">正在加载云同步用量</span>
      <div class="grid grid-cols-2 gap-2.5 p-3.5 max-[640px]:grid-cols-1" :aria-busy="loadingStats">
        <div
          v-for="item in cloudStats"
          :key="item.label"
          class="flex flex-col gap-1 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)]/55 px-3.5 py-3"
        >
          <span class="text-[12px] text-[var(--z-fg-secondary)]">{{ item.label }}</span>
          <span
            v-if="loadingStats"
            class="mt-1 h-[22px] w-20 rounded bg-[var(--z-control)] animate-pulse"
            aria-hidden="true"
          />
          <strong
            v-else
            class="font-mono text-[17px] font-semibold tabular-nums text-[var(--z-fg)]"
          >
            {{ item.value }}
          </strong>
        </div>
      </div>
    </ZSettingGroup>

    <!-- 账号操作 -->
    <footer class="flex flex-wrap items-center justify-between gap-3 pt-1">
      <ZButton :disabled="deletingAccount" @click="logout">退出登录</ZButton>
      <ZButton
        variant="danger"
        data-testid="delete-account"
        :disabled="deletingAccount"
        @click="deleteAccount"
      >
        {{ deletingAccount ? '删除中...' : '删除账号' }}
      </ZButton>
    </footer>
  </ZPageShell>

  <QuarkPromotionDialog
    v-if="promotionUid && promotionUid === username"
    :key="promotionUid"
    :uid="promotionUid"
    @close="promotionUid = ''"
    @redeemed="updateZCoinBalance"
  />
  <WeChatPaymentDialog
    v-if="rechargeUid && rechargeUid === username"
    :key="rechargeUid"
    :uid="rechargeUid"
    kind="zcoin"
    @close="rechargeUid = ''"
    @credited="refreshAccountProfile({ force: true })"
  />

  <BaseDialog
    v-model:visible="showPasswordDialog"
    title="修改密码"
    subtitle="修改成功后，所有设备都会退出登录。"
    :close-on-overlay="!changingPassword"
    @close="closePasswordDialog"
  >
    <form class="grid gap-3.5" @submit.prevent="changePassword">
      <label class="grid gap-1.5 text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
        <span>当前密码</span>
        <ZInput
          v-model="currentPassword"
          data-testid="current-password"
          autocomplete="current-password"
          type="password"
        />
      </label>
      <label class="grid gap-1.5 text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
        <span>新密码</span>
        <ZInput
          v-model="newPassword"
          data-testid="new-password"
          autocomplete="new-password"
          type="password"
        />
      </label>
      <label class="grid gap-1.5 text-[12.5px] font-medium text-[var(--z-fg-secondary)]">
        <span>确认新密码</span>
        <ZInput
          v-model="confirmPassword"
          data-testid="confirm-password"
          autocomplete="new-password"
          type="password"
        />
      </label>
      <div class="flex items-center justify-end gap-2 pt-2">
        <ZButton :disabled="changingPassword" @click="closePasswordDialog">取消</ZButton>
        <ZButton
          variant="solid"
          type="submit"
          data-testid="submit-password-change"
          :disabled="changingPassword"
        >
          {{ changingPassword ? '提交中...' : '确认修改' }}
        </ZButton>
      </div>
    </form>
  </BaseDialog>
</template>

<style scoped>
@property --zcoin-claim-beam-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

.zcoin-claim-button {
  position: relative;
}

.zcoin-claim-button::after {
  content: '';
  position: absolute;
  inset: -1.5px;
  padding: 1.5px;
  border-radius: inherit;
  background: conic-gradient(
    from var(--zcoin-claim-beam-angle),
    transparent 0deg 245deg,
    rgb(255 145 42 / 22%) 285deg,
    #ff901a 325deg,
    #ffe59a 351deg,
    transparent 360deg
  );
  mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  mask-composite: exclude;
  pointer-events: none;
  animation: zcoin-claim-beam 2.8s linear infinite;
}

@keyframes zcoin-claim-beam {
  to {
    --zcoin-claim-beam-angle: 1turn;
  }
}

@media (prefers-reduced-motion: reduce) {
  .zcoin-claim-button::after {
    animation: none;
  }
}
</style>
