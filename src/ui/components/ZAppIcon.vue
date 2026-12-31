<script lang="ts">
// 网格和长列表共享分词器，避免每个有正常图片的应用都创建一个 Intl 实例。
const graphemeSegmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

// 占位图标与系统指令共用实色底和白色字形的视觉风格。
const PLACEHOLDER_PALETTE = [
  '#2E7CE8',
  '#29A65B',
  '#E35648',
  '#8C54EA',
  '#DE8A18',
  '#209C8B',
  '#6355DC',
  '#E86F24'
] as const

// 名称为空或全空白时使用的中性灰蓝底色。
const EMPTY_PLACEHOLDER_BG = '#6E7B8C'

// 启用双字符拉丁/数字缩写（如 VS、7Z）的最小像素尺寸阈值。
const DOUBLE_INITIAL_MIN_SIZE = 36

// 主进程会缓存提取失败 30 秒。每次重试都等负缓存过期，且只安排两次重试。
const LOCAL_ICON_RETRY_DELAYS_MS = [31_000, 62_000]

/** 占位内容视觉类型，用于区分四宫格空态与不同字形的字号及字重比例。 */
type PlaceholderGlyphKind = 'empty' | 'double-latin' | 'single-latin' | 'grapheme'
</script>

<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type CSSProperties,
  type HTMLAttributes
} from 'vue'
import { cn } from '../utils/cn'
import ZAdaptiveIcon from './ZAdaptiveIcon.vue'

/** 图标外框尺寸：数字表示像素宽高，'fill' 表示填满父容器并按容器尺寸自适应圆角与字号。 */
export type ZAppIconSize = number | 'fill'

defineOptions({
  name: 'ZAppIcon',
  inheritAttrs: false
})

const props = withDefaults(
  defineProps<{
    /** 图标地址（支持本地协议、HTTP 或 Data URL）；为空时直接渲染占位内容。 */
    src?: string | null
    /** 应用或指令名称，用于提取通用首字占位。 */
    name?: string | null
    /** 图标外框尺寸（支持如 24/28/32/36/40/44/64 等像素数字，或 'fill' 填满父盒）。 */
    size?: ZAppIconSize
    /** 图标替代文本；为空时视为装饰性图标。 */
    alt?: string
    /** 图标加载策略，透传给 ZAdaptiveIcon。 */
    loading?: 'eager' | 'lazy'
    /** 浏览器图像解码策略，透传给 ZAdaptiveIcon。 */
    decoding?: 'sync' | 'async' | 'auto'
    /** 浏览器资源抓取优先级，透传给底层图片元素。 */
    fetchpriority?: 'high' | 'low' | 'auto'
    /** 强制在暗色模式下反色，透传给 ZAdaptiveIcon。 */
    forceAdaptive?: boolean
    /** 根容器附加样式类。 */
    class?: HTMLAttributes['class']
  }>(),
  {
    src: undefined,
    name: undefined,
    size: 36,
    alt: '',
    loading: undefined,
    decoding: undefined,
    fetchpriority: undefined,
    forceAdaptive: false,
    class: undefined
  }
)

const emit = defineEmits<{
  (e: 'error', event: Event): void
}>()

defineSlots<{
  /** 自定义无图或加载失败时的兜底内容（供文件、插件等专用语义图标使用）。 */
  fallback?: (props: { initial: string }) => unknown
}>()

/**
 * 从应用或指令名称中提取用于占位展示的首字。
 * 去除前导空白并按完整字素簇切分以避免截断多码点 emoji，英文字母统一大写，空名称回退为 '?'。
 *
 * @param name 应用或指令名称。
 * @returns 用于首字占位展示的单个可见字素。
 */
function extractDisplayInitial(name?: string | null): string {
  // 先剔除前导空白，避免空白前缀渲染为空字符。
  const trimmed = name?.trimStart()
  if (!trimmed) return '?'

  // 优先按字素簇取首字，保留代理对、旗帜、变体选择符与 ZWJ 组合 emoji 的完整性。
  const firstGrapheme = graphemeSegmenter
    ? graphemeSegmenter.segment(trimmed)[Symbol.iterator]().next().value?.segment
    : Array.from(trimmed)[0]

  if (!firstGrapheme) return '?'
  return firstGrapheme.toUpperCase()
}

/**
 * 为较大尺寸的英文/数字应用名提取常见双字符简称（如 VS Code -> VS、7-Zip -> 7Z）。
 * 仅处理以 ASCII 字母或数字开头的名称，不破坏普通单词（如 Figma -> F）或文件名后缀（如 app.exe -> A）。
 *
 * @param trimmedName 已去除首尾空白的应用或指令名称。
 * @returns 符合常见简称规则的双字符大写缩写；不适用时返回 null。
 */
