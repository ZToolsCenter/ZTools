<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, queuePostFlushCb, ref, watch } from 'vue'
import type {
  FloatingPopoverPrimitiveValue,
  FloatingPopoverSelectOption
} from '@shared/floatingPopover'
import { ListboxContent, ListboxItem, ListboxItemIndicator, ListboxRoot } from 'reka-ui'
import { Check } from 'lucide-vue-next'
import { cn } from '../../utils/cn'

const props = withDefaults(
  defineProps<{
    /** 当前已选值列表。 */
    values: FloatingPopoverPrimitiveValue[]
    /** 候选选项列表。 */
    options: FloatingPopoverSelectOption[]
    /** 无可选项时的空态提示文案。 */
    emptyText?: string
    /** 面板最小宽度（像素）。 */
    minWidth?: number
    /** 面板最大宽度（像素）。 */
    maxWidth?: number
    /** 选项列表区域最大高度（像素）。 */
    maxHeight?: number
    /** 选项标签是否使用等宽字体。 */
    mono?: boolean
  }>(),
  {
    emptyText: '暂无可选项',
    maxHeight: 240,
    mono: false
  }
)

const emit = defineEmits<{
  'update:values': [values: FloatingPopoverPrimitiveValue[]]
}>()

// 本地镜像已选值，避免同帧连点多个选项时读到尚未回流的旧 prop 覆盖前一次勾选。
const currentValues = ref<FloatingPopoverPrimitiveValue[]>([...props.values])
const panelRootRef = ref<HTMLElement | null>(null)
const listboxRef = ref<unknown>(null)
let syncFocusRestoreToken = 0

watch(
  () => props.values,
  (nextValues) => {
    // 外部同步值集合未发生变化时跳过覆盖，避免同值回流触发多余刷新与焦点抖动。
    if (isSameValues(currentValues.value, nextValues)) return

    // Reka 2.12 ListboxRoot 在面板已聚焦时变更 modelValue 仍会重设焦点到已选项；先记录用户当前停留项。
    const preservedKey = resolveFocusedOptionKey()
    currentValues.value = [...nextValues]
    scheduleFocusRestore(preservedKey)
  }
)

/**
 * 为选项值生成稳定且区分 string 与 number 类型的内部键。
 *
 * @param value 原始选项值。
 * @returns 带类型前缀的唯一字符串键。
 */
function toValueKey(value: FloatingPopoverPrimitiveValue): string {
  // 拼接类型前缀，防止数字 1 与字符串 "1" 在 Listbox 中碰撞。
  return `${typeof value}:${String(value)}`
}

const optionMap = computed(() => {
  const map = new Map<string, FloatingPopoverSelectOption>()
  for (const option of props.options) {
    map.set(toValueKey(option.value), option)
  }
  return map
})

const selectedKeys = computed<string[]>(() => currentValues.value.map((value) => toValueKey(value)))

const panelStyle = computed(() => {
  // 兜底约束面板最小与最大宽度，确保跨窗浮层与宿主触发器视觉对齐。
  const resolvedMin = props.minWidth ? Math.max(120, Math.round(props.minWidth)) : undefined
  const resolvedMax = props.maxWidth
    ? Math.max(resolvedMin ?? 160, Math.round(props.maxWidth))
    : 360
  return {
    minWidth: resolvedMin ? `${resolvedMin}px` : undefined,
    maxWidth: `${resolvedMax}px`
  }
})

const listStyle = computed(() => ({
  maxHeight: `${Math.max(96, Math.round(props.maxHeight))}px`
}))

/**
 * 判断两份已选值列表是否按顺序完全一致。
 *
 * @param prev 当前本地已选值列表。
 * @param next 即将提交的新已选值列表。
 * @returns 长度与逐项值均一致时返回 true。
 */
function isSameValues(
  prev: FloatingPopoverPrimitiveValue[],
  next: FloatingPopoverPrimitiveValue[]
): boolean {
  return prev.length === next.length && prev.every((item, index) => Object.is(item, next[index]))
}

/**
 * 将 Reka UI Listbox 返回的内部键列表还原为原始选项值数组并通知宿主。
 *
 * @param rawKeys Reka UI Listbox 派发的选中键列表。
 * @returns 无返回值。
 */
function handleListboxUpdate(rawKeys: unknown): void {
  // 仅接受数组结果并按顺序还原原始值，跳过非法或重复键。
  if (!Array.isArray(rawKeys)) return
  const nextValues: FloatingPopoverPrimitiveValue[] = []
  const seen = new Set<string>()

  for (const key of rawKeys) {
    if (typeof key !== 'string' || seen.has(key)) continue
    seen.add(key)
    const option = optionMap.value.get(key)
    if (option && !option.disabled) {
      nextValues.push(option.value)
      continue
    }
    // 保留外部预设但当前不在候选集或已禁用的既有值，避免误删历史数据。
    const fallback = currentValues.value.find((value) => toValueKey(value) === key)
    if (fallback !== undefined) {
      nextValues.push(fallback)
    }
  }

  // 值集合未变化时跳过重复回传，减少无效 IPC。
  if (isSameValues(currentValues.value, nextValues)) return
  const preservedKey = resolveFocusedOptionKey()
  currentValues.value = nextValues
  emit('update:values', nextValues)
  // 受控值回写若在取消勾选时触发 Reka 重设焦点至其他已选项，恢复键盘停留项。
  scheduleFocusRestore(preservedKey)
}

