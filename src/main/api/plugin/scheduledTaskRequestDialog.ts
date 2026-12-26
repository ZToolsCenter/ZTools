import { nativeTheme, type BrowserWindow, type WebContents } from 'electron'
import { getPreloadPath } from '../../utils/appBundlePath'
import {
  createPluginRequestWindow,
  escapeDialogHTML,
  renderPluginRequestDialog
} from './pluginRequestDialog'

interface ScheduledTaskRequestDetails {
  pluginTitle: string
  taskTitle: string
  taskCode: string
  rule: string
  nextRun: string
  catchUp: boolean
}

/**
 * 显示插件创建定时任务的确认弹窗。
 * @param anchor 插件可用的宿主窗口
 * @param source 请求任务的插件页面
 * @param details 用户需要确认的任务内容
 * @returns 用户主动创建时返回 true，请求取消时返回 false
 */
export function showScheduledTaskRequest(
  anchor: BrowserWindow | null,
  source: WebContents,
  details: ScheduledTaskRequestDetails
): Promise<boolean> {
  if (source.isDestroyed()) return Promise.resolve(false)
  const html = renderScheduledTaskRequest(details)
  const window = createPluginRequestWindow({
    anchor,
    height: 340,
    modal: true,
    webPreferences: {
      sandbox: true,
      preload: getPreloadPath('scheduled-task-request.js')
    }
  })

  return new Promise((resolve, reject) => {
    let confirmed = false

    /**
     * 关闭弹窗，按已记录的用户选择结束请求。
     * @returns 无返回值
     */
    const close = (): void => {
      if (!window.isDestroyed()) window.destroy()
    }

    /**
     * 插件的主文档更换时取消它发起的旧申请。
     * @param event 插件的导航详情
     * @returns 无返回值
     */
    const cancelOnNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
    ): void => {
      if (event.isMainFrame && !event.isSameDocument) close()
    }

    // 插件的请求随发起页面失效，关闭后释放所有跨窗口监听。
    source.once('destroyed', close)
    source.once('render-process-gone', close)
    source.on('did-start-navigation', cancelOnNavigation)
    window.once('closed', () => {
      source.removeListener('destroyed', close)
      source.removeListener('render-process-gone', close)
      source.removeListener('did-start-navigation', cancelOnNavigation)
      resolve(confirmed)
    })

    // 仅当前确认窗的主文档可以提交一个有效动作。
    const contents = window.webContents
    contents.ipc.on('scheduled-task-request:choose', (event, choice: unknown) => {
      if (event.senderFrame !== contents.mainFrame || (choice !== 'create' && choice !== 'cancel'))
        return
      confirmed = choice === 'create'
      close()
    })
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.once('render-process-gone', close)

    // 内容绘制完成后再显示，加载失败时关闭窗口并结束本次调用。
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.show()
    })
    void window
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch((error) => {
        reject(error)
        close()
      })
  })
}

/**
 * 渲染确认窗中的任务摘要和用户动作。
 * @param details 主进程验证后的任务信息
 * @returns 完整的确认窗页面
 */
function renderScheduledTaskRequest(details: ScheduledTaskRequestDetails): string {
  const { pluginTitle, taskTitle, taskCode, rule, nextRun, catchUp } = details
  const rows = [
    ['任务标题', taskTitle],
    ['任务标识', taskCode],
    ['触发规则', rule],
    ['下次执行', nextRun],
    ['错过后补执行', catchUp ? '是' : '否']
  ]
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeDialogHTML(value)}</dd></div>`)
    .join('')

  return renderPluginRequestDialog(
    {
      marker: 'ztools-scheduled-task-request',
      testId: 'scheduled-task-request',
      title: '创建定时任务',
      subtitle: `插件 <span class="plugin-name">${escapeDialogHTML(pluginTitle)}</span> 请求创建以下定时任务`,
      badge: 'clock',
      styles: `
        .dialog-subtitle { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
        .task-details {
          margin-bottom: 12px;
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--card-bg);
          box-shadow: var(--card-shadow);
          padding: 2px 12px;
          font-size: 12px;
          line-height: 1.55;
        }
        .task-details > div {
          display: grid;
          grid-template-columns: 84px minmax(0, 1fr);
          gap: 8px;
          padding: 8px 0;
        }
        .task-details > div + div { border-top: 1px solid var(--divider); }
        .task-details dt { color: var(--text-secondary); }
        .task-details dd {
          overflow-wrap: anywhere;
          user-select: text;
          -webkit-user-select: text;
        }
        .task-details > div:first-child dd { font-weight: 600; }
      `,
      body: `<dl class="task-details">${rows}</dl>`,
      footer: `
        <button type="button" class="btn btn-secondary" data-dialog-action="cancel" autofocus>取消</button>
        <button type="button" class="btn btn-approve" data-dialog-action="create">创建任务</button>
      `
    },
    nativeTheme.shouldUseDarkColors
  )
}
