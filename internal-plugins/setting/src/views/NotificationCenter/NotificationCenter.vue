<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import {
  ZBadge,
  ZButton,
  ZCard,
  ZEmpty,
  ZIcon,
  ZPageShell,
  ZSpinner,
  ZTabs,
  type ZTabItem
} from '@ui'
import { AlertCircle, Bell } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { DetailPanel, useToast } from '@/components'
import { jumpFunctionPluginMarketSetting } from '@/views/PluginMarketSetting/PluginMarketSetting'
import { useEscapeHandler, useNotificationCenter, type NotificationItem } from '@/composables'

const router = useRouter()
const { warning, error: showError } = useToast()
const selectedAnnouncement = ref<NotificationItem | null>(null)
const {
  items,
  unreadCount,
  hasMore,
  loading,
  loadingMore,
  error,
  activeFilter,
  loadNotifications,
  loadMoreNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  archiveNotification
} = useNotificationCenter()

onMounted(() => {
  void loadNotifications(activeFilter.value)
})

/**
 * 在公告详情打开时响应 Esc 并返回消息列表。
 *
 * @param _event 窗口键盘事件。
 * @returns 已关闭公告详情并消费事件时返回 true。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  // 仅在公告详情开启时消费 ESC，交回更低优先级处理器处理其余场景。
  if (!selectedAnnouncement.value) return false
  closeAnnouncement()
  return true
}

// 注册于统一 ESC 栈，低于弹窗（300）且高于通用 DetailPanel（50）。
useEscapeHandler(handleEscape, {
  enabled: () => Boolean(selectedAnnouncement.value),
  priority: 100
})

/**
 * 切换全部或未读消息列表。
 * @param filter 目标筛选条件。
 * @returns 无返回值。
 */
function changeFilter(filter: 'all' | 'unread'): void {
  if (activeFilter.value === filter && items.value.length > 0) return
  void loadNotifications(filter)
}

const filterTabItems = computed<ZTabItem[]>(() => [
  { value: 'all', label: '全部' },
  {
    value: 'unread',
    label: '未读',
    badge: unreadCount.value > 0 ? (unreadCount.value > 99 ? '99+' : unreadCount.value) : undefined
  }
])

/**
 * 响应分段标签切换并触发对应筛选加载。
 * @param value 选中的筛选标签值。
 * @returns 无返回值。
 */
function handleFilterTabChange(value: string): void {
  // 统一收敛到合法的筛选枚举值。
  changeFilter(value === 'unread' ? 'unread' : 'all')
}

/**
 * 处理消息点击并执行对应的内部或外部跳转。
 * @param item 被点击的消息。
 * @returns 跳转处理完成后的 Promise。
 */
async function openNotification(item: NotificationItem): Promise<void> {
  if (!(await markNotificationRead(item))) return
  if (item.type === 'comment_reply') {
    const pluginName = stringPayload(item, 'pluginName')
    const commentId = numberPayload(item, 'commentId')
    if (!pluginName) {
      warning('该回复缺少插件信息')
      return
    }
    jumpFunctionPluginMarketSetting({
      type: 'detail',
      payload: pluginName,
      tab: 'comments',
      commentId
    })
    return
  }

  if (item.type === 'system_announcement' || item.type === 'plugin_review_result') {
    selectedAnnouncement.value = item
    return
  }

  await executeNotificationAction(item)
}

/**
 * 执行公告或兼容消息中配置的跳转动作。
 * @param item 包含跳转参数的消息。
 * @returns 跳转处理完成后的 Promise。
 */
async function executeNotificationAction(item: NotificationItem): Promise<void> {
  const actionType = stringPayload(item, 'actionType')
  const actionValue = stringPayload(item, 'actionValue')
  if (!actionType || actionType === 'none' || !actionValue) return
  if (actionType === 'plugin') {
    jumpFunctionPluginMarketSetting({ type: 'detail', payload: actionValue })
    return
  }
  if (actionType === 'internal') {
    if (!actionValue.startsWith('/')) {
      warning('公告跳转地址无效')
      return
    }
    await router.replace(actionValue)
    return
  }
  if (actionType === 'external') {
    if (!actionValue.startsWith('https://')) {
      warning('公告外部地址无效')
      return
    }
    window.ztools.shellOpenExternal(actionValue)
  }
}

/**
 * 关闭系统公告详情并返回消息列表。
 * @returns 无返回值。
 */
function closeAnnouncement(): void {
  selectedAnnouncement.value = null
}

/**
 * 执行当前系统公告配置的后续操作。
 * @returns 跳转处理完成后的 Promise。
 */
async function openAnnouncementAction(): Promise<void> {
  if (!selectedAnnouncement.value) return
  await executeNotificationAction(selectedAnnouncement.value)
}

