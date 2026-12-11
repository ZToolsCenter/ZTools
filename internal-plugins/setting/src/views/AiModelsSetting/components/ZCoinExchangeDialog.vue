<script setup lang="ts">
import { BaseDialog, useToast } from '@/components'
import { useAccountProfile } from '@/composables'
import type { ZCoinExchange } from '@shared/zCoin'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

const emit = defineEmits<{ close: []; credited: [] }>()
const { state: profile, refresh } = useAccountProfile()
const { success } = useToast()
const input = ref('10')
const submitting = ref(false)
const formError = ref('')
const exchange = ref<ZCoinExchange>()
const quantity = computed(() => Number(input.value))
const valid = computed(
  () => /^[0-9]+$/.test(input.value) && quantity.value >= 1 && quantity.value <= 100000
)
const canSubmit = computed(
  () =>
    valid.value &&
    profile.loggedIn &&
    profile.zCoinBalance != null &&
    quantity.value <= profile.zCoinBalance
)
let request: { uid: string; amount: number; key: string } | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let active = true

onMounted(() => void refresh({ force: true }))
onBeforeUnmount(() => {
  active = false
  if (timer !== undefined) clearTimeout(timer)
})

/**
 * 提交兑换，并在相同账号和数量的重试中复用请求编号。
 * @returns 服务端返回兑换记录后结束的 Promise。
 */
async function submitExchange(): Promise<void> {
  if (!canSubmit.value || submitting.value || exchange.value) return
  if (request?.uid !== profile.uid || request.amount !== quantity.value) {
    request = { uid: profile.uid, amount: quantity.value, key: crypto.randomUUID() }
  }
  const { uid, amount, key } = request
  submitting.value = true
  formError.value = ''
  try {
    const result = await window.ztools.internal.syncExchangeZCoins(uid, amount, key)
    if (!active) return
    if (!result.success || !result.data) {
      formError.value = result.error || '提交兑换失败，请重试'
      return
    }
    exchange.value = result.data
    void refresh({ force: true })
    if (result.data.status === 'credited') {
      completeExchange(result.data)
    } else {
      void pollExchange(uid, result.data.id)
    }
  } catch {
    // 响应丢失时可以继续提交同一次兑换，服务端按请求编号识别重复提交。
    formError.value = '提交兑换失败，请重试'
  } finally {
    submitting.value = false
  }
}

/**
 * 跟踪已扣币的订单，等待 AI 积分到账。
 * @param uid 提交订单时的账号。
 * @param id 服务端生成的兑换订单号。
 * @returns 本次状态查询完成后结束的 Promise。
 */
async function pollExchange(uid: string, id: string): Promise<void> {
  if (!active) return
  try {
    const result = await window.ztools.internal.syncGetZCoinExchange(uid, id)
    if (!active) return
    if (result.success && result.data?.status === 'credited') {
      completeExchange(result.data)
      return
    }
  } catch {
    // 订单由服务端继续处理，临时查询失败时保留当前订单。
  }
  if (active) timer = setTimeout(() => void pollExchange(uid, id), 2500)
}

/**
 * 通知提供商页面刷新积分，并提示兑换到账。
 * @param result 服务端已确认到账的兑换记录。
 * @returns 无返回值。
 */
function completeExchange(result: ZCoinExchange): void {
  success(`${result.creditAmount} AI 积分已到账`)
  emit('credited')
  emit('close')
}
</script>

<template>
  <BaseDialog
    :visible="true"
    title="使用 Z 币兑换 AI 积分"
    subtitle="10 Z 币 = 1 AI 积分，折合 1 元"
    :close-on-overlay="!submitting"
    :close-on-escape="!submitting"
    @close="emit('close')"
  >
    <div class="exchange-content">
      <p>可用余额 {{ profile.zCoinBalance?.toLocaleString() ?? '—' }} Z 币</p>
      <form v-if="!exchange" id="zcoin-exchange-form" @submit.prevent="submitExchange">
        <label for="zcoin-exchange-amount">使用数量</label>
        <input
          id="zcoin-exchange-amount"
          v-model.trim="input"
          inputmode="numeric"
          maxlength="6"
          :disabled="submitting"
        />
        <p v-if="valid">获得 {{ quantity / 10 }} AI 积分</p>
        <p v-else>请输入 1 至 100,000 的整数</p>
        <p
          v-if="valid && profile.zCoinBalance != null && quantity > profile.zCoinBalance"
          class="exchange-error"
        >
          Z 币余额不足，可在<RouterLink :to="{ name: 'Account' }">个人中心</RouterLink>充值。
        </p>
      </form>
      <p v-else role="status">
        已扣除 {{ exchange.zCoinAmount }} Z 币，正在发放 {{ exchange.creditAmount }} AI 积分
      </p>
      <p v-if="formError" class="exchange-error" role="alert">{{ formError }}</p>
    </div>
    <template #footer>
      <button type="button" class="exchange-button" :disabled="submitting" @click="emit('close')">
        关闭
      </button>
      <button
        v-if="!exchange"
        type="submit"
        form="zcoin-exchange-form"
        class="exchange-button primary"
        :disabled="submitting || !canSubmit"
      >
        {{ submitting ? '提交中…' : '确认兑换' }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.exchange-content,
.exchange-content form {
  display: grid;
  gap: 10px;
}

.exchange-content p {
  margin: 0;
  font-size: 13px;
}

.exchange-content input {
  min-width: 0;
  border: 1px solid var(--divider-color);
  border-radius: 6px;
  padding: 8px;
  background: var(--control-bg);
  color: var(--text-color);
  font: inherit;
}

.exchange-button {
  border: 0;
  border-radius: 6px;
  padding: 8px 14px;
  background: var(--control-bg);
  color: var(--text-color);
  cursor: pointer;
}

.exchange-button.primary {
  background: var(--primary-color);
  color: var(--text-on-primary);
}

.exchange-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.exchange-error {
  color: var(--danger-color, #bd3333);
}

.exchange-error a {
  color: var(--primary-color);
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
