<script setup lang="ts">
import { ZBadge, ZButton } from '@ui'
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
  <div
    class="flex items-center justify-between gap-4 border-t border-solid border-[var(--z-divider)] pt-3"
  >
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-[13px] font-medium text-[var(--z-fg)]">开通状态</span>
        <ZBadge v-if="!uid" tone="neutral">登录后查看</ZBadge>
        <ZBadge v-else-if="subscription && !loadError" :tone="canRenew ? 'accent' : 'neutral'">
          {{ statusLabels[subscription.status] }}
        </ZBadge>
        <span v-else class="text-[12px] text-[var(--z-fg-secondary)]" role="status">
          {{ loadError ? '状态获取失败' : '正在查询…' }}
        </span>
      </div>
      <p
        v-if="dateLabel && !loadError"
        class="mt-1 mb-0 text-[12px] tabular-nums text-[var(--z-fg-secondary)]"
      >
        {{ dateLabel }}（北京时间）
      </p>
    </div>
    <ZButton
      v-if="loadError"
      variant="ghost"
      size="sm"
      type="button"
      class="shrink-0 text-[var(--z-accent)] hover:underline hover:underline-offset-2"
      @click="loadSubscription"
    >
      重试
    </ZButton>
    <ZButton
      v-else-if="subscription"
      variant="primary"
      size="sm"
      type="button"
      class="shrink-0"
      @click="openDialog"
    >
      {{ action }}
    </ZButton>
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
