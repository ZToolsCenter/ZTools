import { computed, onUnmounted, watch, type ComputedRef } from 'vue'
import type { Command } from '@shared/commandService'
import { useCommandDataStore } from '../stores/commandDataStore'
import { useWindowStore } from '../stores/windowStore'
export { deduplicateResults } from '@shared/commandResults'

/**
 * 提交输入快照并展示服务端最终分组。
 * @param props 输入展示状态
 * @returns 各分组的响应式快照
 */
export function useSearchResults(props: {
  searchQuery: string
  pastedImage?: string | null
  pastedFiles?: any[] | null
  pastedText?: string | null
}): {
  bestSearchResults: ComputedRef<Command[]>
  bestMatches: ComputedRef<Command[]>
  recommendations: ComputedRef<Command[]>
  allListModeResults: ComputedRef<Command[]>
} {
  const store = useCommandDataStore()
  const windowStore = useWindowStore()
  let hasActiveQuery = false
  watch(
    [
      () => props.searchQuery,
      () => props.pastedImage,
      () => props.pastedFiles,
      () => props.pastedText,
      () => windowStore.currentWindow,
      () => windowStore.showMatchRecommendation,
      () => store.stateVersion
    ],
    () => {
      const input = {
        searchQuery: props.searchQuery,
        pastedImage: props.pastedImage || null,
        pastedFiles: props.pastedFiles || null,
        pastedText: props.pastedText || null,
        windowInfo: windowStore.currentWindow
      }
      // 空主页可直接显示持久化快照；活动窗口仍可能提供独立匹配结果。
      if (
        !input.searchQuery.trim() &&
        !input.pastedImage &&
        !input.pastedFiles?.length &&
        !input.pastedText &&
        !input.windowInfo
      ) {
        if (hasActiveQuery) {
          store.cancelQuery(input)
        } else {
          // 首次挂载或退出插件重挂载时同步清空可能残留的旧搜索/粘贴上下文，且不发多余空查询 IPC。
          store.resetQueryContext(input)
        }
        hasActiveQuery = false
        return
      }
      hasActiveQuery = true
      void store
        .query(input, windowStore.showMatchRecommendation)
        .catch((error) => console.error('[Commands] 搜索失败:', error))
    },
    { immediate: true, flush: 'sync' }
  )
  onUnmounted(() => {
    if (hasActiveQuery) store.cancelQuery()
  })
  return {
    bestSearchResults: computed(() => store.result.bestSearchResults),
    bestMatches: computed(() => store.result.bestMatches),
    recommendations: computed(() => store.result.recommendations),
    allListModeResults: computed(() => store.result.allListModeResults)
  }
}
