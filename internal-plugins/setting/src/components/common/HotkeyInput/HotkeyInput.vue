<template>
  <div
    role="button"
    :tabindex="disabled ? -1 : 0"
    :aria-disabled="disabled ? 'true' : undefined"
    :data-disabled="disabled ? '' : undefined"
    class="hotkey-input inline-flex shrink-0 min-w-[150px] items-center justify-center gap-1.5 rounded-[6px] border border-solid font-medium tracking-[0.02em] select-none outline-none transition-[background-color,border-color,color,box-shadow] duration-150 ease-out focus-ring:border-[var(--z-accent)] focus-ring:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
    :class="[
      size === 'sm'
        ? 'h-[28px] min-h-[28px] px-2.5 text-[12px]'
        : size === 'lg'
          ? 'h-[36px] min-h-[36px] px-3.5 text-[14px]'
          : 'h-[32px] min-h-[32px] px-3 text-[13px]',
      disabled
        ? 'cursor-not-allowed opacity-45 border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)]'
        : isRecording
          ? 'recording cursor-pointer border-[var(--z-accent)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[0_0_0_2.5px_var(--z-accent-ring)]'
          : 'cursor-pointer border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] hover:bg-[var(--z-control-hover)] hover:border-[var(--z-border-strong)] active:bg-[var(--z-control-active)]'
    ]"
    @click="startRecording"
    @keydown="handleTriggerKeydown"
  >
    <span
      v-if="isRecording"
      aria-hidden="true"
      class="z-status-pulse size-1.5 shrink-0 rounded-full bg-[var(--z-accent)]"
    />
    <span
      :class="[
        'truncate',
        isPlaceholder && 'font-normal tracking-normal text-[var(--z-fg-placeholder)]'
      ]"
    >
      {{ displayHotkey }}
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useToast } from '@/components/common/Toast'
import { useEscapeHandler } from '@/composables'
import {
  DOUBLE_TAP_INTERVAL,
  formatShortcutForDisplay,
  getDoubleTapModifier,
  normalizeShortcutModifiers
} from '@shared/shortcut'

interface Props {
  modelValue: string
  placeholder?: string
  platform?: 'darwin' | 'win32' | 'linux'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  placeholder: '点击录制快捷键',
  platform: 'darwin',
  size: 'md',
  disabled: false
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change', value: string): void
}>()

const MODIFIER_CODES = [
  'MetaLeft',
  'MetaRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight'
]

// DOM e.code → Electron accelerator key name
const CODE_TO_ACCELERATOR: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: 'Space',
  Enter: 'Return',
  Escape: 'Escape',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  CapsLock: 'Capslock',
  NumLock: 'Numlock',
  ScrollLock: 'Scrolllock',
  PrintScreen: 'PrintScreen',
  // Numpad keys
  Numpad0: 'num0',
  Numpad1: 'num1',
  Numpad2: 'num2',
  Numpad3: 'num3',
  Numpad4: 'num4',
  Numpad5: 'num5',
  Numpad6: 'num6',
  Numpad7: 'num7',
  Numpad8: 'num8',
  Numpad9: 'num9',
  NumpadDecimal: 'numdec',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadEnter: 'Return'
}

const { warning } = useToast()

const isRecording = ref(false)
const recordedKeys = ref<string[]>([])

// 双击检测状态
const lastModifierOnlyTap = ref<{ modifier: string; time: number } | null>(null)
const doubleTapTimer = ref<ReturnType<typeof setTimeout> | null>(null)
const mainKeyPressed = ref(false)
const altModifier = computed(() => (props.platform === 'darwin' ? 'Option' : 'Alt'))

/**
 * 将左右修饰键映射为当前平台的录制名称。
 * @param code 键盘事件的物理按键编码。
 * @returns 修饰键名称，未知按键返回空字符串。
 */
function getModifierName(code: string): string {
  // 组合键和双击录制共用同一套键名。
  switch (code) {
    case 'MetaLeft':
    case 'MetaRight':
      return 'Command'
    case 'ControlLeft':
    case 'ControlRight':
      return 'Ctrl'
    case 'AltLeft':
    case 'AltRight':
      return altModifier.value
    case 'ShiftLeft':
    case 'ShiftRight':
      return 'Shift'
    default:
      return ''
  }
}

