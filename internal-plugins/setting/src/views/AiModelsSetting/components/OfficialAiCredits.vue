<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import { ZButton } from '@ui'
import { useToast } from '@/components'
import type { OfficialAiCheckinStatus, OfficialAiCreditAccount } from '@shared/aiProviderShared'
import { computed, onMounted, ref } from 'vue'
import ZCoinExchangeDialog from './ZCoinExchangeDialog.vue'

const { success, error, warning } = useToast()
const loadingCredits = ref(true)
const credits = ref<OfficialAiCreditAccount | null>(null)
const loadingCheckin = ref(true)
const checkingIn = ref(false)
const checkin = ref<OfficialAiCheckinStatus | null>(null)
const showExchangeDialog = ref(false)

/**
 * 将服务端积分数值格式化为固定两位小数。
 * @param value 服务端返回的积分数值文本
 * @returns 固定保留两位小数的积分文本
 */
function formatCreditAmount(value?: string): string {
  const amount = Number(value)
  return Number.isFinite(amount) ? amount.toFixed(2) : '0.00'
}

/**
 * 生成头部积分入口展示的余额文本。
 * @returns 加载状态或固定两位小数的积分余额
 */
const displayCreditBalance = computed(() =>
  loadingCredits.value ? '加载中' : formatCreditAmount(credits.value?.balance)
)

/**
 * 生成签到入口的紧凑展示文本。
 * @returns 根据活动和当日状态变化的签到文案
 */
const checkinButtonText = computed(() => {
  if (loadingCheckin.value) return '签到加载中'
  if (checkingIn.value) return '签到中...'
  if (checkin.value?.status === 'credited') return '今日已签到'
  if (checkin.value?.checkedIn) return '积分发放中'
  return `签到 +${formatCreditAmount(checkin.value?.campaign?.rewardAmount)}积分`
})

/**
 * 生成活动有效期和奖励说明。
 * @returns 可用于按钮悬浮提示的活动说明
 */
const checkinTitle = computed(() => {
  const campaign = checkin.value?.campaign
  if (!campaign) return '当前没有签到活动'
  return `每日签到赠送 ${formatCreditAmount(campaign.rewardAmount)} 积分，活动时间：${campaign.startDate} 至 ${campaign.endDate}`
})

onMounted(() => {
  void Promise.all([loadCredits(), loadCheckinStatus()])
})

/**
 * 加载当前账号的官方 AI 积分余额。
 * @returns 积分加载完成后结束的 Promise
 */
async function loadCredits(): Promise<void> {
  loadingCredits.value = true
  try {
    const result = await window.ztools.internal.syncGetAccountCredits()
    credits.value = result.success && result.credits ? result.credits : null
  } catch (cause) {
    console.error('加载官方 AI 积分失败:', cause)
    credits.value = null
  } finally {
    loadingCredits.value = false
  }
}

/**
 * 加载 Server 按北京时间计算的当前签到活动和当日状态。
 * @returns 签到状态加载完成后结束的 Promise
 */
async function loadCheckinStatus(): Promise<void> {
  loadingCheckin.value = true
  try {
    const result = await window.ztools.internal.syncGetAICheckinStatus()
    checkin.value = result.success && result.checkin ? result.checkin : null
  } catch (cause) {
    console.error('加载官方 AI 签到状态失败:', cause)
    checkin.value = null
  } finally {
    loadingCheckin.value = false
  }
}

/**
 * 执行今日签到，并在积分到账后同步更新头部余额。
 * @returns 签到请求和余额刷新完成后结束的 Promise
 */
async function performCheckin(): Promise<void> {
  if (!checkin.value?.available || checkin.value.checkedIn || checkingIn.value) return
  checkingIn.value = true
  try {
    const result = await window.ztools.internal.syncAICheckin()
    if (!result.success || !result.checkin) throw new Error(result.error || '签到失败')
    checkin.value = result.checkin
    if (result.checkin.status === 'credited') {
      if (result.checkin.balance && credits.value) {
        credits.value = { ...credits.value, balance: result.checkin.balance }
      } else {
        await loadCredits()
      }
      success(
        `签到成功，获得 ${formatCreditAmount(result.checkin.rewardAmount || result.checkin.campaign?.rewardAmount)} 积分`
      )
    } else {
      warning('签到成功，积分正在发放中')
    }
  } catch (cause) {
    error(cause instanceof Error ? cause.message : '签到失败')
  } finally {
    checkingIn.value = false
  }
}
</script>

<template>
  <div class="inline-flex items-center gap-2.5">
    <ZTooltip
      v-if="checkin?.campaign && (checkin.available || checkin.checkedIn)"
      :content="checkinTitle"
      :wrap-trigger="checkingIn || checkin.checkedIn"
    >
      <ZButton
        variant="ghost"
        size="sm"
        type="button"
        class="!h-6 !rounded-full bg-[var(--z-accent-soft)] !px-2.5 text-[11px] font-medium whitespace-nowrap text-[var(--z-accent)] hover:enabled:bg-[color-mix(in_srgb,var(--z-accent)_16%,transparent)] disabled:opacity-65"
        :disabled="checkingIn || checkin.checkedIn"
        @click="performCheckin"
      >
        {{ checkinButtonText }}
      </ZButton>
    </ZTooltip>
    <div
      class="inline-flex items-center gap-1.5 text-[12px] whitespace-nowrap text-[var(--z-fg-secondary)]"
      aria-label="AI 积分余额"
    >
      <span>余额</span>
      <span
        v-if="loadingCredits"
        class="font-mono text-[13px] font-semibold text-[var(--z-accent)]"
      >
        加载中
      </span>
      <ZTooltip v-else content="使用 Z 币兑换">
        <ZButton
          variant="ghost"
          type="button"
          class="!h-auto !border-0 !bg-transparent !p-0 font-mono text-[13px] font-bold tabular-nums text-[var(--z-accent)] hover:underline hover:underline-offset-3 focus-visible:underline"
          :aria-label="`AI 积分余额 ${displayCreditBalance}，使用 Z 币兑换`"
          @click="showExchangeDialog = true"
        >
          {{ displayCreditBalance }}
        </ZButton>
      </ZTooltip>
      <span v-if="!loadingCredits">积分</span>
      <ZButton
        variant="ghost"
        type="button"
        class="!h-auto !border-0 !bg-transparent !p-0 text-[12px] font-medium whitespace-nowrap text-[var(--z-accent)] hover:underline hover:underline-offset-3 focus-visible:underline"
        aria-label="兑换 AI 积分"
        @click="showExchangeDialog = true"
      >
        兑换
      </ZButton>
    </div>
  </div>

  <ZCoinExchangeDialog
    v-if="showExchangeDialog"
    @close="showExchangeDialog = false"
    @credited="loadCredits"
  />
</template>
