<script setup lang="ts">
import { computed, onActivated, onMounted, ref } from 'vue'
import { useToast } from '@/components'
import { useAccountProfile } from '@/composables'
import type { OfficialSyncSubscription } from '@shared/officialSyncSubscription'
import OfficialSyncSubscriptionDialog from './OfficialSyncSubscriptionDialog.vue'

const props = defineProps<{ uid: string }>()
const { success } = useToast()
const { refresh: refreshProfile } = useAccountProfile()
const subscription = ref<OfficialSyncSubscription>()
const loading = ref(false)
const loadError = ref(false)
const dialogOpen = ref(false)

const statusLabels = {
  inactive: '未开通',
  scheduled: '待生效',
  active: '已开通',
  expired: '已到期'
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'medium',
  timeStyle: 'short'
})
const canRenew = computed(
  () => subscription.value?.status === 'active' || subscription.value?.status === 'scheduled'
)
const action = computed(() => (canRenew.value ? '续费' : '开通'))
const dateLabel = computed(() => {
  const current = subscription.value
  if (!current?.expiresAt) return ''
  const expires = dateFormat.format(current.expiresAt)
  if (current.status === 'scheduled')
    return `${dateFormat.format(current.startsAt)} 生效，${expires} 到期`
  return `${expires} ${current.status === 'expired' ? '已到期' : '到期'}`
})

/**
 * 读取官方同步有效期、余额及当前可购买的套餐。
 * @returns 状态查询结束后的 Promise。
 */
async function loadSubscription(): Promise<void> {
  if (!props.uid || loading.value) return
  loading.value = true
  loadError.value = false
  try {
    const result = await window.ztools.internal.syncGetOfficialSubscription(props.uid)
    if (result.success) subscription.value = result.data
    else loadError.value = true
  } catch {
    loadError.value = true
  } finally {
    loading.value = false
  }
}

/**
 * 打开套餐弹窗，同时刷新其他设备可能已经变动的余额及到期时间。
 * @returns 无返回值。
 */
function openDialog(): void {
  dialogOpen.value = true
  void loadSubscription()
}

/**
 * 应用扣款后的订阅，并同步刷新个人中心余额。
 * @param result 购买接口返回的最新订阅及余额。
 * @returns 无返回值。
 */
function completePurchase(result: OfficialSyncSubscription): void {
  success('官方同步有效期已更新')
  subscription.value = result
  dialogOpen.value = false
  void refreshProfile({ force: true })
}

onMounted(loadSubscription)
onActivated(loadSubscription)
</script>

<template>
  <div class="subscription-row">
    <div class="subscription-copy">
      <div class="subscription-heading">
        <span class="subscription-label">开通状态</span>
        <span v-if="!uid" class="subscription-status">登录后查看</span>
        <span
          v-else-if="subscription && !loadError"
          class="subscription-status"
          :class="{ active: canRenew }"
        >
          {{ statusLabels[subscription.status] }}
        </span>
        <span v-else class="subscription-status" role="status">{{
          loadError ? '状态获取失败' : '正在查询…'
        }}</span>
      </div>
      <p v-if="dateLabel && !loadError" class="subscription-dates">{{ dateLabel }}（北京时间）</p>
    </div>
    <button v-if="loadError" type="button" class="subscription-action" @click="loadSubscription">
      重试
    </button>
    <button v-else-if="subscription" type="button" class="subscription-action" @click="openDialog">
      {{ action }}
    </button>
  </div>

  <OfficialSyncSubscriptionDialog
    v-if="dialogOpen && subscription"
    :uid="uid"
    :subscription="subscription"
    :loading="loading"
    :action="action"
    @close="dialogOpen = false"
    @purchased="completePurchase"
  />
</template>

<style scoped>
.subscription-row,
.subscription-heading {
  display: flex;
  align-items: center;
}

.subscription-row {
  justify-content: space-between;
  gap: 16px;
  margin-top: 16px;
}

.subscription-heading {
  flex-wrap: wrap;
  gap: 8px;
}

.subscription-label {
  color: var(--text-color);
  font-size: 13px;
  font-weight: 500;
}

.subscription-status {
  font-size: 12px;
  color: var(--text-secondary);
}

.subscription-status.active {
  color: var(--primary-color);
}

.subscription-dates {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.subscription-action {
  flex-shrink: 0;
  border: 0;
  padding: 4px 0;
  background: transparent;
  color: var(--primary-color);
  font-size: 13px;
  cursor: pointer;
}

.subscription-action:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
