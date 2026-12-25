<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useColorScheme } from '../composables/useColorScheme'

defineOptions({
  name: 'ZAdaptiveIcon',
  inheritAttrs: false
})

interface ImageAnalysisResult {
  isSimpleIcon: boolean
  mainColor: string | null
  isDark: boolean
  needsAdaptation: boolean
}

type AnalyzeImageFn = (src: string) => Promise<ImageAnalysisResult>

const props = defineProps<{
  /** 图标地址（支持本地协议、HTTP 或 Data URL）。 */
  src: string
  /** 图标替代文本。 */
  alt?: string
  /** 图标加载策略，传 lazy 时进入视口附近再设置 src。 */
  loading?: 'eager' | 'lazy'
  /** 浏览器图像解码策略。 */
  decoding?: 'sync' | 'async' | 'auto'
  /** 强制在暗色模式下反色，跳过主进程像素分析。 */
  forceAdaptive?: boolean
}>()

const emit = defineEmits<{
  (e: 'error', event: Event): void
}>()

/**
 * 解析内置插件或主渲染进程上下文中的图片颜色分析桥接函数。
 *
 * @returns 可用的图片分析方法，未注入时返回 undefined。
 */
function resolveAnalyzeImageBridge(): AnalyzeImageFn | undefined {
  // 优先读取内置插件 internal 桥接，否则回退主渲染进程桥接。
  const ztools = (
    window as Window & {
      ztools?: {
        internal?: { analyzeImage?: AnalyzeImageFn }
        analyzeImage?: AnalyzeImageFn
      }
    }
  ).ztools
  return ztools?.internal?.analyzeImage ?? ztools?.analyzeImage
}

const { isDark } = useColorScheme()
const imgRef = ref<HTMLImageElement | null>(null)
const analysisResult = ref<ImageAnalysisResult | null>(null)
const isAnalyzing = ref(false)
const isVisible = ref(false)
const shouldLoad = ref(props.loading !== 'lazy')
const isLoaded = ref(false)
const isFading = ref(false)
let observer: IntersectionObserver | null = null

const isLazy = computed(() => props.loading === 'lazy')
const renderedSrc = computed(() => (shouldLoad.value ? props.src : undefined))

/**
 * 调用宿主图片分析接口检测单色图标在当前主题下是否需要反色适配。
 *
 * @returns 分析流程完成后结束的 Promise。
 */
async function analyzeImage(): Promise<void> {
  // 强制反色、无有效源、未触发加载或分析进行中时直接跳过。
  if (props.forceAdaptive || isAnalyzing.value || !props.src || !shouldLoad.value) return
  const bridge = resolveAnalyzeImageBridge()
  if (!bridge) return

  isAnalyzing.value = true
  try {
    const result = await bridge(props.src)
    analysisResult.value = result
  } catch {
    analysisResult.value = null
  } finally {
    isAnalyzing.value = false
  }
}

/**
 * 在元素已进入可见区时启动懒加载与图标颜色分析。
 *
 * @returns 无返回值。
 */
function analyzeIfVisible(): void {
  // 仅当元素在视口附近时才触发加载与主进程分析，避免离屏图标开销。
  if (isVisible.value) {
    shouldLoad.value = true
    void analyzeImage()
  }
}

const adaptiveClass = computed(() => {
  if (props.forceAdaptive) {
    return 'force-adaptive'
  }

  if (!analysisResult.value?.needsAdaptation) {
    return ''
  }

  // 图标主色与当前背景明暗相同时反色（深色图标在暗色模式反色，浅色图标在亮色模式反色）。
  return analysisResult.value.isDark === isDark.value ? 'adaptive-invert' : ''
})

/**
 * 同步当前图标的加载完成状态，包含同步命中浏览器缓存的场景。
 *
 * @returns 无返回值。
 */
function syncLoadedState(): void {
  const image = imgRef.value
  // 懒加载尚未写入真实 src 时保持未加载态，避免占位状态提前隐藏。
  isLoaded.value = Boolean(
    shouldLoad.value && props.src && image?.complete && image.naturalWidth > 0
  )
}

/**
 * 图片加载完成后同步显示态，并在初次完成加载时启用淡入动画标记。
 *
 * @returns 无返回值。
 */
