<script setup lang="ts">
import ZTooltip from '@ui/components/ZTooltip.vue'
import { ZAlert, ZButton, ZCard, ZEmpty, ZSpinner, ZTextarea } from '@ui'
import commentLikeIcon from '@/assets/icons/comment-like.svg'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useToast } from '@/components'
import SharedPluginDetail from '@/components/common/PluginDetail/PluginDetail.vue'
import { ACCOUNT_CHANGED_EVENT } from '@/composables/useZToolsAccount'
import type { PluginUninstallOptions, TabId } from '@/components'
import type { PluginDownloadState } from '../types'

const props = defineProps<{
  plugin: any
  deferReadme?: boolean
  isLoading?: boolean
  downloadState?: PluginDownloadState
  isRunning?: boolean
  initialTab?: TabId
  targetCommentId?: number | null
}>()

defineEmits<{
  (e: 'back'): void
  (e: 'open'): void
  (e: 'download'): void
  (e: 'upgrade'): void
  (e: 'uninstall', options: PluginUninstallOptions): void
  (e: 'kill'): void
  (e: 'open-folder'): void
  (e: 'package'): void
  (e: 'reload'): void
}>()

type CommentItem = {
  id: number
  pluginName: string
  uid: string
  nickname: string
  avatarUrl?: string
  parentId?: number | null
  parent?: CommentParent | null
  content: string
  likeCount: number
  liked: boolean
  createdAt: number
  updatedAt: number
}

type CommentParent = {
  id: number
  uid: string
  nickname: string
  avatarUrl?: string
  content: string
  deleted: boolean
  createdAt: number
}

const { success, error, warning, confirm } = useToast()
const showComments = ref(props.initialTab === 'comments')
const comments = ref<CommentItem[]>([])
const commentsLoading = ref(false)
const commentsError = ref('')
const commentsPage = ref(1)
const commentsPageSize = 20
const commentsTotal = ref(0)
const commentText = ref('')
const commentInputRef = ref<InstanceType<typeof ZTextarea> | null>(null)
const replyTo = ref<CommentItem | null>(null)
const submittingComment = ref(false)
const likingId = ref<number | null>(null)
const deletingId = ref<number | null>(null)
const highlightedCommentId = ref<number | null>(null)
const pendingAnchorId = ref<number | null>(props.targetCommentId || null)
const currentUsername = ref('')
const marketPlatforms = ref<string[] | null>(null)
const marketPlatformsLoading = ref(false)
let marketPlatformsRequestId = 0
let isUnmounted = false

/**
 * 仅在市场插件详情中按插件名异步查询市场可用平台，并使用请求序号防止切项串显。
 * @param pluginName 当前展示的市场插件唯一名称。
 * @returns 查询及状态更新完成后结束的 Promise。
 */
async function loadMarketPlatforms(pluginName?: string): Promise<void> {
  // 每次切换插件递增序号并先清空旧结果，避免上一插件的平台短暂残留或滞后覆盖。
  const requestId = ++marketPlatformsRequestId
  const normalizedName = typeof pluginName === 'string' ? pluginName.trim() : ''
  marketPlatforms.value = null

  // 插件名无效或宿主暂未提供查询接口时直接保持未知态。
  const fetcher = window.ztools?.internal?.fetchPluginMarketPlatforms
  if (!normalizedName || typeof fetcher !== 'function') {
    marketPlatformsLoading.value = false
    return
  }

  marketPlatformsLoading.value = true
  try {
    const result = await fetcher(normalizedName)
    if (isUnmounted || requestId !== marketPlatformsRequestId) return
    marketPlatforms.value = Array.isArray(result) ? result : null
  } catch (err) {
    if (isUnmounted || requestId !== marketPlatformsRequestId) return
    console.warn('获取插件市场可用平台失败:', err)
    marketPlatforms.value = null
  } finally {
    // 过期请求或已卸载组件不得提前结束当前插件的加载态。
    if (!isUnmounted && requestId === marketPlatformsRequestId) {
      marketPlatformsLoading.value = false
    }
  }
}

