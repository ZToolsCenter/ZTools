<script setup lang="ts">
import defaultAvatar from '@/assets/image/default.png'
import { AccountLoginDialog, useToast } from '@/components'
import type { OAuthLoginSession } from '@/composables/useLinuxDOAuth'
import {
  ACCOUNT_CHANGED_EVENT,
  loginZToolsAccount,
  notifyAccountChanged,
  promptDefaultDataImportAfterLogin
} from '@/composables/useZToolsAccount'
import type { MenuRouterItemType } from '@/router'
import { computed, onBeforeUnmount, onMounted, ref, type ObjectDirective } from 'vue'
import { useEventListener } from '@vueuse/core'
import { vImgFade, ZButton, ZIcon, ZTooltip } from '@ui'
import { useAccountProfile, useNotificationCenter } from '@/composables'
import { useRoute, useRouter } from 'vue-router'

const router = useRouter()
const route = useRoute()
const { success, error, warning, confirm } = useToast()
const { unreadCount, unreadLabel } = useNotificationCenter()
const { state: accountProfile, refresh: refreshAccountProfile } = useAccountProfile()

const menuRoutes = ref<MenuRouterItemType[]>([])
const loginVisible = ref(false)
const loggingIn = ref(false)
const loginUsername = ref('')
let stopSyncStatusListener: (() => void) | null = null

const MENU_GROUP_DEFINITIONS = [
  { key: 'common', title: '常用' },
  { key: 'extensions', title: '扩展与 AI' },
  { key: 'system', title: '系统与数据' }
] as const

type MenuGroupKey = (typeof MENU_GROUP_DEFINITIONS)[number]['key']

interface MenuGroupSection {
  key: MenuGroupKey
  title: string
  items: MenuRouterItemType[]
}

/**
 * 按菜单元信息将一级路由归类到侧边栏轻分组。
 *
 * @param routes 已加载的一级菜单路由列表。
 * @returns 按固定展示顺序排列且非空的菜单分组列表。
 */
function buildMenuGroups(routes: MenuRouterItemType[]): MenuGroupSection[] {
  // 按预定义分组桶收集路由，未显式声明分组的入口归入系统区。
  const buckets = new Map<MenuGroupKey, MenuRouterItemType[]>(
    MENU_GROUP_DEFINITIONS.map((group) => [group.key, []])
  )

  for (const item of routes) {
    const groupKey = item.meta?.menu?.group ?? 'system'
    const bucket = buckets.get(groupKey) ?? buckets.get('system')
    bucket?.push(item)
  }

  // 过滤空分组，保证侧边栏不会出现无子项的孤立眉标。
  return MENU_GROUP_DEFINITIONS.map((group) => ({
    key: group.key,
    title: group.title,
    items: buckets.get(group.key) ?? []
  })).filter((section) => section.items.length > 0)
}

const groupedMenuRoutes = computed(() => buildMenuGroups(menuRoutes.value))

const loggedIn = computed(() => accountProfile.loggedIn)
const avatar = computed(() => accountProfile.avatarUrl || defaultAvatar)
const displayName = computed(() => accountProfile.nickname || accountProfile.uid || 'ZTools 用户')

const pressedRipples = new Map<number, HTMLSpanElement>()

/**
 * 让指定指针的波纹淡出，允许下一次按压立即创建新的波纹。
 * @param pointerId 本次按压的指针编号
 * @returns 无返回值
 */
function releaseRipple(pointerId: number): void {
  const ripple = pressedRipples.get(pointerId)
  if (!ripple) return

  // 外层淡出时，内部圆形仍可继续扩散，快速点击也能看到反馈。
  pressedRipples.delete(pointerId)
  const fade = ripple.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' })
  fade.onfinish = () => ripple.remove()
}

/**
 * 在菜单项的按压位置创建一个能扩散到最远角的圆形波纹。
 * @param event 菜单项收到的指针按下事件
 * @returns 无返回值
 */
function startRipple(event: PointerEvent): void {
  // 辅助按键和系统减少动态效果模式均沿用菜单原有的静态反馈。
  if (event.button !== 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const item = event.currentTarget as HTMLElement
  const rect = item.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y))

  // 每次按压单独裁剪，连续点击不会中断上一圈的退场动画。
  releaseRipple(event.pointerId)
  const ripple = document.createElement('span')
  ripple.className = 'menu-ripple'
  ripple.setAttribute('aria-hidden', 'true')
  ripple.style.setProperty('--ripple-left', `${x - radius}px`)
  ripple.style.setProperty('--ripple-top', `${y - radius}px`)
  ripple.style.setProperty('--ripple-size', `${radius * 2}px`)
  item.append(ripple)
  pressedRipples.set(event.pointerId, ripple)
}

