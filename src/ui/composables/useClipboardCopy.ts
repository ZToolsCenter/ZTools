import { getCurrentInstance, onScopeDispose, ref, type Ref } from 'vue'
import { useDialogWindowContext } from './useDialogWindowContext'

export interface UseClipboardCopyOptions {
  /** 复制成功后保持 copied 状态为 true 的持续毫秒数，默认 1500ms。 */
  copiedDuring?: number
}

export interface UseClipboardCopyReturn {
  /** 最近一次复制成功后的瞬时反馈标记。 */
  copied: Ref<boolean>
  /** 执行复制并在真正写入剪贴板成功后返回 true。 */
  copy: (text: string) => Promise<boolean>
}

/**
 * 通过隐藏只读 textarea 执行 legacy 剪贴板写入，并显式校验 execCommand 返回值。
 *
 * @param text 待写入系统剪贴板的纯文本。
 * @param targetDocument 可选的目标文档（在独立子窗内复制时指向子窗文档）。
 * @returns execCommand('copy') 明确返回 true 时返回 true，否则返回 false。
 */
function copyViaExecCommand(text: string, targetDocument?: Document | null): boolean {
  const doc = targetDocument ?? (typeof document !== 'undefined' ? document : null)
  if (!doc || !doc.body || typeof doc.execCommand !== 'function') {
    return false
  }

  // 保存当前选区与焦点元素，确保临时 textarea 复制完成后恢复用户现场。
  const selection = doc.getSelection?.() ?? null
  const previousRanges: Range[] = []
  if (selection) {
    for (let index = 0; index < selection.rangeCount; index += 1) {
      previousRanges.push(selection.getRangeAt(index))
    }
  }
  const activeCandidate = doc.activeElement as (Element & { focus?: HTMLElement['focus'] }) | null
  const previousActive =
    activeCandidate && typeof activeCandidate.focus === 'function' ? activeCandidate : null

  const textarea = doc.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  doc.body.appendChild(textarea)

  try {
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, textarea.value.length)
    // 严格检查浏览器返回值，禁止在 execCommand 返回 false 时误报成功。
    return doc.execCommand('copy') === true
  } catch {
    return false
  } finally {
    // 清理临时节点并尽量恢复原有选区与焦点。
    textarea.remove()
    if (selection) {
      selection.removeAllRanges()
      for (const range of previousRanges) {
        selection.addRange(range)
      }
    }
    previousActive?.focus?.({ preventScroll: true })
  }
}

/**
 * 将文本写入系统剪贴板：优先使用 Clipboard API，失败时在调用方仍有效的前提下安全降级至 execCommand('copy')。
 *
 * @param text 待复制的文本内容。
 * @param shouldFallback 可选守卫，异步 Clipboard API 失败后进入同步降级写入前再次确认请求未过时。
 * @param targetWindow 可选的目标 window（独立子窗内复制时优先使用聚焦子窗的 clipboard）。
 * @param targetDocument 可选的目标 document（独立子窗内降级复制时使用子窗文档）。
 * @returns 复制确实成功时返回 true，两种方式均失败或请求已过时时返回 false。
 */
export async function copyTextToClipboard(
  text: string,
  shouldFallback?: () => boolean,
  targetWindow?: Window | null,
  targetDocument?: Document | null
): Promise<boolean> {
  // 优先走当前聚焦窗口的异步 Clipboard API，兼容独立子窗与标准窗口。
  const clipboard =
    targetWindow?.navigator?.clipboard ??
    (typeof navigator !== 'undefined' ? navigator.clipboard : undefined)
  if (typeof clipboard?.writeText === 'function') {
    try {
      await clipboard.writeText(text)
      return true
    } catch {
      // 异步写入失败前若已有更新请求接管或作用域已销毁，禁止用旧内容执行降级覆盖剪贴板。
      if (shouldFallback && !shouldFallback()) {
        return false
      }
      // Electron 非焦点窗口或权限受限时继续走 legacy 降级路径。
    }
  }

  return copyViaExecCommand(text, targetDocument)
}

/**
 * 提供带真实结果校验与定时复位的剪贴板复制 composable。
 *
 * @param options 可选配置项，如成功态保持时长 copiedDuring。
 * @returns 包含响应式 copied 标记与返回布尔结果的 copy 函数。
 */
export function useClipboardCopy(options: UseClipboardCopyOptions = {}): UseClipboardCopyReturn {
  const copiedDuring = options.copiedDuring ?? 1500
  const copied = ref(false)
  const dialogContext = getCurrentInstance() ? useDialogWindowContext() : null
  let resetTimer: ReturnType<typeof setTimeout> | null = null
  // 递增请求序号，用于丢弃并发复制中乱序返回的过时结果。
  let copySeq = 0
  // 标记作用域是否已销毁，阻止卸载后异步完成时回写状态或创建悬空定时器。
  let disposed = false

  /**
   * 清理尚未触发的状态复位定时器。
   *
   * @returns 无返回值。
   */
  function clearResetTimer(): void {
    if (resetTimer !== null) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
  }

  /**
   * 执行剪贴板写入，并仅在最新请求真正成功且作用域存活时置位 copied 状态与定时复位。
   *
   * @param text 待复制的文本内容。
   * @returns 复制成功返回 true，失败返回 false。
   */
  async function copy(text: string): Promise<boolean> {
    // 分配本次请求序号并先清理既有复位定时器。
    const requestSeq = ++copySeq
    clearResetTimer()
    const ok = await copyTextToClipboard(
      text,
      () => !disposed && requestSeq === copySeq,
      dialogContext?.targetWindow.value,
      dialogContext?.targetDocument.value
    )

    // 若等待期间作用域已销毁或有更新的复制请求产生，直接忽略本次状态变更。
    if (disposed || requestSeq !== copySeq) {
      return ok
    }

    copied.value = ok
    // 注册新定时器前再次清理旧句柄，避免任何竞态残留。
    clearResetTimer()
    if (ok && copiedDuring > 0) {
      resetTimer = setTimeout(() => {
        if (disposed || requestSeq !== copySeq) return
        copied.value = false
        resetTimer = null
      }, copiedDuring)
    }
    return ok
  }

  // 组件或 effect 作用域销毁时置位失效标记并清理定时器，防止卸载后回调与定时器泄露。
  onScopeDispose(() => {
    disposed = true
    copySeq += 1
    clearResetTimer()
  })

  return { copied, copy }
}
