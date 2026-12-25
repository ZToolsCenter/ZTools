import { ipcMain, nativeTheme, type BrowserWindow, type WebContents } from 'electron'
import windowManager from '../../managers/windowManager.js'
import { getPluginHostWindow } from './pluginHostWindow'
import {
  createPluginRequestWindow,
  escapeDialogHTML,
  renderPluginRequestDialog
} from './pluginRequestDialog'

/** 弹窗动作通道：弹窗页面将用户选择发回主进程（仅接受弹窗自身 webContents 的消息） */
const DIALOG_RESOLVE_CHANNEL = 'internal-api-request-dialog:resolve'

/** 单条待展示的申请内容 */
export interface InternalApiRequestDialogEntry {
  apis: string[]
  reason?: string
}

/** 弹窗用户动作 */
export type InternalApiRequestDialogAction =
  | { action: 'approve'; apis: string[] }
  | { action: 'reject' }
  | { action: 'later' }

/** 弹窗队列条目 */
interface DialogQueueItem {
  pluginName: string
  entry: InternalApiRequestDialogEntry
  source: WebContents
}

/**
 * 高级 API 授权申请弹窗管理器。
 * 插件提交授权申请时，在可见宿主上打开模态窗口，供用户批准、拒绝或稍后处理。
 * 同一时刻只展示一条申请，其余排队依次展示。
 */
class InternalApiRequestDialogManager {
  /** 待展示申请队列（当前展示项出队后窗口销毁时推进） */
  private queue: DialogQueueItem[] = []
  /** 当前正在弹窗展示的插件名；null 表示队列为空且无弹窗 */
  private currentPluginName: string | null = null
  /** 当前弹窗实例 */
  private dialogWindow: BrowserWindow | null = null
  /** 由权限管理模块注入的行为回调 */
  private handlers: {
    isPending: (pluginName: string) => boolean
    onApprove: (pluginName: string, apis: string[]) => Promise<void> | void
    onReject: (pluginName: string) => Promise<void> | void
    onDismiss: (pluginName: string) => void
  } | null = null

  /**
   * 初始化弹窗管理器并注册弹窗回传通道。
   * @param handlers 权限模块注入的回调：判断申请是否仍待审、批准与拒绝动作
   * @returns 无返回值
   */
  public init(handlers: {
    isPending: (pluginName: string) => boolean
    onApprove: (pluginName: string, apis: string[]) => Promise<void> | void
    onReject: (pluginName: string) => Promise<void> | void
    onDismiss: (pluginName: string) => void
  }): void {
    this.handlers = handlers

    // 弹窗页面动作回传：严格校验 sender 是当前弹窗，防止其他 webContents 伪造。
    ipcMain.on(DIALOG_RESOLVE_CHANNEL, (event, payload: InternalApiRequestDialogAction) => {
      if (!this.dialogWindow || event.sender.id !== this.dialogWindow.webContents.id) return
      void this.handleDialogAction(payload)
    })
  }

  /**
   * 将一条新申请加入弹窗队列；空闲时立即弹出。
   * @param pluginName 申请插件名
   * @param entry 申请内容（通道列表与说明）
   * @param source 发起授权申请的插件页面
   * @returns 无返回值
   */
  public enqueue(
    pluginName: string,
    entry: InternalApiRequestDialogEntry,
    source: WebContents
  ): void {
    // 同一插件的弹窗正在展示时不重复入队；申请已在存储里合并，弹窗内容要刷新成合并后的版本，
    // 否则用户批准的是旧内容，而批准会清空整条申请，追加的通道会被静默丢弃。
    if (this.currentPluginName === pluginName) {
      this.loadDialogContent({ pluginName, entry, source })
      return
    }
    // 排队中的申请同样以最新合并结果为准。
    const queued = this.queue.find((item) => item.pluginName === pluginName)
    if (queued) {
      queued.entry = entry
      queued.source = source
      return
    }

    this.queue.push({ pluginName, entry, source })
    // 无弹窗在展示时立即弹出，否则等待当前弹窗处理完毕后依次展示。
    if (!this.dialogWindow) this.showNext()
  }