function extractCompactLatinLabel(trimmedName: string): string | null {
  // 仅对 ASCII 字母或数字开头的名称尝试提取双字符缩写。
  const leadingMatch = trimmedName.match(/^([A-Za-z0-9]+)(?:[\s\-_/]+([A-Za-z0-9]))?/)
  if (!leadingMatch) return null

  const [, first, second] = leadingMatch
  if (second) {
    // 首个词本身已是双字符大写缩写或数字组合（如 VS Code、3D Max）时直接保留，避免误拼为 VC。
    if (/^[A-Z0-9]{2}$/.test(first)) return first
    return (first[0] + second).toUpperCase()
  }

  // 独立双字符简称（如 VS、QQ、AI）直接大写展示，纯数字名称仍取首字。
  if (first.length === 2 && /[A-Za-z]/.test(first)) {
    return first.toUpperCase()
  }
  // 识别紧凑驼峰缩写前缀（如 VSCode -> VS）与数字+大写首字母组合（如 1Password -> 1P）。
  if (/^[A-Z]{3}[a-z]/.test(first) || /^[0-9][A-Z]/.test(first)) {
    return first.slice(0, 2)
  }

  return null
}

/**
 * 基于应用或指令名称确定性地计算扁平占位底色。
 * 空名称或全空白固定回退中性灰蓝；其余名称经 FNV-1a 哈希映射到已确认的实色调色板。
 *
 * @param name 应用或指令名称。
 * @returns 十六进制实色背景值。
 */
function resolvePlaceholderColor(name?: string | null): string {
  // 空白名称统一使用中性灰蓝底色承载四宫格占位图形。
  const normalized = name?.trim().toLowerCase()
  if (!normalized) return EMPTY_PLACEHOLDER_BG

  // 使用 FNV-1a 32 位哈希确保同一名称跨次渲染颜色恒定且不同名称分布均衡。
  let hash = 0x811c9dc5
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }

  return PLACEHOLDER_PALETTE[(hash >>> 0) % PLACEHOLDER_PALETTE.length]
}

/**
 * 按 54px 基准（单英文 30px、中文 27px、双字符 22px）等比缩放缺图占位字号。
 *
 * @param size 图标外框像素尺寸。
 * @param glyphKind 当前占位字形类型。
 * @returns 适配缩略图最小可读尺寸的字号像素值。
 */
function resolvePlaceholderFontSize(size: number, glyphKind: PlaceholderGlyphKind): number {
  // 按已确认 54px 基准比例映射不同字形字号，确保缩略图与常规图标均清晰可读。
  const baseFont = glyphKind === 'double-latin' ? 22 : glyphKind === 'single-latin' ? 30 : 27
  const proportionalFont = Math.round((size * baseFont) / 54)
  const minFont = size >= 20 ? 10 : 7
  return Math.max(minFont, proportionalFont)
}

const isFill = computed(() => props.size === 'fill')

const safeNumericSize = computed(() => {
  const numericSize = typeof props.size === 'number' ? props.size : 36
  return Number.isFinite(numericSize) && numericSize > 0 ? numericSize : 36
})

const activeSrc = computed(() => {
  const raw = props.src
  return raw && raw.trim().length > 0 ? raw : ''
})

const rootRef = shallowRef<HTMLDivElement | null>(null)
const imageFailed = ref(false)
const showImage = computed(() => Boolean(activeSrc.value) && !imageFailed.value)
let retryCount = 0
let retryTimer: ReturnType<typeof setTimeout> | undefined
const trimmedName = computed(() => props.name?.trim() ?? '')
const initial = computed(() => extractDisplayInitial(props.name))
const hasAlt = computed(() => Boolean(props.alt && props.alt.trim().length > 0))
const placeholderBg = computed(() => resolvePlaceholderColor(props.name))

const placeholderModel = computed<{ text: string; kind: PlaceholderGlyphKind }>(() => {
  // 空名称或全空白交由四宫格几何图形呈现。
  if (!trimmedName.value) {
    return { text: '', kind: 'empty' }
  }

  // 仅在足够大的确定像素尺寸下启用双字符拉丁简称；小尺寸与 fill 自适应盒一律保持单字清晰度。
  if (!isFill.value && safeNumericSize.value >= DOUBLE_INITIAL_MIN_SIZE) {
    const compact = extractCompactLatinLabel(trimmedName.value)
    if (compact) {
      return { text: compact, kind: 'double-latin' }
    }
  }

  const single = initial.value
  const kind: PlaceholderGlyphKind = /^[A-Za-z0-9]$/.test(single) ? 'single-latin' : 'grapheme'
  return { text: single, kind }
})

/**
 * 取消当前图源尚未开始的重试。
 * @returns 无返回值。
 */
function cancelImageRetry(): void {
  clearTimeout(retryTimer)
  retryTimer = undefined
}

watch(activeSrc, () => {
  // 新图源独立计算失败和重试状态，旧计时器不得重新挂载图片。
  cancelImageRetry()
  retryCount = 0
  imageFailed.value = false
})
onBeforeUnmount(cancelImageRetry)

