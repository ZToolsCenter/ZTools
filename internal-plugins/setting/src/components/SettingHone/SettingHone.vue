<script setup lang="ts">
import { usePreferredDark } from '@vueuse/core'
import { LeftMenu } from '@/components'
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { startNotificationPolling, stopNotificationPolling } from '@/composables'
import { settingPageVisible } from '@/router'
import { applyWindowMaterial } from '@ui/utils/theme'
import {
  applyAppearancePrimaryColor,
  applyInitialAppearance,
  applyWindowBackground
} from './applyInitialAppearance'

let unsubscribeWindowBackground: (() => void) | null = null
let colorSchemeSyncSeq = 0
let unmounted = false
let windowBackgroundUpdated = false
const prefersDark = usePreferredDark()

/**
 * 系统或应用明暗模式变化时，重读设置并按最新明暗态同步主题色与自定义强调色变量。
 *
 * @param isDark 最新的明暗模式状态。
 * @returns 无返回值。
 */
function handleColorSchemeChange(isDark: boolean): void {
  // 递增同步序号以丢弃过期异步结果，避免连续切换明暗时旧读取覆盖最新状态。
  const seq = ++colorSchemeSyncSeq
  void window.ztools.internal
    .dbGet('settings-general')
    .then((data) => {
      if (unmounted || seq !== colorSchemeSyncSeq) return
      applyAppearancePrimaryColor(data, isDark)
    })
    .catch((error) => {
      console.error('系统主题切换后同步设置页主题色失败:', error)
    })
}

// 订阅明暗媒体查询变更，确保自定义主题色在亮暗切换时及时重算强调色与前景色，卸载时自动释放。
watch(prefersDark, handleColorSchemeChange)

/**
 * 一级设置页路由离场时同步完成旧页卸载，避免 Vue 等待两帧导致新旧页面在文档流中共存。
 *
 * @param _el 正在离场的旧路由根元素。
 * @param done 通知 Vue Transition 立即移除旧节点的回调。
 * @returns 无返回值。
 */
function handleRouteLeave(_el: Element, done: () => void): void {
  // 立即结束离场阶段，使新路由单独执行 100ms 仅入场微淡入。
  done()
}

onMounted(() => {
  unmounted = false
  startNotificationPolling()
  // 分离会复用现有页面，根据新宿主发布的材质更新样式，无需重新加载。
  if (window.ztools.isWindows()) {
    window.ztools.onThemeChange(({ windowMaterial }) => {
      applyWindowMaterial(windowMaterial)
    })
  }
  // 订阅宿主窗口叠色变更与实时预览，让设置页弹窗与浮层即时跟随。
  unsubscribeWindowBackground =
    window.ztools.internal.onUpdateWindowBackground?.((background) => {
      windowBackgroundUpdated = true
      applyWindowBackground(background)
    }) ?? null

  // 页面挂载后应用已保存的主题、窗口叠色和当前宿主材质。
  void applyInitialAppearance({
    dbGet: (key) => window.ztools.internal.dbGet(key),
    setTheme: (theme) => window.ztools.internal.setTheme(theme),
    getWindowMaterial: () => window.ztools.internal.getWindowMaterial(),
    getWindowBackground: async () => {
      const background = await window.ztools.internal.getWindowBackground?.()
      // 初始化读取期间若已收到实时预览推送，则保留更新后的叠色值。
      return windowBackgroundUpdated ? undefined : background
    },
    isWindows: window.ztools.isWindows()
  }).catch((error) => {
    console.error('初始化设置页外观失败:', error)
  })
})

onBeforeUnmount(() => {
  unmounted = true
  colorSchemeSyncSeq++
  unsubscribeWindowBackground?.()
  unsubscribeWindowBackground = null
  stopNotificationPolling()
})
</script>

<template>
  <div class="setting-hone">
    <div class="setting-hone-menu">
      <LeftMenu />
    </div>
    <div class="setting-hone-content">
      <router-view v-if="settingPageVisible" v-slot="{ Component, route: currentRoute }">
        <Transition name="z-route-fade" @leave="handleRouteLeave">
          <component :is="Component" :key="currentRoute.name" />
        </Transition>
      </router-view>
    </div>
  </div>
</template>

<style scoped>
.setting-hone {
  width: 100%;
  height: 100vh;
  display: flex;
  overflow: hidden;
}

.setting-hone-menu {
  flex-shrink: 0;
  height: 100%;
  min-height: 0;
}

.setting-hone-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
</style>