  /**
   * 权限数据发生变化后同步弹窗状态。
   * 当前展示的申请若已在别处（如设置页）被处理，则关闭弹窗并继续展示下一条。
   * @returns 无返回值
   */
  public sync(): void {
    if (
      this.dialogWindow &&
      this.currentPluginName &&
      !this.isPendingSafe(this.currentPluginName)
    ) {
      this.closeCurrentDialog()
    }
  }

  /**
   * 处理弹窗页面回传的用户动作。
   * @param payload 弹窗动作（批准所选 / 拒绝 / 稍后处理）
   * @returns 处理完成后结束的 Promise
   */
  private async handleDialogAction(payload: InternalApiRequestDialogAction): Promise<void> {
    const pluginName = this.currentPluginName
    if (!pluginName || !this.handlers) return

    if (payload?.action === 'approve') {
      const apis = Array.isArray(payload.apis)
        ? payload.apis.filter((api): api is string => typeof api === 'string')
        : []
      if (apis.length > 0) {
        // 批准动作会触发权限写入并经 sync() 关闭当前弹窗，这里无需自行关闭。
        await this.handlers.onApprove(pluginName, apis)
        // 兜底：若权限写入异常未触发 sync，仍要推进队列。
        this.sync()
        return
      }
      this.closeCurrentDialog()
      return
    }

    if (payload?.action === 'reject') {
      await this.handlers.onReject(pluginName)
      this.sync()
      return
    }

    // 稍后处理：保留待审申请，仅关闭弹窗并继续下一条。
    this.closeCurrentDialog()
  }

  /**
   * 安全调用 isPending 回调，异常时按仍待审处理避免误关弹窗。
   * @param pluginName 插件名
   * @returns 申请是否仍待审
   */
  private isPendingSafe(pluginName: string): boolean {
    try {
      return this.handlers?.isPending(pluginName) ?? false
    } catch {
      return true
    }
  }

  /**
   * 略过已在设置中处理的申请，再打开下一条待审申请的弹窗。
   * @returns 无返回值
   */
  private showNext(): void {
    let next = this.queue.shift()
    while (next && !this.isPendingSafe(next.pluginName)) {
      this.handlers?.onDismiss(next.pluginName)
      next = this.queue.shift()
    }
    if (!next) {
      this.currentPluginName = null
      return
    }
    this.currentPluginName = next.pluginName
    this.createDialogWindow(next)
  }

  /**
   * 结束当前授权窗口，避免调用方收到结果后复用正在关闭的弹窗。
   * @returns 无返回值
   */
  private closeCurrentDialog(): void {
    this.dialogWindow?.destroy()
  }

  /**
   * 在插件宿主上显示授权申请弹窗，并保护当前可见的主窗口直到弹窗关闭。
   * @param item 待展示的申请条目
   * @returns 无返回值
   */
  private createDialogWindow(item: DialogQueueItem): void {
    // 出队时再定位宿主，插件可能已分离到独立窗口，或在等待期间被关闭。
    const mainWindow = this.resolveMainWindow()
    const anchor = item.source.isDestroyed()
      ? mainWindow
      : getPluginHostWindow(item.source, mainWindow)
    // 使用和定时任务一样的原生模态关系，由系统将弹窗留在可见宿主之上。
    const window = createPluginRequestWindow({
      anchor,
      height: 420,
      modal: true,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false
      }
    })

    this.dialogWindow = window

    // 窗口被关闭（动作处理完成 / 稍后处理 / 系统 close）后推进队列展示下一条。
    window.on('closed', () => {
      if (this.dialogWindow === window) this.dialogWindow = null
      this.currentPluginName = null
      // 已批准或拒绝的调用已由权限模块结算，剩余调用表示窗口关闭但申请尚未审批。
      this.handlers?.onDismiss(item.pluginName)
      // 延迟一帧再弹出下一条，让用户感知到上一条已处理完成。
      setTimeout(() => {
        if (!this.dialogWindow) this.showNext()
      }, 120)
    })

