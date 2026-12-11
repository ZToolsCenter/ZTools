<script setup lang="ts">
import BaseDialog from './BaseDialog/BaseDialog.vue'
import { useToast } from '@/components'
import {
  createWeChatPaymentQR,
  type WeChatCashOrder,
  type WeChatPaymentKind
} from '@shared/wechatPayment'
import { computed, onBeforeUnmount, ref } from 'vue'

const props = defineProps<{ uid: string; kind: WeChatPaymentKind }>()
const emit = defineEmits<{ close: []; credited: [] }>()
const { success } = useToast()
const isRecharge = props.kind === 'zcoin'
const zCoinsPerYuan = 10
const minimumZCoinRecharge = 10
const maximumZCoinRecharge = 100_000
const presets = isRecharge ? [minimumZCoinRecharge, 50, 100, 200, 500, 1000] : [5, 10, 20, 50, 100]
const input = ref(isRecharge ? '100' : '10')
const order = ref<WeChatCashOrder>()
const qrImage = ref('')
const submitting = ref(false)
const error = ref('')
const quantity = computed(() => Number(input.value))
const valid = computed(
  () =>
    /^[0-9]+$/.test(input.value) &&
    quantity.value >= (isRecharge ? minimumZCoinRecharge : 5) &&
    quantity.value <= (isRecharge ? maximumZCoinRecharge : 10_000)
)
const amount = computed(() => (isRecharge ? quantity.value / zCoinsPerYuan : quantity.value))
const status = computed(() => {
  if (order.value?.status === 'expired') return '订单已过期'
  if (order.value?.status === 'amount_mismatch') return '实付金额异常，请联系客服'
  if (order.value?.status === 'failed') return '支付处理失败，请联系客服'
  return '请用微信扫码，正在等待支付确认'
})
let timer: ReturnType<typeof setTimeout> | undefined
let active = true
let requestStorageKey = ''

onBeforeUnmount(() => {
  active = false
  if (timer !== undefined) clearTimeout(timer)
})

/**
 * 创建幂等的微信订单，在弹窗显示付款码并跟踪到账结果。
 * @returns 订单创建和二维码生成完成后的 Promise。
 */
async function createOrder(): Promise<void> {
  if (!valid.value || submitting.value || order.value) return
  submitting.value = true
  error.value = ''
  try {
    // 页面关闭或网络失败后重试同一金额时，仍使用订单原来的请求编号。
    requestStorageKey = `wechat-payment:${props.uid}:${props.kind}:${quantity.value}`
    const requestKey = localStorage.getItem(requestStorageKey) || crypto.randomUUID()
    localStorage.setItem(requestStorageKey, requestKey)
    const result = await window.ztools.internal.syncCreateWeChatOrder(
      props.uid,
      props.kind,
      isRecharge ? quantity.value : quantity.value * 100,
      requestKey
    )
    if (!active) return
    if (!result.success || !result.data) {
      error.value = result.error || '创建微信支付订单失败'
      return
    }
    if (result.data.status === 'pending') {
      // 旧 Server 仍返回跳转链接，已创建的订单也可以在本机编码为二维码。
      try {
        qrImage.value = createWeChatPaymentQR(
          result.data.paymentQrCode || result.data.paymentUrl || ''
        )
      } catch {
        error.value = '微信支付二维码暂不可用，请重试'
        return
      }
    }
    if (!applyOrder(result.data)) void pollOrder()
  } catch {
    error.value = '创建微信支付订单失败'
  } finally {
    submitting.value = false
  }
}

/**
 * 查询服务端确认的支付状态。
 * @returns 本次查询完成后结束的 Promise。
 */
async function pollOrder(): Promise<void> {
  const current = order.value
  if (!active || !current) return
  try {
    const result = await window.ztools.internal.syncGetWeChatOrder(
      props.uid,
      props.kind,
      current.id
    )
    if (!active) return
    if (result.success && result.data && applyOrder(result.data)) return
  } catch {
    // 暂时不可用时继续跟踪同一笔订单。
  }
  if (active) timer = setTimeout(() => void pollOrder(), 2500)
}

/**
 * 保存服务端订单，并在订单结束时清理本机请求编号。
 * @param next 服务端确认的订单。
 * @returns 订单已结束时返回 true。
 */
function applyOrder(next: WeChatCashOrder): boolean {
  order.value = next
  if (next.status === 'pending') return false
  localStorage.removeItem(requestStorageKey)
  if (next.status === 'credited') {
    success(isRecharge ? `${next.zCoinAmount} Z 币已到账` : '微信支付成功，感谢支持 ZTools')
    emit('credited')
    emit('close')
  }
  return true
}
</script>