const isPlaceholder = computed(() => !isRecording.value && !props.modelValue)

const displayHotkey = computed(() => {
  if (isRecording.value) {
    if (recordedKeys.value.length > 0) {
      return formatShortcutForDisplay(recordedKeys.value.join('+'), props.platform)
    }
    return '请按下快捷键...'
  }
  return formatShortcutForDisplay(props.modelValue, props.platform) || props.placeholder
})

/**
 * 响应键盘聚焦触发快捷键录制，仅在非禁用且非录制状态下由 Enter 或 Space 启动。
 *
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function handleTriggerKeydown(event: KeyboardEvent): void {
  // 禁用态忽略交互；录制中交由全局按键监听捕获，避免拦截 Space / Enter 作为目标快捷键。
  if (props.disabled || isRecording.value) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    void startRecording()
  }
}

/**
 * 启动前后端快捷键录制会话并挂载全局键盘捕获监听。
 *
 * @returns 录制会话初始化完成后结束的 Promise。
 */
async function startRecording(): Promise<void> {
  // 禁用态或已在录制中时跳过重复初始化。
  if (props.disabled || isRecording.value) return
  isRecording.value = true
  recordedKeys.value = []
  mainKeyPressed.value = false
  lastModifierOnlyTap.value = null
  clearDoubleTapTimer()

  try {
    const result = await window.ztools.internal.startHotkeyRecording()
    if (result.success) {
      console.log('已启动后端快捷键监听')
    } else {
      console.warn('启动后端快捷键监听失败，使用前端监听:', result.error)
    }
  } catch (error) {
    console.error('启动后端快捷键监听异常，使用前端监听:', error)
  }

  // 异步请求期间若已被禁用或取消录制，不再挂载全局按键监听。
  if (!isRecording.value || props.disabled) {
    stopRecording()
    return
  }

  document.addEventListener('keydown', handleKeyDown)
  document.addEventListener('keyup', handleKeyUp)
}

function stopRecording(): void {
  isRecording.value = false
  mainKeyPressed.value = false
  lastModifierOnlyTap.value = null
  clearDoubleTapTimer()
  document.removeEventListener('keydown', handleKeyDown)
  document.removeEventListener('keyup', handleKeyUp)
}

/**
 * 取消快捷键录制，避免 ESC 被误记录为可保存的快捷键。
 * @param _event 当前键盘事件
 * @returns 已消费 ESC 事件
 */
function handleEscapeWhileRecording(_event: KeyboardEvent): boolean {
  stopRecording()
  return true
}

// 录制状态优先于编辑面板，ESC 先取消录制再允许后续返回。
useEscapeHandler(handleEscapeWhileRecording, {
  enabled: () => isRecording.value,
  priority: 200
})

function clearDoubleTapTimer(): void {
  if (doubleTapTimer.value) {
    clearTimeout(doubleTapTimer.value)
    doubleTapTimer.value = null
  }
}

function confirmShortcut(shortcut: string): void {
  recordedKeys.value = shortcut.split('+')
  emit('update:modelValue', shortcut)
  emit('change', shortcut)
  stopRecording()
}

/**
 * 收集当前按下的修饰键与主键，等待释放时确认录制。
 * @param e 当前按键按下事件。
 * @returns 无返回值。
 */
function handleKeyDown(e: KeyboardEvent): void {
  // 录制期间避免按键触发页面的其他操作。
  e.preventDefault()
  e.stopPropagation()

  const isModifierKey = MODIFIER_CODES.includes(e.code)

  const keys: string[] = []
  if (e.metaKey) keys.push('Command')
  if (e.ctrlKey) keys.push('Ctrl')
  if (e.altKey) keys.push(altModifier.value)
  if (e.shiftKey) keys.push('Shift')

  if (!isModifierKey) {
    mainKeyPressed.value = true
    // 按下了非修饰键，取消双击等待
    clearDoubleTapTimer()
    lastModifierOnlyTap.value = null

    let mainKey = ''
    if (e.code.startsWith('Key')) {
      mainKey = e.code.replace('Key', '')
    } else if (e.code.startsWith('Digit')) {
      mainKey = e.code.replace('Digit', '')
    } else if (/^F([1-9]|1[0-2])$/.test(e.code)) {
      mainKey = e.code
    } else {
      mainKey = CODE_TO_ACCELERATOR[e.code] || ''
    }

    if (!mainKey) {
      // 不支持的按键，toast 提示并回退
      mainKeyPressed.value = false
      warning(`不支持的按键: ${e.code}`)
      stopRecording()
      return
    }

    keys.push(mainKey)
  }

  recordedKeys.value = keys
}

