<script setup lang="ts">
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
    <div class="promotion-poster">
      <img
        class="promotion-poster-image"
        :src="promotionPoster"
        width="600"
        height="400"
        alt="每日免费领取 5 Z 币。扫码转存指定视频，在视频末尾查看校验码，再回到此处输入校验码。"
      />
      <button
        type="button"
        class="promotion-close"
        aria-label="关闭"
        :disabled="submitting"
        @click="emit('close')"
      >
        <span class="i-z-close" aria-hidden="true"></span>
      </button>

      <div class="promotion-qr">
        <img v-if="canVerify && qrImage" :src="qrImage" alt="夸克分享链接二维码" />
        <p v-else-if="loading" role="status">正在加载二维码…</p>
        <p v-else-if="promotion?.verified" role="status">今日 Z 币已领取</p>
        <p v-else-if="promotion?.remainingAttempts === 0" role="status">
          校验码已输错 5 次，请明天再领取
        </p>
        <p v-else-if="error" class="promotion-error" role="alert">{{ error }}</p>
      </div>

      <form v-if="canVerify && qrImage" class="promotion-form" @submit.prevent="submitCode">
        <div class="promotion-form-controls">
          <input
            v-model="verificationCode"
            aria-label="校验码"
            placeholder="输入校验码"
            type="text"
            maxlength="128"
            autocomplete="off"
            spellcheck="false"
            :disabled="submitting"
          />
          <button
            type="submit"
            class="promotion-submit"
            :disabled="submitting || !verificationCode.trim()"
          >
            {{ submitting ? '校验中…' : '领取 5 Z 币' }}
          </button>
        </div>
        <p v-if="error" class="promotion-error" role="alert">{{ error }}</p>
        <p v-if="promotion?.remainingAttempts !== undefined" class="promotion-hint">
          剩余 {{ promotion.remainingAttempts }} 次尝试
        </p>
      </form>
    </div>
  </BaseDialog>
</template>

<style scoped>
.promotion-poster {
  position: relative;
  container-type: inline-size;
  background: #dae8fa;
  color: #172442;
}

.promotion-poster-image {
  display: block;
  width: 100%;
  height: auto;
}

.promotion-qr {
  position: absolute;
  top: 51.7%;
  left: 26%;
  display: grid;
  place-items: center;
  width: 27.5%;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: 6px;
  background: #fff;
  text-align: center;
  transform: translate(-50%, -50%);
}

.promotion-qr img {
  display: block;
  width: 100%;
  height: 100%;
  image-rendering: pixelated;
}

.promotion-qr p {
  margin: 0;
  padding: 8px;
  font-size: clamp(11px, 2.3cqw, 14px);
}

.promotion-form {
  position: absolute;
  inset: 70.9% 4.5% auto 50.5%;
}

.promotion-form-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: clamp(4px, 1.2cqw, 8px);
  font-size: clamp(11px, 2.15cqw, 13px);
}

.promotion-form input {
  min-width: 0;
  border: 1px solid #a6b8d4;
  padding: 0 clamp(5px, 1.5cqw, 9px);
  background: #fff;
  color: #172442;
}

.promotion-form input::placeholder {
  color: #5a6984;
}

.promotion-form input,
.promotion-submit {
  height: clamp(22px, 4.5cqw, 27px);
  border-radius: 7px;
  font: inherit;
}

.promotion-submit {
  border: 0;
  padding: 0 clamp(5px, 1.75cqw, 11px);
  background: #bd480d;
  color: #fff;
  cursor: pointer;
  font-weight: 650;
  white-space: nowrap;
}

.promotion-submit:hover:not(:disabled) {
  background: #a43a08;
}

.promotion-submit:disabled,
.promotion-close:disabled {
  cursor: not-allowed;
}

.promotion-submit:disabled {
  background: #f7d0b2;
  color: #793409;
}

.promotion-form p {
  width: 68%;
  margin: 3px 0 0;
  font-size: clamp(10px, 1.85cqw, 11px);
}

.promotion-hint {
  color: #445572;
}

.promotion-error {
  color: #a7291b;
  overflow-wrap: anywhere;
}

.promotion-close {
  position: absolute;
  top: 1.5%;
  right: 1.5%;
  z-index: 1;
  display: grid;
  place-items: center;
  width: clamp(20px, 4.5cqw, 28px);
  aspect-ratio: 1;
  border: 1px solid #b5c5de;
  border-radius: 50%;
  padding: 0;
  background: #f5f9ff;
  color: #3a4c68;
  cursor: pointer;
  font-size: 14px;
}

.promotion-close:hover:not(:disabled) {
  background: #fff;
  color: #172442;
}

.promotion-form input:focus-visible,
.promotion-submit:focus-visible,
.promotion-close:focus-visible {
  outline: 2px solid #285d9b;
  outline-offset: 1px;
}
</style>