/**
 * 根据公告跳转类型生成清晰的按钮文案。
 * @param item 系统公告消息。
 * @returns 操作按钮文案；没有有效操作时返回空字符串。
 */
function announcementActionLabel(item: NotificationItem): string {
  const actionType = stringPayload(item, 'actionType')
  const actionValue = stringPayload(item, 'actionValue')
  if (!actionValue) return ''
  if (actionType === 'plugin') return '查看插件'
  if (actionType === 'internal') return '前往查看'
  if (actionType === 'external') return '打开链接'
  return ''
}

/**
 * 归档一条消息并阻止触发消息主体跳转。
 * @param item 需要归档的消息。
 * @returns 归档完成后的 Promise。
 */
async function archive(item: NotificationItem): Promise<void> {
  if (!(await archiveNotification(item))) {
    showError(error.value || '归档消息失败')
  }
}

/**
 * 将当前账号消息全部标记为已读。
 * @returns 操作完成后的 Promise。
 */
async function markAllRead(): Promise<void> {
  if (!(await markAllNotificationsRead())) {
    showError(error.value || '全部标记已读失败')
  }
}

/**
 * 读取字符串类型的消息业务参数。
 * @param item 消息对象。
 * @param key 参数名。
 * @returns 字符串参数；不存在时返回空字符串。
 */
function stringPayload(item: NotificationItem, key: string): string {
  const value = item.payload?.[key]
  return typeof value === 'string' ? value : ''
}

/**
 * 读取数字类型的消息业务参数。
 * @param item 消息对象。
 * @param key 参数名。
 * @returns 数字参数；不存在时返回 0。
 */
function numberPayload(item: NotificationItem, key: string): number {
  return Number(item.payload?.[key] || 0)
}

/**
 * 格式化消息产生时间。
 * @param value 毫秒时间戳。
 * @returns 本地化时间文本。
 */
