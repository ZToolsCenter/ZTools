<template>
  <BaseDialog
    :visible="visible"
    :force-in-page="isLinux"
    title="ZTools 账号注册/登录"
    subtitle="同步数据、插件评论和个人配置"
    max-width="410px"
    :close-on-overlay="!loading && !linuxDOPending"
    :close-on-escape="!loading && !linuxDOPending"
    :show-close="!loading && !linuxDOPending"
    @update:visible="emit('update:visible', $event)"
    @close="emit('cancel')"
  >
    <template #icon>
      <div
        class="size-9 shrink-0 overflow-hidden rounded-[9px] border border-solid border-[var(--z-card-border)] bg-[var(--z-control)] shadow-[var(--z-shadow-xs)]"
      >
        <img src="/logo.png" alt="" class="block size-full object-cover" />
      </div>
    </template>

    <form id="ztools-account-login-form" class="grid gap-3.5" @submit.prevent="handleSubmit">
      <div class="grid gap-1.5">
        <label :for="usernameId" class="text-[13px] font-medium text-[var(--z-fg-secondary)]">
          用户名
        </label>
        <ZInput
          :id="usernameId"
          v-model.trim="form.username"
          autocomplete="username"
          size="lg"
          placeholder="输入用户名"
          :disabled="loading || linuxDOPending"
        />
      </div>
      <div class="grid gap-1.5">
        <label :for="passwordId" class="text-[13px] font-medium text-[var(--z-fg-secondary)]">
          密码
        </label>
        <ZInput
          :id="passwordId"
          v-model="form.password"
          autocomplete="current-password"
          size="lg"
          type="password"
          placeholder="输入密码"
          :disabled="loading || linuxDOPending"
        />
      </div>
    </form>
    <AliyunCaptcha ref="captchaRef" />

    <ZSeparator label="或使用第三方账号" class="my-4" />

    <div class="grid gap-2">
      <ZButton
        variant="default"
        size="lg"
        class="w-full"
        :loading="githubLoading"
        :disabled="loading || linuxDOPending"
        @click="handleGithubLogin"
      >
        <ZIcon v-if="!githubLoading" name="github" :size="16" />
        <span>{{ githubLoading ? '等待 GitHub 授权...' : '使用 GitHub 登录' }}</span>
      </ZButton>
      <p
        v-if="githubMessage"
        class="m-0 text-[12px] leading-relaxed"
        :class="githubError ? 'text-[var(--z-danger)]' : 'text-[var(--z-fg-secondary)]'"
      >
        {{ githubMessage }}
      </p>
      <ZButton
        v-if="linuxDOEnabled"
        variant="default"
        size="lg"
        class="w-full"
        :loading="linuxDOPending"
        :disabled="loading || githubLoading"
        @click="handleLinuxDOLogin"
      >
        <ZIcon v-if="!linuxDOPending" name="linuxdo" :size="16" />
        <span>{{ linuxDOPending ? '请在浏览器中完成 LINUX DO 授权…' : '使用 LINUX DO 登录' }}</span>
      </ZButton>
      <p
        v-if="linuxDOFailure"
        class="m-0 text-[12px] leading-relaxed text-[var(--z-danger)]"
        role="alert"
      >
        {{ linuxDOFailure }}
      </p>
    </div>

    <template #footer>
      <ZButton variant="default" :disabled="loading || linuxDOPending" @click="handleCancel">
        取消
      </ZButton>
      <ZButton
        variant="solid"
        type="submit"
        form="ztools-account-login-form"
        :loading="loading"
        :disabled="linuxDOPending"
      >
        {{ loading ? '提交中...' : '注册/登录' }}
      </ZButton>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { ONLINE_SYNC_SERVER_URL } from '@/composables/useZToolsAccount'
import { useLinuxDOAuth, type OAuthLoginSession } from '@/composables/useLinuxDOAuth'
import { ZButton, ZIcon, ZInput, ZSeparator } from '@ui'
import { onBeforeUnmount, reactive, ref, useId, watch } from 'vue'
import { BaseDialog } from '../BaseDialog'
import AliyunCaptcha from './AliyunCaptcha.vue'

interface Props {
  visible: boolean
  username?: string
  loading?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  username: '',
  loading: false
})

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (
    e: 'submit',
    value: { username: string; password: string; captchaVerifyParam?: string },
    controls: {
      resolve: () => void
      reject: (error: unknown) => void
    }
  ): void
  (e: 'oauth-login-success', value: OAuthLoginSession, provider: 'GitHub' | 'LINUX DO'): void
  (e: 'cancel'): void
}>()

// Linux 隐藏主窗时会销毁原生模态子窗，登录留在页内才能继续 OAuth 轮询并保留失败重试状态。
const isLinux = window.ztools.isLinux()
const captchaRef = ref<InstanceType<typeof AliyunCaptcha> | null>(null)
const usernameId = useId()
const passwordId = useId()

const githubLoading = ref(false)
const githubMessage = ref('')
const githubError = ref(false)
const {
  enabled: linuxDOEnabled,
  failure: linuxDOFailure,
  pending: linuxDOPending,
  checkAvailability: checkLinuxDOAvailability,
  authorize: authorizeLinuxDO,
  cancel: cancelLinuxDO
} = useLinuxDOAuth()
let githubPollTimer: ReturnType<typeof setTimeout> | null = null
const form = reactive({
  username: '',
  password: ''
})

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      githubLoading.value = false
      clearGithubPollTimer()
      cancelLinuxDO()
      return
    }
    void checkLinuxDOAvailability()
    form.username = props.username || ''
    form.password = ''
    githubMessage.value = ''
    githubError.value = false
  },
  { immediate: true }
)

