import { onMounted, onUnmounted, ref, type Ref } from 'vue'

/**
 * 响应系统 / Electron nativeTheme 明暗变化的共享 composable。
 *
 * @returns 包含响应式 isDark 引用的对象。
 */
export function useColorScheme(): { isDark: Ref<boolean> } {
  const mediaQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null

  const isDark = ref(mediaQuery?.matches ?? false)

  /**
   * 同步媒体查询变化到响应式状态。
   *
   * @param event 媒体查询变更事件。
   * @returns 无返回值。
   */
  const handleChange = (event: MediaQueryListEvent): void => {
    isDark.value = event.matches
  }

  onMounted(() => {
    // 挂载时刷新一次并订阅后续明暗切换。
    if (!mediaQuery) return
    isDark.value = mediaQuery.matches
    mediaQuery.addEventListener('change', handleChange)
  })

  onUnmounted(() => {
    // 卸载时清理监听防止内存泄漏。
    mediaQuery?.removeEventListener('change', handleChange)
  })

  return { isDark }
}
