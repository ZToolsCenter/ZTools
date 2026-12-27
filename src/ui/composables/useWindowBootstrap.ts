import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { useColorScheme } from './useColorScheme'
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
  /** 迁移前引导窗口随页面加载的只读外观参数。 */
  initialAppearance?: URLSearchParams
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
  const { isDark } = useColorScheme()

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
    applyPrimaryColor(normalized, customColor.value, isDark.value)
  }

  // 引导页在通用 IPC 注册前显示，首帧渲染前直接应用宿主快照。
  const initial = options.initialAppearance
  if (initial) {
    if (os === 'windows') syncMaterial(initial.get('material') ?? 'none')
    syncPrimaryColor(initial.get('primaryColor'), initial.get('customColor') ?? undefined)
  }

  // 监听双轨明暗切换（html.dark / html.light 与系统媒体查询）：自定义色与亚克力遮罩需同步重算。
  watch(isDark, (dark) => {
    if (primaryColor.value === 'custom' && customColor.value) {
      applyPrimaryColor('custom', customColor.value, dark)
    }
    if (options.acrylicOverlay) {
      applyAcrylicOverlay(material.value)
    }
  })

  onMounted(async () => {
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
