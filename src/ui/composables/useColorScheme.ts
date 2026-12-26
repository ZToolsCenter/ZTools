import { usePreferredDark } from '@vueuse/core'
import { computed, getCurrentScope, onScopeDispose, ref, type ComputedRef } from 'vue'

const rootThemeClass = ref<'dark' | 'light' | null>(null)
let sharedObserver: MutationObserver | null = null
let subscriberCount = 0

/**
 * 读取 html 根节点当前显式挂载的明暗主题类名。
 *
 * @returns 命中显式主题类时返回 'dark' 或 'light'，否则返回 null。
 */
function readRootThemeClass(): 'dark' | 'light' | null {
  // 兼容非浏览器渲染环境，优先识别显式 dark / light 覆盖类。
  if (typeof document === 'undefined' || !document.documentElement?.classList) {
    return null
  }
  const classList = document.documentElement.classList
  if (classList.contains('dark')) return 'dark'
  if (classList.contains('light')) return 'light'
  return null
}

/**
 * 将 html 根节点当前的显式主题类名同步至模块级共享响应式引用。
 *
 * @returns 无返回值。
 */
function syncRootThemeClass(): void {
  // 刷新共享状态以驱动所有订阅方同步重算明暗结果。
  rootThemeClass.value = readRootThemeClass()
}

/**
 * 按引用计数启用共享的根节点 class MutationObserver。
 *
 * @returns 无返回值。
 */
function retainRootThemeObserver(): void {
  // 每次新增订阅先同步一次最新 DOM 类名，消除首次挂载前的观测空窗。
  syncRootThemeClass()
  subscriberCount += 1
  if (
    subscriberCount === 1 &&
    typeof MutationObserver !== 'undefined' &&
    typeof document !== 'undefined' &&
    document.documentElement
  ) {
    sharedObserver = new MutationObserver(syncRootThemeClass)
    sharedObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class']
    })
  }
}

/**
 * 递减共享 MutationObserver 的引用计数，归零时断开 DOM 监听防止泄漏。
 *
 * @returns 无返回值。
 */
function releaseRootThemeObserver(): void {
  // 所有作用域均已卸载后立即释放底层观察器实例。
  subscriberCount = Math.max(0, subscriberCount - 1)
  if (subscriberCount === 0 && sharedObserver) {
    sharedObserver.disconnect()
    sharedObserver = null
  }
}

/**
 * 响应显式根节点主题类（html.dark / html.light）与系统 / Electron nativeTheme 明暗变化的共享 composable。
 *
 * @returns 包含响应式只读 isDark 引用的对象。
 */
export function useColorScheme(): { isDark: ComputedRef<boolean> } {
  // 复用 VueUse 媒体查询响应式状态作为系统明暗回退信号。
  const preferredDark = usePreferredDark()

  // 在活跃的响应式作用域内挂载共享类观察器，并在作用域销毁时自动释放。
  if (getCurrentScope()) {
    retainRootThemeObserver()
    onScopeDispose(releaseRootThemeObserver)
  } else {
    syncRootThemeClass()
  }

  // 显式 html.dark / html.light 优先，未指定时回退到系统媒体查询。
  const isDark = computed<boolean>(() => {
    if (rootThemeClass.value === 'dark') return true
    if (rootThemeClass.value === 'light') return false
    return preferredDark.value
  })

  return { isDark }
}
