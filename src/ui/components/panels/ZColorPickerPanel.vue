<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ColorAreaArea,
  ColorAreaRoot,
  ColorAreaThumb,
  ColorFieldInput,
  ColorFieldRoot,
  ColorSliderRoot,
  ColorSliderThumb,
  ColorSliderTrack,
  ColorSwatch,
  ColorSwatchPickerItem,
  ColorSwatchPickerItemIndicator,
  ColorSwatchPickerItemSwatch,
  ColorSwatchPickerRoot,
  colorToHex,
  convertToHsb,
  convertToHsl,
  convertToRgb,
  getAreaBackgroundStyle,
  isValidColor,
  parseColor,
  type Color
} from 'reka-ui'
import { Check } from 'lucide-vue-next'
import ZButton from '../ZButton.vue'
import { cn } from '../../utils/cn'
import { resolveContrastForeground } from '../../utils/theme'

type HsbColor = Extract<Color, { space: 'hsb' }>
type HslColor = Extract<Color, { space: 'hsl' }>

const HEX6_WITH_HASH_RE = /^#[0-9a-f]{6}$/i
const HEX6_BARE_RE = /^[0-9a-f]{6}$/i
const HEX3_WITH_HASH_RE = /^#[0-9a-f]{3}$/i
const HEX_TYPING_RE = /^#?[0-9a-f]{0,6}$/i

const props = withDefaults(
  defineProps<{
    /** 当前 6 位十六进制颜色值（#rrggbb）。 */
    modelValue?: string
    /** 可选快捷预设色值列表。 */
    presets?: string[]
    /** 面板顶部可选标题。 */
    title?: string
  }>(),
  {
    modelValue: '#000000'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  confirm: []
}>()

/**
 * 将任意合法颜色输入规范化为小写 6 位十六进制色值（#rrggbb）。
 *
 * @param raw 原始颜色字符串。
 * @param fallback 输入非法时的回退色值。
 * @returns 规范化后的 6 位小写十六进制色值。
 */
function normalizeHex6(raw: string | undefined, fallback = '#000000'): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) return fallback
  if (HEX6_WITH_HASH_RE.test(trimmed)) return trimmed.toLowerCase()
  if (HEX6_BARE_RE.test(trimmed)) return `#${trimmed.toLowerCase()}`
  if (HEX3_WITH_HASH_RE.test(trimmed)) {
    // 将 3 位简写十六进制扩展为标准 6 位格式。
    const expanded = trimmed
      .slice(1)
      .split('')
      .map((char) => char + char)
      .join('')
    return `#${expanded.toLowerCase()}`
  }
  if (isValidColor(trimmed)) {
    const parsed = parseColor(trimmed)
    return colorToHex({ ...parsed, alpha: 1 })
      .slice(0, 7)
      .toLowerCase()
  }
  return fallback
}

/**
 * 将 6 位十六进制色值转换为 HSB 色彩空间，并在无彩色时保留原有色相。
 *
 * @param hex 规范化后的 6 位十六进制色值。
 * @param preserveHue 当目标颜色饱和度或明度为 0 时要保留的色相角度。
 * @returns 对应的 HSB 色彩对象。
 */
function toHsbColor(hex: string, preserveHue?: number): HsbColor {
  const hsb = convertToHsb(parseColor(hex))
  // 纯黑、纯白或中性灰在 RGB 中不含色相信息，保留原色相避免滑块跳回 0° 红色。
  const hue = preserveHue !== undefined && (hsb.s === 0 || hsb.b === 0) ? preserveHue : hsb.h
  return {
    space: 'hsb',
    h: hue,
    s: hsb.s,
    b: hsb.b,
    alpha: 1
  }
}

const initialHex = normalizeHex6(props.modelValue)
// 本地维护 HSB 空间状态与最新 HEX，避免拖拽至纯黑/纯白时丢失色相或等待回流抖动。
const currentHex = ref<string>(initialHex)
const currentColor = ref<HsbColor>(toHsbColor(initialHex))
const hexInputDraft = ref<string>(initialHex)
const isHexInvalid = ref(false)

