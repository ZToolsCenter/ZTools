<script setup lang="ts">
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
  <div class="content-panel">
    <MyPlugins
      v-if="showMyPlugins && accountProfile.loggedIn"
      :key="username"
      @back="showMyPlugins = false"
    />
    <div v-else-if="loadingProfile" class="account-page" role="status">
      <span class="sr-only">正在加载个人中心</span>
      <div aria-hidden="true">
        <div class="profile-overview">
          <div class="avatar-button skeleton-avatar-stack">
            <span class="profile-avatar skeleton-block" />
            <span class="skeleton-block skeleton-line skeleton-short" />
          </div>
          <div class="profile-heading">
            <span class="skeleton-block skeleton-name" />
            <span class="skeleton-block skeleton-line skeleton-value" />
          </div>
        </div>
        <div class="profile-info">
          <div v-for="row in 3" :key="row" class="info-item">
            <span class="skeleton-block skeleton-line skeleton-label" />
            <span class="skeleton-block skeleton-line skeleton-value" />
          </div>
        </div>
        <div class="security-row">
          <div>
            <span class="skeleton-block skeleton-line skeleton-short" />
            <span class="skeleton-block skeleton-line skeleton-value" />
          </div>
          <span class="skeleton-block skeleton-line skeleton-label" />
        </div>
        <div class="info-item">
          <span class="skeleton-block skeleton-line skeleton-label" />
          <span class="skeleton-block skeleton-line skeleton-chevron" />
        </div>
        <div class="usage-section">
          <h2><span class="skeleton-block skeleton-line skeleton-label" /></h2>
          <div class="stats-grid">
            <div v-for="item in cloudStats" :key="item.label" class="stat-item">
              <span class="skeleton-block skeleton-line skeleton-label" />
              <span class="skeleton-block skeleton-stat-value" />
            </div>
          </div>
        </div>
        <div class="profile-actions">
          <span class="skeleton-block skeleton-button" />
          <span class="skeleton-block skeleton-button" />
        </div>
      </div>
    </div>
    <div v-else-if="accountProfile.loggedIn" class="account-page">
      <section class="profile-overview">
        <button class="avatar-button" type="button" @click="changeAvatar">
          <img class="profile-avatar" :src="avatar" alt="" />
          <span>修改头像</span>
        </button>
        <div class="profile-heading">
          <strong>{{ displayName }}</strong>
          <span>ZTools 云同步账号</span>
        </div>
      </section>

      <section class="profile-info" aria-label="账号资料">
        <div class="info-item">
          <span class="info-label">用户名</span>
          <span class="info-value">{{ username }}</span>
        </div>
        <div class="info-item">
          <span class="info-label">昵称</span>
          <div v-if="!editingNickname" class="info-value-with-action">
            <span class="info-value">{{ nickname || username }}</span>
            <button type="button" class="btn-link" @click="startEditNickname">修改</button>
          </div>
          <div v-else class="nickname-edit">
            <input
              v-model="nicknameInput"
              type="text"
              placeholder="输入昵称"
              maxlength="50"
              @keyup.enter="saveNickname"
              @keyup.esc="cancelEditNickname"
            />
            <button
              type="button"
              class="btn-primary btn-sm"
              :disabled="updatingNickname"
              @click="saveNickname"
            >
              {{ updatingNickname ? '保存中...' : '保存' }}
            </button>
            <button
              type="button"
              class="btn-secondary btn-sm"
              :disabled="updatingNickname"
              @click="cancelEditNickname"
            >
              取消
            </button>
          </div>
        </div>
        <div class="info-item">
          <div class="info-label zcoin-label">
            <span>Z 币</span>
            <span class="zcoin-help">
              <button
                type="button"
                class="zcoin-help-trigger"
                aria-label="了解 Z 币"
                aria-describedby="zcoin-help-tooltip"
              >
                <span aria-hidden="true">?</span>
              </button>
              <span id="zcoin-help-tooltip" class="zcoin-help-tooltip" role="tooltip">
                <span><strong>用途</strong> 兑换官方 AI 积分，开通或续费官方数据同步。</span>
                <span><strong>获取</strong> 完成「免费领币」的每日任务，或使用微信支付充值。</span>
              </span>
            </span>
          </div>
          <div class="info-value-with-action">
            <span class="zcoin-balance">
              <img :src="zCoinIcon" width="18" height="18" alt="" />
              <span class="info-value" data-testid="zcoin-balance">
                {{ accountProfile.zCoinBalance?.toLocaleString() ?? '—' }}
              </span>
            </span>
            <button type="button" class="btn-link" @click="rechargeUid = username">充值</button>
            <button
              type="button"
              class="btn btn-sm zcoin-claim-button"
              @click="promotionUid = username"
            >
              免费领币
            </button>
          </div>
        </div>
      </section>

      <section class="security-section" aria-label="账号安全">
        <div v-if="linuxDOEnabled || accountProfile.linuxDoUsername" class="security-row">
          <span class="info-label">LINUX DO</span>
          <span v-if="accountProfile.linuxDoUsername" class="info-value"
            >@{{ accountProfile.linuxDoUsername }}</span
          >
          <button
            v-else
            type="button"
            class="btn-link"
            :disabled="bindingLinuxDO"
            @click="bindLinuxDO"
          >
            {{ bindingLinuxDO ? '等待授权…' : '绑定' }}
          </button>
        </div>
        <div class="security-row">
          <div>
            <span class="info-label">密码</span>
            <span class="security-hint">定期修改密码可保护账号安全</span>
          </div>
          <button
            type="button"
            class="btn-link"
            data-testid="change-password"
            @click="openPasswordDialog"
          >
            修改密码
          </button>
        </div>
      </section>

      <button class="plugins-entry info-item" type="button" @click="showMyPlugins = true">
        <span>我的插件</span>
        <span aria-hidden="true">›</span>
      </button>

      <section class="usage-section">
        <h2>云同步用量</h2>
        <span v-if="loadingStats" class="sr-only" role="status">正在加载云同步用量</span>
        <div class="stats-grid" :aria-busy="loadingStats">
          <div v-for="item in cloudStats" :key="item.label" class="stat-item">
            <span>{{ item.label }}</span>
            <span
              v-if="loadingStats"
              class="skeleton-block skeleton-stat-value"
              aria-hidden="true"
            />
            <strong v-else>{{ item.value }}</strong>
          </div>
        </div>
      </section>

      <footer class="profile-actions">
        <button
          type="button"
          class="btn-action btn-secondary"
          :disabled="deletingAccount"
          @click="logout"
        >
          退出登录
        </button>
        <button
          type="button"
          class="btn-danger"
          data-testid="delete-account"
          :disabled="deletingAccount"
          @click="deleteAccount"
        >
          {{ deletingAccount ? '删除中...' : '删除账号' }}
        </button>
      </footer>
    </div>
  </div>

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
    <form class="password-form" @submit.prevent="changePassword">
      <label class="password-field">
        <span>当前密码</span>
        <input
          v-model="currentPassword"
          data-testid="current-password"
          type="password"
          autocomplete="current-password"
        />
      </label>
      <label class="password-field">
        <span>新密码</span>
        <input
          v-model="newPassword"
          data-testid="new-password"
          type="password"
          autocomplete="new-password"
        />
      </label>
      <label class="password-field">
        <span>确认新密码</span>
        <input
          v-model="confirmPassword"
          data-testid="confirm-password"
          type="password"
          autocomplete="new-password"
        />
      </label>
      <div class="password-actions">
        <button
          type="button"
          class="btn-secondary btn-action"
          :disabled="changingPassword"
          @click="closePasswordDialog"
        >
          取消
        </button>
        <button
          type="submit"
          class="btn-primary btn-action"
          data-testid="submit-password-change"
          :disabled="changingPassword"
        >
          {{ changingPassword ? '提交中...' : '确认修改' }}
        </button>
      </div>
    </form>
  </BaseDialog>