function formatTime(value: number): string {
  if (!value) return ''
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/**
 * 格式化公告详情中的完整时间。
 * @param value 毫秒时间戳。
 * @returns 包含年份的本地化时间文本。
 */
function formatDetailTime(value: number): string {
  if (!value) return ''
  return new Date(value).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}
</script>

<template>
  <div class="relative h-full overflow-hidden bg-[var(--bg-color)] text-[var(--z-fg)]">
    <Transition name="list-slide">
      <ZPageShell
        v-show="!selectedAnnouncement"
        title="消息中心"
        description="查看系统公告、插件审核通知与评论回复"
        class="absolute inset-0"
      >
        <template #actions>
          <ZTabs
            :model-value="activeFilter"
            :items="filterTabItems"
            size="sm"
            aria-label="消息筛选"
            @update:model-value="handleFilterTabChange"
          />
          <ZButton v-if="unreadCount > 0" size="sm" @click="markAllRead">
            <ZIcon name="check" :size="14" />
            <span>全部已读</span>
          </ZButton>
        </template>

        <div
          v-if="loading"
          class="flex min-h-[300px] flex-1 flex-col items-center justify-center py-12"
        >
          <ZSpinner size="md" label="正在加载消息..." class="flex-col gap-3" />
        </div>

        <ZEmpty
          v-else-if="error && items.length === 0"
          :icon="AlertCircle"
          :title="error"
          class="min-h-[300px] flex-1 text-[var(--z-danger)]"
        >
          <ZButton size="sm" @click="loadNotifications(activeFilter)">重试</ZButton>
        </ZEmpty>

        <ZEmpty
          v-else-if="items.length === 0"
          :icon="Bell"
          :title="activeFilter === 'unread' ? '没有未读消息' : '暂时没有消息'"
          :description="
            activeFilter === 'unread'
              ? '所有消息都已阅读完毕'
              : '收到系统公告、审核结果或评论回复时会显示在此处'
          "
          class="min-h-[300px] flex-1"
        />

        <div v-else class="flex flex-col gap-2">
          <ZCard
            v-for="item in items"
            :key="item.id"
            padding="none"
            clickable
            class="group flex items-start gap-3 px-4 py-3.5 outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
            tabindex="0"
            @click="openNotification(item)"
            @keydown.enter="openNotification(item)"
          >
            <div
              class="flex size-9 shrink-0 items-center justify-center rounded-[8px]"
              :class="
                item.level === 'warning' || item.level === 'important'
                  ? 'bg-[var(--z-warning-soft)] text-[var(--z-warning)]'
                  : 'bg-[var(--primary-light-bg)] text-[var(--z-accent)]'
              "
            >
              <ZIcon :name="item.type === 'comment_reply' ? 'message' : 'info'" :size="17" />
            </div>

            <div class="min-w-0 flex-1">
              <div class="flex items-baseline justify-between gap-3">
                <strong
                  class="text-[13.5px] leading-snug text-[var(--z-fg)] [overflow-wrap:anywhere]"
                  :class="!item.read ? 'font-semibold' : 'font-medium'"
                >
                  {{ item.title }}
                </strong>
                <time class="shrink-0 font-mono text-[11px] tabular-nums text-[var(--z-fg-muted)]">
                  {{ formatTime(item.createdAt) }}
                </time>
              </div>
              <p
                class="mt-1 mb-0 line-clamp-2 text-[12.5px] leading-[1.55] text-[var(--z-fg-secondary)]"
              >
                {{ item.content }}
              </p>
            </div>

            <div class="flex shrink-0 items-center gap-1.5 self-center">
              <span
                v-if="!item.read"
                class="size-2 rounded-full bg-[var(--z-accent)]"
                aria-label="未读"
              />
              <ZTooltip content="归档">
                <ZButton
                  variant="icon"
                  type="button"
                  aria-label="归档"
                  class="opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-visible:opacity-100 hover:enabled:bg-[var(--z-danger-soft)] hover:enabled:text-[var(--z-danger)]"
                  @click.stop="archive(item)"
                >
                  <ZIcon name="trash" :size="15" />
                </ZButton>
              </ZTooltip>
            </div>
          </ZCard>

          <ZButton
            v-if="hasMore"
            size="sm"
            class="mt-2 self-center"
            :loading="loadingMore"
            :disabled="loadingMore"
            @click="loadMoreNotifications"
          >
            {{ loadingMore ? '加载中...' : '加载更多' }}
          </ZButton>
        </div>
      </ZPageShell>
    </Transition>

    <Transition name="slide">
      <DetailPanel
        v-if="selectedAnnouncement"
        :title="selectedAnnouncement.type === 'plugin_review_result' ? '插件审核消息' : '系统公告'"
        @back="closeAnnouncement"
      >
        <article class="mx-auto w-full max-w-[760px] px-5 py-4">
          <ZCard :hoverable="false" padding="lg" class="flex flex-col gap-4 p-5">
            <header
              class="flex items-start gap-4 border-b border-solid border-[var(--z-divider)] pb-5"
            >
              <div
                class="flex size-11 shrink-0 items-center justify-center rounded-[10px]"
                :class="
                  selectedAnnouncement.level === 'warning' ||
                  selectedAnnouncement.level === 'important'
                    ? 'bg-[var(--z-warning-soft)] text-[var(--z-warning)]'
                    : 'bg-[var(--primary-light-bg)] text-[var(--z-accent)]'
                "
              >
                <ZIcon name="info" :size="20" />
              </div>
              <div class="min-w-0 flex-1">
                <ZBadge
                  :tone="
                    selectedAnnouncement.level === 'warning' ||
                    selectedAnnouncement.level === 'important'
                      ? 'warning'
                      : 'accent'
                  "
                >
                  {{
                    selectedAnnouncement.type === 'plugin_review_result'
                      ? '插件审核结果'
                      : selectedAnnouncement.level === 'important'
                        ? '重要公告'
                        : '系统公告'
                  }}
                </ZBadge>
                <h2
                  class="mt-2 mb-1.5 text-[18px] leading-snug font-semibold text-[var(--z-fg)] [overflow-wrap:anywhere]"
                >
                  {{ selectedAnnouncement.title }}
                </h2>
                <time class="font-mono text-[12px] tabular-nums text-[var(--z-fg-secondary)]">
                  {{ formatDetailTime(selectedAnnouncement.createdAt) }}
                </time>
              </div>
            </header>

            <div
              class="text-[13.5px] leading-[1.85] whitespace-pre-wrap text-[var(--z-fg)] select-text [overflow-wrap:anywhere]"
            >
              {{ selectedAnnouncement.content }}
            </div>

            <footer v-if="announcementActionLabel(selectedAnnouncement)" class="pt-1">
              <ZButton variant="solid" @click="openAnnouncementAction">
                <ZIcon name="play" :size="14" />
                <span>{{ announcementActionLabel(selectedAnnouncement) }}</span>
              </ZButton>
            </footer>
          </ZCard>
        </article>
      </DetailPanel>
    </Transition>
  </div>
</template>

<style scoped>
.list-slide-enter-active {
  transition:
    transform 0.2s ease-out,
    opacity 0.15s ease;
}

.list-slide-leave-active {
  transition:
    transform 0.2s ease-in,
    opacity 0.15s ease;
}

.list-slide-enter-from,
.list-slide-leave-to {
  transform: translateX(-100%);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .list-slide-enter-active,
  .list-slide-leave-active {
    transition: none;
  }
}
</style>
