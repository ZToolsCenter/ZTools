import { usePreferredDark } from '@vueuse/core'
import type { ComputedRef } from 'vue'

/**
 * 响应系统 / Electron nativeTheme 明暗变化的共享 composable。
 *
 * @returns 包含响应式只读 isDark 引用的对象。
 */
export function useColorScheme(): { isDark: ComputedRef<boolean> } {
  // 复用 VueUse 媒体查询响应式状态，自动管理监听注册与作用域卸载清理。
  const isDark = usePreferredDark()
  return { isDark }
}