onMounted(() => {
  void loadLoginDefaults()
  if (showComments.value) {
    nextTick(() => loadComments())
  }
  window.addEventListener(ACCOUNT_CHANGED_EVENT, handleAccountChanged)
})

onBeforeUnmount(() => {
  isUnmounted = true
  marketPlatformsRequestId++
  window.removeEventListener(ACCOUNT_CHANGED_EVENT, handleAccountChanged)
})

watch(
  () => props.plugin?.name,
  (pluginName) => {
    void loadMarketPlatforms(pluginName)
  },
  { immediate: true }
)

watch(
  () => props.plugin?.name,
  () => {
    commentsPage.value = 1
    comments.value = []
    commentsTotal.value = 0
    replyTo.value = null
    commentText.value = ''
    if (showComments.value) {
      void loadComments()
    }
  }
)

function handleTabSwitch(tabId: TabId): void {
  showComments.value = tabId === 'comments'
  if (tabId === 'comments') {
    nextTick(() => loadComments())
  }
}

/**
 * 加载当前插件评论，并在通知跳转场景请求包含目标评论的分页。
 * @returns 加载完成后的 Promise。
 */
async function loadComments(): Promise<void> {
  if (!props.plugin?.name) return
  commentsLoading.value = true
  commentsError.value = ''
  try {
    const result = await window.ztools.internal.fetchPluginMarketComments(
      props.plugin.name,
      commentsPage.value,
      commentsPageSize,
      pendingAnchorId.value || 0
    )
    if (result.success && result.data) {
      comments.value = result.data.items || []
      commentsTotal.value = result.data.page?.total || 0
      commentsPage.value = result.data.page?.page || commentsPage.value
      const anchorId = pendingAnchorId.value
      pendingAnchorId.value = null
      if (anchorId) {
        nextTick(() => highlightComment(anchorId))
      }
    } else {
      commentsError.value = result.error || '评论加载失败'
    }
  } catch (err: any) {
    commentsError.value = err?.message || '评论加载失败'
  } finally {
    commentsLoading.value = false
  }
}

async function loadLoginDefaults(): Promise<void> {
  try {
    const result = await window.ztools.internal.accountGetSession()
    if (result.success && result.session) {
      currentUsername.value = result.session.username || ''
    } else {
      currentUsername.value = ''
    }
  } catch {
    currentUsername.value = ''
  }
}

function handleAccountChanged(): void {
  void loadLoginDefaults()
}

async function submitComment(): Promise<void> {
  const content = commentText.value.trim()
  if (!content) {
    warning('请输入评论内容')
    return
  }
  submittingComment.value = true
  try {
    const result = await window.ztools.internal.createPluginMarketComment({
      pluginName: props.plugin.name,
      content,
      parentId: replyTo.value?.id || null
    })
    if (result.success) {
      success(replyTo.value ? '回复已发布' : '评论已发布')
      commentText.value = ''
      replyTo.value = null
      commentsPage.value = 1
      await loadComments()
      return
    }
    if (result.authRequired) {
      promptLogin()
      return
    }
    error(result.error || '评论发布失败')
  } catch (err: any) {
    error(err?.message || '评论发布失败')
  } finally {
    submittingComment.value = false
  }
}

async function toggleLike(item: CommentItem): Promise<void> {
  likingId.value = item.id
  try {
    const result = await window.ztools.internal.togglePluginMarketCommentLike(item.id)
    if (result.success && result.data) {
      item.liked = result.data.liked
      item.likeCount = result.data.likeCount
      return
    }
    if (result.authRequired) {
      promptLogin()
      return
    }
    error(result.error || '操作失败')
  } catch (err: any) {
    error(err?.message || '操作失败')
  } finally {
    likingId.value = null
  }
}