const vRipple: ObjectDirective<HTMLElement> = {
  /**
   * 在菜单项挂载时启用按压反馈。
   * @param item 当前菜单项
   * @returns 无返回值
   */
  mounted(item) {
    item.addEventListener('pointerdown', startRipple)
  },
  /**
   * 在菜单项卸载时解除按压监听。
   * @param item 即将卸载的菜单项
   * @returns 无返回值
   */
  beforeUnmount(item) {
    item.removeEventListener('pointerdown', startRipple)
  }
}

// 在窗口捕获释放事件，移出菜单松手也能淡出，并保留浏览器原有的点击目标。
useEventListener(
  window,
  ['pointerup', 'pointercancel'],
  (event) => releaseRipple(event.pointerId),
  {
    capture: true
  }
)
useEventListener(window, 'blur', () => {
  for (const pointerId of pressedRipples.keys()) releaseRipple(pointerId)
})

/**
 * 切换右侧设置页面。
 *
 * @param item 要切换到的菜单路由项。
 * @returns 无返回值。
 */
const setActiveMenu = (item: MenuRouterItemType): void => {
  // 菜单导航直接替换右侧路由内容。
  void router.replace({ name: item.name })
}

/**
 * 从 Vue Router 收集一级菜单路由。
 *
 * @returns 无返回值。
 */
const autoLoadRouter = (): void => {
  menuRoutes.value = router
    .getRoutes()
    .filter((item) => item.meta)
    .filter((item) => item.path.split('/').length <= 2)
    .filter((item) => item.meta.menu) as MenuRouterItemType[]
}

onMounted(() => {
  autoLoadRouter()
  void loadAccount(false)
  window.addEventListener(ACCOUNT_CHANGED_EVENT, handleAccountChanged)
  stopSyncStatusListener =
    window.ztools.internal.onSyncStatusChanged?.((payload = {}) => {
      if (payload.credentialsInvalidated || payload.accountCredentialsInvalidated) {
        void loadAccount(true)
      }
    }) || null
})

onBeforeUnmount(() => {
  window.removeEventListener(ACCOUNT_CHANGED_EVENT, handleAccountChanged)
  stopSyncStatusListener?.()
  stopSyncStatusListener = null
})

/**
 * 响应账号会话或资料变化并强制刷新共享状态。
 *
 * @returns 无返回值。
 */
function handleAccountChanged(): void {
  void loadAccount(true)
}

/**
 * 刷新共享账号资料，并在登录态失效时退出个人中心。
 *
 * @param force 是否废弃正在执行的刷新并重新请求服务端。
 * @returns 刷新完成后结束的 Promise。
 */
async function loadAccount(force: boolean = false): Promise<void> {
  await refreshAccountProfile({ force })
  loginUsername.value = accountProfile.uid
  if (!accountProfile.loggedIn && route.name === 'Account') {
    await router.replace({ name: 'GeneralSetting' })
  }
}

/**
 * 根据当前登录状态打开个人中心路由或登录对话框。
 *
 * @returns 无返回值。
 */
function openAccount(): void {
  if (loggedIn.value) {
    void router.replace({ name: 'Account' })
  } else {
    loginVisible.value = true
  }
}

/**
 * 打开设置插件内的消息中心。
 *
 * @returns 无返回值。
 */
function openNotifications(): void {
  void router.replace({ name: 'Notifications' })
}

/**
 * 提交账号密码登录并同步本机数据。
 *
 * @param payload 登录凭证与验证码参数。
 * @param controls 可选弹窗回调控制器。
 * @returns 登录流程结束后的 Promise。
 */
async function submitLogin(
  payload: { username: string; password: string; captchaVerifyParam?: string },
  controls?: { resolve: () => void; reject: (error: unknown) => void }
): Promise<void> {
  if (!payload.username || !payload.password) {
    warning('请填写用户名和密码')
    controls?.reject(new Error('请填写用户名和密码'))
    return
  }
  loggingIn.value = true
  try {
    const result = await loginZToolsAccount(payload)
    controls?.resolve()
    loginVisible.value = false
    loginUsername.value = payload.username
    success(result.isNew ? '账号创建成功' : '登录成功')
    await promptDefaultDataImportAfterLogin({ confirm, success, error })
    await loadAccount()
  } catch (err: any) {
    controls?.reject(err)
    error(err?.message || '登录失败')
  } finally {
    loggingIn.value = false
  }
}

/**
 * 把第三方登录结果保存为本机的官方账号会话。
 *
 * @param data Server 签发的 ZTools 会话。
 * @param provider 用于提示的授权服务名称。
 * @returns 会话保存与账号资料刷新完成后的 Promise。
 */