watch(
  () => props.username,
  (username) => {
    if (props.visible && !form.username) {
      form.username = username || ''
    }
  }
)

/**
 * 提交用户名登录或注册，必要时先完成验证码。
 *
 * @returns 登录请求结束的 Promise。
 */
const handleSubmit = async (): Promise<void> => {
  if (props.loading || linuxDOPending.value) return
  const submit = (captchaVerifyParam?: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      emit(
        'submit',
        {
          username: form.username,
          password: form.password,
          captchaVerifyParam
        },
        { resolve, reject }
      )
    })

  try {
    if (!form.username || !form.password) {
      await submit()
      return
    }

    const execute =
      captchaRef.value?.execute ??
      ((business: (captchaVerifyParam?: string) => Promise<void>) => business())
    await execute(submit)
  } catch {
    // 登录结果由父组件的 toast 展示；这里不重复提示。
  }
}

/**
 * 取消尚未执行的 GitHub 登录轮询。
 *
 * @returns 无返回值。
 */
function clearGithubPollTimer(): void {
  if (!githubPollTimer) return
  clearTimeout(githubPollTimer)
  githubPollTimer = null
}

/**
 * 等待 GitHub 浏览器授权并交回账号会话。
 *
 * @param sessionId GitHub 登录会话 ID。
 * @param deadline 会话到期时间。
 * @returns 本次轮询结束的 Promise。
 */
const pollGithubStatus = async (sessionId: string, deadline: number): Promise<void> => {
  if (!githubLoading.value) return
  if (Date.now() > deadline) {
    githubLoading.value = false
    githubError.value = true
    githubMessage.value = 'GitHub 授权已超时，请重新发起登录'
    return
  }

  try {
    const result = await window.ztools.internal.syncGithubPollStatus({
      serverUrl: ONLINE_SYNC_SERVER_URL,
      sessionId
    })

    if (result.success && result.status === 'success' && result.token && result.username) {
      githubLoading.value = false
      githubMessage.value = ''
      emit(
        'oauth-login-success',
        {
          token: result.token,
          refreshToken: result.refreshToken || '',
          username: result.username,
          isNew: Boolean(result.isNew)
        },
        'GitHub'
      )
      return
    }

    if (!result.success) {
      githubLoading.value = false
      githubError.value = true
      githubMessage.value = result.error || 'GitHub 登录失败'
      return
    }
  } catch (error: any) {
    githubLoading.value = false
    githubError.value = true
    githubMessage.value = error?.message || 'GitHub 登录失败'
    return
  }

  githubPollTimer = setTimeout(() => {
    void pollGithubStatus(sessionId, deadline)
  }, 1500)
}

/**
 * 先隐藏主窗口，再发起 GitHub 登录并轮询授权结果。
 *
 * @returns 浏览器打开并开始轮询后结束的 Promise。
 */
const handleGithubLogin = async (): Promise<void> => {
  if (props.loading || githubLoading.value || linuxDOPending.value) return
  cancelLinuxDO()
  clearGithubPollTimer()
  githubLoading.value = true
  githubError.value = false
  githubMessage.value = '正在打开浏览器，请在 GitHub 完成授权'

  try {
    // 直接把前台交给浏览器，避免恢复之前的应用抢走焦点。
    await window.ztools.hideMainWindow(false)
    if (!githubLoading.value) return
    const session = await window.ztools.internal.syncGithubInitSession({
      serverUrl: ONLINE_SYNC_SERVER_URL
    })
    if (!githubLoading.value) return
    if (!session.success || !session.sessionId) {
      throw new Error(session.error || '初始化 GitHub 登录失败')
    }

    const opened = await window.ztools.internal.syncGithubOpenBrowser({
      serverUrl: ONLINE_SYNC_SERVER_URL,
      sessionId: session.sessionId
    })
    if (!opened.success) {
      throw new Error(opened.error || '打开 GitHub 登录页面失败')
    }

    githubMessage.value = '等待 GitHub 授权完成...'
    const expiresInMs = Math.max(30, Number(session.expiresIn || 300)) * 1000
    void pollGithubStatus(session.sessionId, Date.now() + expiresInMs)
  } catch (error: any) {
    // 未能打开授权页时，让用户回到登录框查看错误并重试。
    if (!githubLoading.value) return
    githubLoading.value = false
    githubError.value = true
    githubMessage.value = error?.message || 'GitHub 登录失败'
    window.ztools.showMainWindow()
  }
}

/**
 * 打开 LINUX DO 授权，成功后交给宿主保存账号会话。
 *
 * @returns 授权结束的 Promise。
 */
async function handleLinuxDOLogin(): Promise<void> {
  if (props.loading || githubLoading.value || linuxDOPending.value) return
  githubMessage.value = ''
  const result = await authorizeLinuxDO()
  if (props.visible && result?.status === 'success') {
    emit('oauth-login-success', result.session, 'LINUX DO')
  }
}

/**
 * 关闭登录窗口并停止等待第三方授权。
 *
 * @returns 无返回值。
 */
const handleCancel = (): void => {
  githubLoading.value = false
  clearGithubPollTimer()
  cancelLinuxDO()
  emit('cancel')
  emit('update:visible', false)
}

onBeforeUnmount(() => {
  clearGithubPollTimer()
})
</script>