async function deleteComment(item: CommentItem): Promise<void> {
  if (!isOwnComment(item) || deletingId.value) return
  const confirmed = await confirm({
    title: '删除评论',
    message: '确认删除这条评论？',
    type: 'danger',
    confirmText: '删除',
    cancelText: '取消'
  })
  if (!confirmed) return
  deletingId.value = item.id
  try {
    const result = await window.ztools.internal.deletePluginMarketComment(item.id)
    if (result.success) {
      success('评论已删除')
      await loadComments()
      return
    }
    if (result.authRequired) {
      promptLogin()
      return
    }
    error(result.error || '删除失败')
  } catch (err: any) {
    error(err?.message || '删除失败')
  } finally {
    deletingId.value = null
  }
}

/**
 * 切换评论编辑器的回复对象，并定位到编辑器。
 *
 * @param item 要回复的评论。
 * @returns 无返回值。
 */
function selectReply(item: CommentItem): void {
  // 回复草稿仅对应当前选中的评论。
  replyTo.value = item
  commentText.value = ''
  // 滚动到共享组件内部的文本域，再通过组件接口聚焦。
  nextTick(() => {
    commentInputRef.value?.textareaEl?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    commentInputRef.value?.focus()
  })
}

function cancelReply(): void {
  replyTo.value = null
}

function promptLogin(): void {
  warning('请先在左下角注册/登录后再操作')
}

function nextCommentsPage(): void {
  if (commentsPage.value * commentsPageSize >= commentsTotal.value) return
  commentsPage.value += 1
  void loadComments()
}

function previousCommentsPage(): void {
  if (commentsPage.value <= 1) return
  commentsPage.value -= 1
  void loadComments()
}

