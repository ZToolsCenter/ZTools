<script setup lang="ts">
import { ZButton, ZIcon, ZInput } from '@ui'
import promotionPoster from '@/assets/image/zcoin-promotion-poster.webp'
import { BaseDialog } from '@/components'
import type { QuarkPromotion } from '@shared/quarkPromotion'
import qrcode from 'qrcode-generator'
import { computed, onMounted, ref } from 'vue'

const props = defineProps<{ uid: string }>()
const emit = defineEmits<{
  close: []
  redeemed: [result: { uid: string; balance: number }]
}>()

const promotion = ref<QuarkPromotion>()
const qrImage = ref('')
const verificationCode = ref('')
const loading = ref(true)
const submitting = ref(false)
const error = ref('')
const canVerify = computed(
  () => promotion.value && !promotion.value.verified && promotion.value.remainingAttempts !== 0
)

onMounted(loadPromotion)

/**
 * 领取当日的推广条目，并在本机把分享地址生成二维码。
 * @returns 领取和生成二维码完成后结束的 Promise。
 */
async function loadPromotion(): Promise<void> {
  try {
    const result = await window.ztools.internal.syncClaimQuarkPromotion(props.uid)
    if (!result.success) {
      error.value = result.error
      return
    }
    promotion.value = result.data
    if (!canVerify.value) return

    // 分享链接保持在本机，二维码由设置插件直接生成。
    const link = new URL(result.data.shareUrl)
    if (link.protocol !== 'https:') throw new Error('分享链接无效')
    const qr = qrcode(0, 'M')
    qr.addData(link.href)
    qr.make()
    qrImage.value = qr.createDataURL(6, 24)
  } catch {
    error.value = '加载夸克推广失败，请关闭后重试'
  } finally {
    loading.value = false
  }
}

/**
 * 提交当前条目的校验码，成功后把服务端余额同步给个人中心。
 * @returns 校验流程完成后结束的 Promise。
 */
async function submitCode(): Promise<void> {
  const item = promotion.value
  const code = verificationCode.value.trim()
  if (!item || !canVerify.value || !code || submitting.value) return

  // 剩余次数由服务端维护，重新打开弹窗也会恢复同一条目的状态。
  submitting.value = true
  error.value = ''
  try {
    const result = await window.ztools.internal.syncVerifyQuarkPromotion({
      uid: props.uid,
      id: item.id,
      verificationCode: code
    })
    if (!result.success) {
      error.value = result.error
      return
    }
    const { verified, remainingAttempts, zCoinBalance } = result.data
    promotion.value = { ...item, verified, remainingAttempts }
    if (verified) {
      emit('redeemed', { uid: props.uid, balance: zCoinBalance })
    } else if (remainingAttempts !== 0) {
      error.value = '校验码不正确，请重试'
    }
  } catch {
    error.value = '校验失败，请重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseDialog
    :visible="true"
    title="免费领币"
    max-width="600px"
    :show-header="false"
    full-bleed
    :close-on-overlay="!submitting"
    :close-on-escape="!submitting"
    @close="emit('close')"
  >
    <div class="relative bg-[#dae8fa] text-[#172442] [container-type:inline-size]">
      <img
        class="block h-auto w-full"
        :src="promotionPoster"
        width="600"
        height="400"
        alt="每日免费领取 5 Z 币。扫码转存指定视频，在视频末尾查看校验码，再回到此处输入校验码。"
      />
      <ZButton
        variant="ghost"
        type="button"
        class="absolute top-[1.5%] right-[1.5%] z-[1] grid aspect-square h-auto w-[clamp(20px,4.5cqw,28px)] place-items-center rounded-full border border-solid border-[#b5c5de] bg-[#f5f9ff] p-0 text-[14px] text-[#3a4c68] hover:enabled:bg-white hover:enabled:text-[#172442] focus-visible:ring-2 focus-visible:ring-[#285d9b]"
        aria-label="关闭"
        :disabled="submitting"
        @click="emit('close')"
      >
        <ZIcon name="close" size="1em" />
      </ZButton>

      <div
        class="absolute top-[51.7%] left-[26%] grid aspect-square w-[27.5%] -translate-x-1/2 -translate-y-1/2 place-items-center overflow-hidden rounded-[6px] bg-white text-center"
      >
        <img
          v-if="canVerify && qrImage"
          :src="qrImage"
          alt="夸克分享链接二维码"
          class="block size-full [image-rendering:pixelated]"
        />
        <p v-else-if="loading" role="status" class="m-0 p-2 text-[clamp(11px,2.3cqw,14px)]">
          正在加载二维码…
        </p>
        <p
          v-else-if="promotion?.verified"
          role="status"
          class="m-0 p-2 text-[clamp(11px,2.3cqw,14px)]"
        >
          今日 Z 币已领取
        </p>
        <p
          v-else-if="promotion?.remainingAttempts === 0"
          role="status"
          class="m-0 p-2 text-[clamp(11px,2.3cqw,14px)]"
        >
          校验码已输错 5 次，请明天再领取
        </p>
        <p
          v-else-if="error"
          role="alert"
          class="m-0 p-2 text-[clamp(11px,2.3cqw,14px)] text-[#a7291b] [overflow-wrap:anywhere]"
        >
          {{ error }}
        </p>
      </div>

      <form
        v-if="canVerify && qrImage"
        class="absolute top-[70.9%] right-[4.5%] left-[50.5%]"
        @submit.prevent="submitCode"
      >
        <div
          class="grid grid-cols-[minmax(0,1fr)_auto] gap-[clamp(4px,1.2cqw,8px)] text-[clamp(11px,2.15cqw,13px)]"
        >
          <ZInput
            v-model="verificationCode"
            aria-label="校验码"
            maxlength="128"
            autocomplete="off"
            spellcheck="false"
            class="h-[clamp(22px,4.5cqw,27px)] min-w-0 rounded-[7px] border-[#a6b8d4] bg-white px-[clamp(5px,1.5cqw,9px)] text-[inherit] text-[#172442] shadow-none focus-within:border-[#285d9b] focus-within:ring-2 focus-within:ring-[#285d9b]/35"
            input-class="text-[#172442] placeholder:text-[#5a6984] font-mono"
            placeholder="输入校验码"
            type="text"
            :disabled="submitting"
          />
          <ZButton
            variant="ghost"
            type="submit"
            class="h-[clamp(22px,4.5cqw,27px)] rounded-[7px] border-0 bg-[#bd480d] px-[clamp(5px,1.75cqw,11px)] text-[inherit] font-semibold whitespace-nowrap text-white hover:enabled:bg-[#a43a08] hover:enabled:text-white focus-visible:ring-2 focus-visible:ring-[#285d9b] disabled:bg-[#f7d0b2] disabled:text-[#793409] disabled:opacity-100"
            :disabled="submitting || !verificationCode.trim()"
          >
            {{ submitting ? '校验中…' : '领取 5 Z 币' }}
          </ZButton>
        </div>
        <p
          v-if="error"
          role="alert"
          class="mt-[3px] mb-0 w-[68%] text-[clamp(10px,1.85cqw,11px)] text-[#a7291b] [overflow-wrap:anywhere]"
        >
          {{ error }}
        </p>
        <p
          v-if="promotion?.remainingAttempts !== undefined"
          class="mt-[3px] mb-0 w-[68%] font-mono text-[clamp(10px,1.85cqw,11px)] tabular-nums text-[#445572]"
        >
          剩余 {{ promotion.remainingAttempts }} 次尝试
        </p>
      </form>
    </div>
  </BaseDialog>
</template>