</template>

<style scoped>
.content-panel {
  position: relative;
  height: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 20px;
  background: var(--bg-color);
}

.content-panel:has(.detail-panel) {
  overflow: hidden;
}

.plugins-entry {
  width: 100%;
  background: transparent;
  color: var(--text-color);
  border: 0;
  padding: 0;
  cursor: pointer;
  font-size: 14px;
}

.plugins-entry:hover {
  color: var(--primary-color);
}

.account-page {
  width: min(100%, 820px);
  margin: 0 auto;
}

.profile-info,
.info-item,
.security-row,
.profile-actions {
  position: relative;
}

.profile-info::before,
.info-item::after,
.security-row::after,
.profile-actions::before {
  content: '';
  position: absolute;
  right: 30px;
  left: 30px;
  height: 1px;
  background: linear-gradient(to right, transparent, var(--divider-color) 10% 90%, transparent);
  pointer-events: none;
}

.profile-info::before,
.profile-actions::before {
  top: 0;
}

.info-item::after,
.security-row::after {
  bottom: 0;
}

.avatar-button.skeleton-avatar-stack {
  justify-items: center;
  cursor: default;
}

.skeleton-line,
.skeleton-name,
.skeleton-stat-value {
  border-radius: 4px;
}

.skeleton-line {
  height: 14px;
}

.skeleton-short {
  width: 40px;
}

.skeleton-label {
  width: 64px;
}

.skeleton-value {
  width: 104px;
}

.skeleton-name {
  width: 132px;
  height: 22px;
}

.skeleton-chevron {
  width: 12px;
}

.skeleton-stat-value {
  width: 76px;
  height: 21px;
}

.skeleton-button {
  width: 84px;
  height: 34px;
  border-radius: 6px;
}

.profile-overview {
  display: flex;
  align-items: center;
  gap: 18px;
  padding-bottom: 28px;
}

.avatar-button {
  display: grid;
  gap: 6px;
  border: 0;
  background: transparent;
  color: var(--primary-color);
  cursor: pointer;
  padding: 0;
  font-size: 12px;
}