watch(
  () => props.modelValue,
  (nextValue) => {
    const normalized = normalizeHex6(nextValue, currentHex.value)
    if (normalized === currentHex.value) return
    currentHex.value = normalized
    currentColor.value = toHsbColor(normalized, currentColor.value.h)
    hexInputDraft.value = normalized
    isHexInvalid.value = false
  }
)

// 色相滑块始终传入高饱和纯色，确保在黑/白状态下仍可自由调节色相且手柄不丢失位置。
const hueSliderColor = computed<HslColor>(() => ({
  space: 'hsl',
  h: currentColor.value.h,
  s: 100,
  l: 50,
  alpha: 1
}))

const pureHueCss = computed<string>(() => `hsl(${Math.round(currentColor.value.h)}, 100%, 50%)`)

const areaStyle = computed<Record<string, string>>(() =>
  getAreaBackgroundStyle(currentColor.value, 'saturation', 'brightness', 'hsb')
)

const rgbReadout = computed<string>(() => {
  const rgb = convertToRgb(currentColor.value)
  return `RGB ${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)}`
})

const normalizedPresets = computed<string[]>(() => {
  if (!props.presets?.length) return []
  const seen = new Set<string>()
  const list: string[] = []
  for (const item of props.presets) {
    const trimmed = item.trim()
    if (!trimmed) continue
    const candidate = HEX6_BARE_RE.test(trimmed) ? `#${trimmed}` : trimmed
    if (!isValidColor(candidate)) continue
    const hex = normalizeHex6(candidate)
    if (seen.has(hex)) continue
    seen.add(hex)
    list.push(hex)
  }
  return list
})

/**
 * 写入新的 HSB 状态并在 6 位十六进制结果变化时实时向上派发。
 *
 * @param nextHsb 更新后的 HSB 色彩对象。
 * @returns 无返回值。
 */
function applyHsbColor(nextHsb: HsbColor): void {
  currentColor.value = {
    space: 'hsb',
    h: nextHsb.h,
    s: nextHsb.s,
    b: nextHsb.b,
    alpha: 1
  }
  const nextHex = colorToHex(currentColor.value).slice(0, 7).toLowerCase()
  hexInputDraft.value = nextHex
  isHexInvalid.value = false
  if (nextHex !== currentHex.value) {
    currentHex.value = nextHex
    emit('update:modelValue', nextHex)
  }
}

/**
 * 应用来自文本输入或快捷色点的 6 位十六进制色值。
 *
 * @param hex 合法的 6 位小写十六进制色值。
 * @returns 无返回值。
 */
function applyHexColor(hex: string): void {
  const nextHex = normalizeHex6(hex, currentHex.value)
  currentColor.value = toHsbColor(nextHex, currentColor.value.h)
  hexInputDraft.value = nextHex
  isHexInvalid.value = false
  if (nextHex !== currentHex.value) {
    currentHex.value = nextHex
    emit('update:modelValue', nextHex)
  }
}

/**
 * 响应二维饱和度×亮度选色面更新，强制沿用当前色相避免无彩色回跳。
 *
 * @param nextColor Reka UI ColorAreaRoot 派发的最新颜色对象。
 * @returns 无返回值。
 */
function handleAreaColorUpdate(nextColor: Color): void {
  const nextHsb = convertToHsb(nextColor)
  // 二维选色面只修改饱和度与明度，保留当前色相角度。
  applyHsbColor({
    space: 'hsb',
    h: currentColor.value.h,
    s: nextHsb.s,
    b: nextHsb.b,
    alpha: 1
  })
}

/**
 * 响应色相彩虹滑块更新，仅替换色相通道并保持当前饱和度与明度。
 *
 * @param nextColor Reka UI ColorSliderRoot 派发的最新色相颜色对象。
 * @returns 无返回值。
 */
function handleHueColorUpdate(nextColor: Color): void {
  const nextHue = convertToHsl(nextColor).h
  applyHsbColor({
    space: 'hsb',
    h: nextHue,
    s: currentColor.value.s,
    b: currentColor.value.b,
    alpha: 1
  })
}