function formatTime(value: number): string {
  if (!value) return ''
  return new Date(value).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function authorOf(parentId?: number | null): string {
  if (!parentId) return ''
  return comments.value.find((item) => item.id === parentId)?.nickname || ''
}

function isOwnComment(item: CommentItem): boolean {
  return Boolean(currentUsername.value && item.uid === currentUsername.value)
}

function parentOf(item: CommentItem): CommentParent | null {
  if (item.parent) return item.parent
  if (!item.parentId) return null
  const localParent = comments.value.find((comment) => comment.id === item.parentId)
  if (!localParent) return null
  return {
    id: localParent.id,
    uid: localParent.uid,
    nickname: localParent.nickname,
    avatarUrl: localParent.avatarUrl,
    content: localParent.content,
    deleted: false,
    createdAt: localParent.createdAt
  }
}

function displayCommentText(value?: string): string {
  const text = (value || '').replace(/\s+/g, ' ').trim()
  return text || '原评论已删除'
}

function focusParentComment(parentId?: number | null): void {
  if (!parentId) return
  const target = document.getElementById(`plugin-comment-${parentId}`)
  if (!target) {
    warning('原评论不在当前页')
    return
  }
  highlightedCommentId.value = parentId
  target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  window.setTimeout(() => {
    if (highlightedCommentId.value === parentId) {
      highlightedCommentId.value = null
    }
  }, 1600)
}

/**
 * 定位并短暂高亮通知指向的评论。
 * @param commentId 需要定位的评论标识。
 * @returns 无返回值。
 */
function highlightComment(commentId: number): void {
  const target = document.getElementById(`plugin-comment-${commentId}`)
  if (!target) {
    warning('目标评论已删除或不可见')
    return
  }
  highlightedCommentId.value = commentId
  target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  window.setTimeout(() => {
    if (highlightedCommentId.value === commentId) highlightedCommentId.value = null
  }, 1600)
}
</script>

<template>
  <SharedPluginDetail
    :plugin="plugin"
    :defer-readme="deferReadme"
    :is-loading="isLoading"
    :download-state="downloadState"
    :is-running="isRunning"
    :show-comments="true"
    :show-commands="false"
    :show-data="false"
    :show-size="true"
    :show-download-count="true"
    :show-platforms="true"
    :platforms="marketPlatforms"
    :platforms-loading="marketPlatformsLoading"
    platforms-label="市场可用平台"
    :initial-tab="initialTab"
    @back="$emit('back')"
    @open="$emit('open')"
    @download="$emit('download')"
    @upgrade="$emit('upgrade')"
    @uninstall="$emit('uninstall', $event)"
    @kill="$emit('kill')"
    @open-folder="$emit('open-folder')"
    @package="$emit('package')"
    @reload="$emit('reload')"
    @tab-switch="handleTabSwitch"
  >
    <template #extra-tabs>
      <div v-if="showComments" class="tab-panel relative pb-4">
        <ZCard padding="none" :hoverable="false" class="mb-4 grid gap-2.5 p-3">
          <div
            v-if="replyTo"
            class="flex items-center justify-between gap-2.5 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-2.5 py-2 text-[var(--z-fg-secondary)]"
          >
            <div class="min-w-0">
              <span class="text-[12px] font-semibold text-[var(--z-fg)]">
                回复 @{{ replyTo.uid }}
              </span>
              <p
                class="m-0 mt-0.5 line-clamp-1 text-[12px] leading-[1.45] text-[var(--z-fg-secondary)]"
              >
                {{ displayCommentText(replyTo.content) }}
              </p>
            </div>
            <ZButton variant="ghost" size="xs" type="button" @click="cancelReply">取消</ZButton>
          </div>
          <ZTextarea
            ref="commentInputRef"
            v-model="commentText"
            class="min-h-[88px] w-full leading-[1.55]"
            :rows="3"
            maxlength="1000"
            placeholder="写下你的评论"
          />
          <div class="flex items-center justify-between gap-2.5">
            <span class="text-[12px] tabular-nums text-[var(--z-fg-secondary)]">
              {{ commentText.trim().length }}/1000
            </span>
            <ZButton
              variant="solid"
              size="sm"
              type="button"
              :loading="submittingComment"
              :disabled="submittingComment"
              @click="submitComment"
            >
              {{ submittingComment ? '发布中' : replyTo ? '发布回复' : '发布评论' }}
            </ZButton>
          </div>
        </ZCard>

        <div
          v-if="commentsLoading"
          class="flex flex-col items-center justify-center rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-10 shadow-[var(--z-card-shadow)]"
        >
          <ZSpinner size="sm" label="正在加载评论..." class="flex-col gap-2.5" />
        </div>
        <ZAlert v-else-if="commentsError" tone="danger" :description="commentsError" />
        <ZEmpty v-else-if="!comments.length" framed title="暂无评论" class="py-10" />
        <ZCard
          v-else
          padding="none"
          :hoverable="false"
          class="flex flex-col divide-y divide-[var(--z-divider)] overflow-hidden"
        >
          <div
            v-for="item in comments"
            :id="`plugin-comment-${item.id}`"
            :key="item.id"
            class="grid grid-cols-[34px_minmax(0,1fr)] gap-3 px-4 py-3.5 transition-colors duration-150"
            :class="highlightedCommentId === item.id && 'bg-[var(--z-selection-bg)]'"
          >
            <img
              v-if="item.avatarUrl"
              class="size-[34px] rounded-full border border-solid border-[var(--z-card-border)] bg-[var(--z-control)] object-cover"
              :src="item.avatarUrl"
              alt=""
            />
            <div
              v-else
              class="flex size-[34px] items-center justify-center rounded-full border border-solid border-[var(--z-card-border)] bg-[var(--z-control)] text-[13px] font-semibold text-[var(--z-fg)]"
            >
              {{ item.nickname.slice(0, 1).toUpperCase() }}
            </div>
            <div class="min-w-0">
              <div
                class="mb-1.5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--z-fg-secondary)]"
              >
                <strong class="text-[13px] font-semibold text-[var(--z-fg)]">{{
                  item.nickname
                }}</strong>
                <span v-if="item.parentId">
                  回复 @{{ parentOf(item)?.nickname || authorOf(item.parentId) || '用户' }}
                </span>
                <time class="text-[11px] tabular-nums text-[var(--z-fg-muted)]">
                  {{ formatTime(item.createdAt) }}
                </time>
              </div>
              <button
                v-if="item.parentId"
                type="button"
                class="my-1.5 grid w-full cursor-pointer grid-cols-[22px_minmax(0,1fr)] items-start gap-2 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-2.5 py-2 text-left font-[inherit] whitespace-normal text-inherit outline-none transition-[background-color,border-color,box-shadow] duration-150 ease-out hover:border-[var(--z-control-border)] hover:bg-[var(--z-control-hover)] active:bg-[var(--z-control-active)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[0_0_0_2.5px_var(--z-accent-ring)] motion-reduce:transition-none"
                @click="focusParentComment(item.parentId)"
              >
                <img
                  v-if="parentOf(item)?.avatarUrl"
                  class="size-[22px] rounded-full border border-solid border-[var(--z-divider)] bg-[var(--z-surface)] object-cover"
                  :src="parentOf(item)?.avatarUrl"
                  alt=""
                />
                <div
                  v-else
                  class="flex size-[22px] items-center justify-center rounded-full border border-solid border-[var(--z-divider)] bg-[var(--z-surface)] text-[11px] font-semibold text-[var(--z-fg-secondary)]"
                >
                  {{
                    (parentOf(item)?.nickname || authorOf(item.parentId) || '用户')
                      .slice(0, 1)
                      .toUpperCase()
                  }}
                </div>
                <div class="min-w-0">
                  <strong class="mb-0.5 block text-[12px] text-[var(--z-fg)]">
                    @{{ parentOf(item)?.nickname || authorOf(item.parentId) || '用户' }}
                  </strong>
                  <p
                    class="m-0 line-clamp-2 break-words text-[12px] leading-[1.45] text-[var(--z-fg-secondary)]"
                  >
                    {{ displayCommentText(parentOf(item)?.content) }}
                  </p>
                </div>
              </button>
              <div
                class="break-words whitespace-pre-wrap text-[13px] leading-[1.6] text-[var(--z-fg)]"
              >
                {{ item.content }}
              </div>
              <div class="mt-2 flex items-center gap-1.5">
                <ZTooltip
                  :content="item.liked ? '取消点赞' : '点赞'"
                  :wrap-trigger="likingId === item.id"
                >
                  <ZButton
                    :variant="item.liked ? 'danger-ghost' : 'ghost'"
                    size="xs"
                    type="button"
                    class="min-w-[34px] gap-1"
                    :disabled="likingId === item.id"
                    :aria-label="item.liked ? '取消点赞' : '点赞'"
                    @click="toggleLike(item)"
                  >
                    <span
                      class="comment-like-icon"
                      :style="{ '--comment-like-icon': `url(${commentLikeIcon})` }"
                      aria-hidden="true"
                    ></span>
                    <span class="text-[12px] tabular-nums">{{ item.likeCount || 0 }}</span>
                  </ZButton>
                </ZTooltip>
                <ZButton variant="ghost" size="xs" type="button" @click="selectReply(item)">
                  回复
                </ZButton>
                <ZButton
                  v-if="isOwnComment(item)"
                  variant="danger-ghost"
                  size="xs"
                  type="button"
                  :disabled="deletingId === item.id"
                  @click="deleteComment(item)"
                >
                  {{ deletingId === item.id ? '删除中' : '删除' }}
                </ZButton>
              </div>
            </div>
          </div>
        </ZCard>

        <div
          v-if="commentsTotal > commentsPageSize"
          class="mt-4 flex items-center justify-center gap-2.5"
        >
          <ZButton
            size="xs"
            type="button"
            :disabled="commentsPage <= 1"
            @click="previousCommentsPage"
          >
            上一页
          </ZButton>
          <span class="text-[12px] tabular-nums text-[var(--z-fg-secondary)]">
            {{ commentsPage }} / {{ Math.ceil(commentsTotal / commentsPageSize) }}
          </span>
          <ZButton
            size="xs"
            type="button"
            :disabled="commentsPage * commentsPageSize >= commentsTotal"
            @click="nextCommentsPage"
          >
            下一页
          </ZButton>
        </div>
      </div>
    </template>
  </SharedPluginDetail>
</template>

<style scoped>
.comment-like-icon {
  display: inline-block;
  width: 14px;
  height: 14px;
  background: currentColor;
  flex-shrink: 0;
  mask: var(--comment-like-icon) center / contain no-repeat;
  -webkit-mask: var(--comment-like-icon) center / contain no-repeat;
}
</style>