.profile-avatar {
  width: 72px;
  height: 72px;
  border-radius: 50%;
}

img.profile-avatar {
  object-fit: cover;
  background: var(--hover-bg);
}

.profile-heading {
  display: grid;
  gap: 5px;
}

.profile-heading strong {
  color: var(--text-color);
  font-size: 20px;
}

.profile-heading span {
  color: var(--text-secondary);
  font-size: 13px;
}

.info-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  min-height: 58px;
}

.info-label {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.info-value {
  color: var(--text-color);
  font-size: 14px;
  overflow-wrap: anywhere;
}

.info-value-with-action,
.nickname-edit {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}

.zcoin-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.zcoin-help {
  display: inline-flex;
}

.zcoin-help-trigger {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  color: inherit;
  background: transparent;
  cursor: help;
}

.zcoin-help-trigger span {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  border: 1px solid currentColor;
  border-radius: 50%;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
}

.zcoin-help-trigger:hover,
.zcoin-help-trigger:focus-visible {
  color: var(--primary-color);
}

.zcoin-help-tooltip {
  display: none;
  position: absolute;
  z-index: 10;
  top: calc(50% + 16px);
  left: 0;
  box-sizing: border-box;
  width: min(288px, 100%);
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--dialog-bg);
  box-shadow: 0 4px 16px var(--shadow-color);
  line-height: 1.5;
}

.zcoin-help-tooltip::before {
  content: '';
  position: absolute;
  inset: -6px auto auto 0;
  width: 56px;
  height: 6px;
}

.zcoin-help-tooltip strong {
  margin-right: 4px;
  color: var(--text-color);
}

.zcoin-help:hover .zcoin-help-tooltip,
.zcoin-help-trigger:focus-visible + .zcoin-help-tooltip {
  display: grid;
}

.zcoin-balance {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.zcoin-balance img {
  flex: none;
}

@property --zcoin-claim-beam-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

.zcoin-claim-button {
  position: relative;
  border-radius: 7px;
}

.zcoin-claim-button::after {
  content: '';
  position: absolute;
  inset: -2px;
  padding: 2px;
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

.btn-link {
  border: 0;
  background: none;
  color: var(--primary-color);
  cursor: pointer;
  padding: 0;
  font-size: 13px;
}

.nickname-edit {
  flex: 1;
}

.nickname-edit input {
  width: min(260px, 100%);
  border: 1px solid var(--divider-color);
  border-radius: 6px;
  outline: none;
  padding: 7px 10px;
  background: var(--control-bg);
  color: var(--text-color);
  font-size: 13px;
}

.nickname-edit input:focus {
  border-color: var(--primary-color);
}

.btn-sm,
.btn-action,
.btn-danger {
  border: 0;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}

.btn-sm {
  padding: 7px 12px;
  font-size: 13px;
}

.btn-action {
  padding: 9px 16px;
  font-size: 13px;
}

.btn-primary {
  background: var(--primary-color);
  color: var(--text-on-primary);
}

.btn-secondary {
  background: var(--control-bg);
  color: var(--text-color);
}

.btn-sm:disabled,
.btn-action:disabled,
.btn-danger:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.usage-section {
  padding: 28px 0;
}

.security-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  min-height: 66px;
}

.security-row > div {
  display: grid;
  gap: 5px;
}

.security-hint {
  color: var(--text-secondary);
  font-size: 12px;
}

.password-form {
  display: grid;
  gap: 16px;
}

.password-field {
  display: grid;
  gap: 7px;
  color: var(--text-secondary);
  font-size: 13px;
}

.password-field input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--divider-color);
  border-radius: 6px;
  outline: none;
  padding: 9px 10px;
  background: var(--control-bg);
  color: var(--text-color);
  font-size: 14px;
}

.password-field input:focus {
  border-color: var(--primary-color);
}

.password-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 4px;
}

.usage-section h2 {
  margin: 0 0 14px;
  color: var(--primary-color);
  font-size: 14px;
  font-weight: 600;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.stat-item {
  display: grid;
  gap: 5px;
  min-height: 82px;
  border: 1px solid var(--divider-color);
  border-radius: 8px;
  padding: 16px;
}

.stat-item span {
  color: var(--text-secondary);
  font-size: 12px;
}

.stat-item strong {
  color: var(--text-color);
  font-size: 18px;
}

.profile-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 20px;
}

.btn-danger {
  padding: 9px 16px;
  background: #fdecef;
  color: #d03050;
}

@media (prefers-color-scheme: dark) {
  .btn-danger {
    background: rgba(208, 48, 80, 0.18);
    color: #ff8098;
  }
}

@media (max-width: 760px) {
  .stats-grid {
    grid-template-columns: 1fr;
  }

  .nickname-edit {
    align-items: stretch;
    flex-direction: column;
  }

  .profile-actions {
    align-items: stretch;
    flex-direction: column;
  }

  .security-row {
    align-items: flex-start;
    flex-direction: column;
    justify-content: center;
    gap: 8px;
    padding: 12px 0;
  }
}
</style>