async function handleOAuthLoginSuccess(
  data: OAuthLoginSession,
  provider: 'GitHub' | 'LINUX DO'
): Promise<void> {
  loggingIn.value = true
  try {
    const saved = await window.ztools.internal.accountSaveSession({
      token: data.token,
      refreshToken: data.refreshToken,
      username: data.username
    })
    if (!saved.success) throw new Error(saved.error || '保存官方账号失败')

    loginVisible.value = false
    loginUsername.value = data.username
    success(`${provider} 登录成功！欢迎${data.isNew ? '注册' : '回来'}，${data.username}`)
    notifyAccountChanged()
    await promptDefaultDataImportAfterLogin({ confirm, success, error })
    await loadAccount()
  } catch (err: any) {
    console.error(`[${provider} Login] 保存配置失败:`, err)
    error(err?.message || `${provider} 登录失败`)
  } finally {
    loggingIn.value = false
  }
}
</script>

<template>
  <!-- 左侧菜单 -->
  <nav class="settings-sidebar" aria-label="设置导航">
    <div class="menu-list">
      <div
        v-for="(group, groupIndex) in groupedMenuRoutes"
        :key="group.key"
        class="menu-group"
        :class="{ 'is-first': groupIndex === 0 }"
      >
        <div class="menu-group-title">{{ group.title }}</div>
        <div class="menu-group-items">
          <ZButton
            v-for="menuRoute in group.items"
            :key="menuRoute.name"
            v-ripple
            variant="ghost"
            class="menu-item h-[31px] w-full justify-start gap-[10px] rounded-[7px] px-[10px] py-0 font-normal text-[var(--z-fg)] active:enabled:scale-100"
            :class="{ active: route.name === menuRoute.name }"
            :aria-current="route.name === menuRoute.name ? 'page' : undefined"
            @click="setActiveMenu(menuRoute)"
          >
            <ZIcon
              :name="menuRoute.meta?.menu?.icon ?? ''"
              class="menu-icon"
              :size="16"
              :stroke-width="1.85"
            />
            <span class="menu-label">{{ menuRoute.meta?.menu?.label ?? '' }}</span>
          </ZButton>
        </div>
      </div>
    </div>

    <div class="sidebar-footer-section">
      <div
        class="sidebar-footer"
        :class="{ active: route.name === 'Account' || route.name === 'Notifications' }"
      >
        <ZButton
          variant="ghost"
          class="account-dock grid h-auto min-w-0 flex-1 shrink justify-start gap-[7px] rounded-[7px] border-0 p-1 text-left font-normal whitespace-normal text-[var(--z-fg)] hover:enabled:bg-transparent active:enabled:scale-100 active:enabled:bg-transparent"
          :class="{ active: route.name === 'Account' }"
          @click="openAccount"
        >
          <img v-if="loggedIn" v-img-fade class="account-avatar" :src="avatar" alt="" />
          <div v-else class="account-avatar account-placeholder">
            <ZIcon name="cloud" :size="14" :stroke-width="1.85" />
          </div>
          <div class="account-info">
            <strong>{{ loggedIn ? displayName : '注册/登录 ZTools' }}</strong>
            <span>{{ loggedIn ? '查看个人中心' : '同步数据与评论互动' }}</span>
          </div>
        </ZButton>
        <ZTooltip content="消息中心">
          <ZButton
            variant="ghost"
            class="notification-dock h-[30px] w-[28px] rounded-[7px] border-0 p-0 active:enabled:scale-100"
            :class="{ active: route.name === 'Notifications' }"
            aria-label="消息中心"
            @click="openNotifications"
          >
            <ZIcon name="bell" :size="15" :stroke-width="1.85" />
            <span v-if="unreadCount > 0" class="notification-badge">{{ unreadLabel }}</span>
          </ZButton>
        </ZTooltip>
      </div>
    </div>

    <AccountLoginDialog
      v-model:visible="loginVisible"
      :username="loginUsername"
      :loading="loggingIn"
      @submit="submitLogin"
      @oauth-login-success="handleOAuthLoginSuccess"
    />
  </nav>
</template>

<style scoped>
/* 左侧菜单 */
.settings-sidebar {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 200px;
  height: 100%;
  padding-right: 1px;
  min-height: 0;
  user-select: none;
}

.settings-sidebar::after {
  content: '';
  position: absolute;
  top: 16px;
  right: 0;
  bottom: 16px;
  width: 1px;
  background: linear-gradient(transparent, var(--z-divider) 12% 88%, transparent);
  pointer-events: none;
}

.menu-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 4px 10px 8px;
}

/* 侧栏滚动条默认透明，仅在指针悬停列表时显现，避免紧贴右侧分割线出现永久双竖线。 */
.menu-list::-webkit-scrollbar-thumb {
  background-color: transparent !important;
}

.menu-list:hover::-webkit-scrollbar-thumb {
  background-color: rgba(0, 0, 0, 0.16) !important;
}