/**
 * 响应 ColorFieldRoot 提交的十六进制颜色值。
 *
 * @param value Reka UI ColorFieldRoot 输出的格式化颜色字符串。
 * @returns 无返回值。
 */
function handleFieldCommit(value: string): void {
  applyHexColor(value)
}

/**
 * 监听 HEX 输入框实时键入：对完整 6 位色值即时预览，并对非法字符给出校验反馈。
 *
 * @param event 原生输入事件。
 * @returns 无返回值。
 */
function handleHexRawInput(event: Event): void {
  const target = event.target as HTMLInputElement | null
  if (!target) return
  const raw = target.value.trim()
  hexInputDraft.value = raw

  // 输满标准 6 位十六进制（含 #）时立即联动选色面与预览。
  if (HEX6_WITH_HASH_RE.test(raw)) {
    applyHexColor(raw)
    return
  }

  // 尚在输入合法前缀时不报错，出现非十六进制字符或超长时标记校验异常。
  isHexInvalid.value = !HEX_TYPING_RE.test(raw)
}

/**
 * 在 HEX 输入框失焦或回车时兼容无 # 前缀的 6 位十六进制并复位校验态。
 *
 * @returns 无返回值。
 */
function commitDraftOrReset(): void {
  const trimmed = hexInputDraft.value.trim()
  if (HEX6_BARE_RE.test(trimmed)) {
    applyHexColor(`#${trimmed}`)
    return
  }
  isHexInvalid.value = false
  hexInputDraft.value = currentHex.value
}

/**
 * 响应快捷预设色点点击。
 *
 * @param value Reka UI ColorSwatchPickerRoot 派发的选中色值。
 * @returns 无返回值。
 */
function handlePresetSelect(value: unknown): void {
  if (typeof value !== 'string' || !isValidColor(value)) return
  applyHexColor(value)
}

/**
 * 确认当前选定颜色并通知宿主关闭跨窗浮层。
 *
 * @returns 无返回值。
 */
function handleConfirm(): void {
  // 点击确定前先尝试提交可能尚未失焦的 6 位裸十六进制草稿。
  commitDraftOrReset()
  emit('confirm')
}
</script>