/**
 * 读取当前面板实际归属的文档对象，兼容跨文档 Teleport 与普通单文档环境。
 *
 * @returns 面板所属的 Document 对象；非浏览器环境返回 null。
 */
function resolvePanelDocument(): Document | null {
  return panelRootRef.value?.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
}

/**
 * 复位文档根节点的滚动位置，避免隐藏浮层窗口在选项滚入视口时发生外层偏移。
 *
 * @returns 无返回值。
 */
function resetDocumentScroll(): void {
  const doc = resolvePanelDocument()
  if (!doc) return
  if (doc.documentElement) doc.documentElement.scrollTop = 0
  if (doc.body) doc.body.scrollTop = 0
}

/**
 * 读取当前面板内持有焦点的可用选项内部键，用于异值同步后保持用户的键盘停留位置。
 *
 * @returns 当前聚焦可用选项的内部键；焦点不在面板内或落在禁用项时返回 null。
 */
function resolveFocusedOptionKey(): string | null {
  const root = panelRootRef.value
  const doc = resolvePanelDocument()
  const activeEl = doc ? doc.activeElement : null
  if (!root || !activeEl || !root.contains?.(activeEl)) return null

  const optionEl =
    activeEl.getAttribute?.('role') === 'option'
      ? activeEl
      : (activeEl.closest?.('[role="option"]') ?? null)
  if (
    !optionEl ||
    !root.contains?.(optionEl) ||
    optionEl.getAttribute?.('data-disabled') !== null ||
    optionEl.getAttribute?.('aria-disabled') === 'true'
  ) {
    return null
  }
  return optionEl.getAttribute?.('data-option-key') ?? null
}

/**
 * 解析面板首次打开时应聚焦的可用选项索引：优先首个已选且未禁用项，否则回退首个未禁用项。
 *
 * @returns 目标选项在 options 中的索引；不存在可用选项时返回 -1。
 */
function resolveInitialFocusIndex(): number {
  // 优先定位已选集合中的首个可用选项，确保键盘可直接从已选上下文上下移动。
  const selectedSet = new Set(selectedKeys.value)
  const selectedIndex = props.options.findIndex(
    (option) => !option.disabled && selectedSet.has(toValueKey(option.value))
  )
  if (selectedIndex >= 0) return selectedIndex
  // 无已选可用项时回退到首个未禁用选项。
  return props.options.findIndex((option) => !option.disabled)
}

/**
 * 将 Reka UI Listbox 高亮指针与真实 DOM 焦点同步到指定下标的可用选项。
 *
 * @param targetIndex 目标选项在 options 中的索引。
 * @param scrollIntoView 是否先将该选项滚入列表可视区域。
 * @returns 成功聚焦可用选项时返回 true；选项不存在、已禁用或节点未就绪时返回 false。
 */
function focusOptionAtIndex(targetIndex: number, scrollIntoView: boolean): boolean {
  if (targetIndex < 0) return false
  const targetOption = props.options[targetIndex]
  const root = panelRootRef.value
  if (!targetOption || targetOption.disabled || !root) return false

  // 通过整数索引定位 DOM 选项并二次校验非禁用态，避免任意值字符破坏属性选择器。
  const target = root.querySelector<HTMLElement>(`[data-option-index="${targetIndex}"]`)
  if (
    !target ||
    target.getAttribute('data-disabled') !== null ||
    target.getAttribute('aria-disabled') === 'true'
  ) {
    return false
  }

  // 按需将目标选项滚入列表可视区并复位外层文档滚动，防止隐藏窗口测量阶段偏移。
  if (scrollIntoView) {
    target.scrollIntoView?.({ block: 'nearest' })
    resetDocumentScroll()
  }

  // 同步 Reka UI Listbox 高亮指针，并确保真实 DOM 焦点落到目标选项以直接接收方向键。
  const targetKey = toValueKey(targetOption.value)
  const listboxInstance = listboxRef.value as {
    highlightItem?: (value: string) => void
  } | null
  listboxInstance?.highlightItem?.(targetKey)
  const doc = resolvePanelDocument()
  if (!doc || doc.activeElement !== target) {
    target.focus({ preventScroll: true })
  }

  // highlightItem 可能触发浏览器滚动，再次复位文档根滚动保持浮层视口贴顶。
  resetDocumentScroll()
  return true
}

/**
 * 在外部异值同步后将焦点与高亮恢复至同步前用户停留的可用选项，避免 Reka 重设焦点至新已选项。
 *
 * @param preservedKey 同步前持有焦点的选项内部键。
 * @returns 无返回值。
 */
