import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import {
  applyAcrylicOverlay,
  applyPrimaryColor,
  applyWindowMaterial,
  detectAndApplyOS,
  normalizePrimaryColor,
  type DesktopOS,
  type PrimaryColorName,
  type WindowMaterialType
} from '../utils/theme'

/**
 * 窗口外观初始化配置。
 */
export interface WindowBootstrapOptions {
  /** 查询当前窗口材质（仅 Windows 11 可能返回 acrylic）。 */
  getWindowMaterial?: () => Promise<string> | string
  /** 监听窗口材质变化，返回取消监听函数。 */
  onMaterialChange?: (listener: (material: string) => void) => (() => void) | void
  /** 读取初始主题色配置。 */
  getInitialPrimaryColor?: () => Promise<{ primaryColor?: unknown; customColor?: string } | null>
  /** 监听主题色变更，返回取消监听函数。 */
  onPrimaryColorChange?: (
    listener: (payload: { primaryColor: string; customColor?: string }) => void
  ) => (() => void) | void
  /** 是否在 Windows 亚克力模式下自动注入柔和叠色遮罩。 */
  acrylicOverlay?: boolean
}

/**
 * 统一处理所有渲染窗口的平台标识、窗口材质、主题色与明暗刷新样板逻辑。
 *
 * @param options 窗口数据与事件接入选项。
 * @returns 当前平台、材质与主题色的响应式状态。
 */
export function useWindowBootstrap(options: WindowBootstrapOptions = {}): {
  os: DesktopOS
  material: Ref<WindowMaterialType>
  primaryColor: Ref<PrimaryColorName>
} {
  // 立即写入 html.os-*，避免首帧闪烁。
  const os = detectAndApplyOS()
  const material = ref<WindowMaterialType>('none')
  const primaryColor = ref<PrimaryColorName>('green')
  const customColor = ref<string | undefined>(undefined)

  const disposers: Array<() => void> = []

  /**
   * 同步材质到 DOM 属性及可选亚克力遮罩。
   *
   * @param nextMaterial 新材质标识。
   * @returns 无返回值。
   */
  const syncMaterial = (nextMaterial: string): void => {
    const normalized: WindowMaterialType =
      nextMaterial === 'acrylic' || nextMaterial === 'mica' ? nextMaterial : 'none'
    material.value = normalized
    applyWindowMaterial(normalized)
    if (options.acrylicOverlay) {
      applyAcrylicOverlay(normalized)
    }
  }

  /**
   * 同步主题色与自定义色到 DOM。
   *
   * @param nextColor 主题色标识。
   * @param nextCustom 可选自定义色值。
   * @returns 无返回值。
   */
  const syncPrimaryColor = (nextColor: unknown, nextCustom?: string): void => {
    const normalized = normalizePrimaryColor(nextColor)
    primaryColor.value = normalized
    if (typeof nextCustom === 'string') {
      customColor.value = nextCustom
    }
    applyPrimaryColor(normalized, customColor.value)
  }

  onMounted(async () => {
    // 监听系统明暗切换：自定义色与亚克力遮罩需要在暗/亮切换时重算。
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const handleSchemeChange = (): void => {
      if (primaryColor.value === 'custom' && customColor.value) {
        applyPrimaryColor('custom', customColor.value)
      }
      if (options.acrylicOverlay) {
        applyAcrylicOverlay(material.value)
      }
    }
    media.addEventListener('change', handleSchemeChange)
    disposers.push(() => media.removeEventListener('change', handleSchemeChange))

    // 订阅宿主材质变化事件。
    if (options.onMaterialChange) {
      const dispose = options.onMaterialChange((next) => syncMaterial(next))
      if (typeof dispose === 'function') disposers.push(dispose)
    }

    // 订阅宿主主题色变化事件。
    if (options.onPrimaryColorChange) {
      const dispose = options.onPrimaryColorChange((payload) => {
        syncPrimaryColor(payload.primaryColor, payload.customColor)
      })
      if (typeof dispose === 'function') disposers.push(dispose)
    }

    // 并行拉取初始材质与主题色。
    const tasks: Array<Promise<void>> = []
    if (options.getWindowMaterial && os === 'windows') {
      tasks.push(
        Promise.resolve(options.getWindowMaterial())
          .then((mat) => syncMaterial(mat))
          .catch(() => syncMaterial('none'))
      )
    }
    if (options.getInitialPrimaryColor) {
      tasks.push(
        options
          .getInitialPrimaryColor()
          .then((cfg) => {
            if (cfg) syncPrimaryColor(cfg.primaryColor, cfg.customColor)
          })
          .catch(() => {})
      )
    }
    await Promise.all(tasks)
  })

  onBeforeUnmount(() => {
    // 释放所有事件监听。
    for (const dispose of disposers) {
      dispose()
    }
    disposers.length = 0
  })

  return { os, material, primaryColor }
}
