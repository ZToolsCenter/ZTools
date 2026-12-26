<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import '@ui/styles/markdown.css'
import { renderSafeMarkdown, ZBadge, ZButton, ZCard, ZEmpty, ZSpinner } from '@ui'
import type { PluginReleaseHistoryItem } from '@shared/pluginReleaseHistory'

const props = defineProps<{ pluginName: string; version?: string }>()
const items = ref<PluginReleaseHistoryItem[]>([])
const currentVersion = ref('')
const loading = ref(false)
const error = ref('')
const nextOffset = ref<number>()
let requestId = 0
const renderedNotes = computed(() =>
  items.value.map((item) => ({
    ...item,
    html: renderSafeMarkdown(item.releaseNotes)
  }))
)

/**
 * 按需加载日志，并隔离切换插件或卸载后的迟到响应。
 * @param more 是否追加下一页历史记录。
 * @returns 请求完成后结束的 Promise。
 */
async function load(more = false): Promise<void> {
  const id = ++requestId
  loading.value = true
  error.value = ''
  try {
    const result = await window.ztools.internal.getPluginReleaseHistory(
      props.pluginName,
      more ? nextOffset.value : 0
    )
    if (id !== requestId) return
    items.value = more ? [...items.value, ...result.items] : result.items
    nextOffset.value = result.nextOffset
    currentVersion.value = result.currentVersion
    error.value = result.error || ''
  } catch {
    if (id === requestId) error.value = '更新日志加载失败，请重试'
  } finally {
    if (id === requestId) loading.value = false
  }
}

/**
 * 使用系统浏览器打开日志中的网页链接，禁止导航到应用内部页面。
 * @param event 日志区域点击事件。
 * @returns 无返回值。
 */
function openLink(event: MouseEvent): void {
  const anchor = (event.target as Element).closest('a')
  if (!anchor) return
  event.preventDefault()
  const href = anchor.getAttribute('href') || ''
  if (/^https?:\/\//i.test(href)) window.ztools.shellOpenExternal(href)
}

watch(
  () => [props.pluginName, props.version],
  () => {
    items.value = []
    nextOffset.value = undefined
    void load()
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  requestId++
})
</script>

<template>
  <section class="flex flex-col gap-3" aria-label="更新日志" @click="openLink">
    <div
      v-if="loading && !items.length"
      class="flex flex-col items-center justify-center rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-10 shadow-[var(--z-card-shadow)]"
    >
      <ZSpinner size="sm" label="正在加载更新日志..." class="flex-col gap-2.5" />
    </div>
    <ZCard
      v-if="error"
      padding="md"
      :hoverable="false"
      class="flex items-center justify-between gap-3 text-[13px] text-[var(--z-danger)]"
      role="status"
    >
      <span>{{ error }}</span>
      <ZButton size="sm" :disabled="loading" @click="load(false)">重试</ZButton>
    </ZCard>
    <ZEmpty v-if="!loading && !error && !items.length" framed title="暂无更新日志" class="py-10" />
    <ZCard
      v-if="renderedNotes.length > 0"
      padding="none"
      :hoverable="false"
      class="divide-y divide-[var(--z-divider)] overflow-hidden"
    >
      <article v-for="item in renderedNotes" :key="item.version" class="px-4 py-3.5">
        <div class="mb-2 flex flex-wrap items-center gap-2">
          <strong class="text-[13.5px] font-semibold tabular-nums text-[var(--z-fg)]">
            v{{ item.version.replace(/^v/, '') }}
          </strong>
          <ZBadge
            v-if="item.version.replace(/^v/, '') === currentVersion.replace(/^v/, '')"
            tone="accent"
          >
            当前版本
          </ZBadge>
          <time
            v-if="item.publishedAt"
            class="text-[11.5px] tabular-nums text-[var(--z-fg-secondary)]"
          >
            {{ new Date(item.publishedAt).toLocaleDateString('zh-CN') }}
          </time>
        </div>
        <div class="min-w-0 break-words">
          <!-- eslint-disable vue/no-v-html -->
          <div
            v-if="item.releaseNotes"
            class="z-markdown z-markdown-compact markdown-content select-text"
            v-html="item.html"
          ></div>
          <!-- eslint-enable vue/no-v-html -->
          <p v-else class="m-0 text-[12.5px] text-[var(--z-fg-secondary)]">该版本暂无更新日志</p>
        </div>
      </article>
    </ZCard>
    <div v-if="nextOffset !== undefined" class="flex justify-center">
      <ZButton size="sm" :loading="loading" :disabled="loading" @click="load(true)">
        查看更多版本
      </ZButton>
    </div>
  </section>
</template>
