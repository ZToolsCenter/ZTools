<script setup lang="ts">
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
    @close="emit('close')"
  >
    <form id="official-sync-purchase-form" class="subscription-form" @submit.prevent="purchase">
      <p class="wallet-balance">
        可用余额 <strong>{{ balance.toLocaleString() }} Z 币</strong>
      </p>
      <fieldset class="plans" :disabled="submitting">
        <legend class="plan-legend">选择订阅时长</legend>
        <label
          v-for="plan in subscription.plans"
          :key="plan.id"
          class="plan"
          :class="{ selected: selectedID === plan.id }"
        >
          <input v-model="selectedID" type="radio" name="official-sync-plan" :value="plan.id" />
          <span>{{ plan.label }}</span>
          <strong>{{ plan.zCoinCost }} Z 币</strong>
        </label>
      </fieldset>
      <p v-if="termNote" class="form-note">{{ termNote }}</p>
      <p v-if="pendingKey && !submitting" class="form-note">
        上次提交结果尚未确认，重试同一笔订单不会重复扣费。
      </p>
      <p v-else-if="insufficient" class="form-error">
        Z 币余额不足，可前往
        <RouterLink :to="{ name: 'Account' }" @click="emit('close')">个人中心</RouterLink> 充值。
      </p>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <button type="button" class="dialog-button" :disabled="submitting" @click="emit('close')">
        取消
      </button>
      <button
        type="submit"
        form="official-sync-purchase-form"
        class="dialog-button primary"
        :disabled="!canSubmit"
      >
        {{
          submitting
            ? '提交中…'
            : pendingKey
              ? '重试订单'
              : `确认${action} · ${selectedPlan?.zCoinCost ?? 0} Z 币`
        }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.subscription-form {
  display: grid;
  gap: 12px;
  font-size: 13px;
}

.subscription-form p {
  margin: 0;
}

.wallet-balance,
.plan-legend,
.form-note {
  color: var(--text-secondary);
}

.wallet-balance strong {
  margin-left: 4px;
  color: var(--text-color);
  font-weight: 600;
}

.plans {
  display: grid;
  gap: 6px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.plan-legend {
  margin-bottom: 8px;
  padding: 0;
}

.plan {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--control-border);
  border-radius: 7px;
  cursor: pointer;
}

.plan.selected {
  border-color: var(--primary-color);
  background: var(--active-bg);
}

.plan input {
  margin: 0;
  accent-color: var(--primary-color);
}

.plan strong {
  font-weight: 600;
}

.form-error {
  color: var(--danger-color);
}

.form-error a {
  color: var(--primary-color);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.dialog-button {
  padding: 8px 14px;
  border: 0;
  border-radius: 6px;
  background: var(--control-bg);
  color: var(--text-color);
  cursor: pointer;
}

.dialog-button.primary {
  background: var(--primary-color);
  color: var(--text-on-primary);
}

.dialog-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