function onLoad(): void {
  const wasLoaded = isLoaded.value
  syncLoadedState()
  // 仅在从未加载变为已加载时触发淡入，避免缓存命中时重复闪烁。
  if (!wasLoaded && isLoaded.value) isFading.value = true
}

/**
 * 处理图标加载失败并通知调用方展示兜底内容。
 *
 * @param event 原生图片加载失败事件。
 * @returns 无返回值。
 */
function onError(event: Event): void {
  // 仅当真实图源加载失败时解除隐藏并向外转发错误。
  if (shouldLoad.value && props.src) isLoaded.value = true
  emit('error', event)
}

/**
 * 切换实际图源后重置淡入状态并检查是否已命中缓存。
 *
 * @returns 无返回值。
 */
function onRenderedSrcChange(): void {
  // 新 src 写入 DOM 后先清除旧淡入标记，再检查同步缓存命中。
  isFading.value = false
  syncLoadedState()
}

/**
 * 清理视口交叉观察器以释放 DOM 引用。
 *
 * @returns 无返回值。
 */
function cleanupObserver(): void {
  // 卸载或重复初始化前断开既有观察器。
  if (observer) {
    observer.disconnect()
    observer = null
  }
}

/**
 * 初始化视口交叉观察器，用于延迟触发懒加载及离屏图标颜色分析。
 *
 * @returns 无返回值。
 */
function setupObserver(): void {
  cleanupObserver()
  if (!imgRef.value) return

  // 非浏览器测试环境缺少 IntersectionObserver 时直接回退为立即加载与分析。
  if (typeof IntersectionObserver === 'undefined') {
    isVisible.value = true
    shouldLoad.value = true
    void analyzeImage()
    return
  }

  observer = new IntersectionObserver(
    (entries) => {
      const entry = entries[0]
      if (entry?.isIntersecting) {
        isVisible.value = true
        shouldLoad.value = true
        if (!analysisResult.value && props.src) {
          void analyzeImage()
        }
      } else {
        isVisible.value = false
      }
    },
    {
      // 提前 200px 进入加载与分析窗口，兼顾长列表性能与滚动顺滑度。
      rootMargin: '200px'
    }
  )

  observer.observe(imgRef.value)
}

watch(renderedSrc, onRenderedSrcChange, { flush: 'post' })

watch(
  () => props.src,
  () => {
    analysisResult.value = null
    shouldLoad.value = !isLazy.value || isVisible.value
    analyzeIfVisible()
  }
)

watch(
  () => props.loading,
  () => {
    shouldLoad.value = !isLazy.value || isVisible.value
    analyzeIfVisible()
  }
)

onMounted(() => {
  syncLoadedState()
  setupObserver()
})

onBeforeUnmount(() => {
  cleanupObserver()
})
</script>

<template>
  <img
    ref="imgRef"
    :src="renderedSrc"
    :data-src="isLazy ? src : undefined"
    :alt="alt ?? ''"
    :loading="loading"
    :decoding="decoding"
    :class="[
      'adaptive-icon',
      'z-img-fade',
      adaptiveClass,
      { 'is-loaded': isLoaded, 'is-fading': isFading }
    ]"
    v-bind="$attrs"
    @load="onLoad"
    @error="onError"
  />
</template>

<style scoped>
.adaptive-icon {
  background: transparent;
  display: block;
}

@media (prefers-reduced-motion: no-preference) {
  /* 淡入至搜索框头像给定的透明度，同时保留按钮既有过渡属性。 */
  .adaptive-icon.is-fading.search-btn {
    animation: z-adaptive-icon-fade-in 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  @keyframes z-adaptive-icon-fade-in {
    from {
      opacity: 0;
    }
  }

  .adaptive-icon.is-loaded.plugin-logo:not(.search-btn) {
    transition:
      border-radius 0.24s ease,
      var(--z-img-fade-transition);
  }

  .adaptive-icon.is-loaded.app-icon.transition-transform {
    transition:
      transform 150ms ease-out,
      var(--z-img-fade-transition);
  }
}

/* 单色图标在同明暗背景下反色 */
.adaptive-icon.adaptive-invert {
  filter: invert(1) brightness(1.1);
}

/* 强制自适应模式 - 仅在深色模式下应用 */
@media (prefers-color-scheme: dark) {
  .adaptive-icon.force-adaptive {
    filter: invert(1) brightness(1.1);
  }
}
</style>
