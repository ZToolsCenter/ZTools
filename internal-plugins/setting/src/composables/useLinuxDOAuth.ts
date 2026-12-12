import type { LinuxDOAuthorization } from '@shared/linuxDOAuth'
import { onBeforeUnmount, ref } from 'vue'

export interface OAuthLoginSession {
  token: string
  refreshToken: string
  username: string
  isNew: boolean
}

type LinuxDOCompletion =
  | { status: 'success'; session: OAuthLoginSession }
  | { status: 'authorized'; authorization: LinuxDOAuthorization; linuxDoUsername: string }

/**
 * 管理 LINUX DO 授权过程，让登录对话框与个人中心共用轮询状态。
 * @returns 服务可用性、授权状态和操作。
 */
export function useLinuxDOAuth() {
  const enabled = ref(false)
  const pending = ref(false)
  const failure = ref('')
  let attempt = 0

  /**
   * 检查官方 Server 是否已配置 LINUX DO。
   * @returns 查询结束的 Promise。
   */
  async function checkAvailability(): Promise<void> {
    try {
      enabled.value =
        (await window.ztools.internal.syncLinuxDOAuth({ action: 'available' })).enabled === true
    } catch {
      enabled.value = false
    }
  }

  /**
   * 停止当前轮询并忽略已经发出的请求结果。
   * @returns 无返回值。
   */
  function cancel(): void {
    attempt += 1
    pending.value = false
    failure.value = ''
  }

  /**
   * 登录时先隐藏主窗口，再打开系统浏览器授权。绑定时保留个人中心。
   * @param bindFor 绑定时的 ZTools 账号，省略时使用登录流程。
   * @returns 授权结果，取消或失败时返回 null。
   */
  async function authorize(bindFor?: string): Promise<LinuxDOCompletion | null> {
    const current = ++attempt
    pending.value = true
    failure.value = ''
    const fallback = 'LINUX DO 授权失败，请重试'
    let openingLogin = !bindFor
    try {
      // 登录和绑定共用启动接口，只有登录需要在请求前让出前台。
      if (openingLogin) {
        await window.ztools.hideMainWindow(false)
        if (current !== attempt) return null
      }
      const started = await window.ztools.internal.syncLinuxDOAuth({ action: 'start', bindFor })
      if (current !== attempt) return null
      if (!started.success || !started.sessionId || !started.pollToken) {
        throw new Error(started.error || fallback)
      }
      openingLogin = false

      // 等服务器接受授权后才交回桌面端，关闭页面时抛弃旧会话的异步结果。
      const authorization = { sessionId: started.sessionId, pollToken: started.pollToken }
      const deadline = Date.now() + (started.expiresIn ?? 300) * 1000
      while (current === attempt && Date.now() < deadline) {
        const response = await window.ztools.internal.syncLinuxDOAuth({
          action: 'status',
          ...authorization
        })
        if (current !== attempt) return null
        if (!response.success || response.status === 'error')
          throw new Error(response.error || fallback)
        if (response.status === 'authorized' && bindFor && response.linuxDoUsername) {
          return { status: 'authorized', authorization, linuxDoUsername: response.linuxDoUsername }
        }
        if (
          response.status === 'success' &&
          !bindFor &&
          response.token &&
          response.refreshToken &&
          response.username
        ) {
          return {
            status: 'success',
            session: {
              token: response.token,
              refreshToken: response.refreshToken,
              username: response.username,
              isNew: Boolean(response.isNew)
            }
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
      if (current === attempt) failure.value = 'LINUX DO 授权已超时，请重试'
    } catch (error) {
      if (current === attempt) {
        failure.value = error instanceof Error ? error.message : fallback
        // 启动失败时显示错误，浏览器已打开后的轮询失败不抢焦点。
        if (openingLogin) window.ztools.showMainWindow()
      }
    } finally {
      if (current === attempt) pending.value = false
    }
    return null
  }

  onBeforeUnmount(cancel)
  return { enabled, pending, failure, checkAvailability, authorize, cancel }
}