/**
 * 根据按键释放事件确认录制的快捷键，或等待第二次修饰键点击。
 * @param e 当前按键释放事件。
 * @returns 无返回值。
 */
function handleKeyUp(e: KeyboardEvent): void {
  e.preventDefault()
  e.stopPropagation()

  const isModifierKey = MODIFIER_CODES.includes(e.code)

  if (isModifierKey && !mainKeyPressed.value) {
    // 仅修饰键被按下后松开，没有按其他键
    // 检查当前是否只有一个修饰键（排除组合修饰键如 Command+Shift）
    const modifier = getModifierName(e.code)
    if (!modifier) {
      stopRecording()
      return
    }

    // 只在所有修饰键都释放时才计为一次 tap
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
      return
    }

    const now = Date.now()

    // 使用主进程相同的规则判断连续释放的两个修饰键是否可以注册。
    const previousTap = lastModifierOnlyTap.value
    const shortcut = previousTap ? `${previousTap.modifier}+${modifier}` : ''
    if (
      previousTap &&
      getDoubleTapModifier(shortcut) &&
      now - previousTap.time < DOUBLE_TAP_INTERVAL
    ) {
      clearDoubleTapTimer()
      confirmShortcut(shortcut)
      return
    }

    // 第一次 tap，开始等待第二次
    lastModifierOnlyTap.value = { modifier, time: now }
    recordedKeys.value = ['请再按一次非修饰键...']

    clearDoubleTapTimer()
    doubleTapTimer.value = setTimeout(() => {
      // 等待超时，重置状态继续录制
      lastModifierOnlyTap.value = null
      doubleTapTimer.value = null
      if (isRecording.value) {
        recordedKeys.value = []
      }
    }, DOUBLE_TAP_INTERVAL)
    return
  }

  // 常规快捷键确认：至少一个修饰键 + 一个主键
  if (recordedKeys.value.length > 1 && mainKeyPressed.value) {
    confirmShortcut(recordedKeys.value.join('+'))
    return
  }

  // 单独 F 键
  const currentKey = recordedKeys.value[recordedKeys.value.length - 1] || ''
  if (
    recordedKeys.value.length === 1 &&
    mainKeyPressed.value &&
    /^F([1-9]|1[0-2])$/.test(currentKey)
  ) {
    confirmShortcut(currentKey)
    return
  }

  stopRecording()
}

/**
 * 处理主进程广播的录制完成快捷键并立即确认提交。
 *
 * @param shortcut 录制得到的快捷键字符串。
 * @returns 无返回值。
 */
function handleHotkeyRecorded(shortcut: string): void {
  // 仅在当前实例处于有效录制状态时消费后端快捷键通知。
  if (isRecording.value && !props.disabled) {
    console.log('收到后端快捷键录制事件:', shortcut)
    // 后端临时绑定也可能以 Option+Space 回传 Linux 的 Alt 键。
    confirmShortcut(normalizeShortcutModifiers(shortcut, props.platform))
  }
}

watch(
  () => props.disabled,
  (isDisabled) => {
    // 切换为禁用态时立即退出录制并清理文档级键盘监听。
    if (isDisabled && isRecording.value) {
      stopRecording()
    }
  }
)

const unsubscribeHotkeyRecorded = window.ztools.internal.onHotkeyRecorded
  ? window.ztools.internal.onHotkeyRecorded(handleHotkeyRecorded)
  : undefined

onUnmounted(() => {
  // 卸载时同步停止录制并释放 preload 监听订阅，防止重复挂载累积回调泄漏。
  stopRecording()
  if (typeof unsubscribeHotkeyRecorded === 'function') {
    unsubscribeHotkeyRecorded()
  }
})

defineExpose({
  stopRecording
})
</script>