function restorePreservedOptionFocus(preservedKey: string): void {
  const root = panelRootRef.value
  if (!root) return

  // 若焦点已离开当前面板至其他外部元素，不再强行抢回焦点。
  const doc = resolvePanelDocument()
  const currentActive = doc ? doc.activeElement : null
  const body = doc ? doc.body : null
  if (currentActive && currentActive !== body && !root.contains?.(currentActive)) {
    return
  }

  // 原停留选项已移除或被禁用时不再强行恢复。
  const targetIndex = props.options.findIndex(
    (option) => !option.disabled && toValueKey(option.value) === preservedKey
  )
  if (targetIndex < 0) return

  const target = root.querySelector<HTMLElement>(`[data-option-index="${targetIndex}"]`)
  if (!target) return

  // DOM 焦点与 Reka 高亮均仍停留在原选项时跳过重复操作。
  if (currentActive === target && target.getAttribute('data-highlighted') !== null) {
    return
  }
  focusOptionAtIndex(targetIndex, true)
}

/**
 * 在 Vue 与 Reka ListboxRoot 完成受控值同步微任务后校正被重设的键盘焦点。
 *
 * @param preservedKey 同步前持有焦点的选项内部键；为 null 时不调度恢复。
 * @returns 无返回值。
 */
function scheduleFocusRestore(preservedKey: string | null): void {
  const token = ++syncFocusRestoreToken
  if (!preservedKey) return
  // 等子组件的 modelValue 监听先入队。Reka 2.12 在两次 nextTick 后才更新选中项高亮。
  queuePostFlushCb(async () => {
    await nextTick()
    await nextTick()
    // 新一轮同步或面板卸载后，不再恢复上一轮的焦点。
    if (token === syncFocusRestoreToken) restorePreservedOptionFocus(preservedKey)
  })
}

/**
 * 将初始焦点与高亮落到首个已选可用项或首个可用项，便于面板打开后直接键盘上下导航。
 *
 * @returns 成功聚焦目标选项时返回 true；无可用选项或节点未就绪时返回 false。
 */
function focusInitialOption(): boolean {
  // 显式初始聚焦优先于先前残留的同步恢复任务。
  syncFocusRestoreToken += 1
  return focusOptionAtIndex(resolveInitialFocusIndex(), true)
}

onBeforeUnmount(() => {
  // 卸载时作废挂起的微任务焦点恢复回调。
  syncFocusRestoreToken += 1
})

defineExpose({
  focusInitialOption
})
</script>

<template>
  <div
    ref="panelRootRef"
    :style="panelStyle"
    class="box-border p-1 font-sans text-[var(--z-fg)] select-none"
  >
    <ListboxRoot
      v-if="options.length > 0"
      ref="listboxRef"
      :model-value="selectedKeys"
      multiple
      selection-behavior="toggle"
      highlight-on-hover
      keep-focus-on-value-change
      class="outline-none"
      @update:model-value="handleListboxUpdate"
    >
      <ListboxContent
        :style="listStyle"
        class="flex flex-col gap-[1px] overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
      >
        <ListboxItem
          v-for="(opt, index) in options"
          :key="toValueKey(opt.value)"
          :value="toValueKey(opt.value)"
          :disabled="opt.disabled"
          :data-option-index="index"
          :data-option-key="toValueKey(opt.value)"
          class="group/item relative flex cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 py-[6px] text-[13px] leading-[1.35] text-[var(--z-fg)] select-none outline-none transition-colors duration-100 motion-reduce:transition-none data-[highlighted]:bg-[var(--z-selection-bg)] data-[state=checked]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-40"
        >
          <span
            class="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-solid border-[var(--z-check-border)] bg-[var(--z-control)] text-[var(--z-accent-solid-fg)] shadow-[var(--z-field-shadow)] transition-[background-color,border-color] duration-150 group-data-[state=checked]/item:border-[var(--z-accent-solid)] group-data-[state=checked]/item:bg-[var(--z-accent-solid)] group-data-[state=checked]/item:shadow-none"
          >
            <ListboxItemIndicator class="inline-flex items-center justify-center text-current">
              <Check class="size-3" :stroke-width="2.75" />
            </ListboxItemIndicator>
          </span>
          <div class="min-w-0 flex-1">
            <span :class="cn('block truncate text-[13px]', mono && 'font-mono')">
              {{ opt.label }}
            </span>
            <p
              v-if="opt.description"
              class="m-0 mt-0.5 truncate text-[11px] font-normal leading-[1.35] text-[var(--z-fg-secondary)]"
            >
              {{ opt.description }}
            </p>
          </div>
        </ListboxItem>
      </ListboxContent>
    </ListboxRoot>

    <div v-else class="px-3 py-5 text-center text-[13px] text-[var(--z-fg-secondary)] select-none">
      {{ emptyText }}
    </div>
  </div>
</template>