const rootStyle = computed<CSSProperties | undefined>(() => {
  if (isFill.value) return undefined
  // 常规图片仅计算外框尺寸，避免长列表中为每一张真实图片分词。
  const size = safeNumericSize.value
  const radius = size <= 16 ? 2 : size <= 28 ? 6 : Math.min(14, Math.round((size * 12) / 54))
  return {
    width: `${size}px`,
    height: `${size}px`,
    '--z-app-icon-radius': `${radius}px`
  } as CSSProperties
})

const placeholderStyle = computed<CSSProperties>(() => ({
  backgroundColor: placeholderBg.value,
  '--z-app-icon-font-size': isFill.value
    ? undefined
    : `${resolvePlaceholderFontSize(safeNumericSize.value, placeholderModel.value.kind)}px`
}))

/**
 * 处理当前图片的加载失败，显示兜底并为本地图标协议安排有限重试。
 *
 * @param event 底层图片加载失败事件。
 * @returns 无返回值。
 */
function handleImageError(event: Event): void {
  const src = activeSrc.value
  const image = event.target as HTMLImageElement | null
  // 同一 URL 的旧图片也可能发出迟到错误，只有仍挂载在容器里的图片可以切换显示状态。
  if (!src || imageFailed.value || !rootRef.value || image?.parentNode !== rootRef.value) return
  if (image.getAttribute('src') !== src) return

  // 立即回退占位，等待负缓存过期后用原 URL 重新挂载图片。
  imageFailed.value = true
  const retryDelay = LOCAL_ICON_RETRY_DELAYS_MS[retryCount]
  if (src.startsWith('ztools-icon://') && retryDelay !== undefined) {
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      retryCount += 1
      imageFailed.value = false
    }, retryDelay)
  }

  // 保持每次图源切换后的首次错误通知，后台重试失败仍由组件自己处理。
  if (retryCount === 0) emit('error', event)
}
</script>

<template>
  <div
    ref="rootRef"
    :class="
      cn(
        'z-app-icon relative box-border inline-flex items-center justify-center',
        isFill
          ? 'z-app-icon-fill size-full min-h-0 min-w-0'
          : 'shrink-0 rounded-[var(--z-app-icon-radius)]',
        props.class
      )
    "
    :style="rootStyle"
    v-bind="$attrs"
  >
    <ZAdaptiveIcon
      v-if="showImage"
      :key="activeSrc"
      :src="activeSrc"
      :alt="alt"
      :loading="loading"
      :decoding="decoding"
      :fetchpriority="fetchpriority"
      :force-adaptive="forceAdaptive"
      draggable="false"
      class="z-app-icon-img size-full object-contain"
      @error="handleImageError"
    />
    <slot v-else-if="$slots.fallback" name="fallback" :initial="initial" />
    <div
      v-else
      :class="
        cn(
          'z-app-icon-placeholder box-border flex size-full items-center justify-center overflow-hidden leading-none text-white select-none',
          placeholderModel.kind === 'double-latin'
            ? 'z-app-icon-placeholder-double font-extrabold tracking-[-0.025em]'
            : placeholderModel.kind === 'single-latin'
              ? 'z-app-icon-placeholder-latin font-extrabold'
              : 'z-app-icon-placeholder-grapheme font-bold'
        )
      "
      :style="placeholderStyle"
      :role="hasAlt ? 'img' : undefined"
      :aria-label="hasAlt ? alt : undefined"
      :aria-hidden="hasAlt ? undefined : 'true'"
    >
      <svg
        v-if="placeholderModel.kind === 'empty'"
        class="z-app-icon-empty-motif size-full"
        viewBox="0 0 54 54"
        fill="none"
        aria-hidden="true"
      >
        <rect x="11.5" y="11.5" width="13.5" height="13.5" rx="3.4" fill="currentColor" />
        <rect x="29" y="11.5" width="13.5" height="13.5" rx="3.4" fill="currentColor" />
        <rect x="11.5" y="29" width="13.5" height="13.5" rx="3.4" fill="currentColor" />
        <rect x="29" y="29" width="13.5" height="13.5" rx="3.4" fill="currentColor" />
      </svg>
      <span v-else class="z-app-icon-glyph" :aria-hidden="hasAlt ? 'true' : undefined">{{
        placeholderModel.text
      }}</span>
    </div>
  </div>
</template>

<style scoped>
.z-app-icon-fill {
  container-type: size;
}

.z-app-icon-img,
.z-app-icon-placeholder {
  border-radius: inherit;
}

.z-app-icon-fill > .z-app-icon-img,
.z-app-icon-fill > .z-app-icon-placeholder {
  border-radius: var(--z-app-icon-radius, clamp(2px, 22.22cqmin, 14px));
}

.z-app-icon-placeholder {
  font-size: var(--z-app-icon-font-size, 18px);
}

.z-app-icon-fill > .z-app-icon-placeholder-latin {
  font-size: var(--z-app-icon-font-size, clamp(7px, 54cqmin, 34px));
}

.z-app-icon-fill > .z-app-icon-placeholder-grapheme {
  font-size: var(--z-app-icon-font-size, clamp(7px, 49cqmin, 30px));
}
</style>