    window.webContents.once('render-process-gone', () => {
      if (!window.isDestroyed()) window.destroy()
    })
    window.once('ready-to-show', () => {
      if (window.isDestroyed()) return
      const mainWindow = this.resolveMainWindow()
      // 弹窗获取焦点前暂停主窗口的失焦隐藏。后台请求仍可单独展示弹窗。
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        void windowManager.withBlurHideSuppressed(
          () => new Promise<void>((resolve) => window.once('closed', resolve))
        )
      }
      window.show()
    })
    this.loadDialogContent(item)
  }

  /**
   * 加载授权弹窗，追加权限申请时重新渲染最新的待审通道。
   * @param item 合并后的申请条目
   * @returns 无返回值
   */
  private loadDialogContent(item: DialogQueueItem): void {
    const window = this.dialogWindow
    if (!window || window.isDestroyed()) return

    // 页面重新加载会重置勾选状态；内容已变化，用户需要重新确认全部通道。
    const html = this.generateDialogHTML(item, nativeTheme.shouldUseDarkColors)
    window
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch((error: unknown) => {
        // 追加申请会中断旧加载，只有实际加载失败才关闭弹窗并结束等待。
        if (window.isDestroyed() || (error as NodeJS.ErrnoException)?.code === 'ERR_ABORTED') {
          return
        }
        console.warn('[InternalApiRequestDialog] 加载授权弹窗失败:', error)
        window.destroy()
      })
  }

  /**
   * 获取当前主窗口实例。
   * @returns 主窗口；不可用时返回 null
   */
  private resolveMainWindow(): BrowserWindow | null {
    try {
      return windowManager.getMainWindow()
    } catch {
      return null
    }
  }

  /**
   * 生成弹窗页面 HTML（含主题适配与用户动作回传脚本）。
   * @param item 待展示的申请条目
   * @param isDark 是否深色主题
   * @returns 完整 HTML 字符串
   */
  private generateDialogHTML(item: DialogQueueItem, isDark: boolean): string {
    const { pluginName, entry } = item
    const safePluginName = escapeDialogHTML(pluginName)
    const safeReason = entry.reason ? escapeDialogHTML(entry.reason) : ''
    const apiChips = entry.apis
      .map((api) => {
        const safeApi = escapeDialogHTML(api)
        return `
          <label class="api-chip" data-testid="popup-api-option">
            <input type="checkbox" value="${safeApi}" checked />
            <span class="api-chip-name">${safeApi}</span>
          </label>`
      })
      .join('')

    return renderPluginRequestDialog(
      {
        marker: 'ztools-internal-api-request-dialog',
        testId: 'permission-popup',
        title: '高级 API 授权申请',
        subtitle: `插件 <span class="plugin-name">${safePluginName}</span> 请求以下权限`,
        badge: 'shield',
        styles: `
          .reason-block {
            background: var(--surface-subtle);
            border: 1px solid var(--divider);
            border-radius: 8px;
            padding: 9px 12px;
            font-size: 12px;
            color: var(--text-secondary);
            line-height: 1.6;
            margin-bottom: 12px;
            user-select: text;
            -webkit-user-select: text;
          }
          .section-label { font-size: 12px; font-weight: 600; margin-bottom: 8px; }
          .api-list { display: flex; flex-direction: column; gap: 8px; padding-bottom: 8px; }
          .api-chip {
            display: flex; align-items: center; gap: 10px;
            background: var(--card-bg);
            border: 1px solid var(--border);
            border-radius: 8px;
            box-shadow: var(--card-shadow);
            padding: 9px 12px;
            cursor: pointer;
            user-select: none;
            transition: border-color 0.15s ease-out, background-color 0.15s ease-out;
          }
          .api-chip:has(input:checked) {
            background: var(--selection-bg);
            border-color: var(--selection-border);
          }
          .api-chip:hover { border-color: var(--border-strong); }
          .api-chip input[type='checkbox'] {
            appearance: none;
            -webkit-appearance: none;
            width: 16px;
            height: 16px;
            border-radius: 5px;
            border: 1px solid var(--control-border);
            background: var(--control-bg);
            box-shadow: var(--control-shadow);
            position: relative;
            cursor: pointer;
            flex-shrink: 0;
            transition: background-color 0.15s ease-out, border-color 0.15s ease-out, box-shadow 0.15s ease-out;
          }
          .api-chip input[type='checkbox']:hover {
            background: var(--control-hover);
            border-color: var(--border-strong);
          }
          .api-chip input[type='checkbox']:checked {
            background: var(--primary-solid);
            border-color: var(--primary-solid);
            box-shadow: none;
          }
          .api-chip input[type='checkbox']:checked:hover {
            background: var(--primary-solid-hover);
            border-color: var(--primary-solid-hover);
          }
          .api-chip input[type='checkbox']:checked::after {
            content: '';
            position: absolute;
            left: 4.5px;
            top: 1.5px;
            width: 5px;
            height: 8.5px;
            border-right: 2px solid var(--primary-solid-fg);
            border-bottom: 2px solid var(--primary-solid-fg);
            border-bottom-right-radius: 1px;
            transform: rotate(42deg);
          }
          .api-chip input[type='checkbox']:focus-visible {
            outline: none;
            border-color: var(--primary);
            box-shadow: 0 0 0 2.5px var(--primary-ring);
          }
          .api-chip-name {
            font-family: var(--font-mono);
            font-size: 12px;
            word-break: break-all;
            user-select: text;
            -webkit-user-select: text;
          }
          .risk-note {
            margin-top: 12px;
            font-size: 11px;
            color: var(--text-secondary);
            line-height: 1.6;
            padding-bottom: 4px;
          }
          .btn-later {
            margin-right: auto;
            background: transparent;
            border-color: transparent;
            color: var(--text-secondary);
            padding: 0 10px;
          }
          .btn-later:hover:not(:disabled) {
            color: var(--text);
            background: var(--control-hover);
          }
          .btn-later:active:not(:disabled) {
            background: var(--control-active);
          }
          .btn-reject {
            background: var(--control-bg);
            border-color: var(--danger-border);
            color: var(--danger);
            box-shadow: var(--control-shadow);
          }
          .btn-reject:hover:not(:disabled) {
            background: var(--danger-hover);
            border-color: var(--danger-border);
            color: var(--danger);
          }
          .btn-reject:active:not(:disabled) {
            background: color-mix(in srgb, var(--danger) 22%, transparent);
          }
          @media (prefers-reduced-motion: reduce) {
            .api-chip,
            .api-chip input[type='checkbox'] {
              transition: none;
            }
          }
      `,
        body: `
          ${safeReason ? `<div class="reason-block">申请说明：${safeReason}</div>` : ''}
          <div class="section-label">申请的 API（${entry.apis.length} 项）</div>
          <div class="api-list">${apiChips}</div>
          <div class="risk-note">高级 API 可读写 ZTools 设置、管理插件或执行其他高权限操作，请仅授权你信任的插件。授权立即生效，可随时在设置的「高级权限」页移除。</div>
      `,
        footer: `
          <button type="button" class="btn btn-later" data-testid="popup-later">稍后处理</button>
          <button type="button" class="btn btn-reject" data-testid="popup-reject">拒绝</button>
          <button type="button" class="btn btn-approve" data-testid="popup-approve" disabled>批准所选</button>
      `,
        script: `
          const { ipcRenderer } = require('electron')
          const approveBtn = document.querySelector('[data-testid="popup-approve"]')
          const checkboxes = () => Array.from(document.querySelectorAll('.api-chip input[type="checkbox"]'))

          // 根据勾选状态更新批准按钮文案与可用性
          function refreshApproveState() {
            const checked = checkboxes().filter((box) => box.checked)
            approveBtn.textContent = checked.length > 0 ? '批准所选（' + checked.length + '）' : '批准所选'
            approveBtn.disabled = checked.length === 0
          }
          checkboxes().forEach((box) => box.addEventListener('change', refreshApproveState))
          // 默认已勾选全部申请项，首次显示时也要同步按钮状态。
          refreshApproveState()

          approveBtn.addEventListener('click', () => {
            const apis = checkboxes().filter((box) => box.checked).map((box) => box.value)
            if (apis.length === 0) return
            ipcRenderer.send('${DIALOG_RESOLVE_CHANNEL}', { action: 'approve', apis })
          })
          document.querySelector('[data-testid="popup-reject"]').addEventListener('click', () => {
            ipcRenderer.send('${DIALOG_RESOLVE_CHANNEL}', { action: 'reject' })
          })
          document.querySelector('[data-testid="popup-later"]').addEventListener('click', () => {
            ipcRenderer.send('${DIALOG_RESOLVE_CHANNEL}', { action: 'later' })
          })
      `
      },
      isDark
    )
  }
}

export default new InternalApiRequestDialogManager()