<template>
  <BaseDialog
    :visible="true"
    :title="isRecharge ? '充值 Z 币' : '赞助支持 ZTools'"
    :subtitle="isRecharge ? '10 Z 币 = 1 元' : undefined"
    :close-on-overlay="!submitting"
    :close-on-escape="!submitting"
    @close="emit('close')"
  >
    <div class="wechat-payment">
      <form v-if="!order" id="wechat-payment-form" @submit.prevent="createOrder">
        <div
          class="wechat-presets"
          :class="{ 'wechat-recharge-presets': isRecharge }"
          :aria-label="isRecharge ? '充值数量' : '赞助金额'"
        >
          <button
            v-for="preset in presets"
            :key="preset"
            type="button"
            :aria-pressed="input === String(preset)"
            :disabled="submitting"
            @click="input = String(preset)"
          >
            <template v-if="isRecharge">
              <span>{{ preset }} Z 币</span>
              <span class="wechat-preset-price">¥{{ preset / zCoinsPerYuan }}</span>
            </template>
            <template v-else>{{ preset }}</template>
          </button>
        </div>
        <label for="wechat-payment-amount">{{ isRecharge ? '充值数量' : '赞助金额（元）' }}</label>
        <input
          id="wechat-payment-amount"
          v-model.trim="input"
          inputmode="numeric"
          maxlength="6"
          :disabled="submitting"
        />
        <p>
          {{
            valid
              ? `应付 ¥${amount.toFixed(2)}`
              : isRecharge
                ? `可充值 ${minimumZCoinRecharge} 至 ${maximumZCoinRecharge.toLocaleString('en-US')} Z 币`
                : '请输入 5 至 10,000 元的整数金额'
          }}
        </p>
      </form>
      <div v-else class="wechat-scan">
        <p class="wechat-order-amount">
          <template v-if="isRecharge">{{ order.zCoinAmount }} Z 币 · </template>¥{{ order.amount }}
        </p>
        <img v-if="order.status === 'pending' && qrImage" :src="qrImage" alt="微信支付二维码" />
        <p role="status">{{ status }}</p>
      </div>
      <p v-if="error" role="alert" class="wechat-error">{{ error }}</p>
    </div>
    <template #footer>
      <button type="button" class="wechat-button" :disabled="submitting" @click="emit('close')">
        关闭
      </button>
      <button
        v-if="!order"
        type="submit"
        form="wechat-payment-form"
        class="wechat-button primary"
        :disabled="!valid || submitting"
      >
        <span class="wechat-button-icon" aria-hidden="true" />
        {{ submitting ? '创建中…' : '微信支付' }}
      </button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.wechat-payment,
.wechat-payment form {
  display: grid;
  gap: 10px;
}

.wechat-payment p {
  margin: 0;
  font-size: 13px;
}

.wechat-scan {
  display: grid;
  justify-items: center;
  gap: 12px;
  padding: 6px 0;
  text-align: center;
}

.wechat-scan .wechat-order-amount {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.wechat-scan img {
  width: 196px;
  height: 196px;
  border-radius: 8px;
  image-rendering: pixelated;
}

.wechat-presets {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
}

.wechat-presets button,
.wechat-payment input {
  min-width: 0;
  border: 1px solid var(--divider-color);
  border-radius: 6px;
  padding: 8px;
  background: var(--control-bg);
  color: var(--text-color);
  font: inherit;
}

.wechat-presets button[aria-pressed='true'] {
  border-color: var(--primary-color);
  color: var(--primary-color);
}

.wechat-recharge-presets {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.wechat-recharge-presets button {
  display: grid;
  justify-items: center;
  gap: 2px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.wechat-preset-price {
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 400;
}

[aria-pressed='true'] .wechat-preset-price {
  color: inherit;
}

.wechat-presets button,
.wechat-button {
  cursor: pointer;
}

.wechat-button {
  border: 0;
  border-radius: 6px;
  padding: 8px 14px;
  background: var(--control-bg);
  color: var(--text-color);
}

.wechat-button.primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: var(--primary-color);
  color: var(--text-on-primary);
}

.wechat-button-icon {
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
  background-color: currentColor;
  mask: url('@/assets/icons/wechat.svg') center / contain no-repeat;
}

.wechat-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.wechat-error {
  color: var(--danger-color, #bd3333);
}
</style>
