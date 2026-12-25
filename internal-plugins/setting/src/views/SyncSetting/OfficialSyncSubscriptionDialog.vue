<script setup lang="ts">
import { ZButton, ZRadioGroup, type ZRadioOption, type ZRadioValue } from '@ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { BaseDialog } from '@/components'
import type { OfficialSyncSubscription } from '@shared/officialSyncSubscription'

const props = defineProps<{
  uid: string
  subscription: OfficialSyncSubscription
  action: '开通' | '续费'
  loading: boolean
}>()
const emit = defineEmits<{ close: []; purchased: [subscription: OfficialSyncSubscription] }>()

const selectedID = ref(
  props.subscription.plans.find((plan) => plan.id === 'month')?.id ??
    props.subscription.plans[0]?.id
)
const selectedPlan = computed(() =>
  props.subscription.plans.find((plan) => plan.id === selectedID.value)
)
const planOptions = computed<ZRadioOption[]>(() =>
  props.subscription.plans.map((plan) => ({
    value: plan.id,
    label: plan.label,
    trailing: `${plan.zCoinCost} Z 币`
  }))
)

/**
 * 同步用户选中的订阅时长方案。
 *
 * @param value 单选组件派发的方案标识。
 * @returns 无返回值。
 */
function handlePlanSelect(value: ZRadioValue): void {
  // 统一转换为字符串 ID 写回当前选中状态。
  selectedID.value = String(value)
}
const requestStorageKey = computed(() => `official-sync-purchase:${props.uid}:${selectedID.value}`)
const pendingKey = ref('')
const submitting = ref(false)
const error = ref('')
const balance = computed(() => props.subscription.zCoinBalance)
const termNote = computed(() => {
  if (props.action === '续费') return '续费时长从当前到期时间接续计算。'
  if (props.subscription.billingStartsAt <= Date.now()) return ''
  const date = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(props.subscription.billingStartsAt)
  return `提前开通，套餐从 ${date} 起生效。`
})
const insufficient = computed(
  () => selectedPlan.value != null && balance.value < selectedPlan.value.zCoinCost
)
const canSubmit = computed(
  () =>
    selectedPlan.value &&
    !props.loading &&
    !submitting.value &&
    (!insufficient.value || pendingKey.value)
)
let active = true

watch(
  requestStorageKey,
  (key) => {
    error.value = ''
    pendingKey.value = localStorage.getItem(key) ?? ''
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  active = false
})

/**
 * 扣币购买套餐，响应未确认时保留去重请求编号供用户重试。
 * @returns 请求及界面状态更新结束后的 Promise。
 */
async function purchase(): Promise<void> {
  const plan = selectedPlan.value
  if (!canSubmit.value || !plan) return
  const storageKey = requestStorageKey.value
  const requestKey = pendingKey.value || crypto.randomUUID()
  submitting.value = true
  error.value = ''
  try {
    // 在请求前保存编号，重新打开弹窗时可安全重试同一次购买。
    localStorage.setItem(storageKey, requestKey)
    pendingKey.value = requestKey
    const result = await window.ztools.internal.syncPurchaseOfficialSubscription({
      uid: props.uid,
      planId: plan.id,
      requestKey
    })
    if (result.success || result.definitive) localStorage.removeItem(storageKey)
    if (!active) return
    if (result.success) {
      emit('purchased', result.data)
    } else {
      if (result.definitive) pendingKey.value = ''
      error.value = result.error
    }
  } catch {
    if (active) error.value = '提交失败，请重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseDialog
    :visible="true"
    :title="`${action}官方同步`"
    :close-on-overlay="!submitting"
    :close-on-escape="!submitting"
    :show-close="!submitting"
    @close="emit('close')"
  >
    <form
      id="official-sync-purchase-form"
      class="grid gap-3.5 text-[13px] text-[var(--z-fg)]"
      @submit.prevent="purchase"
    >
      <div
        class="flex items-center justify-between rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] px-3 py-2 text-[12.5px]"
      >
        <span class="text-[var(--z-fg-secondary)]">可用余额</span>
        <strong class="font-mono font-semibold tabular-nums text-[var(--z-fg)]">
          {{ balance.toLocaleString() }} Z 币
        </strong>
      </div>

      <div class="grid min-w-0 gap-2">
        <span class="text-[12px] font-medium text-[var(--z-fg-secondary)]">选择订阅时长</span>
        <ZRadioGroup
          :model-value="selectedID"
          :options="planOptions"
          variant="card"
          name="official-sync-plan"
          aria-label="选择订阅时长"
          :disabled="submitting"
          @update:model-value="handlePlanSelect"
        />
      </div>

      <p v-if="termNote" class="m-0 text-[12px] leading-relaxed text-[var(--z-fg-secondary)]">
        {{ termNote }}
      </p>
      <p
        v-if="pendingKey && !submitting"
        class="m-0 text-[12px] leading-relaxed text-[var(--z-fg-secondary)]"
      >
        上次提交结果尚未确认，重试同一笔订单不会重复扣费。
      </p>
      <p v-else-if="insufficient" class="m-0 text-[12.5px] leading-relaxed text-[var(--z-danger)]">
        Z 币余额不足，可前往
        <RouterLink
          :to="{ name: 'Account' }"
          class="text-[var(--z-accent)] underline underline-offset-2"
          @click="emit('close')"
          >个人中心</RouterLink
        >
        充值。
      </p>
      <p v-if="error" class="m-0 text-[12.5px] leading-relaxed text-[var(--z-danger)]" role="alert">
        {{ error }}
      </p>
    </form>
    <template #footer>
      <ZButton variant="default" type="button" :disabled="submitting" @click="emit('close')">
        取消
      </ZButton>
      <ZButton
        variant="solid"
        type="submit"
        form="official-sync-purchase-form"
        :loading="submitting"
        :disabled="!canSubmit"
      >
        {{
          submitting
            ? '提交中…'
            : pendingKey
              ? '重试订单'
              : `确认${action} · ${selectedPlan?.zCoinCost ?? 0} Z 币`
        }}
      </ZButton>
    </template>
  </BaseDialog>
</template>
