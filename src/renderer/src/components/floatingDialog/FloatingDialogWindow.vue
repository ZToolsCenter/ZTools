<script setup lang="ts">
import { nextTick, onUnmounted, ref, shallowRef } from 'vue'
import type {
  FloatingDialogAppearance,
  FloatingDialogCommandAppearance,
  FloatingDialogOpen
} from '@shared/floatingDialog'
import type { WindowBackground } from '@shared/windowBackground'
import { applyPrimaryColor, applyWindowMaterial, normalizePrimaryColor } from '@ui/utils/theme'
import ZTooltipProvider from '@ui/components/ZTooltipProvider.vue'
import CommandAppearanceDialog from '../search/CommandAppearanceDialog.vue'
import FloatingMessageBox from './FloatingMessageBox.vue'

const bridge = window.floatingDialog
const payload = shallowRef<FloatingDialogOpen['payload']>()
const saving = ref(false)
const error = ref('')
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
let appearance: FloatingDialogAppearance | undefined

/**
 * 将明确的明暗主题和宿主主题色应用到独立页面。
 * @returns 无返回值。
 */
function applyTheme(): void {
  if (!appearance) return
  // 同步共享主题样式和浏览器表单控件的色彩模式。
  const { isDark, primaryColor, customColor } = appearance
  const root = document.documentElement
  root.classList.toggle('dark', isDark)
  root.classList.toggle('light', !isDark)
  root.style.colorScheme = isDark ? 'dark' : 'light'
  applyPrimaryColor(normalizePrimaryColor(primaryColor), customColor, isDark)
}

/**
 * 更新宿主共享的背景色变量，移除已取消的覆盖值。
 * @param background 当前配置的深浅色背景。
 * @returns 无返回值。
 */
function applyBackground(background: Partial<WindowBackground>): void {
  const { style } = document.documentElement
  // 缺省的模式使用共享样式提供的材质默认值。
  for (const mode of ['light', 'dark'] as const) {
    const color = background[mode]
    if (color) style.setProperty(`--window-background-${mode}`, color)
    else style.removeProperty(`--window-background-${mode}`)
  }
}

/**
 * 接收弹窗初始数据，等正文和主题就绪后通知原生窗口显示。
 * @param data 主进程提供的外观与弹窗内容。
 * @returns 正文挂载后结束的 Promise。
 */
async function openDialog(data: FloatingDialogOpen): Promise<void> {
  // 先应用主题与材质，避免首帧展示默认颜色。
  appearance = { ...data.appearance }
  applyWindowMaterial(appearance.material)
  applyTheme()
  applyBackground(appearance.windowBackground)
  payload.value = data.payload
  await nextTick()
  // 消息框在完成自身的尺寸测量后单独报告就绪。
  if (data.payload.kind === 'command-appearance') bridge.ready()
}

/**
 * 跟随 Electron 主题明暗变化重新计算当前颜色。
 * @param event 最新系统色彩模式。
 * @returns 无返回值。
 */
function updateSystemTheme(event: MediaQueryListEvent): void {
  if (!appearance) return
  appearance.isDark = event.matches
  applyTheme()
}

/**
 * 更新主题色及自定义颜色值，保留当前窗口明暗模式。
 * @param colors 宿主发布的主题色设置。
 * @returns 无返回值。
 */
function updatePrimaryColor(
  colors: Pick<FloatingDialogAppearance, 'primaryColor' | 'customColor'>
): void {
  if (!appearance) return
  Object.assign(appearance, colors)
  applyTheme()
}

/**
 * 接收失败提示并解锁当前草稿。
 * @param message 宿主返回的错误信息。
 * @returns 无返回值。
 */
function showError(message: string): void {
  saving.value = false
  error.value = message
}

/**
 * 将编辑器的关闭请求转交原生容器。
 * @param open 编辑器请求的打开状态。
 * @returns 无返回值。
 */
function updateOpen(open: boolean): void {
  if (!open && !saving.value) bridge.cancel()
}

/**
 * 提交草稿，并在宿主保存完成前锁定交互。
 * @param value 指令外观草稿，null 表示恢复默认。
 * @returns 无返回值。
 */
function submit(value: FloatingDialogCommandAppearance | null): void {
  if (saving.value) return
  // 保存失败时继续使用同一个编辑器实例和原草稿。
  saving.value = true
  error.value = ''
  bridge.submit(value && { ...value })
}

// 弹窗每次打开均使用新的页面实例，卸载时解除页面监听。
const removeOpen = bridge.onOpen(openDialog)
const removeError = bridge.onError(showError)
const removePrimaryColor = bridge.onPrimaryColor(updatePrimaryColor)
const removeBackground = bridge.onWindowBackground(applyBackground)
systemTheme.addEventListener('change', updateSystemTheme)
onUnmounted(() => {
  removeOpen()
  removeError()
  removePrimaryColor()
  removeBackground()
  systemTheme.removeEventListener('change', updateSystemTheme)
})
</script>

<template>
  <ZTooltipProvider>
    <CommandAppearanceDialog
      v-if="payload?.kind === 'command-appearance'"
      :open="true"
      :name="payload.name"
      :icon="payload.icon"
      :appearance="payload.appearance"
      :saving="saving"
      :error="error"
      @update:open="updateOpen"
      @save="submit"
    />
    <FloatingMessageBox
      v-else-if="payload?.kind === 'message-box'"
      :payload="payload"
      @ready="bridge.messageBoxReady"
      @respond="bridge.respondToMessageBox"
      @cancel="bridge.cancel"
    />
  </ZTooltipProvider>
</template>

<style>
html,
body,
#floating-dialog-app {
  height: 100%;
  overflow: hidden;
}
</style>