<template>
  <div class="w-[244px] font-sans text-[var(--z-fg)] select-none">
    <div class="px-3 pt-3 pb-2.5">
      <div v-if="title" class="mb-2 flex items-center justify-between">
        <span class="truncate text-[12px] font-medium leading-none text-[var(--z-fg-secondary)]">
          {{ title }}
        </span>
      </div>

      <!-- 二维饱和度 × 亮度选色面 -->
      <ColorAreaRoot
        :model-value="currentColor"
        color-space="hsb"
        x-channel="saturation"
        y-channel="brightness"
        class="block"
        @update:color="handleAreaColorUpdate"
      >
        <ColorAreaArea
          :style="areaStyle"
          class="relative h-[144px] w-full cursor-crosshair overflow-hidden rounded-[8px] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.14)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16)]"
        >
          <ColorAreaThumb
            :style="{ backgroundColor: currentHex }"
            class="block size-[16px] cursor-grab rounded-full border-[2px] border-solid border-white shadow-[0_1px_4px_rgba(0,0,0,0.44),0_0_0_1px_rgba(0,0,0,0.22)] outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--z-popover)]"
          />
        </ColorAreaArea>
      </ColorAreaRoot>

      <!-- 色相彩虹滑块 -->
      <ColorSliderRoot
        as="div"
        :model-value="hueSliderColor"
        channel="hue"
        color-space="hsl"
        class="relative mt-2.5 flex h-[16px] w-full touch-none items-center select-none"
        @update:color="handleHueColorUpdate"
      >
        <ColorSliderTrack
          as="div"
          class="relative h-[12px] w-full cursor-pointer overflow-hidden rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.15)]"
        />
        <ColorSliderThumb
          as="div"
          :style="{ backgroundColor: pureHueCss }"
          class="block size-[15px] cursor-grab rounded-full border-[2px] border-solid border-white shadow-[0_1px_3px_rgba(0,0,0,0.4),0_0_0_1px_rgba(0,0,0,0.2)] outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--z-popover)]"
        />
      </ColorSliderRoot>

      <!-- 实时预览色块 + HEX 输入框 -->
      <div class="mt-2.5 flex items-center gap-2">
        <ColorSwatch
          :color="currentHex"
          label="当前颜色预览"
          class="size-[28px] shrink-0 rounded-[6px] border border-solid border-[color-mix(in_srgb,var(--z-fg)_18%,transparent)] bg-[var(--reka-color-swatch-color)] shadow-[var(--z-shadow-xs)]"
        />

        <ColorFieldRoot
          :model-value="currentHex"
          disable-wheel-change
          class="min-w-0 flex-1"
          @update:model-value="handleFieldCommit"
        >
          <div
            :class="
              cn(
                'flex h-[28px] items-center rounded-[7px] border border-solid bg-[var(--z-field-bg)] px-2 shadow-[var(--z-field-shadow)] transition-[background-color,border-color,box-shadow] duration-150 focus-within-ring:bg-[var(--z-field-focus)] focus-within-ring:border-[var(--z-accent)] focus-within-ring:shadow-[var(--z-focus-inset-shadow)]',
                isHexInvalid
                  ? 'border-[var(--z-danger)] focus-within-ring:border-[var(--z-danger)] focus-within-ring:shadow-[inset_0_0_0_0.5px_var(--z-danger)]'
                  : 'border-[var(--z-field-border)] hover:bg-[var(--z-field-hover)] hover:border-[var(--z-field-border-hover)]'
              )
            "
          >
            <span
              class="mr-1.5 shrink-0 text-[10px] font-semibold tracking-[0.04em] text-[var(--z-fg-muted)] select-none"
            >
              HEX
            </span>
            <ColorFieldInput
              aria-label="十六进制颜色值"
              placeholder="#000000"
              maxlength="7"
              spellcheck="false"
              autocomplete="off"
              class="w-full min-w-0 border-0 bg-transparent p-0 font-mono text-[12px] tracking-[0.02em] tabular-nums text-[var(--z-fg)] outline-none placeholder:text-[var(--z-fg-placeholder)]"
              @input="handleHexRawInput"
              @blur="commitDraftOrReset"
              @keydown.enter="commitDraftOrReset"
            />
          </div>
        </ColorFieldRoot>
      </div>

      <!-- 快捷预设色点 -->
      <ColorSwatchPickerRoot
        v-if="normalizedPresets.length > 0"
        :model-value="currentHex"
        orientation="horizontal"
        aria-label="快捷颜色"
        class="mt-2.5 flex flex-wrap items-center gap-[7px] outline-none"
        @update:model-value="handlePresetSelect"
      >
        <ColorSwatchPickerItem
          v-for="preset in normalizedPresets"
          :key="preset"
          :value="preset"
          class="relative inline-flex size-[20px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 outline-none transition-transform duration-150 ease-out hover:scale-110 focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--z-popover)] motion-reduce:transition-none"
        >
          <ColorSwatchPickerItemSwatch
            class="size-full rounded-full bg-[var(--reka-color-swatch-color)] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.16)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.22)]"
          />
          <ColorSwatchPickerItemIndicator
            class="pointer-events-none absolute inset-0 inline-flex items-center justify-center rounded-full ring-2 ring-[var(--z-accent)] ring-offset-1 ring-offset-[var(--z-popover)]"
          >
            <Check
              class="size-3 drop-shadow-[0_1px_1px_rgba(0,0,0,0.3)]"
              :style="{ color: resolveContrastForeground(preset) }"
              :stroke-width="2.75"
            />
          </ColorSwatchPickerItemIndicator>
        </ColorSwatchPickerItem>
      </ColorSwatchPickerRoot>
    </div>

    <div
      class="flex items-center justify-between gap-2 border-t border-solid border-[var(--z-divider)] px-3 py-2"
    >
      <span class="font-mono text-[11px] tabular-nums text-[var(--z-fg-muted)]">
        {{ rgbReadout }}
      </span>
      <ZButton variant="solid" size="xs" @click="handleConfirm">确定</ZButton>
    </div>
  </div>
</template>