.menu-list:hover::-webkit-scrollbar-thumb:hover {
  background-color: rgba(0, 0, 0, 0.28) !important;
}

.menu-list:hover::-webkit-scrollbar-thumb:active {
  background-color: rgba(0, 0, 0, 0.4) !important;
}

@media (prefers-color-scheme: dark) {
  .menu-list:hover::-webkit-scrollbar-thumb {
    background-color: rgba(255, 255, 255, 0.18) !important;
  }

  .menu-list:hover::-webkit-scrollbar-thumb:hover {
    background-color: rgba(255, 255, 255, 0.32) !important;
  }

  .menu-list:hover::-webkit-scrollbar-thumb:active {
    background-color: rgba(255, 255, 255, 0.46) !important;
  }
}

.menu-group {
  display: flex;
  flex-direction: column;
}

.menu-group-title {
  padding: 10px 10px 4px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.3;
  letter-spacing: 0.03em;
  color: color-mix(in srgb, var(--z-fg-secondary) 75%, transparent);
}

.menu-group.is-first .menu-group-title {
  padding-top: 4px;
}

.menu-group-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.menu-item {
  position: relative;
  isolation: isolate;
  width: 100%;
  height: 31px;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 0 10px;
  gap: 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--z-fg);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 1;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    box-shadow 150ms ease,
    color 150ms ease;
}

.menu-item:focus-visible {
  outline: none;
  border-color: var(--z-accent-border);
  box-shadow: 0 0 0 2px var(--z-accent-ring);
}

.menu-icon {
  flex-shrink: 0;
  color: var(--z-fg-secondary);
  transition: color 150ms ease;
}

.menu-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 指令创建的装饰层位于菜单背景和内容之间，沿用菜单项圆角。 */
.menu-item :deep(.menu-ripple) {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  border-radius: inherit;
  pointer-events: none;
}

.menu-item :deep(.menu-ripple)::before {
  content: '';
  position: absolute;
  left: var(--ripple-left);
  top: var(--ripple-top);
  width: var(--ripple-size);
  height: var(--ripple-size);
  border-radius: 50%;
  background: currentColor;
  opacity: 0.08;
  animation: menu-ripple-expand 420ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes menu-ripple-expand {
  from {
    transform: scale(0);
  }
  to {
    transform: scale(1);
  }
}

.menu-item:hover:not(.active) {
  background: var(--z-control-hover);
}

.menu-item:hover:not(.active) .menu-icon {
  color: var(--z-fg);
}

/* 激活项统一使用与主页一致的无描边柔光选中填充与左侧主题色细指示条。 */
.menu-item.active {
  background: var(--z-selection-bg);
  color: var(--z-fg);
  font-weight: 500;
}

.menu-item.active .menu-icon {
  color: var(--z-accent);
}

.menu-item.active::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 14px;
  border-radius: 9999px;
  background: var(--z-accent);
  pointer-events: none;
}

/* 底部账号与消息停靠区 */
.sidebar-footer-section {
  padding: 6px;
  border-top: 1px solid var(--z-divider);
}

.sidebar-footer {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid transparent;
  border-radius: 9px;
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    box-shadow 150ms ease;
}

.sidebar-footer:not(.active):hover {
  background: var(--z-surface-hover);
}

.sidebar-footer.active {
  background: var(--z-selection-bg);
}

.account-dock {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--z-fg);
  cursor: pointer;
  padding: 4px;
  text-align: left;
  transition: background-color 150ms ease;
}

.account-dock:focus-visible,
.notification-dock:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--z-accent-ring);
}

.account-avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid var(--z-control-border);
  background: var(--z-control);
}

.account-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--z-fg-secondary);
}

.account-info {
  min-width: 0;
  display: grid;
  gap: 1px;
}

.account-info strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: -0.01em;
  line-height: 1.3;
  color: var(--z-fg);
}

.account-info span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--z-fg-secondary);
  font-size: 11px;
  line-height: 1.3;
}

.notification-dock {
  position: relative;
  flex: none;
  width: 28px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--z-fg-secondary);
  cursor: pointer;
  transition:
    background-color 150ms ease,
    color 150ms ease;
}

.notification-dock:hover {
  background: var(--z-control-hover);
  color: var(--z-fg);
}

.notification-dock.active {
  background: var(--z-selection-bg);
  color: var(--z-accent);
}

.notification-badge {
  position: absolute;
  top: 2px;
  right: 1px;
  min-width: 15px;
  height: 15px;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1.5px solid var(--z-surface);
  border-radius: 9999px;
  background: var(--z-danger);
  color: #ffffff;
  padding: 0 3px;
  font-size: 8.5px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
}

@media (prefers-reduced-motion: reduce) {
  .menu-item,
  .menu-icon,
  .sidebar-footer,
  .account-dock,
  .notification-dock {
    transition: none;
  }
}
</style>
