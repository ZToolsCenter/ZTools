<script setup lang="ts">
import { ZButton, ZInput, ZRadioGroup, type ZRadioOption, type ZRadioValue } from '@ui'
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
const presetOptions: ZRadioOption[] = presets.map((preset) =>
  isRecharge
    ? {
        value: String(preset),
        label: `${preset} Z 币`,
        description: `¥${preset / zCoinsPerYuan}`
      }
    : {
        value: String(preset),
        label: `¥${preset}`
      }
)
const input = ref(isRecharge ? '100' : '10')
const selectedPreset = computed<ZRadioValue | undefined>(() =>
  presetOptions.some((option) => option.value === input.value) ? input.value : undefined
)

/**
 * 同步用户选中的预设充值数量或赞助金额。
 *
 * @param value ZRadioGroup 派发的预设项键值。
 * @returns 无返回值。
 */
function handlePresetSelect(value: ZRadioValue): void {
  // 写入输入框字符串值，与自定义输入共享同一数据源。
  input.value = String(value)
}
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
 *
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
 *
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
 *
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
    :show-close="!submitting"
    @close="emit('close')"
  >
    <div class="grid gap-3 text-[13px] text-[var(--z-fg)]">
      <form v-if="!order" id="wechat-payment-form" class="grid gap-3" @submit.prevent="createOrder">
        <ZRadioGroup
          :model-value="selectedPreset"
          :options="presetOptions"
          variant="pills"
          :columns="isRecharge ? 3 : 5"
          :disabled="submitting"
          :aria-label="isRecharge ? '充值数量' : '赞助金额'"
          item-class="font-mono tabular-nums"
          @update:model-value="handlePresetSelect"
        />

        <div class="grid gap-1.5">
          <label
            for="wechat-payment-amount"
            class="text-[12.5px] font-medium text-[var(--z-fg-secondary)]"
          >
            {{ isRecharge ? '充值数量' : '赞助金额（元）' }}
          </label>
          <ZInput
            id="wechat-payment-amount"
            v-model.trim="input"
            inputmode="numeric"
            maxlength="6"
            class="font-mono tabular-nums"
            :disabled="submitting"
          />
          <p class="m-0 text-[12px] text-[var(--z-fg-secondary)]">
            {{
              valid
                ? `应付 ¥${amount.toFixed(2)}`
                : isRecharge
                  ? `可充值 ${minimumZCoinRecharge} 至 ${maximumZCoinRecharge.toLocaleString('en-US')} Z 币`
                  : '请输入 5 至 10,000 元的整数金额'
            }}
          </p>
        </div>
      </form>

      <div v-else class="grid justify-items-center gap-3 py-1.5 text-center">
        <p class="m-0 font-mono text-[18px] font-semibold tabular-nums text-[var(--z-fg)]">
          <template v-if="isRecharge">{{ order.zCoinAmount }} Z 币 · </template>¥{{ order.amount }}
        </p>
        <img
          v-if="order.status === 'pending' && qrImage"
          :src="qrImage"
          alt="微信支付二维码"
          class="size-[196px] rounded-[10px] border border-solid border-[var(--z-card-border)] bg-white p-2 [image-rendering:pixelated]"
        />
        <p class="m-0 text-[12.5px] text-[var(--z-fg-secondary)]" role="status">{{ status }}</p>
      </div>

      <p v-if="error" role="alert" class="m-0 text-[12.5px] text-[var(--z-danger)]">{{ error }}</p>
    </div>

    <template #footer>
      <ZButton variant="default" type="button" :disabled="submitting" @click="emit('close')">
        关闭
      </ZButton>
      <ZButton
        v-if="!order"
        variant="solid"
        type="submit"
        form="wechat-payment-form"
        :loading="submitting"
        :disabled="!valid"
      >
        <span v-if="!submitting" class="wechat-button-icon" aria-hidden="true" />
        <span>{{ submitting ? '创建中…' : '微信支付' }}</span>
      </ZButton>
    </template>
  </BaseDialog>
</template>

<style scoped>
.wechat-button-icon {
  flex: 0 0 15px;
  width: 15px;
  height: 15px;
  background-color: currentColor;
  mask: url('@/assets/icons/wechat.svg') center / contain no-repeat;
  -webkit-mask: url('@/assets/icons/wechat.svg') center / contain no-repeat;
}
</style>
